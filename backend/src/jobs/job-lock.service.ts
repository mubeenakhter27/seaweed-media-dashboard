import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import { hostname } from 'os';
import { randomUUID } from 'crypto';
import { MetricsService } from '../metrics/metrics.service';

interface LockDoc {
  _id: string;
  lockedUntil: Date;
  owner: string;
  /** True only while the job body executes; false during the post-run hold window. */
  running?: boolean;
}

/**
 * Cluster-wide lock in MongoDB so a scheduled job runs on one backend replica at a time.
 * The lock is held for at least `holdMs` after the job starts, so replicas whose cron
 * fires a moment later skip the same run instead of repeating it.
 * A manual run (`force`) ignores that hold window and is refused only while the job
 * is actually executing somewhere.
 */
@Injectable()
export class JobLockService {
  private readonly logger = new Logger(JobLockService.name);
  private readonly owner = `${hostname()}-${randomUUID().slice(0, 8)}`;
  private readonly running = new Set<string>();

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly metrics: MetricsService,
  ) {}

  private get collection() {
    return this.connection.collection<LockDoc>('job_locks');
  }

  async acquire(name: string, ttlMs: number, force = false) {
    const now = new Date();
    const free = force
      ? { $or: [{ lockedUntil: { $lt: now } }, { running: { $ne: true } }] }
      : { lockedUntil: { $lt: now } };
    try {
      await this.collection.updateOne(
        { _id: name, ...free },
        {
          $set: {
            lockedUntil: new Date(now.getTime() + ttlMs),
            owner: this.owner,
            running: true,
          },
        },
        { upsert: true },
      );
      return true;
    } catch (err: any) {
      if (err?.code === 11000) return false; // held by someone else
      throw err;
    }
  }

  async release(name: string, holdUntil: Date) {
    await this.collection.updateOne(
      { _id: name, owner: this.owner },
      { $set: { lockedUntil: holdUntil, running: false } },
    );
  }

  /**
   * Run fn if no other replica (or overlapping run here) holds the lock.
   * Returns { ran: false } when skipped.
   */
  async runExclusive<T>(
    name: string,
    opts: { ttlMs: number; holdMs: number; force?: boolean },
    fn: () => Promise<T>,
  ): Promise<{ ran: boolean; result?: T }> {
    if (this.running.has(name)) return { ran: false };
    this.running.add(name);
    const started = Date.now();
    try {
      if (!(await this.acquire(name, opts.ttlMs, opts.force))) {
        return { ran: false };
      }
      try {
        const result = await fn();
        this.metrics.jobRuns.inc({ job: name, result: 'ok' });
        return { ran: true, result };
      } catch (err: any) {
        this.metrics.jobRuns.inc({ job: name, result: 'error' });
        this.logger.error(`Job ${name} failed: ${err?.message || err}`, err?.stack);
        throw err;
      } finally {
        await this.release(
          name,
          new Date(Math.max(Date.now(), started + opts.holdMs)),
        ).catch(() => undefined);
      }
    } finally {
      this.running.delete(name);
    }
  }
}
