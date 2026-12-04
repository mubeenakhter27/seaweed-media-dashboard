import { envNum } from '../config/env.validation';

export function partSizeBytes() {
  return envNum('VIDEO_PART_SIZE_MB', 10) * 1024 * 1024;
}

export function maxVideoBytes() {
  return envNum('VIDEO_MAX_SIZE_MB', 500) * 1024 * 1024;
}

export function publicBase() {
  const explicit = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  if (explicit) {
    return explicit;
  }
  const domain = (process.env.DOMAIN || '').trim();
  if (domain) {
    return `https://${domain.replace(/^https?:\/\//, '')}`;
  }
  return '';
}

export function buildPlayUrl(playToken: string | undefined, id: string) {
  const path = playToken ? `/api/videos/play/${playToken}` : `/api/videos/${id}/file`;
  const base = publicBase();
  return base ? `${base}${path}` : path;
}

/** API shape of a video record (shared by the API, webhooks and downloads). */
export function videoToPublic(item: any) {
  const id = String(item._id);
  const parts: any[] = item.parts || [];
  const uploaded = parts.reduce((sum, p) => sum + (p.size || 0), 0);
  const ready = item.status === 'ready';
  return {
    id,
    name: item.name,
    prefix: item.prefix || '',
    mlJobId: item.mlJobId,
    originalName: item.originalName,
    contentType: item.contentType,
    size: ready ? item.size : 0,
    bytesReceived: ready ? item.size : uploaded,
    expectedSize: item.expectedSize,
    status: item.status,
    s3Key: item.s3Key,
    source: item.source,
    partSize: partSizeBytes(),
    partsReceived: parts.map((p) => p.partNumber),
    createdAt: item.createdAt,
    readyAt: item.readyAt,
    playUrl: buildPlayUrl(item.playToken, id),
    thumbUrl: item.thumbStatus === 'ready' ? `/api/videos/${id}/thumb` : null,
    webhookStatus: item.callbackUrl ? item.webhookStatus || 'pending' : undefined,
  };
}
