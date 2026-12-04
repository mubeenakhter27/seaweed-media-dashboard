/**
 * Fail fast at boot when required settings are missing or malformed,
 * instead of failing on the first request that needs them.
 */
const REQUIRED = [
  'S3_ENDPOINT',
  'S3_BUCKET',
  'S3_ACCESS_KEY',
  'S3_SECRET_KEY',
  'JWT_SECRET',
];
// ADMIN_USERNAME/ADMIN_PASSWORD: only needed to create the super admin on first start.
// ML_API_TOKEN: optional legacy token, imported once as the token of LEGACY_ML_PREFIX.

const NUMERIC: Record<string, { min: number }> = {
  PORT: { min: 1 },
  MAX_FILE_SIZE_MB: { min: 1 },
  VIDEO_PART_SIZE_MB: { min: 5 },
  VIDEO_MAX_SIZE_MB: { min: 1 },
  S3_MAX_SOCKETS: { min: 1 },
  STALE_UPLOAD_HOURS: { min: 1 },
  RETENTION_DAYS_VIDEOS: { min: 0 },
  RETENTION_DAYS_IMAGES: { min: 0 },
  BACKUP_KEEP: { min: 1 },
  THUMBNAIL_CONCURRENCY: { min: 1 },
  WEBHOOK_MAX_ATTEMPTS: { min: 1 },
};

const BOOLEAN = [
  'S3_FORCE_PATH_STYLE',
  'BACKUP_ENABLED',
  'THUMBNAILS_ENABLED',
  'ORPHAN_CLEANUP',
  'API_DOCS_ENABLED',
  'JOBS_ENABLED',
];

export function validateEnv(config: Record<string, unknown>) {
  const errors: string[] = [];
  const str = (key: string) => String(config[key] ?? '').trim();

  for (const key of REQUIRED) {
    if (!str(key)) errors.push(`${key} is required`);
  }
  for (const [key, rule] of Object.entries(NUMERIC)) {
    const raw = str(key);
    if (!raw) continue;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < rule.min) {
      errors.push(`${key} must be a number >= ${rule.min} (got "${raw}")`);
    }
  }
  for (const key of BOOLEAN) {
    const raw = str(key).toLowerCase();
    if (raw && raw !== 'true' && raw !== 'false') {
      errors.push(`${key} must be true or false (got "${raw}")`);
    }
  }
  const endpoint = str('S3_ENDPOINT');
  if (endpoint && !/^https?:\/\//.test(endpoint)) {
    errors.push('S3_ENDPOINT must start with http:// or https://');
  }
  if (str('ML_API_TOKEN') === 'replace-me' || str('JWT_SECRET') === 'replace-me') {
    errors.push('ML_API_TOKEN / JWT_SECRET still have the placeholder value "replace-me"');
  }
  if (str('ADMIN_PASSWORD') === 'replace-me') {
    errors.push('ADMIN_PASSWORD still has the placeholder value "replace-me"');
  }

  if (errors.length) {
    throw new Error(`Invalid configuration:\n  - ${errors.join('\n  - ')}`);
  }
  return config;
}

/** Read a boolean env var with a default. */
export function envBool(name: string, fallback: boolean) {
  const raw = String(process.env[name] ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  return raw === 'true';
}

/** Read a numeric env var with a default. */
export function envNum(name: string, fallback: number) {
  const raw = String(process.env[name] ?? '').trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export const maxImageBytes = () => envNum('MAX_FILE_SIZE_MB', 20) * 1024 * 1024;
