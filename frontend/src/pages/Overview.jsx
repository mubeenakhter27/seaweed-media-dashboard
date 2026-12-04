import { useState } from 'react';
import { api, formatBytes, formatDate, navigate } from '../lib';
import { ErrorText, PageHeader } from '../components';

function Stat({ label, value }) {
  return (
    <div className="stat">
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </div>
  );
}

function FolderCard({ p, me, onDeleted }) {
  const s = p.stats;
  const empty = !s.videos && !s.images && !s.users && !s.tokens;
  return (
    <article className="folder-card" onClick={() => navigate('videos', { prefix: p.name })}>
      <div className="folder-head">
        <div>
          <h3>{p.displayName || p.name}</h3>
          <span className="chip small">{p.name}/</span>
        </div>
        {me.permissions.managePrefixes && empty ? (
          <button
            type="button"
            className="danger small-btn"
            title="Only empty folders can be deleted"
            onClick={async (e) => {
              e.stopPropagation();
              if (!confirm(`Delete empty folder "${p.name}"?`)) return;
              try {
                await api(`/api/prefixes/${encodeURIComponent(p.name)}`, { method: 'DELETE' });
                onDeleted();
              } catch (err) {
                alert(err.message);
              }
            }}
          >
            Delete
          </button>
        ) : null}
      </div>
      {p.description ? <p className="muted small">{p.description}</p> : null}
      <div className="stats">
        <Stat label="videos" value={s.videos} />
        <Stat label="images" value={s.images} />
        <Stat label="storage" value={formatBytes(s.videoBytes + s.imageBytes)} />
        <Stat label="users" value={s.users} />
        <Stat label="ML tokens" value={s.tokens} />
      </div>
      <div className="folder-foot muted small">
        {s.uploadingVideos ? <span className="badge badge-uploading">{s.uploadingVideos} uploading</span> : null}
        <span>Last upload: {formatDate(s.lastUploadAt)}</span>
      </div>
      <div className="row tight" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="secondary small-btn" onClick={() => navigate('videos', { prefix: p.name })}>
          Videos
        </button>
        <button type="button" className="secondary small-btn" onClick={() => navigate('images', { prefix: p.name })}>
          Images
        </button>
        {me.permissions.manageUsers ? (
          <button type="button" className="secondary small-btn" onClick={() => navigate('users', { prefix: p.name })}>
            Users
          </button>
        ) : null}
        {me.permissions.viewTokens ? (
          <button type="button" className="secondary small-btn" onClick={() => navigate('tokens', { prefix: p.name })}>
            ML tokens
          </button>
        ) : null}
      </div>
    </article>
  );
}

function CreateFolder({ onCreated }) {
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          await api('/api/prefixes', { json: { name, displayName, description } });
          setName('');
          setDisplayName('');
          setDescription('');
          onCreated();
        } catch (err) {
          setError(err.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>New client folder</h2>
      <p className="muted small">
        Creates <code>{name || 'client-name'}/</code> in the bucket. Then add an admin and an ML token for it.
      </p>
      <div className="form-grid">
        <div>
          <label>Folder name</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value.toLowerCase())}
            placeholder="client-a"
            pattern="[a-z0-9][a-z0-9_\-]{1,62}"
            required
          />
        </div>
        <div>
          <label>Display name</label>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Client A Ltd." />
        </div>
        <div className="span-2">
          <label>Description</label>
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="optional" />
        </div>
      </div>
      <div className="row">
        <button type="submit" disabled={busy || !name}>
          {busy ? 'Creating…' : 'Create folder'}
        </button>
      </div>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export default function Overview({ me, prefixes }) {
  const list = prefixes.data || [];
  const totals = list.reduce(
    (t, p) => ({
      videos: t.videos + p.stats.videos,
      images: t.images + p.stats.images,
      bytes: t.bytes + p.stats.videoBytes + p.stats.imageBytes,
      users: t.users + p.stats.users,
    }),
    { videos: 0, images: 0, bytes: 0, users: 0 },
  );
  const superadmin = me.permissions.viewAllPrefixes;
  return (
    <>
      <PageHeader
        title={superadmin ? 'All client folders' : 'Your folder'}
        subtitle={
          superadmin
            ? 'Every client is a folder in the bucket. Click a folder to open its videos.'
            : `You have access to the "${me.prefix}" folder.`
        }
      >
        <button type="button" className="secondary" onClick={prefixes.reload} disabled={prefixes.loading}>
          Refresh
        </button>
      </PageHeader>
      {superadmin ? (
        <div className="stats totals">
          <Stat label="folders" value={list.length} />
          <Stat label="videos" value={totals.videos} />
          <Stat label="images" value={totals.images} />
          <Stat label="storage" value={formatBytes(totals.bytes)} />
          <Stat label="users" value={totals.users} />
        </div>
      ) : null}
      <ErrorText>{prefixes.error}</ErrorText>
      <div className="folder-grid">
        {list.map((p) => (
          <FolderCard key={p.name} p={p} me={me} onDeleted={prefixes.reload} />
        ))}
        {!list.length && !prefixes.loading ? <p className="muted">No folders yet.</p> : null}
      </div>
      {me.permissions.managePrefixes ? <CreateFolder onCreated={prefixes.reload} /> : null}
    </>
  );
}
