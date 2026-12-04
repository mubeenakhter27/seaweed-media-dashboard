import { Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { S3StorageService } from '../s3/s3.service';
import { MetricsService } from '../metrics/metrics.service';
import { envNum } from '../config/env.validation';
import { trimSlashes } from '../common/paths';

/**
 * Nightly MongoDB backup: `mongodump --archive --gzip` streamed straight into SeaweedFS
 * (no temp file), then old archives beyond BACKUP_KEEP are pruned.
 * Restore with scripts/restore-mongo.sh.
 */
@Injectable()
export class BackupService {
  private readonly logger = new Logger(BackupService.name);

  constructor(
    private readonly s3: S3StorageService,
    private readonly metrics: MetricsService,
  ) {}

  bucket() {
    return (process.env.BACKUP_BUCKET || '').trim() || this.s3.bucket;
  }

  prefix() {
    return trimSlashes(process.env.BACKUP_PREFIX || 'backups/mongo');
  }

  async run() {
    const uri = process.env.MONGODB_URI || 'mongodb://mongo:27017/seaweed';
    const bucket = this.bucket();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const key = `${this.prefix()}/mongo-${stamp}.archive.gz`;

    const child = spawn('mongodump', ['--uri', uri, '--archive', '--gzip', '--quiet'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (c) => {
      if (stderr.length < 4000) stderr += c.toString();
    });
    const exited = new Promise<number>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolve(code ?? 1));
    });

    try {
      const [code] = await Promise.all([
        exited,
        this.s3.putObjectStream({
          key,
          body: child.stdout,
          contentType: 'application/gzip',
          bucket,
        }),
      ]);
      if (code !== 0) {
        throw new Error(`mongodump exited ${code}: ${stderr.trim().slice(0, 500)}`);
      }
    } catch (err) {
      child.kill('SIGKILL');
      await this.s3.deleteObject(key, bucket).catch(() => undefined);
      this.metrics.backups.inc({ result: 'error' });
      throw err;
    }

    const pruned = await this.prune(bucket);
    this.metrics.backups.inc({ result: 'ok' });
    this.metrics.lastBackupSuccess.set(Date.now() / 1000);
    this.logger.log(`Backup stored at s3://${bucket}/${key} (pruned ${pruned} old)`);
    return { bucket, key, pruned };
  }

  async list() {
    const all: { key: string; size: number; lastModified: Date }[] = [];
    for await (const page of this.s3.listObjects(`${this.prefix()}/`, this.bucket())) {
      all.push(...page.filter((o) => o.key.endsWith('.archive.gz')));
    }
    return all.sort((a, b) => b.key.localeCompare(a.key));
  }

  private async prune(bucket: string) {
    const keep = envNum('BACKUP_KEEP', 14);
    const old = (await this.list()).slice(keep).map((o) => o.key);
    if (!old.length) return 0;
    await this.s3.deleteObjects(old, bucket);
    return old.length;
  }
}
