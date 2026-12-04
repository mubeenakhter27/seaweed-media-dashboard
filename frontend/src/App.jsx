import { useEffect, useState } from 'react';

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

export default function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [images, setImages] = useState([]);
  const [videos, setVideos] = useState([]);
  const [name, setName] = useState('');
  const [data, setData] = useState('');
  const [file, setFile] = useState(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [selectedVideos, setSelectedVideos] = useState([]);

  async function load() {
    const [imageList, videoList] = await Promise.all([
      api('/api/images'),
      api('/api/videos'),
    ]);
    setImages(imageList);
    setVideos(videoList);
    setSelectedVideos((prev) => prev.filter((id) => videoList.some((v) => v.id === id)));
  }

  useEffect(() => {
    api('/api/auth/me')
      .then((me) => {
        setUser(me.username);
        return load();
      })
      .catch((err) => {
        if (err.status !== 401) setError(err.message);
        setUser(null);
      })
      .finally(() => setAuthReady(true));
  }, []);

  async function onLogin(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const me = await api('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      setUser(me.username);
      setPassword('');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function onLogout() {
    await api('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setImages([]);
    setVideos([]);
    setSelectedVideos([]);
  }

  async function onUpload(e) {
    e.preventDefault();
    if (!file) {
      setError('Choose an image first');
      return;
    }
    setError('');
    setLoading(true);
    setStatus('Uploading to SeaweedFS...');
    try {
      const form = new FormData();
      form.append('file', file);
      if (name) form.append('name', name);
      if (data) form.append('data', data);
      await api('/api/images/upload', { method: 'POST', body: form });
      setFile(null);
      setStatus('Saved to bucket');
      await load();
    } catch (err) {
      setError(err.message);
      setStatus('');
    } finally {
      setLoading(false);
    }
  }

  async function remove(id) {
    if (!confirm('Delete this image from the bucket and dashboard?')) return;
    await api(`/api/images/${id}`, { method: 'DELETE' });
    await load();
  }

  async function removeVideo(id) {
    if (!confirm('Delete this video from the bucket and dashboard?')) return;
    await api(`/api/videos/${id}`, { method: 'DELETE' });
    setSelectedVideos((prev) => prev.filter((x) => x !== id));
    await load();
  }

  function toggleVideo(id) {
    setSelectedVideos((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  function toggleAllVideos() {
    if (selectedVideos.length === videos.length) {
      setSelectedVideos([]);
      return;
    }
    setSelectedVideos(videos.map((v) => v.id));
  }

  async function removeSelectedVideos() {
    if (!selectedVideos.length) return;
    if (
      !confirm(
        `Delete ${selectedVideos.length} selected video(s) from the bucket and dashboard?`,
      )
    ) {
      return;
    }
    setError('');
    setLoading(true);
    try {
      await api('/api/videos/delete-many', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: selectedVideos }),
      });
      setSelectedVideos([]);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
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
            <button type="submit" disabled={loading}>
              {loading ? 'Signing in...' : 'Sign in'}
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
          <h1>Seaweed image dashboard</h1>
          <p>
            Public on 80/443. Images go to the internal SeaweedFS bucket. Metadata is stored in MongoDB.
          </p>
        </div>
        <div className="row">
          <span className="empty">Signed in as {user}</span>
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
            <button type="submit" disabled={loading}>
              {loading ? 'Uploading...' : 'Upload to bucket'}
            </button>
            <button type="button" className="secondary" onClick={() => load()}>
              Refresh
            </button>
          </div>
          {status ? <div className="status">{status}</div> : null}
          {error ? <div className="status error">{error}</div> : null}
        </form>

        <div className="card">
          <h2>Postman / API tester (base64)</h2>
          <p className="empty">POST /api/images/base64 (after dashboard login cookie, or use the UI)</p>
          <pre className="code">{`{
  "name": "from-postman",
  "data": "any extra text",
  "imageBase64": "data:image/jpeg;base64,/9j/4AAQ..."
}`}</pre>
          <p className="empty">
            ML video uploads use Bearer ML_API_TOKEN, not this login. See secrets/login-credentials.txt
          </p>
        </div>
      </div>

      <section className="gallery">
        <div className="gallery-head">
          <h2>Videos in bucket</h2>
          {videos.length > 0 ? (
            <div className="row" style={{ marginTop: 0 }}>
              <label className="select-all">
                <input
                  type="checkbox"
                  checked={selectedVideos.length === videos.length}
                  onChange={toggleAllVideos}
                />
                Select all
              </label>
              <button
                type="button"
                className="danger"
                disabled={!selectedVideos.length || loading}
                onClick={removeSelectedVideos}
              >
                Delete selected ({selectedVideos.length})
              </button>
            </div>
          ) : null}
        </div>
        {videos.length === 0 ? (
          <p className="empty">No videos yet. Use the chunked upload API (see VIDEO_API_TEST.txt).</p>
        ) : (
          <div className="thumbs">
            {videos.map((vid) => (
              <article
                className={`thumb ${selectedVideos.includes(vid.id) ? 'selected' : ''}`}
                key={vid.id}
              >
                <label className="thumb-check">
                  <input
                    type="checkbox"
                    checked={selectedVideos.includes(vid.id)}
                    onChange={() => toggleVideo(vid.id)}
                  />
                </label>
                {vid.status === 'ready' && vid.playUrl ? (
                  <video src={vid.playUrl} controls preload="metadata" />
                ) : (
                  <p className="empty" style={{ padding: 12 }}>
                    Status: {vid.status} — playUrl is already issued; file not ready yet
                  </p>
                )}
                <div className="meta">
                  <h3>{vid.name}</h3>
                  <p>{vid.mlJobId || vid.originalName}</p>
                  <p>
                    {vid.status} · {vid.size} bytes
                  </p>
                  <div className="row">
                    <button type="button" className="danger" onClick={() => removeVideo(vid.id)}>
                      Delete
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="gallery">
        <h2>Images in bucket</h2>
        {images.length === 0 ? (
          <p className="empty">No images yet.</p>
        ) : (
          <div className="thumbs">
            {images.map((img) => (
              <article className="thumb" key={img.id}>
                <img src={img.url} alt={img.name} />
                <div className="meta">
                  <h3>{img.name}</h3>
                  <p>{img.data || img.originalName}</p>
                  <p>
                    {img.source} · {img.size} bytes
                  </p>
                  <div className="row">
                    <button type="button" className="danger" onClick={() => remove(img.id)}>
                      Delete
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
