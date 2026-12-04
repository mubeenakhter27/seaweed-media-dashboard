import { Injectable } from '@nestjs/common';
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from 'prom-client';

@Injectable()
export class MetricsService {
  readonly registry = new Registry();

  readonly httpDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration by route and status',
    labelNames: ['method', 'route', 'status'] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
    registers: [this.registry],
  });

  readonly s3Duration = new Histogram({
    name: 's3_request_duration_seconds',
    help: 'SeaweedFS S3 call duration by command and outcome',
    labelNames: ['command', 'outcome'] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
    registers: [this.registry],
  });

  readonly videoUploads = new Counter({
    name: 'video_uploads_total',
    help: 'Video upload outcomes (completed, expired, failed)',
    labelNames: ['result'] as const,
    registers: [this.registry],
  });

  readonly videoPartBytes = new Counter({
    name: 'video_part_bytes_total',
    help: 'Bytes received through chunked video part uploads',
    registers: [this.registry],
  });

  readonly thumbnails = new Counter({
    name: 'thumbnails_total',
    help: 'Thumbnail generation outcomes',
    labelNames: ['kind', 'result'] as const,
    registers: [this.registry],
  });

  readonly webhooks = new Counter({
    name: 'webhook_deliveries_total',
    help: 'Webhook delivery attempts by result',
    labelNames: ['result'] as const,
    registers: [this.registry],
  });

  readonly retentionDeleted = new Counter({
    name: 'retention_deleted_total',
    help: 'Items removed by the retention policy',
    labelNames: ['kind'] as const,
    registers: [this.registry],
  });

  readonly backups = new Counter({
    name: 'mongo_backups_total',
    help: 'MongoDB backup runs by result',
    labelNames: ['result'] as const,
    registers: [this.registry],
  });

  readonly lastBackupSuccess = new Gauge({
    name: 'mongo_backup_last_success_timestamp_seconds',
    help: 'Unix time of the last successful MongoDB backup (from this replica)',
    registers: [this.registry],
  });

  readonly orphanObjects = new Gauge({
    name: 's3_orphan_objects',
    help: 'Objects found in SeaweedFS without a MongoDB record at the last scan',
    registers: [this.registry],
  });

  readonly jobRuns = new Counter({
    name: 'scheduled_job_runs_total',
    help: 'Scheduled job runs by job and result',
    labelNames: ['job', 'result'] as const,
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry });
  }

  /** Register a gauge whose value is computed on each scrape. */
  gauge(
    name: string,
    help: string,
    labelNames: string[],
    collect: (g: Gauge<string>) => Promise<void>,
  ) {
    return new Gauge({
      name,
      help,
      labelNames,
      registers: [this.registry],
      async collect() {
        await collect(this);
      },
    });
  }

  async time<T>(
    histogram: Histogram<string>,
    labels: Record<string, string>,
    fn: () => Promise<T>,
  ): Promise<T> {
    const end = histogram.startTimer(labels);
    try {
      const result = await fn();
      end({ outcome: 'ok' });
      return result;
    } catch (err) {
      end({ outcome: 'error' });
      throw err;
    }
  }
}
