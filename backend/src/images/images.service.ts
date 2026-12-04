import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { S3StorageService } from '../s3/s3.service';
import { MetricsService } from '../metrics/metrics.service';
import { ThumbnailsService } from '../thumbnails/thumbnails.service';
import { mapLimit } from '../common/concurrency';
import { safeFileName } from '../common/paths';
import {
  andFilters,
  cursorFilter,
  dateFilter,
  DEFAULT_PAGE_SIZE,
  encodeCursor,
  ListQueryDto,
  textFilter,
} from '../common/listing';
import { ImageRecord, ImageDocument } from './schemas/image.schema';
import { PrefixesService } from '../tenancy/prefixes.service';
import { Principal, assertInScope } from '../tenancy/principal';
import { CreateBase64Dto } from './dto/create-base64.dto';

const NOT_DELETING = { status: { $ne: 'deleting' } };
const STUCK_DELETING_MS = 5 * 60 * 1000;

export type StreamedFile = Express.Multer.File & { key: string; bucket: string; prefix: string };

@Injectable()
export class ImagesService implements OnModuleInit {
  private readonly logger = new Logger(ImagesService.name);

  constructor(
    @InjectModel(ImageRecord.name)
    private readonly imageModel: Model<ImageDocument>,
    private readonly s3: S3StorageService,
    private readonly metrics: MetricsService,
    private readonly thumbnails: ThumbnailsService,
    private readonly prefixes: PrefixesService,
  ) {}

  onModuleInit() {
    this.metrics.gauge('images', 'Images stored', [], async (g) => {
      g.set(await this.imageModel.estimatedDocumentCount());
    });
  }

  /** scope: folder to list, or null for all folders (super admin only). */
  async list(query: ListQueryDto = {}, scope: string | null = null) {
    const limit = query.limit || DEFAULT_PAGE_SIZE;
    const base = andFilters(
      scope ? { prefix: scope } : null,
      NOT_DELETING,
      dateFilter(query.from, query.to),
      textFilter(query.q, ['name', 'originalName', 'data']),
    );
    const [items, total] = await Promise.all([
      this.imageModel
        .find(andFilters(base, cursorFilter(query.cursor)))
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean(),
      this.imageModel.countDocuments(base),
    ]);
    const page = items.slice(0, limit);
    return {
      items: page.map((item) => this.toPublic(item)),
      nextCursor: items.length > limit ? encodeCursor(page[page.length - 1]) : null,
      total,
    };
  }

  /** The file is already in SeaweedFS (streamed by S3StreamStorage); save the record. */
  async createFromUpload(file: StreamedFile, name?: string, data?: string) {
    const originalName = file.originalname || 'upload.bin';
    return this.saveRecord(file.key, {
      prefix: file.prefix,
      name: name?.trim() || originalName,
      data: data || '',
      originalName,
      s3Bucket: file.bucket,
      contentType: file.mimetype || 'application/octet-stream',
      size: file.size,
      source: 'upload',
    });
  }

  async createFromBase64(dto: CreateBase64Dto, principal: Principal) {
    const prefix = await this.prefixes.resolveUploadPrefix(principal, dto.prefix);
    const parsed = this.parseBase64(dto.imageBase64);
    const ext = this.extFromMime(parsed.contentType);
    const originalName = `${safeFileName(dto.name)}.${ext}`;
    const key = this.s3.buildKey(prefix, 'images', originalName);
    const stored = await this.s3.putObject({
      key,
      body: parsed.buffer,
      contentType: parsed.contentType,
    });
    return this.saveRecord(key, {
      prefix,
      name: dto.name,
      data: dto.data || '',
      originalName,
      s3Bucket: stored.bucket,
      contentType: parsed.contentType,
      size: parsed.buffer.length,
      source: 'base64',
    });
  }

  /** Create the DB record; if that fails, remove the object so it is not orphaned. */
  private async saveRecord(key: string, fields: Partial<ImageRecord>) {
    try {
      const doc = await this.imageModel.create({
        ...fields,
        s3Key: key,
        status: 'ready',
        thumbStatus: 'pending',
      });
      this.thumbnails.enqueue('image', doc._id);
      return this.toPublic(doc.toObject());
    } catch (err) {
      await this.s3.deleteObject(key).catch(() => undefined);
      throw err;
    }
  }

