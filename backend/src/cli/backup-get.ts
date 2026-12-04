/**
 * Backup helper used by scripts/restore-mongo.sh (runs inside the backend container).
 *   node dist/cli/backup-get.js list            -> print stored backup keys, newest first
 *   node dist/cli/backup-get.js latest          -> stream the newest archive to stdout
 *   node dist/cli/backup-get.js <key>           -> stream that archive to stdout
 */
import {
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { Readable } from 'stream';

const env = (k: string, d = '') => (process.env[k] || '').trim() || d;
const bucket = env('BACKUP_BUCKET') || env('S3_BUCKET');
const prefix = env('BACKUP_PREFIX', 'backups/mongo').replace(/^\/+|\/+$/g, '');

const s3 = new S3Client({
  endpoint: env('S3_ENDPOINT'),
  region: env('S3_REGION', 'us-east-1'),
  forcePathStyle: env('S3_FORCE_PATH_STYLE', 'true').toLowerCase() === 'true',
  credentials: {
    accessKeyId: env('S3_ACCESS_KEY'),
    secretAccessKey: env('S3_SECRET_KEY'),
  },
});

async function listKeys() {
  const keys: { key: string; size: number }[] = [];
  let token: string | undefined;
  do {
    const res = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: `${prefix}/`, ContinuationToken: token }),
    );
    for (const o of res.Contents || []) {
      if (o.Key?.endsWith('.archive.gz')) keys.push({ key: o.Key, size: Number(o.Size || 0) });
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return keys.sort((a, b) => b.key.localeCompare(a.key));
}

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    process.stderr.write('usage: backup-get.js list | latest | <key>\n');
    process.exit(2);
  }
  if (arg === 'list') {
    for (const k of await listKeys()) process.stdout.write(`${k.key}\t${k.size}\n`);
    return;
  }
  const key = arg === 'latest' ? (await listKeys())[0]?.key : arg;
  if (!key) throw new Error(`No backups found in s3://${bucket}/${prefix}/`);
  process.stderr.write(`Streaming s3://${bucket}/${key}\n`);
  const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  await new Promise<void>((resolve, reject) => {
    (res.Body as Readable).on('error', reject).pipe(process.stdout).on('finish', resolve);
  });
}

main().catch((err) => {
  process.stderr.write(`${err?.message || err}\n`);
  process.exit(1);
});
