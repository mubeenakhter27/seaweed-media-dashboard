import { useCallback, useEffect, useState } from 'react';

export async function api(path, options = {}) {
  const { json, ...rest } = options;
  const init = { credentials: 'include', ...rest };
  if (json !== undefined) {
    init.method = init.method || 'POST';
    init.headers = { 'Content-Type': 'application/json', ...(init.headers || {}) };
    init.body = JSON.stringify(json);
  }
  const res = await fetch(path, init);
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const message =
      (body && (body.message || body.error)) || res.statusText || 'Request failed';
    const err = new Error(Array.isArray(message) ? message.join(', ') : message);
    err.status = res.status;
    throw err;
  }
  return body;
}

export function formatBytes(n) {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}

export function formatDate(value) {
  return value ? new Date(value).toLocaleString() : '—';
}

/** Hash routing: "#/videos?prefix=client-a" -> { page: 'videos', params: {prefix:'client-a'} }. */
export function parseHash() {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [page, query = ''] = raw.split('?');
  return { page: page || '', params: Object.fromEntries(new URLSearchParams(query)) };
}

export function navigate(page, params = {}) {
  const qs = new URLSearchParams(
    Object.fromEntries(Object.entries(params).filter(([, v]) => v)),
  ).toString();
  window.location.hash = `#/${page}${qs ? `?${qs}` : ''}`;
}

export function useHashRoute() {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const onChange = () => setRoute(parseHash());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

/** Load once (and on demand) with loading/error state. */
export function useLoader(loader, deps) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await loader());
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, loading, error, reload, setError };
}

export const PAGE_SIZE = 48;
export const MAX_ZIP_ITEMS = 200;

/** Paginated, filterable media list with "load more" and multi-select, scoped to a folder. */
export function useMediaList(endpoint, prefix) {
  const [filters, setFilters] = useState({});
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState([]);

  const fetchPage = useCallback(
    async (cursor, activeFilters) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      for (const [k, v] of Object.entries(activeFilters)) if (v) params.set(k, v);
      if (prefix) params.set('prefix', prefix);
      if (cursor) params.set('cursor', cursor);
      return api(`${endpoint}?${params}`);
    },
    [endpoint, prefix],
  );

  const reload = useCallback(
    async (activeFilters = filters) => {
      setLoading(true);
      setError('');
      try {
        const page = await fetchPage(null, activeFilters);
        setItems(page.items);
        setTotal(page.total);
        setNextCursor(page.nextCursor);
        setSelected((prev) => prev.filter((id) => page.items.some((x) => x.id === id)));
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    },
    [fetchPage, filters],
  );

  const loadMore = useCallback(async () => {
    if (!nextCursor) return;
    setLoading(true);
    try {
      const page = await fetchPage(nextCursor, filters);
      setItems((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
      setTotal(page.total);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [fetchPage, filters, nextCursor]);

  useEffect(() => {
    setSelected([]);
    reload(filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefix]);

  return {
    items,
    total,
    nextCursor,
    loading,
    error,
    setError,
    selected,
    setSelected,
    toggle: (id) =>
      setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])),
    toggleAll: () =>
      setSelected((prev) => (prev.length === items.length ? [] : items.map((x) => x.id))),
    reload,
    loadMore,
    applyFilters: (next) => {
      setFilters(next);
      reload(next);
    },
  };
}

/**
 * Upload a video from the browser with the same chunked API the ML team uses
 * (dashboard login instead of a token). 3 parts in flight, each retried up to 3 times.
 */
export async function uploadVideoChunked(file, { prefix, name, onProgress }) {
  const init = await api('/api/videos/uploads', {
    json: {
      name: name || file.name.replace(/\.[^.]+$/, ''),
      originalName: file.name,
      contentType: file.type || 'video/mp4',
      prefix: prefix || undefined,
      mlJobId: 'dashboard',
    },
  });
  const partSize = init.partSize;
  const count = Math.max(1, Math.ceil(file.size / partSize));
  let sent = 0;
  let next = 1;
  const sendPart = async (n) => {
    const blob = file.slice((n - 1) * partSize, Math.min(n * partSize, file.size));
    for (let attempt = 1; ; attempt += 1) {
      try {
        await api(`/api/videos/uploads/${init.id}/parts?partNumber=${n}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: blob,
        });
        sent += blob.size;
        onProgress?.(sent / file.size);
        return;
      } catch (err) {
        if (attempt >= 3 || (err.status && err.status < 500 && err.status !== 409)) throw err;
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  };
  const worker = async () => {
    while (next <= count) await sendPart(next++);
  };
  await Promise.all([worker(), worker(), worker()]);
  return api(`/api/videos/uploads/${init.id}/complete`, { method: 'POST' });
}