  /** principal undefined = system (no folder check). */
  async findReady(id: string, principal?: Principal) {
    if (!isValidObjectId(id)) {
      throw new NotFoundException('Image not found');
    }
    const doc = await this.imageModel.findById(id).lean();
    if (!doc || doc.status === 'deleting') {
      throw new NotFoundException('Image not found');
    }
    if (principal) assertInScope(principal, doc.prefix);
    return doc;
  }

  async getFileStream(id: string, principal: Principal) {
    const doc = await this.findReady(id, principal);
    const object = await this.s3.getObjectStream(doc.s3Key);
    return {
      doc,
      body: object.body,
      contentLength: object.contentLength,
      contentType: object.contentType || doc.contentType,
      name: doc.originalName || doc.name,
    };
  }

  async getThumbStream(id: string, principal: Principal) {
    const doc = await this.findReady(id, principal);
    if (doc.thumbStatus !== 'ready' || !doc.thumbKey) {
      throw new NotFoundException('Thumbnail not available');
    }
    const object = await this.s3.getObjectStream(doc.thumbKey);
    return { doc, ...object };
  }

  async remove(id: string, principal?: Principal) {
    const doc = await this.findReady(id, principal);
    await this.imageModel.updateOne(
      { _id: doc._id },
      { $set: { status: 'deleting', deletingAt: new Date() } },
    );
    await this.purge(doc);
    return { ok: true };
  }

  async removeMany(ids: string[], principal?: Principal) {
    const unique = [...new Set(ids.filter(Boolean))];
    const deleted: string[] = [];
    const failed: { id: string; error: string }[] = [];
    await mapLimit(unique, 5, async (id) => {
      try {
        await this.remove(id, principal);
        deleted.push(id);
      } catch (err: any) {
        failed.push({ id, error: err?.message || 'Delete failed' });
      }
    });
    return { ok: failed.length === 0, deleted, failed };
  }

  private async purge(doc: any) {
    await this.s3.deleteObject(doc.s3Key);
    if (doc.thumbKey) await this.s3.deleteObject(doc.thumbKey);
    await this.imageModel.deleteOne({ _id: doc._id });
  }

  // ---------------------------------------------------------------- maintenance

  async recoverStuck() {
    const deleting = await this.imageModel
      .find({ status: 'deleting', deletingAt: { $lt: new Date(Date.now() - STUCK_DELETING_MS) } })
      .limit(200)
      .lean();
    let purged = 0;
    await mapLimit(deleting, 5, async (doc) => {
      try {
        await this.purge(doc);
        purged += 1;
      } catch (err: any) {
        this.logger.warn(`retry delete image ${doc._id} failed: ${err?.message || err}`);
      }
    });
    return { purged };
  }

  async applyRetention(days: number) {
    if (!days || days <= 0) return { deleted: 0 };
    const cutoff = new Date(Date.now() - days * 86400e3);
    let deleted = 0;
    for (let round = 0; round < 50; round += 1) {
      const batch = await this.imageModel
        .find({ createdAt: { $lt: cutoff }, ...NOT_DELETING })
        .select('_id')
        .limit(200)
        .lean();
      if (!batch.length) break;
      const res = await this.removeMany(batch.map((d) => String(d._id)));
      deleted += res.deleted.length;
      if (res.failed.length === batch.length) break;
    }
    if (deleted) {
      this.metrics.retentionDeleted.inc({ kind: 'image' }, deleted);
      this.logger.log(`Retention removed ${deleted} image(s) older than ${days} days`);
    }
    return { deleted };
  }

  toPublic(item: any) {
    const id = String(item._id);
    return {
      id,
      name: item.name,
      prefix: item.prefix || '',
      data: item.data,
      originalName: item.originalName,
      contentType: item.contentType,
      size: item.size,
      source: item.source,
      s3Key: item.s3Key,
      createdAt: item.createdAt,
      url: `/api/images/${id}/file`,
      thumbUrl: item.thumbStatus === 'ready' ? `/api/images/${id}/thumb` : null,
    };
  }

  private parseBase64(input: string) {
    const trimmed = input.trim();
    const match = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
    const contentType = match?.[1] || 'image/jpeg';
    const payload = match?.[2] || trimmed;
    const buffer = Buffer.from(payload, 'base64');
    if (!buffer.length) {
      throw new BadRequestException('Invalid base64 image');
    }
    return { contentType, buffer };
  }

  private extFromMime(mime: string) {
    const map: Record<string, string> = {
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/png': 'png',
      'image/gif': 'gif',
      'image/webp': 'webp',
      'image/svg+xml': 'svg',
    };
    return map[mime] || 'bin';
  }
}
