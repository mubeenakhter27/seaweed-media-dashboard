import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { spawn } from 'child_process';
import { S3StorageService } from '../s3/s3.service';
import { MetricsService } from '../metrics/metrics.service';
import { TaskQueue } from '../common/concurrency';
import { envBool, envNum } from '../config/env.validation';
import { ImageRecord, ImageDocument } from '../images/schemas/image.schema';
import { VideoRecord, VideoDocument } from '../videos/schemas/video.schema';

export type ThumbKind = 'image' | 'video';

const MAX_ATTEMPTS = 3;
const CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
const THUMB_SIZE = 320;

class PermanentThumbError extends Error {}

/**
 * Generates small previews so the dashboard grid does not download full images or videos.
 * Images: sharp -> 320px WebP. Videos: ffmpeg grabs one frame -> 320px JPEG.
 * Work is claimed atomically in MongoDB, so several backend replicas never do the same item twice.
 */
@Injectable()
export class ThumbnailsService {
  private readonly logger = new Logger(ThumbnailsService.name);
  private readonly queue = new TaskQueue(envNum('THUMBNAIL_CONCURRENCY', 2));
  readonly enabled = envBool('THUMBNAILS_ENABLED', true);

  constructor(
    @InjectModel(ImageRecord.name) private readonly imageModel: Model<ImageDocument>,
    @InjectModel(VideoRecord.name) private readonly videoModel: Model<VideoDocument>,
    private readonly s3: S3StorageService,
    private readonly metrics: MetricsService,
  ) {}

  /** Fire-and-forget: generate a thumbnail soon, without blocking the caller. */
  enqueue(kind: ThumbKind, id: string | Types.ObjectId) {
    if (!this.enabled) return;
    void this.queue
      .run(() => this.process(kind, String(id)))
      .catch((err) => this.logger.warn(`thumbnail ${kind} ${id}: ${err?.message || err}`));
  }

  /** Find items still missing a thumbnail and queue them. Returns how many were queued. */
  async backfill(limit = envNum('THUMBNAIL_BACKFILL_BATCH', 50)) {
    if (!this.enabled) return { images: 0, videos: 0 };
    // Items stuck in "processing" after their last allowed attempt are given up on.
    const stale = new Date(Date.now() - CLAIM_TIMEOUT_MS);
    const giveUp = {
      thumbStatus: 'processing',
      thumbClaimedAt: { $lt: stale },
      thumbAttempts: { $gte: MAX_ATTEMPTS },
    };
    await this.imageModel.updateMany(giveUp, { $set: { thumbStatus: 'failed' } });
    await this.videoModel.updateMany(giveUp, { $set: { thumbStatus: 'failed' } });

    const images = await this.imageModel
      .find(this.claimable('image'))
      .select('_id')
      .limit(limit)
      .lean();
    const videos = await this.videoModel
      .find(this.claimable('video'))
      .select('_id')
      .limit(limit)
      .lean();
    images.forEach((d) => this.enqueue('image', d._id));
    videos.forEach((d) => this.enqueue('video', d._id));
    return { images: images.length, videos: videos.length };
  }

  private claimable(kind: ThumbKind) {
    const stale = new Date(Date.now() - CLAIM_TIMEOUT_MS);
    return {
      ...(kind === 'video'
        ? { status: 'ready' }
        : { status: { $ne: 'deleting' } }),
      thumbAttempts: { $not: { $gte: MAX_ATTEMPTS } },
      $or: [
        { thumbStatus: { $exists: false } },
        { thumbStatus: null },
        { thumbStatus: 'pending' },
        { thumbStatus: 'processing', thumbClaimedAt: { $lt: stale } },
      ],
    };
  }

  private model(kind: ThumbKind): Model<any> {
    return kind === 'image' ? this.imageModel : this.videoModel;
  }

