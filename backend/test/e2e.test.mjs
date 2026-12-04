// End-to-end tests against the full docker stack (Caddy -> 2 backend replicas -> Mongo + SeaweedFS).
// Start everything with scripts/e2e.sh, which sets the variables below.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const {
  S3Client,
  CreateBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
} = require('@aws-sdk/client-s3');
const sharp = require('sharp');

const BASE = process.env.BASE_URL || 'http://localhost:18080';
const S3_ENDPOINT = process.env.S3_TEST_ENDPOINT || 'http://localhost:18333';
const BUCKET = 'e2e-bucket';
const ML = { Authorization: 'Bearer e2e-ml-token' };
const WEBHOOK_PORT = Number(process.env.WEBHOOK_PORT || 18099);
const SAMPLE_MP4 = process.env.SAMPLE_MP4;
const MB = 1024 * 1024;

const s3 = new S3Client({
  endpoint: S3_ENDPOINT,
  region: 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId: 'e2e', secretAccessKey: 'e2e' },
});

let cookie = '';
const webhooks = [];
let webhookServer;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

async function api(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) },
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let body = buf;
  if ((res.headers.get('content-type') || '').includes('json')) {
    body = JSON.parse(buf.toString() || 'null');
  }
  return { status: res.status, headers: res.headers, body };
}

async function eventually(fn, { timeout = 90_000, every = 1000, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(every);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function objectExists(key) {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: key }));
    return true;
  } catch (err) {
    if (err?.$metadata?.httpStatusCode === 404) return false;
    throw err;
  }
}

async function countObjects(prefix) {
  const res = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix }));
  return (res.Contents || []).length;
}

async function initVideo(extra = {}) {
  const res = await api('/api/videos/uploads', {
    method: 'POST',
    headers: { ...ML, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'e2e', mlJobId: 'store-1/cam-2/job-9', ...extra }),
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

function putPart(id, n, body) {
  return api(`/api/videos/uploads/${id}/parts?partNumber=${n}`, {
    method: 'PUT',
    headers: { ...ML, 'Content-Type': 'application/octet-stream' },
    body,
  });
}

before(async () => {
  try {
    await s3.send(new CreateBucketCommand({ Bucket: BUCKET }));
  } catch (err) {
    if (!/BucketAlready/i.test(String(err?.name))) throw err;
  }
  await eventually(async () => (await api('/api/health/ready')).status === 200, {
    what: 'backend readiness',
  });
  const login = await api('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'e2e-password' }),
  });
  assert.equal(login.status, 201);
  cookie = String(login.headers.get('set-cookie')).split(';')[0];

  webhookServer = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      webhooks.push({ headers: req.headers, body: Buffer.concat(chunks).toString(), url: req.url });
      // First call to /flaky fails, to exercise the retry path.
      if (req.url === '/flaky' && webhooks.filter((w) => w.url === '/flaky').length === 1) {
        res.writeHead(500).end();
        return;
      }
      res.writeHead(204).end();
    });
  });
  await new Promise((r) => webhookServer.listen(WEBHOOK_PORT, '0.0.0.0', r));
});

after(() => webhookServer?.close());

