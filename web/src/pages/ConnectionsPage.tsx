import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errorMessage, type ConnectionsResponse, type ConnectionView } from '../api';
import { formatDateTime, formatDuration, humanizeEvent, timeAgo, useNow } from '../format';
import { Badge, Card, CardHeader, ConfirmButton, Dot, EmptyState, Icon, Spinner, useToast, type IconName } from '../ui';
import type { PageProps } from './pageProps';

function statusTone(status: ConnectionView['status']): 'green' | 'gray' | 'red' | 'amber' {
  if (status === 'online') return 'green';
  if (status === 'offline') return 'gray';
  if (status === 'expired') return 'amber';
  return 'red';
}

function eventIcon(type: string): { icon: IconName; tone: string } {
  if (type === 'connected') return { icon: 'connections', tone: 'green' };
  if (type === 'pair_redeemed') return { icon: 'pairing', tone: 'blue' };
  if (type === 'revoked' || type === 'disconnected') return { icon: 'close', tone: 'red' };
  if (type === 'heartbeat_timeout' || type === 'session_expired') return { icon: 'clock', tone: 'amber' };
  return { icon: 'pearl', tone: 'gray' };
}

export function ConnectionsPage({ navigate, onUnauthorized }: PageProps) {
  const toast = useToast();
  const [data, setData] = useState<ConnectionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const now = useNow(5000);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const res = await api<ConnectionsResponse>('/api/connections');
      setData(res);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(errorMessage(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 10_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const revoke = async (device: ConnectionView) => {
    try {
      await api(`/api/pairing/${device.id}`, { method: 'DELETE' });
      toast(`${device.name} revoked. Its session token can no longer connect.`, 'success');
      void load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast(errorMessage(err), 'error');
    }
  };

  if (loading) return <Spinner label="Loading connection status…" />;

  const summary = data?.summary ?? { total: 0, online: 0, offline: 0, revoked: 0, expired: 0 };
  const deviceName = (id: string | null) => data?.connections.find((c) => c.id === id)?.name ?? 'Device';

  return (
    <div className="stack">
      {error && <div className="form-error" role="alert">{error}</div>}

      <div className="grid cols-4">
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Online now</span><span className="stat-icon green"><Icon name="connections" size={17} /></span></div>
          <div className="stat-value"><Dot tone={summary.online > 0 ? 'green' : 'gray'} pulse={summary.online > 0} /> {summary.online}</div>
          <div className="stat-foot">Verified WebSocket sessions with recent heartbeats</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Offline</span><span className="stat-icon"><Icon name="clock" size={17} /></span></div>
          <div className="stat-value">{summary.offline}</div>
          <div className="stat-foot">Paired and valid, but no live socket right now</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Expired sessions</span><span className="stat-icon amber"><Icon name="alert" size={17} /></span></div>
          <div className="stat-value">{summary.expired}</div>
          <div className="stat-foot">Device session lifetime ended — pair again</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Revoked</span><span className="stat-icon red"><Icon name="close" size={17} /></span></div>
          <div className="stat-value">{summary.revoked}</div>
          <div className="stat-foot">Disconnected and blocked from reconnecting</div>
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Paired devices"
          sub="Status comes from real WebSocket state, not from the last known value in the database."
          right={
            <div className="inline-actions">
              <button type="button" className="btn btn-sm" onClick={() => void load(true)} disabled={refreshing}>
                {refreshing ? <Spinner /> : <Icon name="refresh" size={15} />} Refresh
              </button>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => navigate('#/pairing')}>
                <Icon name="plus" size={15} /> Pair device
              </button>
            </div>
          }
        />
        {(!data || data.connections.length === 0) ? (
          <EmptyState
            icon="connections"
            title="No paired devices yet"
            text="Create a one-time pairing code, then redeem it in Minecraft with /justpearl pair <code>. The device appears here as soon as it connects."
            action={<button type="button" className="btn btn-primary" onClick={() => navigate('#/pairing')}>Create pairing code</button>}
          />
        ) : (
          <div className="row-list">
            {data.connections.map((c) => (
              <div key={c.id} className="device-card">
                <div className="device-head">
                  <div className="item-main">
                    <span className={c.online ? 'device-icon online' : 'device-icon'}><Icon name="connections" size={19} /></span>
                    <div>
                      <div className="item-title">{c.name}</div>
                      <div className="item-sub">
                        {c.loader ?? 'fabric'} · mod {c.modVersion ?? 'unknown'} · Minecraft {c.minecraftVersion ?? 'unknown'}
                      </div>
                    </div>
                  </div>
                  <Badge tone={statusTone(c.status)} dot>
                    {c.status === 'online' ? 'Online' : c.status === 'offline' ? 'Offline' : c.status === 'expired' ? 'Session expired' : 'Revoked'}
                  </Badge>
                </div>
                <dl className="detail-grid compact">
                  <div><dt>Paired</dt><dd>{formatDateTime(c.pairedAt)}</dd></div>
                  <div><dt>Connected since</dt><dd>{c.connectedAt ? `${formatDateTime(c.connectedAt)} (${formatDuration(now - Date.parse(c.connectedAt))})` : '—'}</dd></div>
                  <div><dt>Last communication</dt><dd>{c.lastSeenAt ? `${timeAgo(c.lastSeenAt, now)} · ${formatDateTime(c.lastSeenAt)}` : 'Never'}</dd></div>
                  <div>
                    <dt>Session expires</dt>
                    <dd>{formatDateTime(c.sessionExpiresAt)} {c.sessionExpired ? <span className="inline-warn">· expired</span> : <span className="muted">· in {formatDuration(Date.parse(c.sessionExpiresAt) - now)}</span>}</dd>
                  </div>
                  <div><dt>Game state</dt><dd>{c.online ? (c.live ? (c.live.inGame ? `In game as ${c.live.player ?? 'player'}` : 'Connected, not in a world') : 'Connected') : '—'}</dd></div>
                  <div><dt>Device ID</dt><dd className="mono">{c.id}</dd></div>
                </dl>
                {c.status !== 'online' && c.disconnectReason && (
                  <div className="device-reason"><Icon name="clock" size={14} /> Last disconnect reason: <code>{c.disconnectReason}</code></div>
                )}
                <div className="device-foot">
                  <div className="item-actions">
                    {c.revokedAt ? (
                      <Badge tone="red">Revoked {timeAgo(c.revokedAt, now)}</Badge>
                    ) : (
                      <ConfirmButton
                        danger
                        title={`Disconnect ${c.name}?`}
                        confirmLabel="Disconnect & revoke"
                        message={<p>This closes the device's WebSocket immediately and revokes its session token. The mod must pair again with a new code to reconnect.</p>}
                        onConfirm={() => revoke(c)}
                      >
                        <Icon name="close" size={15} /> Disconnect &amp; revoke
                      </ConfirmButton>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Connection events" sub="The last 40 pairing, connect, disconnect and revoke events for your devices." />
        {(!data || data.events.length === 0) ? (
          <EmptyState icon="clock" title="No connection events yet" text="Events appear when a pairing code is redeemed and when the mod connects or disconnects." />
        ) : (
          <div className="timeline">
            {data.events.map((ev) => {
              const meta = eventIcon(ev.type);
              return (
                <div key={ev.id} className="timeline-row">
                  <span className={`event-icon ${meta.tone}`}><Icon name={meta.icon} size={14} /></span>
                  <div className="timeline-main">
                    <div className="item-title">{humanizeEvent(ev.type)} <span className="muted">· {deviceName(ev.deviceId)}</span></div>
                    <div className="item-sub">{ev.detail ? <code>{ev.detail}</code> : 'No extra detail'} · {formatDateTime(ev.createdAt)}</div>
                  </div>
                  <span className="muted small">{timeAgo(ev.createdAt, now)}</span>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
