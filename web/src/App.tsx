import { useCallback, useEffect, useState } from 'react';
import { api, type Health, type User } from './api';
import { cx, Dot, Icon, Spinner, type IconName } from './ui';
import { AuthPage } from './pages/AuthPage';
import { DashboardPage } from './pages/DashboardPage';
import { AccountsPage } from './pages/AccountsPage';
import { MicrosoftPage } from './pages/MicrosoftPage';
import { ConnectionsPage } from './pages/ConnectionsPage';
import { PairingPage } from './pages/PairingPage';
import { SettingsPage } from './pages/SettingsPage';
import { SecurityPage } from './pages/SecurityPage';
import { AdminPage } from './pages/AdminPage';
import { DocsPage } from './pages/DocsPage';
import { initials } from './format';
import type { PageProps } from './pages/pageProps';

const ROUTES = ['dashboard', 'accounts', 'microsoft', 'connections', 'pairing', 'settings', 'security', 'admin', 'docs'] as const;
type Route = (typeof ROUTES)[number];

const META: Record<Route, { title: string; sub: string }> = {
  dashboard: { title: 'Dashboard', sub: 'Your accounts, authentication and device connections at a glance.' },
  accounts: { title: 'Accounts', sub: 'Minecraft Java and Bedrock accounts linked through Microsoft.' },
  microsoft: { title: 'Microsoft Authentication', sub: 'Official device-code sign-in with Xbox Live, entitlement and profile checks.' },
  connections: { title: 'Connection Status', sub: 'Live state of every paired Minecraft device.' },
  pairing: { title: 'Pairing', sub: 'Create one-time codes for the JustPearl Cloud Controller mod.' },
  settings: { title: 'Settings', sub: 'Profile, password and account controls.' },
  security: { title: 'Security', sub: 'Sessions, token storage and recent security events.' },
  admin: { title: 'Admin Dashboard', sub: 'Protected platform metrics, resources and diagnostics.' },
  docs: { title: 'Documentation', sub: 'Install the mod, pair devices and understand each status signal.' },
};

interface View {
  route: Route;
  params: Record<string, string>;
  raw: string;
}

