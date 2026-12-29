import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errorMessage, type AccountsResponse, type AuditEvent, type ConnectionsResponse, type Health } from '../api';
import { humanizeAction, timeAgo } from '../format';
import { Badge, Card, CardHeader, Dot, EmptyState, Icon, Spinner, type IconName } from '../ui';
import type { PageProps } from './pageProps';

interface StatusRow {
  label: string;
  state: 'ok' | 'warn' | 'off' | 'error';
  detail: string;
}

export function DashboardPage({ user, navigate, onUnauthorized }: PageProps) {
  const [health, setHealth] = useState<Health | null>(null);
  const [accounts, setAccounts] = useState<AccountsResponse | null>(null);
  const [conns, setConns] = useState<ConnectionsResponse | null>(null);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [h, a, c, e] = await Promise.all([
        api<Health>('/api/health'),
        api<AccountsResponse>('/api/accounts'),
        api<ConnectionsResponse>('/api/connections'),
        api<{ events: AuditEvent[] }>('/api/auth/events'),
      ]);
      setHealth(h);
      setAccounts(a);
      setConns(c);
      setEvents(e.events.slice(0, 7));
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (loading) return <Spinner label="Loading your dashboard…" />;

  const activeAccounts = accounts?.summary.active ?? 0;
  const totalAccounts = accounts?.summary.total ?? 0;
  const onlineDevices = conns?.summary.online ?? 0;
  const totalDevices = conns?.summary.total ?? 0;

  const statusRows: StatusRow[] = [
    {
      label: 'Website online',
      state: 'ok',
      detail: 'This page loaded from the JustPearl Cloud website.',
    },
    {
      label: 'Backend online',
      state: health?.status === 'ok' ? 'ok' : health ? 'error' : 'error',
      detail: health?.status === 'ok' ? `API health check passed (v${health.version}).` : 'The backend health check did not pass.',
    },
    {
      label: 'Database',
      state: health?.checks.database === 'ok' ? 'ok' : 'error',
      detail: health?.checks.database === 'ok' ? 'SQLite check query succeeded.' : 'Database check failed.',
    },
    {
      label: 'Microsoft sign-in service',
      state: health?.checks.microsoftAuth === 'configured' ? 'ok' : 'off',
      detail: health?.checks.microsoftAuth === 'configured' ? 'Device-code sign-in is configured on the server.' : 'Microsoft sign-in is not configured.',
    },
    {
      label: 'WebSocket service',
      state: health ? 'ok' : 'off',
      detail: `${health?.checks.websocket.onlineDevices ?? 0} device socket(s) connected right now.`,
    },
  ];

  const nextStep: { icon: IconName; title: string; text: string; hash: string; cta: string }[] = [];
  if (totalAccounts === 0) {
    nextStep.push({ icon: 'microsoft', title: 'Link your first Minecraft account', text: 'Sign in with Microsoft to verify a Java or Bedrock account. Tokens stay encrypted on the server.', hash: '#/microsoft', cta: 'Add an account' });
  }
  if (totalDevices === 0) {
    nextStep.push({ icon: 'pairing', title: 'Pair the Fabric mod', text: 'Create a one-time pairing code, then run /justpearl pair <code> in Minecraft 1.21.8 with the mod installed.', hash: '#/pairing', cta: 'Create a pairing code' });
  }
  if ((accounts?.summary.needsAttention ?? 0) > 0) {
    nextStep.push({ icon: 'alert', title: 'Some accounts need attention', text: 'A saved account session expired or needs you to sign in with Microsoft again.', hash: '#/accounts', cta: 'Review accounts' });
  }

  return (
    <div className="stack">
      {error && <div className="form-error" role="alert">{error}</div>}

      <Card tone="accent" className="hero-card">
        <div className="hero-copy">
          <span className="eyebrow">Cloud overview</span>
          <h2>Welcome back, {user.displayName}.</h2>
          <p>Manage Java and Bedrock accounts, keep every session healthy and see which paired devices are actually online.</p>
          <div className="hero-actions">
            <button type="button" className="btn btn-primary" onClick={() => navigate('#/microsoft')}>
              <Icon name="microsoft" size={16} /> Add account
            </button>
            <button type="button" className="btn" onClick={() => navigate('#/pairing')}>
              <Icon name="pairing" size={16} /> Pair device
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => navigate('#/connections')}>
              <Icon name="connections" size={16} /> Connection status
            </button>
          </div>
        </div>
        <div className="hero-orb" aria-hidden>
          <span className="orb orb-a" />
          <span className="orb orb-b" />
          <span className="orb orb-pearl"><Icon name="pearl" size={40} /></span>
        </div>
      </Card>

      <div className="grid cols-4">
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Backend</span><span className="stat-icon"><Icon name="connections" size={17} /></span></div>
          <div className="stat-value">
            {health?.status === 'ok' ? <><Dot tone="green" pulse /> Online</> : <><Dot tone="red" /> {health ? 'Degraded' : 'Unreachable'}</>}
          </div>
          <div className="stat-foot">{health ? `Uptime ${Math.floor(health.uptimeSeconds / 60)} min · v${health.version}` : 'Health check failed'}</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Minecraft accounts</span><span className="stat-icon"><Icon name="accounts" size={17} /></span></div>
          <div className="stat-value">{totalAccounts}</div>
          <div className="stat-foot">
            {activeAccounts} authenticated · {accounts?.summary.java ?? 0} Java · {accounts?.summary.bedrock ?? 0} Bedrock
          </div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Paired devices</span><span className="stat-icon"><Icon name="pairing" size={17} /></span></div>
          <div className="stat-value">{onlineDevices}<span className="stat-dim"> / {totalDevices}</span></div>
          <div className="stat-foot">{onlineDevices > 0 ? 'Online over WebSocket right now' : 'Online devices appear here after a verified heartbeat'}</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Accounts needing action</span><span className="stat-icon"><Icon name="alert" size={17} /></span></div>
          <div className="stat-value">{accounts?.summary.needsAttention ?? 0}</div>
          <div className="stat-foot">{accounts?.summary.needsAttention ? 'Re-authenticate or refresh these accounts' : 'All saved accounts are authenticated'}</div>
        </Card>
      </div>

      {totalAccounts > 0 && (
        <div className="grid cols-2">
          <Card className="account-snapshot">
            <CardHeader
              title="Linked accounts"
              sub="Java and Bedrock profiles verified with Microsoft."
              right={<button type="button" className="btn btn-sm btn-ghost" onClick={() => navigate('#/accounts')}>Manage <Icon name="external" size={14} /></button>}
            />
            <div className="row-list">
              {accounts?.accounts.slice(0, 4).map((a) => (
                <div key={a.id} className="item-row">
                  <div className="item-main">
                    <span className={a.edition === 'java' ? 'edition-avatar java' : 'edition-avatar bedrock'}>{a.edition === 'java' ? 'J' : 'B'}</span>
                    <div>
                      <div className="item-title">{a.profileName ?? 'Unnamed profile'}</div>
                      <div className="item-sub">{a.edition === 'java' ? 'Java Edition' : 'Bedrock Edition'} · {a.gamertag ? `Xbox: ${a.gamertag}` : a.msEmail ?? a.msAccountId}</div>
                    </div>
                  </div>
                  <AccountStatusBadge status={a.authStatus} />
                </div>
              ))}
            </div>
          </Card>
          <Card>
            <CardHeader title="Verified system status" sub="A green dot means the condition was actually checked." />
            <div className="status-list">
              {statusRows.map((row) => (
                <div key={row.label} className="status-row">
                  <Dot tone={row.state === 'ok' ? 'green' : row.state === 'warn' ? 'amber' : 'red'} pulse={row.state === 'ok'} />
                  <div>
                    <div className="status-label">{row.label}</div>
                    <div className="status-detail">{row.detail}</div>
                  </div>
                  <Badge tone={row.state === 'ok' ? 'green' : row.state === 'warn' ? 'amber' : 'red'}>{row.state === 'ok' ? 'Verified' : row.state === 'warn' ? 'Check' : 'Unavailable'}</Badge>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {nextStep.length > 0 && (
        <div className="grid cols-2">
          {nextStep.map((s) => (
            <Card key={s.title} className="next-card">
              <div className="next-icon"><Icon name={s.icon} size={20} /></div>
              <div className="next-copy">
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => navigate(s.hash)}>{s.cta}</button>
            </Card>
          ))}
        </div>
      )}

      <div className="grid cols-2">
        <Card>
          <CardHeader title="Recent activity" sub="Security and account events on your JustPearl Cloud account." right={<button type="button" className="btn btn-sm btn-ghost" onClick={() => navigate('#/security')}>Security <Icon name="external" size={14} /></button>} />
          {events.length === 0 ? (
            <EmptyState icon="clock" title="No activity yet" text="Actions such as signing in, linking accounts and creating pairing codes appear here." />
          ) : (
            <div className="timeline">
              {events.map((ev) => (
                <div key={ev.id} className="timeline-row">
                  <span className="timeline-dot" />
                  <div className="timeline-main">
                    <div className="item-title">{humanizeAction(ev.action)}</div>
                    <div className="item-sub">{ev.detail ? `${ev.detail} · ` : ''}{timeAgo(ev.createdAt)}{ev.ip ? ` · ${ev.ip}` : ''}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="How pairing works" sub="Website and Fabric mod talk through the same API." />
          <ol className="steps">
            <li><span className="step-n">1</span><div><strong>Create a code</strong><span>The website generates a random one-time code that expires after 5 minutes.</span></div></li>
            <li><span className="step-n">2</span><div><strong>Redeem it in Minecraft</strong><span>Run <code>/justpearl pair ABCD-EFGH</code> in a Fabric 1.21.8 client with the mod.</span></div></li>
            <li><span className="step-n">3</span><div><strong>Device connects over WebSocket</strong><span>The mod authenticates with its own device token and sends heartbeats every 25 seconds.</span></div></li>
            <li><span className="step-n">4</span><div><strong>You stay in control</strong><span>Revoke any device at any time from Connection Status. Its socket closes immediately.</span></div></li>
          </ol>
        </Card>
      </div>
    </div>
  );
}

export function AccountStatusBadge({ status }: { status: 'active' | 'expired' | 'reauth_required' | 'error' }) {
  if (status === 'active') return <Badge tone="green" dot>Active</Badge>;
  if (status === 'expired') return <Badge tone="amber" dot>Token expired</Badge>;
  if (status === 'reauth_required') return <Badge tone="red" dot>Re-authenticate</Badge>;
  return <Badge tone="red" dot>Error</Badge>;
}