test('health, readiness, request id, docs and metrics', async () => {
  const live = await api('/api/health', { headers: { 'X-Request-Id': 'e2e-req-1' } });
  assert.equal(live.status, 200);
  assert.equal(live.headers.get('x-request-id'), 'e2e-req-1');

  const ready = await api('/api/health/ready');
  assert.equal(ready.body.mongo.ok, true);
  assert.equal(ready.body.s3.ok, true);

  const docs = await api('/api/docs/openapi.json');
  assert.equal(docs.status, 200);
  assert.ok(docs.body.paths['/api/videos/uploads']);
  assert.ok(docs.body.paths['/api/downloads/zip']);

  const metrics = await api('/api/metrics');
  assert.equal(metrics.status, 200);
  const text = metrics.body.toString();
  assert.match(text, /http_request_duration_seconds_bucket/);
  assert.match(text, /# TYPE videos gauge/);
  assert.match(text, /s3_request_duration_seconds/);
});

test('chunked upload: parallel parts across replicas, idempotent complete, range, cache', async () => {
  const v = await initVideo();
  assert.equal(v.status, 'uploading');
  assert.match(v.playUrl, /\/api\/videos\/play\/[a-f0-9]+$/);

  const early = await api(new URL(v.playUrl, BASE).pathname);
  assert.equal(early.status, 425);

  const parts = [randomBytes(5 * MB), randomBytes(5 * MB), randomBytes(5 * MB), randomBytes(MB)];
  const whole = Buffer.concat(parts);
  // All parts at once: with 2 replicas, a non-atomic parts update would lose some.
  const results = await Promise.all(parts.map((p, i) => putPart(v.id, i + 1, p)));
  results.forEach((r) => assert.equal(r.status, 200, JSON.stringify(r.body)));
  // Retry of a part replaces it instead of duplicating it.
  assert.equal((await putPart(v.id, 4, parts[3])).status, 200);

  const done = await api(`/api/videos/uploads/${v.id}/complete`, { method: 'POST', headers: ML });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal(done.body.status, 'ready');
  assert.equal(done.body.size, whole.length);

  const again = await api(`/api/videos/uploads/${v.id}/complete`, { method: 'POST', headers: ML });
  assert.equal(again.status, 201, 'retrying complete must succeed');
  assert.equal(again.body.status, 'ready');

  const late = await putPart(v.id, 5, randomBytes(10));
  assert.ok([400, 409].includes(late.status));

  const path = new URL(v.playUrl, BASE).pathname;
  const full = await api(path);
  assert.equal(full.status, 200);
  assert.equal(sha(full.body), sha(whole));
  const etag = full.headers.get('etag');
  assert.ok(etag);
  assert.match(full.headers.get('cache-control'), /max-age/);

  const range = await api(path, { headers: { Range: 'bytes=5242870-5242889' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), `bytes 5242870-5242889/${whole.length}`);
  assert.deepEqual(range.body, whole.subarray(5242870, 5242890));

  const notModified = await api(path, { headers: { 'If-None-Match': etag } });
  assert.equal(notModified.status, 304);

  const bad = await api(path, { headers: { Range: `bytes=${whole.length}-` } });
  assert.equal(bad.status, 416);
});

test('complete rejects missing parts and keeps the upload usable', async () => {
  const v = await initVideo();
  assert.equal((await putPart(v.id, 2, randomBytes(MB))).status, 200);
  const res = await api(`/api/videos/uploads/${v.id}/complete`, { method: 'POST', headers: ML });
  assert.equal(res.status, 400);
  assert.match(res.body.message, /Missing part 1/);
  assert.equal((await putPart(v.id, 1, randomBytes(5 * MB))).status, 200);
  const ok = await api(`/api/videos/uploads/${v.id}/complete`, { method: 'POST', headers: ML });
  assert.equal(ok.body.status, 'ready');
});

test('real mp4: thumbnail and signed webhook with retry', { skip: !SAMPLE_MP4 && 'SAMPLE_MP4 not set' }, async () => {
  const mp4 = readFileSync(SAMPLE_MP4);
  const callbackUrl = `http://host.docker.internal:${WEBHOOK_PORT}/flaky`;
  const v = await initVideo({ name: 'sample', originalName: 'sample.mp4', callbackUrl });
  assert.equal((await putPart(v.id, 1, mp4)).status, 200);
  const done = await api(`/api/videos/uploads/${v.id}/complete`, { method: 'POST', headers: ML });
  assert.equal(done.body.status, 'ready');

  const thumbUrl = await eventually(async () => (await api(`/api/videos/${v.id}`)).body.thumbUrl, {
    what: 'video thumbnail',
  });
  const thumb = await api(thumbUrl);
  assert.equal(thumb.status, 200);
  assert.equal(thumb.headers.get('content-type'), 'image/jpeg');
  assert.equal(thumb.body[0], 0xff); // JPEG magic

  // First delivery gets a 500 and is retried by the scheduler (~30s backoff + 1 min cron).
  const delivered = await eventually(
    async () => {
      const calls = webhooks.filter((w) => w.url === '/flaky');
      return calls.length >= 2 ? calls : null;
    },
    { timeout: 150_000, every: 2000, what: 'webhook retry' },
  );
  const last = delivered[delivered.length - 1];
  const payload = JSON.parse(last.body);
  assert.equal(payload.event, 'video.ready');
  assert.equal(payload.video.id, v.id);
  const expected =
    'sha256=' +
    createHmac('sha256', 'e2e-webhook-secret')
      .update(`${last.headers['x-webhook-timestamp']}.${last.body}`)
      .digest('hex');
  assert.equal(last.headers['x-webhook-signature'], expected);
  const after = await eventually(async () => {
    const r = await api(`/api/videos/${v.id}`);
    return r.body.webhookStatus === 'sent' ? r.body : null;
  }, { what: 'webhookStatus=sent' });
  assert.equal(after.webhookStatus, 'sent');
});

test('images: streamed upload, thumbnail, pagination, search, size limit', async () => {
  const ids = [];
  for (const color of ['red', 'green', 'blue']) {
    const png = await sharp({
      create: { width: 800, height: 600, channels: 3, background: color },
    }).png().toBuffer();
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), `${color}.png`);
    form.append('name', `e2e-${color}`);
    const res = await api('/api/images/upload', { method: 'POST', body: form });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.size, png.length);
    ids.push(res.body.id);
  }

  const file = await api(`/api/images/${ids[0]}/file`);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'image/png');
  const cached = await api(`/api/images/${ids[0]}/file`, {
    headers: { 'If-None-Match': file.headers.get('etag') },
  });
  assert.equal(cached.status, 304);

  const page1 = await api('/api/images?limit=2&q=e2e-');
  assert.equal(page1.body.items.length, 2);
  assert.ok(page1.body.total >= 3);
  assert.ok(page1.body.nextCursor);
  const page2 = await api(`/api/images?limit=2&q=e2e-&cursor=${page1.body.nextCursor}`);
  const seen = new Set([...page1.body.items, ...page2.body.items].map((i) => i.id));
  ids.forEach((id) => assert.ok(seen.has(id), 'pagination must not skip items'));

  const search = await api('/api/images?q=e2e-green');
  assert.equal(search.body.items.length, 1);

  const thumbUrl = await eventually(
    async () => (await api('/api/images?q=e2e-blue')).body.items[0]?.thumbUrl,
    { what: 'image thumbnail' },
  );
  const thumb = await api(thumbUrl);
  assert.equal(thumb.headers.get('content-type'), 'image/webp');
  const meta = await sharp(thumb.body).metadata();
  assert.ok(meta.width <= 320);

  // Over MAX_FILE_SIZE_MB (2 in the test stack): rejected, and nothing left in SeaweedFS.
  const before = await countObjects('e2e-images/');
  const form = new FormData();
  form.append('file', new Blob([randomBytes(3 * MB)], { type: 'image/png' }), 'big.png');
  const big = await api('/api/images/upload', { method: 'POST', body: form });
  assert.equal(big.status, 413);
  await sleep(500);
  assert.equal(await countObjects('e2e-images/'), before, 'rejected upload must not leave an object');
});

