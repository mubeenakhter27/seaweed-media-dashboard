import { pipeline } from 'stream';

/** Parse a single-range "bytes=start-end" header. Returns null when unsatisfiable. */
export function parseBytesRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || size <= 0) {
    return null;
  }
  let start = match[1] === '' ? NaN : Number(match[1]);
  let end = match[2] === '' ? NaN : Number(match[2]);
  if (Number.isNaN(start) && Number.isNaN(end)) {
    return null;
  }
  if (Number.isNaN(start)) {
    start = Math.max(size - end, 0);
    end = size - 1;
  } else if (Number.isNaN(end)) {
    end = size - 1;
  }
  if (start > end || start >= size) {
    return null;
  }
  end = Math.min(end, size - 1);
  return { start, end };
}

/** Content-Disposition value that is always a valid header (no CR/LF, quotes, non-ASCII). */
export function contentDisposition(
  type: 'inline' | 'attachment',
  filename: string,
) {
  const clean = String(filename || 'file').replace(/[\r\n"]/g, '');
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_').replace(/\\/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

/** True when an If-None-Match header matches the given ETag. */
export function etagMatches(ifNoneMatch: string | undefined, etag: string) {
  if (!ifNoneMatch || !etag) {
    return false;
  }
  const normalize = (v: string) => v.trim().replace(/^W\//, '');
  const target = normalize(etag);
  return ifNoneMatch
    .split(',')
    .map(normalize)
    .some((v) => v === '*' || v === target);
}

/**
 * Pipe with cleanup: if the client disconnects (seeking, closing the tab),
 * the SeaweedFS connection is destroyed instead of staying open and filling the pool.
 */
export function pipeStream(source: NodeJS.ReadableStream, res: NodeJS.WritableStream) {
  pipeline(source, res, () => undefined);
}
