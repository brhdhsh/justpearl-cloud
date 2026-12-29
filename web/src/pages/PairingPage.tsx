import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, errorMessage, type ConnectionView, type PairingCodeInfo } from '../api';
import { formatDateTime, formatDuration, timeAgo, useNow } from '../format';
import { Badge, Card, CardHeader, ConfirmButton, CopyButton, Dot, EmptyState, Icon, Meter, Spinner, useToast } from '../ui';
import type { PageProps } from './pageProps';

interface ActiveCode {
  id: string;
  code: string;
  expiresAt: string;
  createdAt: number;
  spanMs: number;
}

function codeTone(status: PairingCodeInfo['status']): 'green' | 'blue' | 'gray' | 'red' {
  if (status === 'active') return 'green';
  if (status === 'redeemed') return 'blue';
  if (status === 'revoked') return 'red';
  return 'gray';
}

export function PairingPage({ navigate, onUnauthorized }: PageProps) {
  const toast = useToast();
  const now = useNow(500);
  const [deviceName, setDeviceName] = useState('');
  const [creating, setCreating] = useState(false);
  const [active, setActive] = useState<ActiveCode | null>(null);
  const [codes, setCodes] = useState<PairingCodeInfo[]>([]);
  const [devices, setDevices] = useState<ConnectionView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [c, d] = await Promise.all([api<{ codes: PairingCodeInfo[] }>('/api/pairing'), api<{ devices: ConnectionView[] }>('/api/devices')]);
      setCodes(c.codes);
      setDevices(d.devices);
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
    const timer = window.setInterval(() => void load(), 12_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const create = async (e?: FormEvent) => {
    e?.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const res = await api<{ id: string; code: string; expiresAt: string; expiresInSeconds: number }>('/api/pairing/create', {
        method: 'POST',
        body: { deviceName: deviceName.trim() || undefined },
      });
      setActive({ id: res.id, code: res.code, expiresAt: res.expiresAt, createdAt: Date.now(), spanMs: res.expiresInSeconds * 1000 });
      toast('Pairing code created. It works once and expires in 5 minutes.', 'success');
      void load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const revokeCode = async (id: string) => {
    try {
      await api(`/api/pairing/${id}`, { method: 'DELETE' });
      if (active?.id === id) setActive(null);
      toast('Pairing code revoked.', 'success');
      void load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast(errorMessage(err), 'error');
    }
  };

  const revokeDevice = async (device: ConnectionView) => {
    try {
      await api(`/api/pairing/${device.id}`, { method: 'DELETE' });
      toast(`${device.name} revoked and disconnected.`, 'success');
      void load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      toast(errorMessage(err), 'error');
    }
  };

  const remaining = active ? Math.max(0, active.createdAt + active.spanMs - now) : 0;
  const activeExpired = Boolean(active && remaining <= 0);
  const command = active ? `/justpearl pair ${active.code}` : '';

  return (
    <div className="stack">
      {error && <div className="form-error" role="alert">{error}</div>}

      <Card tone="accent" className="pair-card">
        <div className="pair-grid">
          <div>
            <span className="eyebrow">Step 1 · Website</span>
            <h2 className="pair-title">Create a one-time pairing code</h2>
            <p className="card-sub">
              The code is random, single-use and expires after 5 minutes. Anyone with the code can pair a device to your account until it is used or expires, so do not share it.
            </p>
            <form className="pair-form" onSubmit={(e) => void create(e)}>
              <label className="field">
                <span className="label">Device name <em>optional</em></span>
                <input className="input" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={40} placeholder="Blueberry-PC" />
              </label>
              <button type="submit" className="btn btn-primary btn-lg" disabled={creating}>
                {creating ? <Spinner /> : <Icon name="pairing" size={17} />} Create pairing code
              </button>
            </form>
          </div>

          <div className="pair-code-side">
            {!active && (
              <div className="pair-placeholder">
                <span className="pair-placeholder-icon"><Icon name="key" size={28} /></span>
                <strong>No active code on screen</strong>
                <span>Create a code and it appears here with a countdown and the exact mod command.</span>
              </div>
            )}
            {active && !activeExpired && (
              <div className="code-panel">
                <span className="code-label">Pairing code</span>
                <div className="code-display" data-testid="pairing-code">{active.code}</div>
                <div className="code-actions">
                  <CopyButton value={active.code} label="Copy code" />
                  <CopyButton value={command} label="Copy mod command" />
                </div>
                <div className="code-progress">
                  <Meter value={remaining} max={active.spanMs} tone={remaining < 60_000 ? 'warn' : 'good'} />
                  <div className="code-meta">
                    <span><Icon name="clock" size={13} /> Expires in {formatDuration(remaining)}</span>
                    <span>One-time use</span>
                  </div>
                </div>
                <div className="pair-command">
                  <span className="label">Run in Minecraft</span>
                  <code>{command}</code>
                </div>
              </div>
            )}
            {active && activeExpired && (
              <div className="pair-placeholder expired">
                <span className="pair-placeholder-icon"><Icon name="clock" size={28} /></span>
                <strong>This code expired</strong>
                <span>The code can no longer be redeemed. Create a new one to pair your device.</span>
                <button type="button" className="btn btn-sm" onClick={() => setActive(null)}>Dismiss</button>
              </div>
            )}
          </div>
        </div>
      </Card>

      <div className="grid cols-2">
        <Card>
          <CardHeader title="How to pair the Fabric mod" sub="JustPearl Cloud Controller for Minecraft Java Edition 1.21.8 (Fabric)." />
          <ol className="steps">
            <li><span className="step-n">1</span><div><strong>Install the mod</strong><span>Put the JustPearl Cloud Controller jar and Fabric API in your <code>mods</code> folder. See <button type="button" className="link-btn inline" onClick={() => navigate('#/docs')}>Documentation</button>.</span></div></li>
            <li><span className="step-n">2</span><div><strong>Launch Minecraft</strong><span>Start a Fabric 1.21.8 profile. The mod connects to this website's backend.</span></div></li>
            <li><span className="step-n">3</span><div><strong>Redeem the code</strong><span>Run the command shown next to your code. The mod exchanges it once for its own device token.</span></div></li>
            <li><span className="step-n">4</span><div><strong>Watch the connection</strong><span>The device appears under <button type="button" className="link-btn inline" onClick={() => navigate('#/connections')}>Connection Status</button> with live heartbeats.</span></div></li>
          </ol>
          <div className="note-box">
            <Icon name="shield" size={16} />
            <span>Pairing uses HTTPS. The device token is stored in <code>config/justpearl-cloud.json</code> inside your Minecraft game directory and is never shown on this website.</span>
          </div>
        </Card>

        <Card>
          <CardHeader title="Recent pairing codes" sub="Codes are stored as SHA-256 hashes. Only the last two characters are shown." />
          {loading ? (
            <Spinner label="Loading pairing codes…" />
          ) : codes.length === 0 ? (
            <EmptyState icon="key" title="No pairing codes yet" text="Codes you create appear here with their status and expiry time." />
          ) : (
            <div className="row-list">
              {codes.slice(0, 8).map((c) => {
                const status = c.status === 'active' && Date.parse(c.expiresAt) <= now ? 'expired' : c.status;
                return (
                  <div key={c.id} className="item-row">
                    <div className="item-main">
                      <span className="code-hint">••••-{c.hint.slice(-2)}</span>
                      <div>
                        <div className="item-title">Code ending {c.hint.slice(-2)} <Badge tone={codeTone(status)}>{status}</Badge></div>
                        <div className="item-sub">
                          Created {timeAgo(c.createdAt, now)} · {status === 'active' ? `expires ${formatDateTime(c.expiresAt)}` : status === 'redeemed' ? `used ${timeAgo(c.redeemedAt, now)}` : `expired ${timeAgo(c.expiresAt, now)}`}
                        </div>
                      </div>
                    </div>
                    {status === 'active' && (
                      <ConfirmButton danger title="Revoke this pairing code?" confirmLabel="Revoke code" message={<p>The code can no longer be used to pair a device.</p>} onConfirm={() => revokeCode(c.id)}>
                        Revoke
                      </ConfirmButton>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader title="Paired devices" sub="Revoke a device to close its socket and block its token immediately." right={<button type="button" className="btn btn-sm btn-ghost" onClick={() => navigate('#/connections')}>Connection Status <Icon name="external" size={14} /></button>} />
        {devices.length === 0 ? (
          <EmptyState icon="connections" title="No paired devices" text="After a code is redeemed and the mod connects, the device is listed here." />
        ) : (
          <div className="row-list">
            {devices.map((d) => (
              <div key={d.id} className="item-row">
                <div className="item-main">
                  <Dot tone={d.status === 'online' ? 'green' : d.status === 'offline' ? 'gray' : d.status === 'expired' ? 'amber' : 'red'} pulse={d.status === 'online'} />
                  <div>
                    <div className="item-title">{d.name}</div>
                    <div className="item-sub">
                      {d.status === 'online' ? 'Online now' : d.status === 'offline' ? `Offline · last seen ${timeAgo(d.lastSeenAt, now)}` : d.status === 'expired' ? 'Session expired' : `Revoked ${timeAgo(d.revokedAt, now)}`}
                      {' · '}session ends {formatDateTime(d.sessionExpiresAt)}
                    </div>
                  </div>
                </div>
                {!d.revokedAt && (
                  <ConfirmButton danger title={`Disconnect ${d.name}?`} confirmLabel="Disconnect & revoke" message={<p>The device socket closes immediately and the mod must pair again with a new code.</p>} onConfirm={() => revokeDevice(d)}>
                    Disconnect &amp; revoke
                  </ConfirmButton>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
