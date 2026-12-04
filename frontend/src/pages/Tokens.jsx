import { useState } from 'react';
import { api, formatDate, navigate, useLoader } from '../lib';
import { CopyButton, ErrorText, PageHeader, PrefixPicker } from '../components';

function usageSnippet(token) {
  const base = window.location.origin;
  return `# 1) INIT (folder comes from the token)
curl -sS -H 'Authorization: Bearer ${token}' -H 'Content-Type: application/json' \\
  -d '{"name":"clip-1","mlJobId":"store-1/cam-2","originalName":"clip.mp4"}' \\
  ${base}/api/videos/uploads
# 2) PUT each part (raw bytes, >= 5MB except the last)
curl -sS -X PUT -H 'Authorization: Bearer ${token}' -H 'Content-Type: application/octet-stream' \\
  --data-binary @part.00 '${base}/api/videos/uploads/<id>/parts?partNumber=1'
# 3) COMPLETE (safe to retry)
curl -sS -X POST -H 'Authorization: Bearer ${token}' ${base}/api/videos/uploads/<id>/complete`;
}

function TokenValue({ token }) {
  return (
    <div className="token-box">
      <code>{token}</code>
      <CopyButton value={token} />
    </div>
  );
}

export default function Tokens({ me, prefixes, params }) {
  const superadmin = me.permissions.viewAllPrefixes;
  const prefix = superadmin ? params.prefix || '' : me.prefix;
  const tokens = useLoader(
    () => api(`/api/tokens${superadmin && prefix ? `?prefix=${encodeURIComponent(prefix)}` : ''}`),
    [prefix],
  );
  const [revealed, setRevealed] = useState({});
  const [created, setCreated] = useState(null);
  const [newPrefix, setNewPrefix] = useState(prefix);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);

  async function reveal(id) {
    if (revealed[id]) return setRevealed(({ [id]: _, ...rest }) => rest);
    try {
      const res = await api(`/api/tokens/${id}/reveal`);
      setRevealed((prev) => ({ ...prev, [id]: res.token }));
    } catch (err) {
      tokens.setError(err.message);
    }
  }

  return (
    <>
      <PageHeader
        title="ML upload tokens"
        subtitle="Give a folder's token to the ML team. Videos uploaded with it always land in that folder."
      >
        <PrefixPicker
          me={me}
          prefixes={prefixes.data}
          value={prefix}
          onChange={(p) => {
            setNewPrefix(p);
            navigate('tokens', { prefix: p });
          }}
        />
      </PageHeader>
      <ErrorText>{tokens.error}</ErrorText>

      {created ? (
        <div className="card highlight">
          <h2>Token created for {created.prefix}/</h2>
          <p className="muted small">Copy it now and send it to the ML team. Admins of this folder can also view it later.</p>
          <TokenValue token={created.token} />
          <pre className="code">{usageSnippet(created.token)}</pre>
          <button type="button" className="secondary" onClick={() => setCreated(null)}>
            Done
          </button>
        </div>
      ) : null}

      <div className="card table-card">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Folder</th>
              <th>Token</th>
              <th>Created</th>
              <th>Last used</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(tokens.data || []).map((t) => (
              <tr key={t.id} className={t.revoked ? 'dim' : ''}>
                <td>
                  <strong>{t.name}</strong>
                  <div className="muted small">by {t.createdBy}</div>
                </td>
                <td>{t.prefix}</td>
                <td>
                  {revealed[t.id] ? <TokenValue token={revealed[t.id]} /> : <code>{t.preview}</code>}
                </td>
                <td className="small">{formatDate(t.createdAt)}</td>
                <td className="small">{formatDate(t.lastUsedAt)}</td>
                <td>{t.revoked ? <span className="badge badge-expired">revoked</span> : <span className="badge badge-ready">active</span>}</td>
                <td className="actions">
                  {!t.revoked ? (
                    <button type="button" className="secondary small-btn" onClick={() => reveal(t.id)}>
                      {revealed[t.id] ? 'Hide' : 'Show'}
                    </button>
                  ) : null}
                  {me.permissions.manageTokens && !t.revoked ? (
                    <button
                      type="button"
                      className="danger small-btn"
                      onClick={async () => {
                        if (!confirm(`Revoke "${t.name}"? Uploads using it stop within 30 seconds.`)) return;
                        try {
                          await api(`/api/tokens/${t.id}`, { method: 'DELETE' });
                          tokens.reload();
                        } catch (err) {
                          tokens.setError(err.message);
                        }
                      }}
                    >
                      Revoke
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
            {tokens.data && !tokens.data.length ? (
              <tr>
                <td colSpan={7} className="muted">
                  No tokens{prefix ? ` for ${prefix}` : ''} yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {me.permissions.manageTokens ? (
        <form
          className="card"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            tokens.setError('');
            try {
              const res = await api('/api/tokens', { json: { prefix: newPrefix, name: newName } });
              setCreated(res);
              setNewName('');
              tokens.reload();
            } catch (err) {
              tokens.setError(err.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <h2>Create token</h2>
          <div className="form-grid">
            <div>
              <label>Folder</label>
              <PrefixPicker me={me} prefixes={prefixes.data} value={newPrefix} onChange={setNewPrefix} allowAll={false} />
            </div>
            <div>
              <label>Name</label>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. ML pipeline prod" />
            </div>
          </div>
          <div className="row">
            <button type="submit" disabled={busy || !newPrefix}>
              {busy ? 'Creating…' : 'Create token'}
            </button>
          </div>
        </form>
      ) : null}
    </>
  );
}
