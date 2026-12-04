import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { randomBytes, randomUUID } from 'crypto';
import { S3StorageService, s3Code } from '../s3/s3.service';
import { MetricsService } from '../metrics/metrics.service';
import { ThumbnailsService } from '../thumbnails/thumbnails.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { mapLimit } from '../common/concurrency';
import { safeFileName, safeJobPath, trimSlashes } from '../common/paths';
import {
  andFilters,
  cursorFilter,
  dateFilter,
  DEFAULT_PAGE_SIZE,
  encodeCursor,
  escapeRegex,
  textFilter,
  VideoListQueryDto,
} from '../common/listing';
import { envNum } from '../config/env.validation';
import { VideoRecord, VideoDocument } from './schemas/video.schema';
import { InitVideoDto } from './dto/init-video.dto';
import { maxVideoBytes, partSizeBytes, videoToPublic } from './video-public';
import { PrefixesService } from '../tenancy/prefixes.service';
import { Principal, Uploader, assertInScope, isSuper } from '../tenancy/principal';

const LISTABLE_STATUSES = ['uploading', 'completing', 'ready', 'expired'];
const STUCK_COMPLETING_MS = 10 * 60 * 1000;
const STUCK_DELETING_MS = 5 * 60 * 1000;

@Injectable()
export class VideosService implements OnModuleInit {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectModel(VideoRecord.name)
    private readonly videoModel: Model<VideoDocument>,
    private readonly s3: S3StorageService,
    private readonly metrics: MetricsService,
    private readonly thumbnails: ThumbnailsService,
    private readonly webhooks: WebhooksService,
    private readonly prefixes: PrefixesService,
  ) {}

  onModuleInit() {
    this.metrics.gauge('videos', 'Videos by status', ['status'], async (g) => {
      const rows = await this.videoModel.aggregate([
        { $group: { _id: '$status', n: { $sum: 1 } } },
      ]);
      g.reset();
      for (const r of rows) g.set({ status: String(r._id) }, r.n);
    });
  }

  toPublic(item: any) {
    return videoToPublic(item);
  }

  /** scope: folder to list, or null for all folders (super admin only). */
  async list(query: VideoListQueryDto = {}, scope: string | null = null) {
    const limit = query.limit || DEFAULT_PAGE_SIZE;
    if (query.status && !LISTABLE_STATUSES.includes(query.status)) {
      throw new BadRequestException(`status must be one of ${LISTABLE_STATUSES.join(', ')}`);
    }
    const jobPrefix = trimSlashes(query.mlJobId || '');
    const base = andFilters(
      scope ? { prefix: scope } : null,
      query.status ? { status: query.status } : { status: { $ne: 'deleting' } },
      jobPrefix ? { mlJobId: new RegExp(`^${escapeRegex(jobPrefix)}(/|$)`) } : null,
      dateFilter(query.from, query.to),
      textFilter(query.q, ['name', 'originalName', 'mlJobId']),
    );
    const [items, total] = await Promise.all([
      this.videoModel
        .find(andFilters(base, cursorFilter(query.cursor)))
        .select('-parts.etag')
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean(),
      this.videoModel.countDocuments(base),
    ]);
    const page = items.slice(0, limit);
    return {
      items: page.map((item) => this.toPublic(item)),
      nextCursor: items.length > limit ? encodeCursor(page[page.length - 1]) : null,
      total,
    };
  }

  async get(id: string, principal: Principal) {
    const doc = await this.findOrThrow(id);
    assertInScope(principal, doc.prefix);
    return this.toPublic(doc.toObject());
  }

  async init(dto: InitVideoDto, uploader: Uploader) {
    const contentType = dto.contentType || 'video/mp4';
    const originalName = dto.originalName || `${dto.name}.mp4`;
    const prefix = await this.uploadPrefix(dto, uploader);
    const job = safeJobPath(dto.mlJobId || 'job');
    const key = `${prefix}/${job}/${randomUUID()}-${safeFileName(originalName)}`;

    this.logger.log(`INIT start key=${key}`);
    const multipart = await this.s3.createMultipart({ key, contentType });
    const now = new Date();
    try {
      const doc = await this.videoModel.create({
        name: dto.name.trim(),
        prefix,
        mlJobId: dto.mlJobId || '',
        originalName,
        s3Key: multipart.key,
        s3Bucket: multipart.bucket,
        contentType,
        size: 0,
        expectedSize: 0,
        status: 'uploading',
        uploadId: multipart.uploadId,
        parts: [],
        source: 'ml-chunked',
        playToken: randomBytes(24).toString('hex'),
        lastActivityAt: now,
        callbackUrl: dto.callbackUrl || undefined,
        webhookStatus: dto.callbackUrl ? 'none' : undefined,
      });
      return this.toPublic(doc.toObject());
    } catch (err) {
      // Do not leave an orphaned multipart upload when the DB write fails.
      await this.s3
        .abortMultipart({ key: multipart.key, uploadId: multipart.uploadId })
        .catch(() => undefined);
      throw err;
    }
  }

  async uploadPart(id: string, partNumber: number, body: Buffer, uploader: Uploader) {
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      throw new BadRequestException('partNumber must be an integer between 1 and 10000');
    }
    if (!body?.length) {
      throw new BadRequestException('Empty part body');
    }
    if (body.length > partSizeBytes() + 1024 * 1024) {
      throw new BadRequestException(
        `Part larger than allowed (${partSizeBytes()} bytes + 1MB slack)`,
      );
    }

    const doc = await this.requireUploading(id);
    this.assertUploaderScope(uploader, doc.prefix);
    const uploaded = await this.s3.uploadPart({
      key: doc.s3Key,
      uploadId: doc.uploadId,
      partNumber,
      body,
    });

    // Atomic replace-or-add of this part number. Safe when parts arrive in parallel,
    // even on different backend replicas (a read-modify-write here would lose parts).
    const newPart = { partNumber, etag: uploaded.etag, size: body.length };
    const updated = await this.videoModel
      .findOneAndUpdate(
        { _id: doc._id, status: 'uploading', uploadId: doc.uploadId },
        [
          {
            $set: {
              parts: {
                $sortArray: {
                  input: {
                    $concatArrays: [
                      {
                        $filter: {
                          input: { $ifNull: ['$parts', []] },
                          cond: { $ne: ['$$this.partNumber', partNumber] },
                        },
                      },
                      [newPart],
                    ],
                  },
                  sortBy: { partNumber: 1 },
                },
              },
              lastActivityAt: '$$NOW',
            },
          },
        ],
        { new: true, projection: { parts: 1 } },
      )
      .lean();
    if (!updated) {
      throw new ConflictException(
        'Upload is no longer in progress (completed, expired or deleted)',
      );
    }
    this.metrics.videoPartBytes.inc(body.length);
    return {
      id: String(doc._id),
      partNumber,
      etag: uploaded.etag,
      receivedBytes: body.length,
      partsReceived: (updated.parts || []).map((p) => p.partNumber),
    };
  }

  /**
   * Finish the upload. Safe to retry:
   *  - already ready  -> returns the video (200)
   *  - completing now -> 409, retry shortly
   *  - SeaweedFS finished but our response was lost -> detected and marked ready
   */
  async complete(id: string, uploader: Uploader) {
    const current = await this.findOrThrow(id);
    this.assertUploaderScope(uploader, current.prefix);
    if (current.status === 'ready') {
      return this.toPublic(current.toObject());
    }
    if (current.status === 'completing') {
      throw new ConflictException('Completion already in progress. Retry in a few seconds.');
    }
    if (current.status !== 'uploading' || !current.uploadId) {
      throw new BadRequestException(`Upload is not in progress (status=${current.status})`);
    }

    const doc = await this.videoModel
      .findOneAndUpdate(
        { _id: current._id, status: 'uploading', uploadId: current.uploadId },
        { $set: { status: 'completing', completingAt: new Date() } },
        { new: true },
      )
      .lean();
    if (!doc) {
      throw new ConflictException('Upload state changed. Retry in a few seconds.');
    }

    const revert = () =>
      this.videoModel.updateOne(
        { _id: doc._id, status: 'completing' },
        { $set: { status: 'uploading' }, $unset: { completingAt: 1 } },
      );

    const parts = (doc.parts || []).slice().sort((a, b) => a.partNumber - b.partNumber);
    const problem = validateParts(parts, maxVideoBytes());
    if (problem) {
      await revert();
      throw new BadRequestException(problem);
    }
    const total = parts.reduce((sum, p) => sum + (p.size || 0), 0);

    let etag = '';
    try {
      const res = await this.s3.completeMultipart({
        key: doc.s3Key,
        uploadId: doc.uploadId,
        parts: parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })),
      });
      etag = res.etag;
    } catch (err: any) {
      if (/NoSuchUpload/i.test(s3Code(err))) {
        // A previous complete may have succeeded with the response lost.
        const stat = await this.s3.statObject(doc.s3Key).catch(() => null);
        if (stat) {
          return this.markReady(doc, stat.contentLength || total, stat.etag || '');
        }
        await this.videoModel.updateOne(
          { _id: doc._id },
          { $set: { status: 'expired', uploadId: '' } },
        );
        this.metrics.videoUploads.inc({ result: 'expired' });
      } else {
        await revert();
        this.metrics.videoUploads.inc({ result: 'failed' });
      }
      throw err;
    }
    return this.markReady(doc, total, etag);
  }

  private async markReady(doc: any, size: number, etag: string) {
    const now = new Date();
    const set: Record<string, any> = {
      status: 'ready',
      size,
      uploadId: '',
      etag,
      readyAt: now,
      thumbStatus: 'pending',
    };
    if (doc.callbackUrl) {
      set.webhookStatus = 'pending';
      set.webhookNextAt = now;
      set.webhookAttempts = 0;
    }
    const updated = await this.videoModel
      .findOneAndUpdate(
        { _id: doc._id, status: { $in: ['completing', 'uploading'] } },
        { $set: set, $unset: { completingAt: 1 } },
        { new: true },
      )
      .lean();
    const finalDoc = updated || (await this.videoModel.findById(doc._id).lean());
    if (!finalDoc) throw new NotFoundException('Video not found');
    if (updated) {
      this.metrics.videoUploads.inc({ result: 'completed' });
      this.thumbnails.enqueue('video', doc._id);
      if (doc.callbackUrl) this.webhooks.trigger(doc._id);
    }
    return this.toPublic(finalDoc);
  }

  /** principal undefined = system (retention job). */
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

  /**
   * Mark as deleting first, then remove storage, then the record.
   * If anything fails midway, the record stays hidden as "deleting" and the cleanup job retries.
   */
  async remove(id: string, principal?: Principal) {
    const doc = await this.findOrThrow(id);
    if (principal) assertInScope(principal, doc.prefix);
    await this.videoModel.updateOne(
      { _id: doc._id },
      { $set: { status: 'deleting', deletingAt: new Date() } },
    );
    await this.purge(doc.toObject());
    return { ok: true };
  }

  private async purge(doc: any) {
    if (doc.uploadId) {
      await this.s3
        .abortMultipart({ key: doc.s3Key, uploadId: doc.uploadId })
        .catch(() => undefined); // SeaweedFS may already have dropped it
    }
    await this.s3.deleteObject(doc.s3Key);
    if (doc.thumbKey) await this.s3.deleteObject(doc.thumbKey);
    await this.videoModel.deleteOne({ _id: doc._id });
  }

  async getReadyFile(id: string) {
    const doc = await this.findOrThrow(id);
    if (doc.status !== 'ready') {
      throw new BadRequestException('Video is not ready yet');
    }
    return doc;
  }

  async getThumb(id: string, principal: Principal) {
    const doc = await this.findOrThrow(id);
    assertInScope(principal, doc.prefix);
    if (doc.thumbStatus !== 'ready' || !doc.thumbKey) {
      throw new NotFoundException('Thumbnail not available');
    }
    return doc;
  }

  async getByPlayToken(playToken: string) {
    if (!/^[a-f0-9]{16,128}$/i.test(playToken)) {
      throw new NotFoundException('Video not found');
    }
    const doc = await this.videoModel.findOne({ playToken });
    if (!doc || doc.status === 'deleting') {
      throw new NotFoundException('Video not found');
    }
    return doc;
  }

  async getByPlayTokenPublic(playToken: string) {
    const doc = await this.getByPlayToken(playToken);
    return this.toPublic(doc.toObject());
  }

  // ---------------------------------------------------------------- maintenance

  /** Abort uploads with no new part for STALE_UPLOAD_HOURS and mark them expired. */
  async expireStaleUploads() {
    const cutoff = new Date(Date.now() - envNum('STALE_UPLOAD_HOURS', 24) * 3600e3);
    const stale = await this.videoModel
      .find({
        status: 'uploading',
        $or: [
          { lastActivityAt: { $lt: cutoff } },
          { lastActivityAt: { $exists: false }, createdAt: { $lt: cutoff } },
        ],
      })
      .limit(500)
      .lean();
    let expired = 0;
    await mapLimit(stale, 5, async (doc) => {
      if (doc.uploadId) {
        await this.s3
          .abortMultipart({ key: doc.s3Key, uploadId: doc.uploadId })
          .catch(() => undefined);
      }
      const res = await this.videoModel.updateOne(
        { _id: doc._id, status: 'uploading' },
        { $set: { status: 'expired', uploadId: '', parts: [] } },
      );
      if (res.modifiedCount) {
        expired += 1;
        this.metrics.videoUploads.inc({ result: 'expired' });
      }
    });
    if (expired) this.logger.log(`Expired ${expired} abandoned upload(s)`);
    return { expired };
  }

  /** Recover records left in "completing" or "deleting" by a crash or restart. */
  async recoverStuck() {
    const completing = await this.videoModel
      .find({
        status: 'completing',
        completingAt: { $lt: new Date(Date.now() - STUCK_COMPLETING_MS) },
      })
      .limit(100)
      .lean();
    let readied = 0;
    let reverted = 0;
    for (const doc of completing) {
      const stat = await this.s3.statObject(doc.s3Key).catch(() => undefined);
      if (stat === undefined) continue; // SeaweedFS unreachable; try next run
      if (stat) {
        const total = (doc.parts || []).reduce((s, p) => s + (p.size || 0), 0);
        await this.markReady(doc, stat.contentLength || total, stat.etag || '');
        readied += 1;
      } else {
        await this.videoModel.updateOne(
          { _id: doc._id, status: 'completing' },
          { $set: { status: doc.uploadId ? 'uploading' : 'expired' } },
        );
        reverted += 1;
      }
    }

    const deleting = await this.videoModel
      .find({
        status: 'deleting',
        deletingAt: { $lt: new Date(Date.now() - STUCK_DELETING_MS) },
      })
      .limit(200)
      .lean();
    let purged = 0;
    await mapLimit(deleting, 5, async (doc) => {
      try {
        await this.purge(doc);
        purged += 1;
      } catch (err: any) {
        this.logger.warn(`retry delete ${doc._id} failed: ${err?.message || err}`);
      }
    });
    return { readied, reverted, purged };
  }

  /** Delete videos older than `days` days. */
  async applyRetention(days: number) {
    if (!days || days <= 0) return { deleted: 0 };
    const cutoff = new Date(Date.now() - days * 86400e3);
    let deleted = 0;
    for (let round = 0; round < 50; round += 1) {
      const batch = await this.videoModel
        .find({ createdAt: { $lt: cutoff }, status: { $ne: 'deleting' } })
        .select('_id')
        .limit(200)
        .lean();
      if (!batch.length) break;
      const res = await this.removeMany(batch.map((d) => String(d._id)));
      deleted += res.deleted.length;
      if (res.failed.length === batch.length) break; // SeaweedFS failing; stop for now
    }
    if (deleted) {
      this.metrics.retentionDeleted.inc({ kind: 'video' }, deleted);
      this.logger.log(`Retention removed ${deleted} video(s) older than ${days} days`);
    }
    return { deleted };
  }

  // ---------------------------------------------------------------- helpers

  /** ML token: its folder. Admin: own folder. Super admin: dto.prefix (required). */
  private async uploadPrefix(dto: InitVideoDto, uploader: Uploader) {
    if (uploader.kind === 'ml') return uploader.prefix;
    const p = uploader.principal;
    if (isSuper(p)) return this.prefixes.requireExisting(dto.prefix);
    if (dto.prefix && dto.prefix !== p.prefix) {
      throw new NotFoundException('Folder not found');
    }
    return this.prefixes.requireExisting(p.prefix);
  }

  /** An upload session can only be continued by someone allowed in its folder. */
  private assertUploaderScope(uploader: Uploader, prefix: string | undefined) {
    if (uploader.kind === 'ml') {
      if ((prefix || '') !== uploader.prefix) throw new NotFoundException('Video not found');
      return;
    }
    assertInScope(uploader.principal, prefix);
  }

  private async findOrThrow(id: string) {
    if (!isValidObjectId(id)) {
      throw new NotFoundException('Video not found');
    }
    const doc = await this.videoModel.findById(id);
    if (!doc || doc.status === 'deleting') {
      throw new NotFoundException('Video not found');
    }
    return doc;
  }

  private async requireUploading(id: string) {
    const doc = await this.findOrThrow(id);
    if (doc.status !== 'uploading' || !doc.uploadId) {
      throw new BadRequestException(`Upload is not in progress (status=${doc.status})`);
    }
    return doc;
  }
}

function validateParts(parts: { partNumber: number; size?: number }[], max: number) {
  if (!parts.length) return 'No parts uploaded';
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i].partNumber !== i + 1) {
      return `Missing part ${i + 1}. Received: ${parts.map((p) => p.partNumber).join(',')}`;
    }
  }
  const total = parts.reduce((sum, p) => sum + (p.size || 0), 0);
  if (total > max) return `Video too large. Max ${max} bytes`;
  return '';
}
