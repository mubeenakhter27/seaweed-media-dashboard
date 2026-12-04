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
  const { as, json, ...rest } = opts;
  const useCookie = as !== undefined ? as : cookie;
  const headers = { ...(useCookie ? { Cookie: useCookie } : {}), ...(rest.headers || {}) };
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    rest.body = JSON.stringify(json);
    rest.method = rest.method || 'POST';
  }
  const res = await fetch(`${BASE}${path}`, { ...rest, headers });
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
    const res = await api('/api/images/upload?prefix=ml-videos', { method: 'POST', body: form });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.prefix, 'ml-videos');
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
  const before = await countObjects('ml-videos/images/');
  const form = new FormData();
  form.append('file', new Blob([randomBytes(3 * MB)], { type: 'image/png' }), 'big.png');
  const big = await api('/api/images/upload?prefix=ml-videos', { method: 'POST', body: form });
  assert.equal(big.status, 413);
  await sleep(500);
  assert.equal(await countObjects('ml-videos/images/'), before, 'rejected upload must not leave an object');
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
  for (const n of ['backup', 'orphans', 'stale-uploads', 'recover-stuck', 'thumbnails', 'webhooks', 'retention', 'migrate-prefixes']) {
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


// ------------------------------------------------------------------ multi-client folders & roles

async function loginAs(username, password) {
  const res = await api('/api/auth/login', { as: '', json: { username, password } });
  assert.equal(res.status, 201, `login ${username}: ${JSON.stringify(res.body)}`);
  return String(res.headers.get('set-cookie')).split(';')[0];
}

async function mlUpload(token, extra = {}) {
  const auth = { Authorization: `Bearer ${token}` };
  const init = await api('/api/videos/uploads', {
    as: '',
    headers: auth,
    json: { name: 'tenant-clip', mlJobId: 'store-9/cam-1', ...extra },
  });
  assert.equal(init.status, 201, JSON.stringify(init.body));
  const part = await api(`/api/videos/uploads/${init.body.id}/parts?partNumber=1`, {
    as: '',
    method: 'PUT',
    headers: { ...auth, 'Content-Type': 'application/octet-stream' },
    body: randomBytes(MB),
  });
  assert.equal(part.status, 200, JSON.stringify(part.body));
  const done = await api(`/api/videos/uploads/${init.body.id}/complete`, {
    as: '',
    method: 'POST',
    headers: auth,
  });
  assert.equal(done.body.status, 'ready');
  return done.body;
}

test('legacy data: env ML token and existing records are mapped to folders', async () => {
  const me = await api('/api/auth/me');
  assert.equal(me.body.role, 'superadmin');
  assert.equal(me.body.permissions.managePrefixes, true);

  const prefixes = await api('/api/prefixes');
  assert.ok(prefixes.body.some((p) => p.name === 'ml-videos'), 'legacy token folder exists');
  const tokens = await api('/api/tokens?prefix=ml-videos');
  const legacy = tokens.body.find((t) => /Legacy/.test(t.name));
  assert.ok(legacy, 'legacy token imported');
  const revealed = await api(`/api/tokens/${legacy.id}/reveal`);
  assert.equal(revealed.body.token, 'e2e-ml-token');

  const compose = process.env.E2E_COMPOSE;
  if (!compose) return;
  // A record written by the old version (no prefix field) gets one from its S3 key.
  execFileSync('sh', ['-c', `${compose} exec -T mongo mongosh --quiet seaweed-e2e --eval '
    db.videorecords.insertOne({ name: "old", s3Key: "old-client/job/x.mp4", s3Bucket: "e2e-bucket",
      status: "ready", size: 1, parts: [], createdAt: new Date(), updatedAt: new Date() })'`]);
  const run = await api('/api/admin/jobs/migrate-prefixes/run', { method: 'POST' });
  assert.equal(run.body.ran, true, JSON.stringify(run.body));
  assert.equal(run.body.result.videos, 1);
  const list = await api('/api/videos?prefix=old-client');
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].prefix, 'old-client');
});