  async process(kind: ThumbKind, id: string) {
    if (!Types.ObjectId.isValid(id)) return;
    const model = this.model(kind);
    const doc: any = await model
      .findOneAndUpdate(
        { _id: id, ...this.claimable(kind) },
        {
          $set: { thumbStatus: 'processing', thumbClaimedAt: new Date() },
          $inc: { thumbAttempts: 1 },
        },
        { new: true },
      )
      .lean();
    if (!doc) return; // already done or claimed elsewhere

    try {
      const thumb =
        kind === 'image' ? await this.imageThumb(doc) : await this.videoThumb(doc);
      const thumbKey = `${doc.s3Key}.thumb.${thumb.ext}`;
      await this.s3.putObject({
        key: thumbKey,
        body: thumb.buffer,
        contentType: thumb.contentType,
        cacheControl: 'private, max-age=31536000, immutable',
      });
      const updated = await model.updateOne(
        { _id: doc._id, thumbStatus: 'processing' },
        { $set: { thumbStatus: 'ready', thumbKey } },
      );
      if (updated.matchedCount === 0) {
        // Record was deleted while we worked; do not leave the thumbnail behind.
        await this.s3.deleteObject(thumbKey).catch(() => undefined);
      }
      this.metrics.thumbnails.inc({ kind, result: 'ok' });
    } catch (err: any) {
      const permanent = err instanceof PermanentThumbError;
      const final = permanent || (doc.thumbAttempts || 0) >= MAX_ATTEMPTS;
      await model.updateOne(
        { _id: doc._id, thumbStatus: 'processing' },
        { $set: { thumbStatus: permanent ? 'skipped' : final ? 'failed' : 'pending' } },
      );
      this.metrics.thumbnails.inc({ kind, result: permanent ? 'skipped' : 'error' });
      if (!permanent) {
        this.logger.warn(`thumbnail ${kind} ${id} attempt ${doc.thumbAttempts}: ${err?.message || err}`);
      }
    }
  }

  private async imageThumb(doc: any) {
    if (!String(doc.contentType || '').startsWith('image/')) {
      throw new PermanentThumbError('not an image');
    }
    const input = await this.s3.getObjectBuffer(doc.s3Key);
    const sharp = (await import('sharp')).default;
    try {
      const buffer = await sharp(input, { animated: false, limitInputPixels: 100_000_000 })
        .rotate()
        .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 70 })
        .toBuffer();
      return { buffer, ext: 'webp', contentType: 'image/webp' };
    } catch (err: any) {
      throw new PermanentThumbError(`unsupported image: ${err?.message || err}`);
    }
  }

  private async videoThumb(doc: any) {
    const url = await this.s3.presignGet(doc.s3Key, 600);
    let buffer = await this.ffmpegFrame(url, '1');
    if (!buffer.length) buffer = await this.ffmpegFrame(url, '0');
    if (!buffer.length) throw new PermanentThumbError('no video frame');
    return { buffer, ext: 'jpg', contentType: 'image/jpeg' };
  }

  private ffmpegFrame(url: string, seek: string) {
    return new Promise<Buffer>((resolve, reject) => {
      const child = spawn(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel', 'error',
          '-ss', seek,
          '-i', url,
          '-frames:v', '1',
          '-vf', `scale=${THUMB_SIZE}:-2`,
          '-c:v', 'mjpeg',
          '-q:v', '5',
          '-f', 'image2',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      const out: Buffer[] = [];
      let err = '';
      const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
      child.stdout.on('data', (c) => out.push(c));
      child.stderr.on('data', (c) => {
        if (err.length < 4000) err += c.toString();
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        const buffer = Buffer.concat(out);
        if (code === 0) return resolve(buffer);
        if (/404 Not Found/i.test(err)) {
          return reject(new PermanentThumbError('video object not found (deleted?)'));
        }
        if (/Invalid data found|could not find codec|does not contain any stream/i.test(err)) {
          return reject(new PermanentThumbError(`not a playable video: ${err.trim().slice(0, 200)}`));
        }
        reject(new Error(`ffmpeg exited ${code}: ${err.trim().slice(0, 300)}`));
      });
    });
  }
}
