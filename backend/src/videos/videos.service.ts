import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { randomBytes, randomUUID } from 'crypto';
import { S3StorageService } from '../s3/s3.service';
import { VideoRecord, VideoDocument } from './schemas/video.schema';
import { InitVideoDto } from './dto/init-video.dto';

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectModel(VideoRecord.name)
    private readonly videoModel: Model<VideoDocument>,
    private readonly s3: S3StorageService,
  ) {}

  partSizeBytes() {
    return Number(process.env.VIDEO_PART_SIZE_MB || 10) * 1024 * 1024;
  }

  maxSizeBytes() {
    return Number(process.env.VIDEO_MAX_SIZE_MB || 500) * 1024 * 1024;
  }

  async list() {
    const items = await this.videoModel.find().sort({ createdAt: -1 }).lean();
    return items.map((item) => this.toPublic(item));
  }

  async get(id: string) {
    if (!isValidObjectId(id)) {
      throw new NotFoundException('Video not found');
    }
    const doc = await this.videoModel.findById(id).lean();
    if (!doc) {
      throw new NotFoundException('Video not found');
    }
    return this.toPublic(doc);
  }

  async init(dto: InitVideoDto) {
    const contentType = dto.contentType || 'video/mp4';
    const originalName = dto.originalName || `${dto.name}.mp4`;
    const prefix = (process.env.VIDEO_PREFIX || 'ml-videos').replace(
      /^\/+|\/+$/g,
      '',
    );
    const safeName = originalName.replace(/[^\w.\-]+/g, '_');
    const job = safeJobPath(dto.mlJobId || 'job');
    const key = `${prefix}/${job}/${randomUUID()}-${safeName}`;

    this.logger.log(`INIT start key=${key}`);
    const multipart = await this.s3.createMultipart({ key, contentType });
    this.logger.log(`INIT multipart ok key=${key}`);
    const doc = await this.videoModel.create({
      name: dto.name.trim(),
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
    });
    return this.toPublic(doc.toObject());
  }

  async uploadPart(id: string, partNumber: number, body: Buffer) {
    if (!Number.isInteger(partNumber) || partNumber < 1) {
      throw new BadRequestException('partNumber must be an integer >= 1');
    }
    if (!body?.length) {
      throw new BadRequestException('Empty part body');
    }
    if (body.length > this.partSizeBytes() + 1024 * 1024) {
      throw new BadRequestException(
        `Part larger than allowed (${this.partSizeBytes()} bytes + 1MB slack)`,
      );
    }

    const doc = await this.requireUploading(id);
    const uploaded = await this.s3.uploadPart({
      key: doc.s3Key,
      uploadId: doc.uploadId,
      partNumber,
      body,
    });

    const parts = (doc.parts || []).filter((p) => p.partNumber !== partNumber);
    parts.push({ partNumber, etag: uploaded.etag, size: body.length });
    parts.sort((a, b) => a.partNumber - b.partNumber);
    doc.parts = parts;
    await doc.save();
    return {
      id: String(doc._id),
      partNumber,
      etag: uploaded.etag,
      receivedBytes: body.length,
      partsReceived: parts.map((p) => p.partNumber),
    };
  }

  async complete(id: string) {
    const doc = await this.requireUploading(id);
    if (!doc.parts?.length) {
      throw new BadRequestException('No parts uploaded');
    }
    const numbers = doc.parts.map((p) => p.partNumber).sort((a, b) => a - b);
    for (let i = 0; i < numbers.length; i += 1) {
      if (numbers[i] !== i + 1) {
        throw new BadRequestException(
          `Missing part ${i + 1}. Received: ${numbers.join(',')}`,
        );
      }
    }
    const total = doc.parts.reduce((sum, p) => sum + (p.size || 0), 0);
    if (total > this.maxSizeBytes()) {
      throw new BadRequestException(
        `Video too large. Max ${this.maxSizeBytes()} bytes`,
      );
    }

    await this.s3.completeMultipart({
      key: doc.s3Key,
      uploadId: doc.uploadId,
      parts: doc.parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })),
    });

    doc.status = 'ready';
    doc.size = total;
    doc.uploadId = '';
    await doc.save();
    return this.toPublic(doc.toObject());
  }

  async abortMany(ids: string[]) {
    const unique = [...new Set(ids.filter(Boolean))];
    const deleted: string[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const id of unique) {
      try {
        await this.abort(id);
        deleted.push(id);
      } catch (err: any) {
        failed.push({
          id,
          error: err?.message || 'Delete failed',
        });
      }
    }
    return { ok: failed.length === 0, deleted, failed };
  }

  async abort(id: string) {
    if (!isValidObjectId(id)) {
      throw new NotFoundException('Video not found');
    }
    const doc = await this.videoModel.findById(id);
    if (!doc) {
      throw new NotFoundException('Video not found');
    }
    if (doc.status === 'uploading' && doc.uploadId) {
      try {
        await this.s3.abortMultipart({ key: doc.s3Key, uploadId: doc.uploadId });
      } catch {
        // Seaweed may already have dropped the upload
      }
    } else if (doc.status === 'ready') {
      await this.s3.deleteObject(doc.s3Key);
    }
    await doc.deleteOne();
    return { ok: true };
  }

  async getReadyFile(id: string) {
    const doc = await this.videoModel.findById(id);
    if (!doc) {
      throw new NotFoundException('Video not found');
    }
    if (doc.status !== 'ready') {
      throw new BadRequestException('Video is not ready yet');
    }
    return doc;
  }

  async getByPlayToken(playToken: string) {
    const doc = await this.videoModel.findOne({ playToken });
    if (!doc) {
      throw new NotFoundException('Video not found');
    }
    return doc;
  }

  async getByPlayTokenPublic(playToken: string) {
    const doc = await this.getByPlayToken(playToken);
    return this.toPublic(doc.toObject());
  }

  private async requireUploading(id: string) {
    if (!isValidObjectId(id)) {
      throw new NotFoundException('Video not found');
    }
    const doc = await this.videoModel.findById(id);
    if (!doc) {
      throw new NotFoundException('Video not found');
    }
    if (doc.status !== 'uploading' || !doc.uploadId) {
      throw new BadRequestException('Upload is not in progress');
    }
    return doc;
  }

  private toPublic(item: any) {
    const id = String(item._id);
    const uploaded = (item.parts || []).reduce(
      (sum: number, p: any) => sum + (p.size || 0),
      0,
    );
    const ready = item.status === 'ready';
    return {
      id,
      name: item.name,
      mlJobId: item.mlJobId,
      originalName: item.originalName,
      contentType: item.contentType,
      size: ready ? item.size : 0,
      bytesReceived: ready ? item.size : uploaded,
      expectedSize: item.expectedSize,
      status: item.status,
      s3Key: item.s3Key,
      source: item.source,
      partSize: this.partSizeBytes(),
      partsReceived: (item.parts || []).map((p: any) => p.partNumber),
      createdAt: item.createdAt,
      playUrl: this.buildPlayUrl(item.playToken, id),
    };
  }

  private buildPlayUrl(playToken: string | undefined, id: string) {
    const path = playToken
      ? `/api/videos/play/${playToken}`
      : `/api/videos/${id}/file`;
    const base = this.publicBase();
    return base ? `${base}${path}` : path;
  }

  private publicBase() {
    const explicit = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
    if (explicit) {
      return explicit;
    }
    const domain = (process.env.DOMAIN || '').trim();
    if (domain) {
      return `https://${domain.replace(/^https?:\/\//, '')}`;
    }
    return '';
  }
}

/** Keep store/camera folders. Strip "..", empty, and unsafe characters per segment. */
function safeJobPath(mlJobId: string) {
  const parts = mlJobId
    .split('/')
    .map((seg) => seg.replace(/[^\w.\-]+/g, '_').replace(/^\.+/, ''))
    .filter((seg) => seg && seg !== '.' && seg !== '..');
  return parts.join('/') || 'job';
}