test('folders, roles and isolation between clients', async () => {
  // Super admin creates two client folders.
  for (const name of ['client-a', 'client-b']) {
    const r = await api('/api/prefixes', { json: { name, displayName: name.toUpperCase() } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  assert.equal((await api('/api/prefixes', { json: { name: 'client-a' } })).status, 409);
  assert.equal((await api('/api/prefixes', { json: { name: 'Bad Name!' } })).status, 400);
  assert.equal((await api('/api/prefixes', { json: { name: 'backups' } })).status, 400);

  // One ML token per folder.
  const tokA = await api('/api/tokens', { json: { prefix: 'client-a', name: 'A pipeline' } });
  const tokB = await api('/api/tokens', { json: { prefix: 'client-b' } });
  assert.equal(tokA.status, 201);
  assert.match(tokA.body.token, /^[a-f0-9]{64}$/);

  // ML upload lands in the token's folder, whatever the request says.
  const vidA = await mlUpload(tokA.body.token, { prefix: 'client-b' });
  assert.equal(vidA.prefix, 'client-a');
  assert.match(vidA.s3Key, /^client-a\/store-9\/cam-1\//);
  const vidB = await mlUpload(tokB.body.token);
  assert.equal(vidB.prefix, 'client-b');

  // Token B cannot continue an upload of folder A.
  const initA = await api('/api/videos/uploads', {
    as: '',
    headers: { Authorization: `Bearer ${tokA.body.token}` },
    json: { name: 'cross' },
  });
  const cross = await api(`/api/videos/uploads/${initA.body.id}/parts?partNumber=1`, {
    as: '',
    method: 'PUT',
    headers: { Authorization: `Bearer ${tokB.body.token}`, 'Content-Type': 'application/octet-stream' },
    body: randomBytes(10),
  });
  assert.equal(cross.status, 404);

  // Accounts: admins per folder.
  for (const [username, prefix] of [['admin-a', 'client-a'], ['admin-b', 'client-b']]) {
    const r = await api('/api/users', { json: { username, password: 'password-123', role: 'admin', prefix } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  const adminA = await loginAs('admin-a', 'password-123');
  const adminB = await loginAs('admin-b', 'password-123');

  const meA = await api('/api/auth/me', { as: adminA });
  assert.equal(meA.body.prefix, 'client-a');
  assert.equal(meA.body.permissions.manageTokens, false);

  // Admin A only sees folder A.
  const listA = await api('/api/videos', { as: adminA });
  assert.ok(listA.body.items.length >= 1);
  listA.body.items.forEach((v) => assert.equal(v.prefix, 'client-a'));
  assert.equal((await api('/api/videos?prefix=client-b', { as: adminA })).status, 403);
  assert.equal((await api(`/api/videos/${vidB.id}`, { as: adminA })).status, 404);
  assert.equal((await api(`/api/videos/${vidB.id}`, { as: adminA, method: 'DELETE' })).status, 404);
  const prefA = await api('/api/prefixes', { as: adminA });
  assert.deepEqual(prefA.body.map((p) => p.name), ['client-a']);
  assert.equal(prefA.body[0].stats.videos >= 1, true);

  // Admin A can view (not create) folder A's token.
  const tokensA = await api('/api/tokens', { as: adminA });
  assert.ok(tokensA.body.length >= 1);
  tokensA.body.forEach((t) => assert.equal(t.prefix, 'client-a'));
  const shown = await api(`/api/tokens/${tokA.body.id}/reveal`, { as: adminA });
  assert.equal(shown.body.token, tokA.body.token);
  assert.equal((await api(`/api/tokens/${tokB.body.id}/reveal`, { as: adminA })).status, 404);
  assert.equal((await api('/api/tokens', { as: adminA, json: { prefix: 'client-a' } })).status, 403);
  assert.equal((await api('/api/prefixes', { as: adminA, json: { name: 'zzz' } })).status, 403);
  assert.equal((await api('/api/admin/jobs', { as: adminA })).status, 403);

  // Admin A creates a viewer in A; cannot create admins or users elsewhere.
  const viewer = await api('/api/users', {
    as: adminA,
    json: { username: 'viewer-a', password: 'password-123', role: 'user' },
  });
  assert.equal(viewer.status, 201, JSON.stringify(viewer.body));
  assert.equal(viewer.body.prefix, 'client-a');
  assert.equal(
    (await api('/api/users', { as: adminA, json: { username: 'x-admin', password: 'password-123', role: 'admin' } })).status,
    403,
  );
  assert.equal(
    (await api('/api/users', { as: adminA, json: { username: 'x-user', password: 'password-123', role: 'user', prefix: 'client-b' } })).status,
    403,
  );
  const usersA = await api('/api/users', { as: adminA });
  usersA.body.forEach((u) => assert.equal(u.prefix, 'client-a'));

  // Admin A uploads an image and a video from the dashboard; both land in A.
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'white' } }).png().toBuffer();
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'a.png');
  const img = await api('/api/images/upload', { as: adminA, method: 'POST', body: form });
  assert.equal(img.status, 201, JSON.stringify(img.body));
  assert.equal(img.body.prefix, 'client-a');
  const dashInit = await api('/api/videos/uploads', { as: adminA, json: { name: 'from-dashboard' } });
  assert.equal(dashInit.status, 201, JSON.stringify(dashInit.body));
  assert.equal(dashInit.body.prefix, 'client-a');
  await api(`/api/videos/uploads/${dashInit.body.id}/parts?partNumber=1`, {
    as: adminA,
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: randomBytes(MB),
  });
  const dashDone = await api(`/api/videos/uploads/${dashInit.body.id}/complete`, { as: adminA, method: 'POST' });
  assert.equal(dashDone.body.status, 'ready');

  // Super admin without a folder cannot upload "nowhere".
  assert.equal((await api('/api/videos/uploads', { json: { name: 'no-folder' } })).status, 400);

  // Viewer: read + download only.
  const viewerA = await loginAs('viewer-a', 'password-123');
  const vList = await api('/api/videos', { as: viewerA });
  vList.body.items.forEach((v) => assert.equal(v.prefix, 'client-a'));
  assert.equal((await api(`/api/videos/${vidA.id}`, { as: viewerA, method: 'DELETE' })).status, 403);
  assert.equal((await api('/api/videos/delete-many', { as: viewerA, json: { ids: [vidA.id] } })).status, 403);
  assert.equal((await api(`/api/images/${img.body.id}`, { as: viewerA, method: 'DELETE' })).status, 403);
  assert.equal((await api('/api/videos/uploads', { as: viewerA, json: { name: 'nope' } })).status, 403);
  const vForm = new FormData();
  vForm.append('file', new Blob([png], { type: 'image/png' }), 'v.png');
  assert.equal((await api('/api/images/upload', { as: viewerA, method: 'POST', body: vForm })).status, 403);
  assert.equal((await api('/api/users', { as: viewerA })).status, 403);
  assert.equal((await api('/api/tokens', { as: viewerA })).status, 403);
  const imgFile = await api(`/api/images/${img.body.id}/file?download=1`, { as: viewerA });
  assert.equal(imgFile.status, 200);
  assert.match(imgFile.headers.get('content-disposition'), /^attachment/);
  const zipOk = await api(`/api/downloads/zip?videos=${vidA.id}`, { as: viewerA });
  assert.equal(zipOk.status, 200);
  const zipOther = await api(`/api/downloads/zip?videos=${vidB.id}`, { as: viewerA });
  assert.equal(zipOther.status, 400, 'other folders are invisible in zips');

  // Admin B cannot touch A's data.
  assert.equal((await api(`/api/images/${img.body.id}/file`, { as: adminB })).status, 404);

  // Disabling a user ends their session (cache is <= 30s per replica).
  const viewerId = viewer.body.id;
  assert.equal((await api(`/api/users/${viewerId}`, { method: 'PATCH', json: { disabled: true } })).status, 200);
  await eventually(async () => (await api('/api/videos', { as: viewerA })).status === 401, {
    timeout: 45_000,
    what: 'disabled user to be signed out',
  });
  assert.equal((await api('/api/auth/login', { as: '', json: { username: 'viewer-a', password: 'password-123' } })).status, 401);

  // Revoking a token stops ML uploads (cache is <= 30s per replica).
  assert.equal((await api(`/api/tokens/${tokB.body.id}`, { method: 'DELETE' })).status, 200);
  await eventually(
    async () =>
      (await api('/api/videos/uploads', {
        as: '',
        headers: { Authorization: `Bearer ${tokB.body.token}` },
        json: { name: 'after-revoke' },
      })).status === 401,
    { timeout: 45_000, what: 'revoked token to be rejected' },
  );

  // Non-empty folders cannot be deleted; empty ones can.
  assert.equal((await api('/api/prefixes/client-a', { method: 'DELETE' })).status, 409);
  assert.equal((await api('/api/prefixes', { json: { name: 'tmp-empty' } })).status, 201);
  assert.equal((await api('/api/prefixes/tmp-empty', { method: 'DELETE' })).status, 200);

  // Super admin sees everything, or one folder on request.
  const all = await api('/api/videos?limit=200');
  const folders = new Set(all.body.items.map((v) => v.prefix));
  ['client-a', 'client-b', 'ml-videos'].forEach((f) => assert.ok(folders.has(f), `superadmin sees ${f}`));
  const onlyB = await api('/api/videos?prefix=client-b');
  onlyB.body.items.forEach((v) => assert.equal(v.prefix, 'client-b'));

  // Password change keeps the current session and ends the others.
  const adminA2 = await loginAs('admin-a', 'password-123');
  const changed = await api('/api/auth/password', {
    as: adminA,
    json: { currentPassword: 'password-123', newPassword: 'password-456' },
  });
  assert.equal(changed.status, 201, JSON.stringify(changed.body));
  const fresh = String(changed.headers.get('set-cookie')).split(';')[0];
  assert.equal((await api('/api/auth/me', { as: fresh })).status, 200);
  await eventually(async () => (await api('/api/auth/me', { as: adminA2 })).status === 401, {
    timeout: 45_000,
    what: 'old session to end after password change',
  });
});
