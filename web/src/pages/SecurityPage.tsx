import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errorMessage, type Account, type AccountsResponse, type AuditEvent, type SessionInfo } from '../api';
import { formatDateTime, humanizeAction, timeAgo } from '../format';
import { Badge, Card, CardHeader, ConfirmButton, EmptyState, Icon, Spinner, useToast } from '../ui';
import { AccountStatusBadge } from './DashboardPage';
import type { PageProps } from './pageProps';

function browserLabel(ua: string | null): string {
  if (!ua) return 'Unknown client';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : /curl|node|undici/i.test(ua) ? 'API client' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

export function SecurityPage({ navigate, onUnauthorized }: PageProps) {
  const toast = useToast();
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, e, a] = await Promise.all([
        api<{ sessions: SessionInfo[] }>('/api/auth/sessions'),
        api<{ events: AuditEvent[] }>('/api/auth/events'),
        api<AccountsResponse>('/api/accounts'),
      ]);
      setSessions(s.sessions);
      setEvents(e.events.slice(0, 25));
      setAccounts(a.accounts);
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
  }, [load]);

  const revoke = async (session: SessionInfo) => {
    try {
      await api(`/api/auth/sessions/${session.id}`, { method: 'DELETE' });
      if (session.current) {
        onUnauthorized();
        return;
      }
      toast('Session revoked.', 'success');
      void load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast(errorMessage(err), 'error');
    }
  };

  const logoutAll = async () => {
    try {
      await api('/api/auth/logout-all', { method: 'POST' });
      toast('All sessions were signed out.', 'success');
      onUnauthorized();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast(errorMessage(err), 'error');
    }
  };

  if (loading) return <Spinner label="Loading security overview…" />;

  const healthyAccounts = accounts.filter((a) => a.authStatus === 'active').length;
  const attention = accounts.filter((a) => a.authStatus !== 'active');

  return (
    <div className="stack">
      {error && <div className="form-error" role="alert">{error}</div>}

      <div className="grid cols-4">
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Active sessions</span><span className="stat-icon"><Icon name="accounts" size={17} /></span></div>
          <div className="stat-value">{sessions.length}</div>
          <div className="stat-foot">Signed-in browsers for your user</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Account tokens</span><span className="stat-icon green"><Icon name="shield" size={17} /></span></div>
          <div className="stat-value">{healthyAccounts}<span className="stat-dim"> / {accounts.length}</span></div>
          <div className="stat-foot">Accounts with an active verified session</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Token encryption</span><span className="stat-icon"><Icon name="key" size={17} /></span></div>
          <div className="stat-value small-value">AES-256-GCM</div>
          <div className="stat-foot">Access, refresh, XSTS tokens and Bedrock chains</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Transport</span><span className="stat-icon"><Icon name="connections" size={17} /></span></div>
          <div className="stat-value small-value">{window.location.protocol === 'https:' ? 'HTTPS / WSS' : 'Local HTTP'}</div>
          <div className="stat-foot">{window.location.protocol === 'https:' ? 'TLS is active for this page and its API calls' : 'Production on Altare serves HTTPS automatically'}</div>
        </Card>
      </div>

      <div className="grid cols-2">
        <Card>
          <CardHeader
            title="Active website sessions"
            sub="Each sign-in creates its own session. Revoke any session you do not recognise."
            right={
              <ConfirmButton
                danger
                title="Sign out everywhere?"
                confirmLabel="Sign out all sessions"
                message={<p>Every browser session for your account is revoked, including this one. You must sign in again.</p>}
                onConfirm={logoutAll}
              >
                Sign out everywhere
              </ConfirmButton>
            }
          />
          <div className="row-list">
            {sessions.map((s) => (
              <div key={s.id} className="item-row">
                <div className="item-main">
                  <span className="session-icon"><Icon name="accounts" size={17} /></span>
                  <div>
                    <div className="item-title">
                      {browserLabel(s.userAgent)} {s.current && <Badge tone="green" dot>This session</Badge>}
                    </div>
                    <div className="item-sub">
                      IP {s.ip ?? 'unknown'} · signed in {timeAgo(s.createdAt)} · last active {s.lastSeenAt ? timeAgo(s.lastSeenAt) : '—'} · expires {formatDateTime(s.expiresAt)}
                    </div>
                  </div>
                </div>
                <ConfirmButton
                  danger
                  title={s.current ? 'Sign out this session?' : 'Revoke this session?'}
                  confirmLabel={s.current ? 'Sign out' : 'Revoke session'}
                  message={s.current ? <p>You will be signed out of this browser right away.</p> : <p>That browser must sign in again before it can use JustPearl Cloud.</p>}
                  onConfirm={() => revoke(s)}
                >
                  {s.current ? 'Sign out' : 'Revoke'}
                </ConfirmButton>
              </div>
            ))}
          </div>
          <div className="note-box compact">
            <Icon name="shield" size={15} />
            <span>Session cookies are <code>HttpOnly</code>, <code>SameSite=Lax</code> and <code>Secure</code> over HTTPS. Only a SHA-256 hash of each session token is stored.</span>
          </div>
        </Card>

        <Card>
          <CardHeader title="Linked account session health" sub="Minecraft tokens expire. Refresh or re-authenticate before they lapse." />
          {accounts.length === 0 ? (
            <EmptyState icon="accounts" title="No linked accounts" text="Link a Java or Bedrock account to see its session health here." />
          ) : (
            <div className="row-list">
              {accounts.map((a) => (
                <div key={a.id} className="item-row">
                  <div className="item-main">
                    <div>
                      <div className="item-title">{a.profileName ?? 'Unnamed profile'} <span className="muted">· {a.edition === 'java' ? 'Java' : 'Bedrock'}</span></div>
                      <div className="item-sub">
                        Token {a.tokenExpiresAt ? (a.tokenExpired ? `expired ${timeAgo(a.tokenExpiresAt)}` : `valid until ${formatDateTime(a.tokenExpiresAt)}`) : 'has no expiry data'}
                      </div>
                    </div>
                  </div>
                  <AccountStatusBadge status={a.authStatus} />
                </div>
              ))}
            </div>
          )}
          {attention.length > 0 && (
            <div className="form-error attention-box">
              <strong>{attention.length} account(s) need action.</strong> Open Accounts and choose Refresh token or Re-authenticate.
              <button type="button" className="btn btn-sm" onClick={() => navigate('#/accounts')}>Open Accounts</button>
            </div>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader title="Security and account events" sub="The last 25 actions recorded for your user in the audit log." />
        {events.length === 0 ? (
          <EmptyState icon="shield" title="No events yet" text="Sign-ins, account changes and pairing actions are recorded here." />
        ) : (
          <div className="timeline">
            {events.map((ev) => (
              <div key={ev.id} className="timeline-row">
                <span className="timeline-dot" />
                <div className="timeline-main">
                  <div className="item-title">{humanizeAction(ev.action)}</div>
                  <div className="item-sub">
                    {ev.detail ? <code>{ev.detail}</code> : 'No extra detail'} · {formatDateTime(ev.createdAt)}{ev.ip ? ` · ${ev.ip}` : ''}
                  </div>
                </div>
                <span className="muted small">{timeAgo(ev.createdAt)}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
