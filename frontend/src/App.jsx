import { useEffect, useState } from 'react';
import { api, navigate, useHashRoute, useLoader } from './lib';
import { ErrorText, RoleBadge } from './components';
import Overview from './pages/Overview';
import Videos from './pages/Videos';
import Images from './pages/Images';
import Users from './pages/Users';
import Tokens from './pages/Tokens';
import Account from './pages/Account';

const NAV = [
  { page: 'overview', label: 'Overview', icon: '▦', show: () => true },
  { page: 'videos', label: 'Videos', icon: '▶', show: () => true },
  { page: 'images', label: 'Images', icon: '◧', show: () => true },
  { page: 'users', label: 'Users', icon: '☺', show: (p) => p.manageUsers },
  { page: 'tokens', label: 'ML tokens', icon: '◈', show: (p) => p.viewTokens },
  { page: 'account', label: 'My account', icon: '⚙', show: () => true },
];

function Login({ onLoggedIn }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="login-page">
      <form
        className="card login-card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            onLoggedIn(await api('/api/auth/login', { json: { username, password } }));
          } catch (err) {
            setError(err.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1>Media dashboard</h1>
        <p className="muted">Sign in with the account your administrator gave you.</p>
        <label>Username</label>
        <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus />
        <label>Password</label>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        <div className="row">
          <button type="submit" disabled={busy}>
            {busy ? 'Signing in...' : 'Sign in'}
          </button>
        </div>
        <ErrorText>{error}</ErrorText>
      </form>
    </div>
  );
}

function Shell({ me, onLogout }) {
  const route = useHashRoute();
  const prefixes = useLoader(() => api('/api/prefixes'), [me.id]);
  const allowed = NAV.filter((n) => n.show(me.permissions));
  const page = allowed.some((n) => n.page === route.page) ? route.page : 'overview';
  const props = { me, prefixes, params: route.params };

  useEffect(() => {
    if (route.page !== page) navigate(page, route.params);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">◆</span> Media
        </div>
        <nav>
          {allowed.map((n) => (
            <a
              key={n.page}
              href={`#/${n.page}${route.params.prefix && n.page !== 'overview' && n.page !== 'account' ? `?prefix=${encodeURIComponent(route.params.prefix)}` : ''}`}
              className={page === n.page ? 'active' : ''}
            >
              <span className="nav-icon">{n.icon}</span>
              {n.label}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="who">
            <strong>{me.username}</strong>
            <RoleBadge role={me.role} />
            <span className="muted small">{me.prefix ? `${me.prefix}/` : 'all folders'}</span>
          </div>
          <a className="link small" href="/api/docs" target="_blank" rel="noreferrer">
            API docs
          </a>
          <button type="button" className="secondary small-btn" onClick={onLogout}>
            Log out
          </button>
        </div>
      </aside>
      <main className="content">
        {page === 'overview' ? <Overview {...props} /> : null}
        {page === 'videos' ? <Videos {...props} key={`v-${route.params.prefix || ''}`} /> : null}
        {page === 'images' ? <Images {...props} key={`i-${route.params.prefix || ''}`} /> : null}
        {page === 'users' ? <Users {...props} /> : null}
        {page === 'tokens' ? <Tokens {...props} key={`t-${route.params.prefix || ''}`} /> : null}
        {page === 'account' ? <Account {...props} /> : null}
      </main>
    </div>
  );
}

export default function App() {
  const [me, setMe] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    api('/api/auth/me')
      .then(setMe)
      .catch(() => setMe(null))
      .finally(() => setReady(true));
  }, []);

  if (!ready) return <p className="muted center">Loading…</p>;
  if (!me) return <Login onLoggedIn={setMe} />;
  return (
    <Shell
      me={me}
      onLogout={async () => {
        await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
        setMe(null);
        window.location.hash = '';
      }}
    />
  );
}