function parseHash(): View {
  const raw = window.location.hash || '#/dashboard';
  const clean = raw.replace(/^#\/?/, '');
  const [pathPart, queryPart = ''] = clean.split('?');
  const route = (ROUTES as readonly string[]).includes(pathPart) ? (pathPart as Route) : 'dashboard';
  const params: Record<string, string> = {};
  new URLSearchParams(queryPart).forEach((value, key) => {
    params[key] = value;
  });
  return { route, params, raw };
}

const NAV: Array<{ label: string; items: Array<{ route: Route; label: string; icon: IconName }> }> = [
  {
    label: 'Overview',
    items: [
      { route: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
      { route: 'accounts', label: 'Accounts', icon: 'accounts' },
      { route: 'microsoft', label: 'Microsoft Auth', icon: 'microsoft' },
    ],
  },
  {
    label: 'Devices',
    items: [
      { route: 'connections', label: 'Connection Status', icon: 'connections' },
      { route: 'pairing', label: 'Pairing', icon: 'pairing' },
    ],
  },
  {
    label: 'System',
    items: [
      { route: 'settings', label: 'Settings', icon: 'settings' },
      { route: 'security', label: 'Security', icon: 'security' },
      { route: 'admin', label: 'Admin Dashboard', icon: 'admin' },
      { route: 'docs', label: 'Documentation', icon: 'docs' },
    ],
  },
];

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cx('brand', compact && 'brand-compact')}>
      <span className="brand-mark"><Icon name="pearl" size={22} /></span>
      <span className="brand-text">
        <strong>JUSTPEARL</strong>
        <small>CLOUD 1.0</small>
      </span>
    </div>
  );
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [view, setView] = useState<View>(() => parseHash());
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState(false);

  useEffect(() => {
    const onHash = () => setView(parseHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    let alive = true;
    api<{ user: User }>('/api/auth/me')
      .then((res) => {
        if (alive) setUser(res.user);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setBooting(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const checkHealth = useCallback(async () => {
    try {
      const h = await api<Health>('/api/health');
      setHealth(h);
      setHealthError(false);
    } catch {
      setHealthError(true);
    }
  }, []);

  useEffect(() => {
    void checkHealth();
    const timer = window.setInterval(() => void checkHealth(), 30_000);
    return () => window.clearInterval(timer);
  }, [checkHealth]);

  const navigate = useCallback((hash: string) => {
    if (window.location.hash === hash) setView(parseHash());
    else window.location.hash = hash;
    setSidebarOpen(false);
    window.scrollTo({ top: 0 });
  }, []);

  const onUnauthorized = useCallback(() => {
    setUser(null);
    setView({ route: 'dashboard', params: {}, raw: '#/dashboard' });
    if (window.location.hash !== '#/dashboard') window.location.hash = '#/dashboard';
  }, []);

  const logout = async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      /* the local session is cleared either way */
    }
    setUser(null);
    navigate('#/dashboard');
  };

  if (booting) {
    return (
      <div className="boot-screen">
        <Brand />
        <Spinner label="Checking your session…" />
      </div>
    );
  }

  const meta = META[view.route];

  // Admin dashboard is reachable without a normal user session; it has its own admin key login.
  if (!user && view.route === 'admin') {
    return (
      <div className="standalone">
        <header className="standalone-head">
          <Brand />
          <button type="button" className="btn btn-sm" onClick={() => navigate('#/dashboard')}>
            Back to website
          </button>
        </header>
        <main className="standalone-main">
          <div className="page-head">
            <div>
              <h1 className="page-title">{meta.title}</h1>
              <p className="page-sub">{meta.sub}</p>
            </div>
          </div>
          <AdminPage standalone onBack={() => navigate('#/dashboard')} />
        </main>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthPage
        onAuthed={(u) => {
          setUser(u);
          if (view.route === 'admin') navigate('#/dashboard');
        }}
        onAdmin={() => navigate('#/admin')}
      />
    );
  }

  const pageProps: PageProps = {
    user,
    params: view.params,
    navigate,
    onUnauthorized,
    onUserUpdated: setUser,
  };

  let page: React.ReactNode;
  switch (view.route) {
    case 'accounts':
      page = <AccountsPage {...pageProps} />;
      break;
    case 'microsoft':
      page = <MicrosoftPage key={view.raw} {...pageProps} />;
      break;
    case 'connections':
      page = <ConnectionsPage {...pageProps} />;
      break;
    case 'pairing':
      page = <PairingPage {...pageProps} />;
      break;
    case 'settings':
      page = <SettingsPage {...pageProps} />;
      break;
    case 'security':
      page = <SecurityPage {...pageProps} />;
      break;
    case 'admin':
      page = <AdminPage onBack={() => navigate('#/dashboard')} />;
      break;
    case 'docs':
      page = <DocsPage {...pageProps} />;
      break;
    case 'dashboard':
    default:
      page = <DashboardPage {...pageProps} />;
      break;
  }

  const backendPill = health?.status === 'ok'
    ? { tone: 'green' as const, text: 'Backend online' }
    : health
      ? { tone: 'red' as const, text: 'Backend degraded' }
      : healthError
        ? { tone: 'red' as const, text: 'Backend unreachable' }
        : { tone: 'gray' as const, text: 'Checking backend' };

  return (
    <div className="app-shell">
      {sidebarOpen && <div className="sidebar-backdrop" onClick={() => setSidebarOpen(false)} aria-hidden />}
      <aside className={cx('sidebar', sidebarOpen && 'open')}>
        <div className="sidebar-top">
          <Brand />
          <button type="button" className="btn btn-ghost btn-icon sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu">
            <Icon name="close" size={18} />
          </button>
        </div>
        <nav className="nav" aria-label="Main navigation">
          {NAV.map((group) => (
            <div key={group.label} className="nav-group">
              <div className="nav-label">{group.label}</div>
              {group.items.map((item) => (
                <button
                  key={item.route}
                  type="button"
                  className={cx('nav-item', view.route === item.route && 'active')}
                  onClick={() => navigate(`#/${item.route}`)}
                  aria-current={view.route === item.route ? 'page' : undefined}
                >
                  <Icon name={item.icon} size={18} />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="user-chip">
            <span className="avatar">{initials(user.displayName)}</span>
            <span className="user-chip-text">
              <strong>{user.displayName}</strong>
              <small>{user.email}</small>
            </span>
          </div>
          <button type="button" className="btn btn-sm btn-block" onClick={() => void logout()} title="Sign out">
            <Icon name="logout" size={15} /> Sign out
          </button>
        </div>
      </aside>

      <main className="main">
        <div className="topbar">
          <div className="topbar-left">
            <button type="button" className="btn btn-ghost btn-icon menu-btn" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
              <Icon name="menu" size={20} />
            </button>
            <div>
              <h1 className="page-title">{meta.title}</h1>
              <p className="page-sub">{meta.sub}</p>
            </div>
          </div>
          <div className="topbar-right">
            <span className={cx('pill', `pill-${backendPill.tone}`)} title={health ? `API ${health.status} · checked ${new Date(health.time).toLocaleTimeString()}` : 'Health check pending'}>
              <Dot tone={backendPill.tone} pulse={backendPill.tone === 'green'} /> {backendPill.text}
            </span>
          </div>
        </div>
        <div className="page-body" key={view.route}>{page}</div>
      </main>
    </div>
  );
}