test('video list filters and pagination', async () => {
  const byJob = await api('/api/videos?mlJobId=store-1/cam-2');
  assert.ok(byJob.body.items.length >= 1);
  byJob.body.items.forEach((v) => assert.match(v.mlJobId, /^store-1\/cam-2/));
  const none = await api('/api/videos?mlJobId=store-1/cam-20');
  assert.equal(none.body.items.length, 0);
  const ready = await api('/api/videos?status=ready&limit=1');
  assert.equal(ready.body.items.length, 1);
  assert.equal(ready.body.items[0].status, 'ready');
  const bad = await api('/api/videos?status=nope');
  assert.equal(bad.status, 400);
  const future = await api('/api/videos?from=2999-01-01');
  assert.equal(future.body.total, 0);
});

test('zip download of selected videos and images', async () => {
  const videos = (await api('/api/videos?status=ready&limit=2')).body.items;
  const images = (await api('/api/images?limit=2')).body.items;
  const qs = `videos=${videos.map((v) => v.id).join(',')}&images=${images.map((i) => i.id).join(',')}`;
  const res = await api(`/api/downloads/zip?${qs}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/zip');
  assert.match(res.headers.get('content-disposition'), /attachment/);
  const dir = mkdtempSync(join(tmpdir(), 'e2e-zip-'));
  const zipPath = join(dir, 'out.zip');
  writeFileSync(zipPath, res.body);
  const listing = execFileSync('unzip', ['-l', zipPath]).toString();
  for (const v of videos) assert.ok(listing.includes('videos/'), listing);
  for (const i of images) assert.ok(listing.includes('images/'), listing);
  const total = [...videos, ...images].reduce((s, x) => s + x.size, 0);
  assert.ok(res.body.length >= total);

  const empty = await api('/api/downloads/zip');
  assert.equal(empty.status, 400);
});

test('bulk delete removes records and storage', async () => {
  const a = await initVideo();
  assert.equal((await putPart(a.id, 1, randomBytes(MB))).status, 200);
  await api(`/api/videos/uploads/${a.id}/complete`, { method: 'POST', headers: ML });
  const b = await initVideo(); // still uploading
  assert.ok(await objectExists(a.s3Key));

  const res = await api('/api/videos/delete-many', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids: [a.id, b.id] }),
  });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.deleted.sort(), [a.id, b.id].sort());
  assert.equal((await api(`/api/videos/${a.id}`)).status, 404);
  assert.equal(await objectExists(a.s3Key), false);
  assert.equal((await putPart(b.id, 1, randomBytes(10))).status, 404);
});

test('admin jobs: backup, orphan scan, recovery', async () => {
  const jobs = await api('/api/admin/jobs');
  const names = jobs.body.map((j) => j.name);
  for (const n of ['backup', 'orphans', 'stale-uploads', 'recover-stuck', 'thumbnails', 'webhooks', 'retention']) {
    assert.ok(names.includes(n), `missing job ${n}`);
  }

  const backup = await api('/api/admin/jobs/backup/run', { method: 'POST' });
  assert.equal(backup.status, 201, JSON.stringify(backup.body));
  assert.equal(backup.body.ran, true, JSON.stringify(backup.body));
  assert.match(backup.body.result.key, /^backups\/mongo\/mongo-.*\.archive\.gz$/);
  const list = await api('/api/admin/backups');
  assert.ok(list.body.some((b) => b.key === backup.body.result.key && b.size > 0));

  for (const name of ['orphans', 'stale-uploads', 'recover-stuck']) {
    const r = await api(`/api/admin/jobs/${name}/run`, { method: 'POST' });
    assert.equal(r.status, 201, `${name}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.ran, true, `${name}: ${JSON.stringify(r.body)}`);
  }
  const unknown = await api('/api/admin/jobs/nope/run', { method: 'POST' });
  assert.equal(unknown.status, 400);

  const anon = await fetch(`${BASE}/api/admin/jobs`);
  assert.equal(anon.status, 401);
});
