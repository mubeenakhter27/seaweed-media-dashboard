import { useEffect, useState } from 'react';

async function api(path, options) {
  const res = await fetch(path, options);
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
    throw new Error(Array.isArray(message) ? message.join(', ') : message);
  }
  return body;
}

export default function App() {
  const [images, setImages] = useState([]);
  const [videos, setVideos] = useState([]);
  const [name, setName] = useState('');
  const [data, setData] = useState('');
  const [file, setFile] = useState(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function load() {
    const [imageList, videoList] = await Promise.all([
      api('/api/images'),
      api('/api/videos'),
    ]);
    setImages(imageList);
    setVideos(videoList);
  }

  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, []);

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
    await load();
  }

  return (
    <div className="page">
      <header className="header">
        <h1>Seaweed image dashboard</h1>
        <p>
          Public on 80/443. Images go to the internal SeaweedFS bucket. Metadata is stored in MongoDB.
        </p>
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
          <p className="empty">POST /api/images/base64</p>
          <pre className="code">{`{
  "name": "from-postman",
  "data": "any extra text",
  "imageBase64": "data:image/jpeg;base64,/9j/4AAQ..."
}`}</pre>
          <p className="empty">
            You can also send raw base64 without the data: prefix. The API converts it to a file and
            stores it in the same bucket. It then appears in the gallery below.
          </p>
        </div>
      </div>

      <section className="gallery">
        <h2>Videos in bucket</h2>
        {videos.length === 0 ? (
          <p className="empty">No videos yet. Use the chunked upload API (see VIDEO_API_TEST.txt).</p>
        ) : (
          <div className="thumbs">
            {videos.map((vid) => (
              <article className="thumb" key={vid.id}>
                {vid.playUrl ? (
                  <video src={vid.playUrl} controls preload="metadata" />
                ) : (
                  <p className="empty" style={{ padding: 12 }}>
                    Status: {vid.status}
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
