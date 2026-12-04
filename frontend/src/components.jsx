import { useState } from 'react';
import { MAX_ZIP_ITEMS, formatBytes, formatDate } from './lib';

export function PageHeader({ title, subtitle, children }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle ? <p className="muted">{subtitle}</p> : null}
      </div>
      <div className="row tight">{children}</div>
    </div>
  );
}

export function ErrorText({ children }) {
  return children ? <div className="status error">{children}</div> : null;
}

export function RoleBadge({ role }) {
  const label = { superadmin: 'Super admin', admin: 'Admin', user: 'Viewer' }[role] || role;
  return <span className={`badge role-${role}`}>{label}</span>;
}

/** Super admin folder switcher; fixed label for everyone else. */
export function PrefixPicker({ me, prefixes, value, onChange, allowAll = true }) {
  if (!me.permissions.viewAllPrefixes) {
    return <span className="chip">Folder: {me.prefix}</span>;
  }
  return (
    <select className="picker" value={value || ''} onChange={(e) => onChange(e.target.value)}>
      {allowAll ? <option value="">All folders</option> : <option value="">Choose a folder…</option>}
      {(prefixes || []).map((p) => (
        <option key={p.name} value={p.name}>
          {p.displayName && p.displayName !== p.name ? `${p.displayName} (${p.name})` : p.name}
        </option>
      ))}
    </select>
  );
}

export function FilterBar({ fields, onApply, loading }) {
  const empty = Object.fromEntries(fields.map((f) => [f.name, '']));
  const [values, setValues] = useState(empty);
  const set = (name, value) => setValues((prev) => ({ ...prev, [name]: value }));
  return (
    <form
      className="filters"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(values);
      }}
    >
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
        <button
          type="button"
          className="secondary"
          disabled={loading}
          onClick={() => {
            setValues(empty);
            onApply({});
          }}
        >
          Reset
        </button>
      </div>
    </form>
  );
}

export function SelectionBar({ list, kind, canDelete, onDelete, onDownload, busy }) {
  if (!list.items.length) return null;
  const count = list.selected.length;
  return (
    <div className="row tight">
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
      {canDelete ? (
        <button type="button" className="danger" disabled={!count || busy} onClick={onDelete}>
          Delete selected ({count})
        </button>
      ) : null}
      <span className="muted small">
        {list.items.length} of {list.total} {kind}
      </span>
    </div>
  );
}

export function LoadMore({ list, label }) {
  if (!list.nextCursor) return null;
  return (
    <div className="row load-more">
      <button type="button" className="secondary" disabled={list.loading} onClick={list.loadMore}>
        {list.loading ? 'Loading...' : label}
      </button>
    </div>
  );
}

export function VideoCard({ vid, selected, onToggle, onDelete, showPrefix }) {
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
            <span className="poster-empty">No preview</span>
          )}
          <span className="play-icon">▶</span>
        </button>
      ) : (
        <div className="poster poster-status">
          <span className={`badge badge-${vid.status}`}>{vid.status}</span>
          <span className="muted small">
            {vid.status === 'uploading'
              ? `${formatBytes(vid.bytesReceived)} received · ${vid.partsReceived?.length || 0} part(s)`
              : vid.status === 'expired'
                ? 'Upload was abandoned'
                : 'Finishing…'}
          </span>
        </div>
      )}
      <div className="meta">
        <h3 title={vid.name}>{vid.name}</h3>
        {showPrefix ? <span className="chip small">{vid.prefix}</span> : null}
        <p>{vid.mlJobId || vid.originalName}</p>
        <p>
          <span className={`badge badge-${vid.status}`}>{vid.status}</span> ·{' '}
          {formatBytes(vid.size || vid.bytesReceived)} · {formatDate(vid.createdAt)}
        </p>
        {vid.webhookStatus ? <p>Webhook: {vid.webhookStatus}</p> : null}
        <div className="row tight">
          {ready ? (
            <a className="link" href={`${vid.playUrl}?download=1`}>
              Download
            </a>
          ) : null}
          {onDelete ? (
            <button type="button" className="danger small-btn" onClick={onDelete}>
              Delete
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}

export function ImageCard({ img, selected, onToggle, onDelete, showPrefix }) {
  return (
    <article className={`thumb ${selected ? 'selected' : ''}`}>
      <label className="thumb-check">
        <input type="checkbox" checked={selected} onChange={onToggle} />
      </label>
      <a href={img.url} target="_blank" rel="noreferrer">
        <img src={img.thumbUrl || img.url} alt={img.name} loading="lazy" />
      </a>
      <div className="meta">
        <h3 title={img.name}>{img.name}</h3>
        {showPrefix ? <span className="chip small">{img.prefix}</span> : null}
        <p>{img.data || img.originalName}</p>
        <p>
          {formatBytes(img.size)} · {formatDate(img.createdAt)}
        </p>
        <div className="row tight">
          <a className="link" href={`${img.url}?download=1`}>
            Download
          </a>
          {onDelete ? (
            <button type="button" className="danger small-btn" onClick={onDelete}>
              Delete
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}

export function CopyButton({ value, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="secondary small-btn"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          window.prompt('Copy this value:', value);
        }
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? 'Copied' : label}
    </button>
  );
}

export function zipUrl({ videoIds = [], imageIds = [] }) {
  const params = new URLSearchParams();
  if (videoIds.length) params.set('videos', videoIds.join(','));
  if (imageIds.length) params.set('images', imageIds.join(','));
  return `/api/downloads/zip?${params}`;
}
