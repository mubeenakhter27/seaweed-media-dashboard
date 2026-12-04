import { useState } from 'react';
import { api, navigate, uploadVideoChunked, useMediaList } from '../lib';
import {
  ErrorText,
  FilterBar,
  LoadMore,
  PageHeader,
  PrefixPicker,
  SelectionBar,
  VideoCard,
  zipUrl,
} from '../components';

function VideoUpload({ me, prefix, onDone }) {
  const [file, setFile] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const needsFolder = me.permissions.viewAllPrefixes && !prefix;
  return (
    <form
      className="card upload-card"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file) return;
        setError('');
        setProgress(0);
        try {
          await uploadVideoChunked(file, { prefix, onProgress: setProgress });
          setFile(null);
          e.target.reset();
          onDone();
        } catch (err) {
          setError(err.message);
        } finally {
          setProgress(null);
        }
      }}
    >
      <div className="row tight">
        <strong>Upload video</strong>
        <input
          type="file"
          accept="video/*"
          onChange={(e) => setFile(e.target.files?.[0] || null)}
          disabled={progress !== null}
        />
        <button type="submit" disabled={!file || needsFolder || progress !== null}>
          {progress !== null ? `Uploading ${Math.round(progress * 100)}%` : 'Upload'}
        </button>
        {needsFolder ? <span className="muted small">Choose a folder first</span> : null}
      </div>
      {progress !== null ? (
        <div className="progress">
          <div style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      ) : null}
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export default function Videos({ me, prefixes, params }) {
  const prefix = me.permissions.viewAllPrefixes ? params.prefix || '' : me.prefix;
  const list = useMediaList('/api/videos', prefix);
  const [busy, setBusy] = useState(false);
  const canDelete = me.permissions.delete;

  async function remove(ids) {
    if (!confirm(`Delete ${ids.length} video(s) from the bucket?`)) return;
    setBusy(true);
    list.setError('');
    try {
      const res =
        ids.length === 1
          ? await api(`/api/videos/${ids[0]}`, { method: 'DELETE' }).then(() => ({ failed: [] }))
          : await api('/api/videos/delete-many', { json: { ids } });
      if (res.failed?.length) list.setError(`${res.failed.length} could not be deleted: ${res.failed[0].error}`);
      list.setSelected([]);
      await list.reload();
    } catch (err) {
      list.setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Videos" subtitle={prefix ? `Folder: ${prefix}/` : 'All folders'}>
        <PrefixPicker
          me={me}
          prefixes={prefixes.data}
          value={prefix}
          onChange={(p) => navigate('videos', { prefix: p })}
        />
        <button type="button" className="secondary" onClick={() => list.reload()} disabled={list.loading}>
          Refresh
        </button>
      </PageHeader>

      {me.permissions.upload ? <VideoUpload me={me} prefix={prefix} onDone={() => list.reload()} /> : null}

      <FilterBar
        loading={list.loading}
        onApply={list.applyFilters}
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

      <div className="gallery-head">
        <SelectionBar
          list={list}
          kind="videos"
          busy={busy}
          canDelete={canDelete}
          onDelete={() => remove(list.selected)}
          onDownload={() => {
            const ready = list.items
              .filter((v) => list.selected.includes(v.id) && v.status === 'ready')
              .map((v) => v.id);
            if (!ready.length) return list.setError('Only ready videos can be downloaded');
            window.location.assign(zipUrl({ videoIds: ready }));
          }}
        />
      </div>
      <ErrorText>{list.error}</ErrorText>

      {list.items.length === 0 ? (
        <p className="muted">{list.loading ? 'Loading...' : 'No videos match.'}</p>
      ) : (
        <div className="thumbs">
          {list.items.map((vid) => (
            <VideoCard
              key={vid.id}
              vid={vid}
              showPrefix={!prefix}
              selected={list.selected.includes(vid.id)}
              onToggle={() => list.toggle(vid.id)}
              onDelete={canDelete ? () => remove([vid.id]) : null}
            />
          ))}
        </div>
      )}
      <LoadMore list={list} label="Load more videos" />
    </>
  );
}
