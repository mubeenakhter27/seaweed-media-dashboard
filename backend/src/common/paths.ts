/** Replace anything outside [A-Za-z0-9_.-] so the name is safe inside an S3 key. */
export function safeFileName(name: string) {
  return String(name || 'file').replace(/[^\w.\-]+/g, '_');
}

/** Keep store/camera folders. Strip "..", empty, and unsafe characters per segment. */
export function safeJobPath(mlJobId: string) {
  const parts = String(mlJobId || '')
    .split('/')
    .map((seg) => seg.replace(/[^\w.\-]+/g, '_').replace(/^\.+/, ''))
    .filter((seg) => seg && seg !== '.' && seg !== '..');
  return parts.join('/') || 'job';
}

export function trimSlashes(value: string) {
  return String(value || '').replace(/^\/+|\/+$/g, '');
}
