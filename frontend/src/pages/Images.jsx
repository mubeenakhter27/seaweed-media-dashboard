import { useState } from 'react';
import { api, navigate, useMediaList } from '../lib';
import {
  ErrorText,
  FilterBar,
  ImageCard,
  LoadMore,
  PageHeader,
  PrefixPicker,
  SelectionBar,
  zipUrl,
} from '../components';

function ImageUpload({ me, prefix, onDone }) {
  const [file, setFile] = useState(null);
  const [name, setName] = useState('');
  const [data, setData] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const needsFolder = me.permissions.viewAllPrefixes && !prefix;
  return (
    <form
      className="card upload-card"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file) return;
        setBusy(true);
        setError('');
        try {
          const form = new FormData();
          form.append('file', file);
          if (name) form.append('name', name);
          if (data) form.append('data', data);
          const qs = prefix ? `?prefix=${encodeURIComponent(prefix)}` : '';
          await api(`/api/images/upload${qs}`, { method: 'POST', body: form });
          setFile(null);
          setName('');
          setData('');
          e.target.reset();
          onDone();
        } catch (err) {
          setError(err.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="row tight">
        <strong>Upload image</strong>
        <input type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        <input className="grow" value={name} onChange={(e) => setName(e.target.value)} placeholder="title (optional)" />
        <input className="grow" value={data} onChange={(e) => setData(e.target.value)} placeholder="notes (optional)" />
        <button type="submit" disabled={!file || busy || needsFolder}>
          {busy ? 'Uploading…' : 'Upload'}
        </button>
        {needsFolder ? <span className="muted small">Choose a folder first</span> : null}
      </div>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export default function Images({ me, prefixes, params }) {
  const prefix = me.permissions.viewAllPrefixes ? params.prefix || '' : me.prefix;
  const list = useMediaList('/api/images', prefix);
  const [busy, setBusy] = useState(false);
  const canDelete = me.permissions.delete;

  async function remove(ids) {
    if (!confirm(`Delete ${ids.length} image(s) from the bucket?`)) return;
    setBusy(true);
    list.setError('');
    try {
      const res =
        ids.length === 1
          ? await api(`/api/images/${ids[0]}`, { method: 'DELETE' }).then(() => ({ failed: [] }))
          : await api('/api/images/delete-many', { json: { ids } });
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
      <PageHeader title="Images" subtitle={prefix ? `Folder: ${prefix}/` : 'All folders'}>
        <PrefixPicker
          me={me}
          prefixes={prefixes.data}
          value={prefix}
          onChange={(p) => navigate('images', { prefix: p })}
        />
        <button type="button" className="secondary" onClick={() => list.reload()} disabled={list.loading}>
          Refresh
        </button>
      </PageHeader>

      {me.permissions.upload ? <ImageUpload me={me} prefix={prefix} onDone={() => list.reload()} /> : null}

      <FilterBar
        loading={list.loading}
        onApply={list.applyFilters}
        fields={[
          { name: 'q', label: 'Search', placeholder: 'name, file or notes' },
          { name: 'from', label: 'From', type: 'date' },
          { name: 'to', label: 'To', type: 'date' },
        ]}
      />

      <div className="gallery-head">
        <SelectionBar
          list={list}
          kind="images"
          busy={busy}
          canDelete={canDelete}
          onDelete={() => remove(list.selected)}
          onDownload={() => window.location.assign(zipUrl({ imageIds: list.selected }))}
        />
      </div>
      <ErrorText>{list.error}</ErrorText>

      {list.items.length === 0 ? (
        <p className="muted">{list.loading ? 'Loading...' : 'No images match.'}</p>
      ) : (
        <div className="thumbs">
          {list.items.map((img) => (
            <ImageCard
              key={img.id}
              img={img}
              showPrefix={!prefix}
              selected={list.selected.includes(img.id)}
              onToggle={() => list.toggle(img.id)}
              onDelete={canDelete ? () => remove([img.id]) : null}
            />
          ))}
        </div>
      )}
      <LoadMore list={list} label="Load more images" />
    </>
  );
}
