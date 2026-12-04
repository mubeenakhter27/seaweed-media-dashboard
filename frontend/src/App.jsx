import { useCallback, useEffect, useState } from 'react';

async function api(path, options = {}) {
  const res = await fetch(path, { credentials: 'include', ...options });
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

function formatBytes(n) {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
}

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : '';
}

const PAGE_SIZE = 48;
const MAX_ZIP_ITEMS = 200;

/** Paginated, filterable list with "load more" and multi-select. */
function useMediaList(endpoint, enabled) {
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
      for (const [k, v] of Object.entries(activeFilters)) {
        if (v) params.set(k, v);
      }
      if (cursor) params.set('cursor', cursor);
      return api(`${endpoint}?${params}`);
    },
    [endpoint],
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

  const applyFilters = useCallback(
    (next) => {
      setFilters(next);
      reload(next);
    },
    [reload],
  );

  useEffect(() => {
    if (enabled) reload({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  const toggle = (id) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const toggleAll = () =>
    setSelected((prev) => (prev.length === items.length ? [] : items.map((x) => x.id)));

  return {
    items,
    total,
    nextCursor,
    loading,
    error,
    setError,
    selected,
    setSelected,
    toggle,
    toggleAll,
    reload,
    loadMore,
    applyFilters,
    reset: () => {
      setItems([]);
      setSelected([]);
    },
  };
}

function FilterBar({ fields, onApply, loading }) {
  const empty = Object.fromEntries(fields.map((f) => [f.name, '']));
  const [values, setValues] = useState(empty);
  const set = (name, value) => setValues((prev) => ({ ...prev, [name]: value }));
  const submit = (e) => {
    e.preventDefault();
    onApply(values);
  };
  const clear = () => {
    setValues(empty);
    onApply({});
  };
  return (
    <form className="filters" onSubmit={submit}>
      {fields.map((f) => (
        <div className="filter" key={f.name}>
          <label>{f.label}</label>
          {f.options ? (
            <select value={values[f.name]} onChange={(e) => set(f.name, e.target.value)}>
              {f.options.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={f.type || 'text'}
              value={values[f.name]}
              placeholder={f.placeholder}
              onChange={(e) => set(f.name, e.target.value)}
            />
          )}
        </div>
      ))}
      <div className="filter filter-actions">
        <button type="submit" disabled={loading}>
          Apply
        </button>
        <button type="button" className="secondary" onClick={clear} disabled={loading}>
          Reset
        </button>
      </div>
    </form>
  );
}

function SelectionBar({ list, kind, onDelete, onDownload, busy }) {
  if (!list.items.length) return null;
  const count = list.selected.length;
  return (
    <div className="row" style={{ marginTop: 0 }}>
      <label className="select-all">
        <input
          type="checkbox"
          checked={count > 0 && count === list.items.length}
          onChange={list.toggleAll}
        />
        Select all loaded
      </label>
      <button
        type="button"
        className="secondary"
        disabled={!count || busy || count > MAX_ZIP_ITEMS}
        title={count > MAX_ZIP_ITEMS ? `At most ${MAX_ZIP_ITEMS} per zip` : ''}
        onClick={onDownload}
      >
        Download zip ({count})
      </button>
      <button type="button" className="danger" disabled={!count || busy} onClick={onDelete}>
        Delete selected ({count})
      </button>
      <span className="empty">
        {list.items.length} of {list.total} {kind}
      </span>
    </div>
  );
}

function VideoCard({ vid, selected, onToggle, onDelete }) {
  const [playing, setPlaying] = useState(false);
  const ready = vid.status === 'ready' && vid.playUrl;
  return (
    <article className={`thumb ${selected ? 'selected' : ''}`}>
      <label className="thumb-check">
        <input type="checkbox" checked={selected} onChange={onToggle} />
      </label>
      {ready && playing ? (
        <video src={vid.playUrl} controls autoPlay preload="metadata" />
      ) : ready ? (
        <button type="button" className="poster" onClick={() => setPlaying(true)} title="Play">
          {vid.thumbUrl ? (
            <img src={vid.thumbUrl} alt={vid.name} loading="lazy" />
          ) : (
            <span className="poster-empty">No preview yet</span>
          )}
          <span className="play-icon">▶</span>
        </button>
      ) : (
        <div className="poster poster-status">
          <span className={`badge badge-${vid.status}`}>{vid.status}</span>
          <span className="empty">
            {vid.status === 'uploading'
              ? `${formatBytes(vid.bytesReceived)} received · ${vid.partsReceived?.length || 0} part(s)`
              : vid.status === 'expired'
                ? 'Upload was abandoned'
                : 'Finishing…'}
          </span>
        </div>
      )}
      <div className="meta">
        <h3>{vid.name}</h3>
        <p>{vid.mlJobId || vid.originalName}</p>
        <p>
          <span className={`badge badge-${vid.status}`}>{vid.status}</span> ·{' '}
          {formatBytes(vid.size || vid.bytesReceived)} · {formatDate(vid.createdAt)}
        </p>
        {vid.webhookStatus ? <p>Webhook: {vid.webhookStatus}</p> : null}
        <div className="row">
          {ready ? (
            <a className="link" href={vid.playUrl} target="_blank" rel="noreferrer">
              Open
            </a>
          ) : null}
          <button type="button" className="danger" onClick={onDelete}>
            Delete
          </button>
        </div>
      </div>
    </article>
  );
}

function ImageCard({ img, selected, onToggle, onDelete }) {
  return (
    <article className={`thumb ${selected ? 'selected' : ''}`}>
      <label className="thumb-check">
        <input type="checkbox" checked={selected} onChange={onToggle} />
      </label>
      <a href={img.url} target="_blank" rel="noreferrer">
        <img src={img.thumbUrl || img.url} alt={img.name} loading="lazy" />
      </a>
      <div className="meta">
        <h3>{img.name}</h3>
        <p>{img.data || img.originalName}</p>
        <p>
          {img.source} · {formatBytes(img.size)} · {formatDate(img.createdAt)}
        </p>
        <div className="row">
          <button type="button" className="danger" onClick={onDelete}>
            Delete
          </button>
        </div>
      </div>
    </article>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [data, setData] = useState('');
  const [file, setFile] = useState(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const videos = useMediaList('/api/videos', !!user);
  const images = useMediaList('/api/images', !!user);

  useEffect(() => {
    api('/api/auth/me')
      .then((me) => setUser(me.username))
      .catch((err) => {
        if (err.status !== 401) setError(err.message);
        setUser(null);
      })
      .finally(() => setAuthReady(true));
  }, []);

  async function onLogin(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const me = await api('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      setUser(me.username);
      setPassword('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    await api('/api/auth/logout', { method: 'POST' });
    setUser(null);
    videos.reset();
    images.reset();
  }

  async function onUpload(e) {
    e.preventDefault();
    if (!file) {
      setError('Choose an image first');
      return;
    }
    setError('');
    setBusy(true);
    setStatus('Uploading to SeaweedFS...');
    try {
      const form = new FormData();
      form.append('file', file);
      if (name) form.append('name', name);
      if (data) form.append('data', data);
      await api('/api/images/upload', { method: 'POST', body: form });
      setFile(null);
      e.target.reset?.();
      setStatus('Saved to bucket. Thumbnail is generated in the background.');
      await images.reload();
    } catch (err) {
      setError(err.message);
      setStatus('');
    } finally {
      setBusy(false);
    }
  }

  async function deleteOne(list, endpoint, id, label) {
    if (!confirm(`Delete this ${label} from the bucket and dashboard?`)) return;
    try {
      await api(`${endpoint}/${id}`, { method: 'DELETE' });
      list.setSelected((prev) => prev.filter((x) => x !== id));
      await list.reload();
    } catch (err) {
      list.setError(err.message);
    }
  }

  async function deleteSelected(list, endpoint, label) {
    const ids = list.selected;
    if (!ids.length) return;
    if (!confirm(`Delete ${ids.length} selected ${label}(s) from the bucket and dashboard?`)) return;
    setBusy(true);
    list.setError('');
    try {
      const res = await api(`${endpoint}/delete-many`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      if (res.failed?.length) {
        list.setError(`${res.failed.length} could not be deleted: ${res.failed[0].error}`);
      }
      list.setSelected([]);
      await list.reload();
    } catch (err) {
      list.setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function downloadZip({ videoIds = [], imageIds = [] }) {
    const params = new URLSearchParams();
    if (videoIds.length) params.set('videos', videoIds.join(','));
    if (imageIds.length) params.set('images', imageIds.join(','));
    // Native browser download: the zip streams straight to disk.
    window.location.assign(`/api/downloads/zip?${params}`);
  }

  if (!authReady) {
    return (
      <div className="page">
        <p className="empty">Loading...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="page login-page">
        <form className="card login-card" onSubmit={onLogin}>
          <h1>Dashboard login</h1>
          <p className="empty">Use the username and password from secrets/login-credentials.txt</p>
          <label>Username</label>
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
          <label>Password</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
          <div className="row">
            <button type="submit" disabled={busy}>
              {busy ? 'Signing in...' : 'Sign in'}
            </button>
          </div>
          {error ? <div className="status error">{error}</div> : null}
        </form>
      </div>
    );
  }

  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>Seaweed media dashboard</h1>
          <p>Images and ML videos stored in SeaweedFS. Metadata is stored in MongoDB.</p>
        </div>
        <div className="row">
          <span className="empty">Signed in as {user}</span>
          <a className="link" href="/api/docs" target="_blank" rel="noreferrer">
            API docs
          </a>
          <button type="button" className="secondary" onClick={onLogout}>
            Log out
          </button>
        </div>
      </header>

      <div className="grid">
        <form className="card" onSubmit={onUpload}>
          <h2>Upload image</h2>
          <label>Name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="optional title" />
          <label>Data / notes</label>
          <textarea value={data} onChange={(e) => setData(e.target.value)} placeholder="optional extra data" />
          <label>Image file</label>
          <input type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          <div className="row">
            <button type="submit" disabled={busy}>
              {busy ? 'Working...' : 'Upload to bucket'}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                videos.reload();
                images.reload();
              }}
            >
              Refresh
            </button>
          </div>
          {status ? <div className="status">{status}</div> : null}
          {error ? <div className="status error">{error}</div> : null}
        </form>

        <div className="card">
          <h2>API</h2>
          <p className="empty">
            Interactive docs for every endpoint (ML chunked upload, webhooks, downloads, admin jobs):{' '}
            <a className="link" href="/api/docs" target="_blank" rel="noreferrer">
              /api/docs
            </a>
          </p>
          <p className="empty">POST /api/images/base64 (after dashboard login cookie)</p>
          <pre className="code">{`{
  "name": "from-postman",
  "data": "any extra text",
  "imageBase64": "data:image/jpeg;base64,/9j/4AAQ..."
}`}</pre>
          <p className="empty">
            ML video uploads use Bearer ML_API_TOKEN, not this login. Pass an optional
            "callbackUrl" on INIT to get a webhook when the video is ready.
          </p>
        </div>
      </div>

      <section className="gallery">
        <div className="gallery-head">
          <h2>Videos</h2>
          <SelectionBar
            list={videos}
            kind="videos"
            busy={busy}
            onDelete={() => deleteSelected(videos, '/api/videos', 'video')}
            onDownload={() => {
              const readyIds = videos.items
                .filter((v) => videos.selected.includes(v.id) && v.status === 'ready')
                .map((v) => v.id);
              if (!readyIds.length) {
                videos.setError('Only ready videos can be downloaded');
                return;
              }
              downloadZip({ videoIds: readyIds });
            }}
          />
        </div>
        <FilterBar
          loading={videos.loading}
          onApply={videos.applyFilters}
          fields={[
            { name: 'q', label: 'Search', placeholder: 'name, file or job' },
            { name: 'mlJobId', label: 'Store / camera', placeholder: 'e.g. store-12/cam-3' },
            {
              name: 'status',
              label: 'Status',
              options: [
                ['', 'Any'],
                ['ready', 'Ready'],
                ['uploading', 'Uploading'],
                ['completing', 'Completing'],
                ['expired', 'Expired'],
              ],
            },
            { name: 'from', label: 'From', type: 'date' },
            { name: 'to', label: 'To', type: 'date' },
          ]}
        />
        {videos.error ? <div className="status error">{videos.error}</div> : null}
        {videos.items.length === 0 ? (
          <p className="empty">
            {videos.loading ? 'Loading...' : 'No videos match. ML uploads use the chunked API (see /api/docs).'}
          </p>
        ) : (
          <div className="thumbs">
            {videos.items.map((vid) => (
              <VideoCard
                key={vid.id}
                vid={vid}
                selected={videos.selected.includes(vid.id)}
                onToggle={() => videos.toggle(vid.id)}
                onDelete={() => deleteOne(videos, '/api/videos', vid.id, 'video')}
              />
            ))}
          </div>
        )}
        {videos.nextCursor ? (
          <div className="row load-more">
            <button type="button" className="secondary" disabled={videos.loading} onClick={videos.loadMore}>
              {videos.loading ? 'Loading...' : 'Load more videos'}
            </button>
          </div>
        ) : null}
      </section>

      <section className="gallery">
        <div className="gallery-head">
          <h2>Images</h2>
          <SelectionBar
            list={images}
            kind="images"
            busy={busy}
            onDelete={() => deleteSelected(images, '/api/images', 'image')}
            onDownload={() => downloadZip({ imageIds: images.selected })}
          />
        </div>
        <FilterBar
          loading={images.loading}
          onApply={images.applyFilters}
          fields={[
            { name: 'q', label: 'Search', placeholder: 'name, file or notes' },
            { name: 'from', label: 'From', type: 'date' },
            { name: 'to', label: 'To', type: 'date' },
          ]}
        />
        {images.error ? <div className="status error">{images.error}</div> : null}
        {images.items.length === 0 ? (
          <p className="empty">{images.loading ? 'Loading...' : 'No images match.'}</p>
        ) : (
          <div className="thumbs">
            {images.items.map((img) => (
              <ImageCard
                key={img.id}
                img={img}
                selected={images.selected.includes(img.id)}
                onToggle={() => images.toggle(img.id)}
                onDelete={() => deleteOne(images, '/api/images', img.id, 'image')}
              />
            ))}
          </div>
        )}
        {images.nextCursor ? (
          <div className="row load-more">
            <button type="button" className="secondary" disabled={images.loading} onClick={images.loadMore}>
              {images.loading ? 'Loading...' : 'Load more images'}
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
