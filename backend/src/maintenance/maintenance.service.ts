import {
  BadRequestException,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import { JobLockService } from '../jobs/job-lock.service';
import { VideosService } from '../videos/videos.service';
import { ImagesService } from '../images/images.service';
import { ThumbnailsService } from '../thumbnails/thumbnails.service';
import { WebhooksService } from '../webhooks/webhooks.service';
import { BackupService } from '../backup/backup.service';
import { OrphansService } from './orphans.service';
import { TenancyBootstrapService } from '../tenancy/tenancy-bootstrap.service';
import { envBool, envNum } from '../config/env.validation';

interface JobDef {
  name: string;
  description: string;
  cron: string;
  enabled: boolean;
  /** Max expected runtime; the lock expires after this if a replica dies mid-run. */
  ttlMs: number;
  /** Minimum gap between runs across all replicas. */
  holdMs: number;
  run: () => Promise<unknown>;
}

const MIN = 60e3;

/**
 * Background jobs. Every replica schedules them; a MongoDB lock makes sure each run
 * happens on only one replica. Set JOBS_ENABLED=false to turn all of them off.
 */
@Injectable()
export class MaintenanceService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(MaintenanceService.name);
  private readonly jobs: JobDef[];

  constructor(
    private readonly registry: SchedulerRegistry,
    private readonly locks: JobLockService,
    private readonly videos: VideosService,
    private readonly images: ImagesService,
    private readonly thumbnails: ThumbnailsService,
    private readonly webhooks: WebhooksService,
    private readonly backup: BackupService,
    private readonly orphans: OrphansService,
    private readonly tenancy: TenancyBootstrapService,
  ) {
    const env = (name: string, fallback: string) => (process.env[name] || '').trim() || fallback;
    this.jobs = [
      {
        name: 'stale-uploads',
        description: `Abort uploads idle for STALE_UPLOAD_HOURS (${envNum('STALE_UPLOAD_HOURS', 24)}h) and mark them expired`,
        cron: '*/15 * * * *',
        enabled: true,
        ttlMs: 10 * MIN,
        holdMs: 5 * MIN,
        run: () => this.videos.expireStaleUploads(),
      },
      {
        name: 'recover-stuck',
        description: 'Finish or roll back records stuck in completing/deleting after a crash',
        cron: '*/5 * * * *',
        enabled: true,
        ttlMs: 10 * MIN,
        holdMs: 2 * MIN,
        run: async () => ({
          videos: await this.videos.recoverStuck(),
          images: await this.images.recoverStuck(),
        }),
      },
      {
        name: 'thumbnails',
        description: 'Queue thumbnails for items that do not have one yet',
        cron: '*/2 * * * *',
        enabled: this.thumbnails.enabled,
        ttlMs: 5 * MIN,
        holdMs: MIN,
        run: () => this.thumbnails.backfill(),
      },
      {
        name: 'webhooks',
        description: 'Deliver due "video.ready" webhooks (with retry/backoff)',
        cron: '* * * * *',
        enabled: true,
        ttlMs: 5 * MIN,
        holdMs: 30e3,
        run: () => this.webhooks.processDue(),
      },
      {
        name: 'retention',
        description: `Delete videos older than RETENTION_DAYS_VIDEOS (${envNum('RETENTION_DAYS_VIDEOS', 0) || 'off'}) and images older than RETENTION_DAYS_IMAGES (${envNum('RETENTION_DAYS_IMAGES', 0) || 'off'})`,
        cron: env('RETENTION_CRON', '0 3 * * *'),
        enabled:
          envNum('RETENTION_DAYS_VIDEOS', 0) > 0 || envNum('RETENTION_DAYS_IMAGES', 0) > 0,
        ttlMs: 2 * 60 * MIN,
        holdMs: 60 * MIN,
        run: async () => ({
          videos: await this.videos.applyRetention(envNum('RETENTION_DAYS_VIDEOS', 0)),
          images: await this.images.applyRetention(envNum('RETENTION_DAYS_IMAGES', 0)),
        }),
      },
      {
        name: 'orphans',
        description: 'Find SeaweedFS objects without a MongoDB record (delete if ORPHAN_CLEANUP=true)',
        cron: env('ORPHAN_CRON', '0 4 * * 0'),
        enabled: true,
        ttlMs: 2 * 60 * MIN,
        holdMs: 60 * MIN,
        run: () => this.orphans.scan(),
      },
      {
        name: 'migrate-prefixes',
        description: 'Assign a folder to records that have none (also runs at every startup)',
        cron: '30 * * * *',
        enabled: true,
        ttlMs: 10 * MIN,
        holdMs: 30 * MIN,
        run: () => this.tenancy.migrateRecords(),
      },
      {
        name: 'backup',
        description: 'mongodump into SeaweedFS, keep the newest BACKUP_KEEP archives',
        cron: env('BACKUP_CRON', '0 2 * * *'),
        enabled: envBool('BACKUP_ENABLED', true),
        ttlMs: 60 * MIN,
        holdMs: 60 * MIN,
        run: () => this.backup.run(),
      },
    ];
  }

  onModuleInit() {
    if (!envBool('JOBS_ENABLED', true)) {
      this.logger.log('Scheduled jobs disabled (JOBS_ENABLED=false)');
      return;
    }
    const tz = (process.env.TZ || '').trim() || undefined;
    for (const job of this.jobs.filter((j) => j.enabled)) {
      const cron = CronJob.from({
        cronTime: job.cron,
        timeZone: tz,
        onTick: () => {
          void this.execute(job).catch(() => undefined);
        },
      });
      this.registry.addCronJob(job.name, cron as any);
      cron.start();
    }
  }

  onApplicationShutdown() {
    for (const name of this.registry.getCronJobs().keys()) {
      this.registry.getCronJob(name).stop();
    }
  }

  list() {
    const scheduled = this.registry.getCronJobs();
    return this.jobs.map((j) => {
      const cron: any = scheduled.get(j.name);
      let nextRun: string | null = null;
      try {
        nextRun = cron ? cron.nextDate().toISO() : null;
      } catch {
        nextRun = null;
      }
      return {
        name: j.name,
        description: j.description,
        cron: j.cron,
        enabled: j.enabled && envBool('JOBS_ENABLED', true),
        nextRun,
      };
    });
  }

  /** Run a job now (from the admin API). Still respects the cluster lock. */
  async runNow(name: string) {
    const job = this.jobs.find((j) => j.name === name);
    if (!job) {
      throw new BadRequestException(
        `Unknown job "${name}". Jobs: ${this.jobs.map((j) => j.name).join(', ')}`,
      );
    }
    const { ran, result } = await this.locks.runExclusive(
      job.name,
      { ttlMs: job.ttlMs, holdMs: 0, force: true },
      job.run,
    );
    return ran
      ? { job: name, ran: true, result }
      : { job: name, ran: false, message: 'Already running on this or another replica' };
  }

  private async execute(job: JobDef) {
    const { ran, result } = await this.locks.runExclusive(
      job.name,
      { ttlMs: job.ttlMs, holdMs: job.holdMs },
      job.run,
    );
    if (ran && job.holdMs >= 60 * MIN) {
      this.logger.log(`Job ${job.name} done: ${JSON.stringify(result)}`);
    }
  }
}
