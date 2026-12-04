// Unit tests for pure helpers. Run after `npm run build`:  npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseBytesRange, contentDisposition, etagMatches } = require('../dist/common/http.js');
const { safeJobPath, safeFileName } = require('../dist/common/paths.js');
const { encodeCursor, cursorFilter, dateFilter, escapeRegex } = require('../dist/common/listing.js');
const { mapLimit, TaskQueue } = require('../dist/common/concurrency.js');
const { validateEnv } = require('../dist/config/env.validation.js');

test('parseBytesRange', () => {
  assert.deepEqual(parseBytesRange('bytes=0-99', 1000), { start: 0, end: 99 });
  assert.deepEqual(parseBytesRange('bytes=900-', 1000), { start: 900, end: 999 });
  assert.deepEqual(parseBytesRange('bytes=-100', 1000), { start: 900, end: 999 });
  assert.deepEqual(parseBytesRange('bytes=0-5000', 1000), { start: 0, end: 999 });
  assert.equal(parseBytesRange('bytes=1000-', 1000), null);
  assert.equal(parseBytesRange('bytes=50-10', 1000), null);
  assert.equal(parseBytesRange('items=0-1', 1000), null);
  assert.equal(parseBytesRange('bytes=0-1', 0), null);
});

test('contentDisposition never produces an invalid header', () => {
  const v = contentDisposition('inline', 'bad"\r\nname-ü.mp4');
  assert.ok(!/[\r\n]/.test(v));
  assert.match(v, /^inline; filename="bad_?name-_\.mp4"; filename\*=UTF-8''/);
});

test('etagMatches', () => {
  assert.ok(etagMatches('"a"', '"a"'));
  assert.ok(etagMatches('W/"a", "b"', '"a"'));
  assert.ok(etagMatches('*', '"a"'));
  assert.ok(!etagMatches('"b"', '"a"'));
  assert.ok(!etagMatches(undefined, '"a"'));
});

test('safeJobPath keeps folders and strips traversal', () => {
  assert.equal(safeJobPath('store-1/cam 2/../job'), 'store-1/cam_2/job');
  assert.equal(safeJobPath('../../etc'), 'etc');
  assert.equal(safeJobPath(''), 'job');
  assert.equal(safeFileName('a b/c.mp4'), 'a_b_c.mp4');
});

test('cursor round trip', () => {
  const doc = { createdAt: new Date('2026-01-02T03:04:05.000Z'), _id: '65a1b2c3d4e5f60718293a4b' };
  const filter = cursorFilter(encodeCursor(doc));
  assert.equal(filter.$or[0].createdAt.$lt.toISOString(), '2026-01-02T03:04:05.000Z');
  assert.equal(String(filter.$or[1]._id.$lt), doc._id);
  assert.throws(() => cursorFilter('not-a-cursor'));
  assert.equal(cursorFilter(undefined), null);
});

test('dateFilter treats a bare "to" date as end of day', () => {
  const f = dateFilter('2026-01-01', '2026-01-31');
  assert.equal(f.createdAt.$lte.toISOString(), '2026-01-31T23:59:59.999Z');
  assert.equal(dateFilter(), null);
  assert.equal(escapeRegex('a.b*c'), 'a\\.b\\*c');
});

test('mapLimit respects the limit and keeps order', async () => {
  let active = 0;
  let peak = 0;
  const out = await mapLimit([5, 1, 3, 2, 4], 2, async (n) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, n * 3));
    active -= 1;
    return n * 10;
  });
  assert.deepEqual(out, [50, 10, 30, 20, 40]);
  assert.equal(peak, 2);
});

test('TaskQueue limits concurrency', async () => {
  const q = new TaskQueue(1);
  const order = [];
  await Promise.all([1, 2, 3].map((n) => q.run(async () => {
    order.push(`start${n}`);
    await new Promise((r) => setTimeout(r, 5));
    order.push(`end${n}`);
  })));
  assert.deepEqual(order, ['start1', 'end1', 'start2', 'end2', 'start3', 'end3']);
});

test('validateEnv reports every problem at once', () => {
  assert.throws(
    () => validateEnv({ S3_ENDPOINT: 'seaweed:8333', PORT: 'abc' }),
    (err) =>
      /S3_BUCKET is required/.test(err.message) &&
      /JWT_SECRET is required/.test(err.message) &&
      /PORT must be a number/.test(err.message) &&
      /S3_ENDPOINT must start with http/.test(err.message),
  );
  const ok = {
    S3_ENDPOINT: 'http://x:8333', S3_BUCKET: 'b', S3_ACCESS_KEY: 'a', S3_SECRET_KEY: 's',
    JWT_SECRET: 'j', ADMIN_PASSWORD: 'p', ML_API_TOKEN: 't',
  };
  assert.equal(validateEnv(ok), ok);
});
