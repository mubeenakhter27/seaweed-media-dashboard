import { useState } from 'react';
import { api } from '../lib';
import { ErrorText, PageHeader, RoleBadge } from '../components';

export default function Account({ me }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmNext, setConfirmNext] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  return (
    <>
      <PageHeader title="My account" />
      <div className="card">
        <p>
          <strong>{me.username}</strong> <RoleBadge role={me.role} />
        </p>
        <p className="muted">Folder: {me.prefix || 'all folders'}</p>
      </div>
      <form
        className="card narrow"
        onSubmit={async (e) => {
          e.preventDefault();
          setError('');
          setStatus('');
          if (next !== confirmNext) return setError('New passwords do not match');
          try {
            await api('/api/auth/password', { json: { currentPassword: current, newPassword: next } });
            setCurrent('');
            setNext('');
            setConfirmNext('');
            setStatus('Password changed. Other sessions were signed out.');
          } catch (err) {
            setError(err.message);
          }
        }}
      >
        <h2>Change password</h2>
        <label>Current password</label>
        <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
        <label>New password (8+ characters)</label>
        <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={8} required />
        <label>Repeat new password</label>
        <input type="password" value={confirmNext} onChange={(e) => setConfirmNext(e.target.value)} autoComplete="new-password" required />
        <div className="row">
          <button type="submit">Change password</button>
        </div>
        {status ? <div className="status">{status}</div> : null}
        <ErrorText>{error}</ErrorText>
      </form>
    </>
  );
}
