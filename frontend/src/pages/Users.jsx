import { useState } from 'react';
import { api, formatDate, navigate, useLoader } from '../lib';
import { ErrorText, PageHeader, PrefixPicker, RoleBadge } from '../components';

function CreateUser({ me, prefixes, defaultPrefix, onCreated }) {
  const superadmin = me.permissions.createAdmins;
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState(superadmin ? 'admin' : 'user');
  const [prefix, setPrefix] = useState(defaultPrefix || '');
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
          await api('/api/users', {
            json: { username, password, role, prefix: superadmin ? prefix : undefined },
          });
          setUsername('');
          setPassword('');
          onCreated();
        } catch (err) {
          setError(err.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>Add {superadmin ? 'admin or viewer' : 'viewer'}</h2>
      <p className="muted small">
        Admins can upload/delete and add viewers in their folder. Viewers can only watch and download.
      </p>
      <div className="form-grid">
        <div>
          <label>Username</label>
          <input value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} required minLength={3} />
        </div>
        <div>
          <label>Password (8+ characters)</label>
          <input type="text" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
        </div>
        <div>
          <label>Role</label>
          {superadmin ? (
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="admin">Admin (folder manager)</option>
              <option value="user">Viewer (view + download)</option>
            </select>
          ) : (
            <input value="Viewer (view + download)" disabled />
          )}
        </div>
        <div>
          <label>Folder</label>
          {superadmin ? (
            <PrefixPicker me={me} prefixes={prefixes} value={prefix} onChange={setPrefix} allowAll={false} />
          ) : (
            <input value={me.prefix} disabled />
          )}
        </div>
      </div>
      <div className="row">
        <button type="submit" disabled={busy || (superadmin && !prefix)}>
          {busy ? 'Creating…' : 'Create account'}
        </button>
      </div>
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export default function Users({ me, prefixes, params }) {
  const superadmin = me.permissions.viewAllPrefixes;
  const prefix = superadmin ? params.prefix || '' : me.prefix;
  const users = useLoader(
    () => api(`/api/users${superadmin && prefix ? `?prefix=${encodeURIComponent(prefix)}` : ''}`),
    [prefix],
  );

  async function act(fn) {
    users.setError('');
    try {
      await fn();
      await users.reload();
    } catch (err) {
      users.setError(err.message);
    }
  }

  return (
    <>
      <PageHeader title="Users" subtitle={superadmin ? 'Admins and viewers of every folder' : `Accounts in ${me.prefix}/`}>
        <PrefixPicker
          me={me}
          prefixes={prefixes.data}
          value={prefix}
          onChange={(p) => navigate('users', { prefix: p })}
        />
      </PageHeader>
      <ErrorText>{users.error}</ErrorText>
      <div className="card table-card">
        <table>
          <thead>
            <tr>
              <th>Username</th>
              <th>Role</th>
              <th>Folder</th>
              <th>Status</th>
              <th>Last login</th>
              <th>Created by</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {(users.data || []).map((u) => {
              const manageable = u.role !== 'superadmin' && u.id !== me.id && (superadmin || u.role === 'user');
              return (
                <tr key={u.id} className={u.disabled ? 'dim' : ''}>
                  <td>
                    <strong>{u.username}</strong>
                    {u.id === me.id ? <span className="muted small"> (you)</span> : null}
                  </td>
                  <td>
                    <RoleBadge role={u.role} />
                  </td>
                  <td>{u.prefix || 'all'}</td>
                  <td>{u.disabled ? <span className="badge badge-expired">disabled</span> : 'active'}</td>
                  <td className="small">{formatDate(u.lastLoginAt)}</td>
                  <td className="small">{u.createdBy}</td>
                  <td className="actions">
                    {manageable ? (
                      <>
                        <button
                          type="button"
                          className="secondary small-btn"
                          onClick={() => {
                            const password = prompt(`New password for ${u.username} (8+ characters):`);
                            if (password) act(() => api(`/api/users/${u.id}`, { method: 'PATCH', json: { password } }));
                          }}
                        >
                          Reset password
                        </button>
                        <button
                          type="button"
                          className="secondary small-btn"
                          onClick={() =>
                            act(() => api(`/api/users/${u.id}`, { method: 'PATCH', json: { disabled: !u.disabled } }))
                          }
                        >
                          {u.disabled ? 'Enable' : 'Disable'}
                        </button>
                        <button
                          type="button"
                          className="danger small-btn"
                          onClick={() => {
                            if (confirm(`Delete account "${u.username}"?`)) {
                              act(() => api(`/api/users/${u.id}`, { method: 'DELETE' }));
                            }
                          }}
                        >
                          Delete
                        </button>
                      </>
                    ) : null}
                  </td>
                </tr>
              );
            })}
            {users.data && !users.data.length ? (
              <tr>
                <td colSpan={7} className="muted">
                  No accounts yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <CreateUser me={me} prefixes={prefixes.data} defaultPrefix={prefix} onCreated={users.reload} key={prefix} />
    </>
  );
}
