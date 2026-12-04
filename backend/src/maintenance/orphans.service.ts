import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { S3StorageService } from '../s3/s3.service';
import { MetricsService } from '../metrics/metrics.service';
import { envBool } from '../config/env.validation';
import { trimSlashes } from '../common/paths';
import { ImageRecord, ImageDocument } from '../images/schemas/image.schema';
import { VideoRecord, VideoDocument } from '../videos/schemas/video.schema';
import { PrefixesService } from '../tenancy/prefixes.service';

const MIN_AGE_MS = 24 * 3600e3; // ignore very new objects (uploads in flight)

/**
 * Finds objects in SeaweedFS that have no MongoDB record (left by crashes or manual edits).
 * Reports by default; deletes only when ORPHAN_CLEANUP=true.
 */
@Injectable()
export class OrphansService {
  private readonly logger = new Logger(OrphansService.name);

  constructor(
    @InjectModel(ImageRecord.name) private readonly imageModel: Model<ImageDocument>,
    @InjectModel(VideoRecord.name) private readonly videoModel: Model<VideoDocument>,
    private readonly s3: S3StorageService,
    private readonly metrics: MetricsService,
    private readonly prefixesService: PrefixesService,
  ) {}

  async scan() {
    const cleanup = envBool('ORPHAN_CLEANUP', false);
    const backupPrefix = trimSlashes(process.env.BACKUP_PREFIX || 'backups/mongo');
    // Every client folder (each is a top-level folder in the bucket).
    const prefixes = [...(await this.prefixesService.allNames())].filter(Boolean);
    const cutoff = Date.now() - MIN_AGE_MS;

    let scanned = 0;
    const orphans: string[] = [];
    for (const prefix of prefixes) {
      for await (const page of this.s3.listObjects(`${prefix}/`)) {
        scanned += page.length;
        const candidates = page.filter(
          (o) => o.lastModified.getTime() < cutoff && !o.key.startsWith(`${backupPrefix}/`),
        );
        if (!candidates.length) continue;
        const keys = candidates.map((o) => o.key);
        const known = new Set<string>();
        for (const model of [this.imageModel, this.videoModel] as Model<any>[]) {
          const rows = await model
            .find({ $or: [{ s3Key: { $in: keys } }, { thumbKey: { $in: keys } }] })
            .select('s3Key thumbKey')
            .lean();
          for (const r of rows as any[]) {
            known.add(r.s3Key);
            if (r.thumbKey) known.add(r.thumbKey);
          }
        }
        orphans.push(...keys.filter((k) => !known.has(k)));
      }
    }

    let deleted = 0;
    if (cleanup && orphans.length) {
      const failed = await this.s3.deleteObjects(orphans);
      deleted = orphans.length - failed.length;
    }
    this.metrics.orphanObjects.set(cleanup ? orphans.length - deleted : orphans.length);
    if (orphans.length) {
      this.logger.warn(
        `Orphan scan: ${orphans.length} object(s) without a record` +
          (cleanup ? `, deleted ${deleted}` : ' (set ORPHAN_CLEANUP=true to delete)') +
          `. Sample: ${orphans.slice(0, 10).join(', ')}`,
      );
    }
    return { scanned, orphans: orphans.length, deleted, sample: orphans.slice(0, 20) };
  }
}
