import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, errorMessage, type AdminStatus } from '../api';
import { formatBytes, formatDateTime, formatDuration, humanizeAction, timeAgo } from '../format';
import { Badge, Card, CardHeader, EmptyState, Icon, Meter, Spinner, useToast } from '../ui';

interface AdminAuditEvent {
  id: number;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  detail: string | null;
  ip: string | null;
  createdAt: string;
}

interface Props {
  standalone?: boolean;
  onBack: () => void;
}

export function AdminPage({ standalone, onBack }: Props) {
  const toast = useToast();
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [audit, setAudit] = useState<AdminAuditEvent[]>([]);
  const [checking, setChecking] = useState(true);
  const [adminKey, setAdminKey] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, a] = await Promise.all([api<AdminStatus>('/api/admin/status'), api<{ events: AdminAuditEvent[] }>('/api/admin/audit')]);
      setStatus(s);
      setAudit(a.events.slice(0, 15));
      setLoadError(null);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setStatus(null);
        return false;
      }
      setLoadError(errorMessage(err));
      return false;
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!status) return;
    const timer = window.setInterval(() => void load(), 15_000);
    return () => window.clearInterval(timer);
  }, [status, load]);

  const login = async (e: FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    if (!adminKey) {
      setLoginError('Enter the admin key.');
      return;
    }
    setLoginBusy(true);
    try {
      await api('/api/admin/login', { method: 'POST', body: { adminKey } });
      setAdminKey('');
      await load();
      toast('Admin session started.', 'success');
    } catch (err) {
      setLoginError(errorMessage(err));
    } finally {
      setLoginBusy(false);
    }
  };

  const logout = async () => {
    try {
      await api('/api/admin/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    setStatus(null);
    setAudit([]);
    toast('Admin session ended.', 'info');
  };

  const downloadBackup = async () => {
    setBackupBusy(true);
    try {
      const res = await fetch('/api/admin/backup', { credentials: 'same-origin' });
      if (!res.ok) {
        let message = `Backup failed (HTTP ${res.status}).`;
        try {
          const data = (await res.json()) as { error?: { message?: string } };
          if (data.error?.message) message = data.error.message;
        } catch {
          /* ignore */
        }
        if (res.status === 401) setStatus(null);
        throw new Error(message);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition') ?? '';
      const match = /filename="?([^";]+)"?/i.exec(disposition);
      const fileName = match?.[1] ?? 'justpearl-backup.db';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast('Database backup created and downloaded.', 'success');
      void load();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBackupBusy(false);
    }
  };

  if (checking) return <Spinner label="Checking admin session…" />;

  if (!status) {
    return (
      <div className="admin-login-wrap">
        <Card className="admin-login-card">
          <div className="admin-login-head">
            <span className="admin-lock"><Icon name="admin" size={24} /></span>
            <div>
              <h2>Admin sign-in</h2>
              <p className="card-sub">The admin dashboard has its own session, separate from website users. It requires the server's <code>ADMIN_KEY</code>.</p>
            </div>
          </div>
          <form className="form-stack" onSubmit={(e) => void login(e)}>
            <label className="field">
              <span className="label">Admin key</span>
              <input className="input" type="password" value={adminKey} onChange={(e) => setAdminKey(e.target.value)} autoComplete="off" placeholder="ADMIN_KEY value" />
            </label>
            {loginError && <div className="form-error" role="alert">{loginError}</div>}
            {loadError && !loginError && <div className="form-error" role="alert">{loadError}</div>}
            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={loginBusy}>
              {loginBusy ? <Spinner /> : <Icon name="admin" size={17} />} Sign in as admin
            </button>
          </form>
          <div className="note-box compact">
            <Icon name="shield" size={15} />
            <span>Admin access shows counts, resources, deployment data and error messages. It never shows Microsoft or Minecraft tokens.</span>
          </div>
          {standalone && (
            <button type="button" className="btn btn-ghost btn-block" onClick={onBack}>← Back to website sign-in</button>
          )}
        </Card>
      </div>
    );
  }

  const t = status.totals;
  const r = status.resources;
  const s = status.storage;
  const memPct = Math.min(100, (r.rssBytes / s.limits.altareFreeMemoryBytes) * 100);
  const diskPct = Math.min(100, (s.dataDirBytes / s.limits.altareFreeDiskBytes) * 100);
  const cpuPct = Math.min(100, (r.cpuPercent / s.limits.altareFreeCpuPercent) * 100);

  return (
    <div className="stack">
      {loadError && <div className="form-error" role="alert">{loadError}</div>}

      <Card className="toolbar-card">
        <div className="toolbar">
          <div className="toolbar-chips">
            <Badge tone={status.backend.apiHealth === 'ok' ? 'green' : 'red'} dot>API health: {status.backend.apiHealth}</Badge>
            <Badge tone="blue">Uptime {formatDuration(status.backend.uptimeSeconds * 1000)}</Badge>
            <Badge tone="gray">Updated {new Date(status.generatedAt).toLocaleTimeString()}</Badge>
            <Badge tone={status.deployment.platform === 'altare' ? 'green' : 'gray'}>{status.deployment.platform === 'altare' ? 'Altare App Hosting' : 'Local deployment'}</Badge>
          </div>
          <div className="toolbar-actions">
            <button type="button" className="btn btn-sm" onClick={() => void load()}><Icon name="refresh" size={15} /> Refresh</button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void downloadBackup()} disabled={backupBusy}>
              {backupBusy ? <Spinner /> : <Icon name="download" size={15} />} Backup database
            </button>
            <button type="button" className="btn btn-sm" onClick={() => void logout()}><Icon name="logout" size={15} /> Admin logout</button>
          </div>
        </div>
      </Card>

      <div className="grid cols-4">
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Registered users</span><span className="stat-icon"><Icon name="accounts" size={17} /></span></div>
          <div className="stat-value">{t.registeredUsers}</div>
          <div className="stat-foot">{t.activeWebSessions} active website session(s) · {t.activeAdminSessions} admin session(s)</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Minecraft accounts</span><span className="stat-icon"><Icon name="microsoft" size={17} /></span></div>
          <div className="stat-value">{t.authenticatedAccounts}<span className="stat-dim"> / {t.accounts}</span></div>
          <div className="stat-foot">Authenticated · {t.accountsByEdition.java} Java · {t.accountsByEdition.bedrock} Bedrock · {t.accountsNeedingAttention} need attention</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Paired devices</span><span className="stat-icon green"><Icon name="connections" size={17} /></span></div>
          <div className="stat-value">{t.pairedDevices}</div>
          <div className="stat-foot">{t.onlineDevices} online now · {t.devicesRevoked} revoked · {t.devicesExpired} expired · {t.devicesTotal} total</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Backend uptime</span><span className="stat-icon"><Icon name="clock" size={17} /></span></div>
          <div className="stat-value small-value">{formatDuration(status.backend.uptimeSeconds * 1000)}</div>
          <div className="stat-foot">Process {status.backend.nodeVersion} · started {formatDateTime(status.backend.startedAt)}</div>
        </Card>
      </div>

      <div className="grid cols-2">
        <Card>
          <CardHeader title="Resources" sub="Live process measurements against the Altare Always Free team pool." />
          <div className="meter-row">
            <div className="meter-head"><span>Process memory (RSS)</span><span>{formatBytes(r.rssBytes)} / {formatBytes(s.limits.altareFreeMemoryBytes)}</span></div>
            <Meter value={r.rssBytes} max={s.limits.altareFreeMemoryBytes} tone={memPct > 85 ? 'warn' : 'good'} />
            <div className="meter-foot">Heap {formatBytes(r.heapUsedBytes)} of {formatBytes(r.heapTotalBytes)} · external {formatBytes(r.externalBytes)}</div>
          </div>
          <div className="meter-row">
            <div className="meter-head"><span>Disk usage (data directory)</span><span>{formatBytes(s.dataDirBytes)} / {formatBytes(s.limits.altareFreeDiskBytes)}</span></div>
            <Meter value={s.dataDirBytes} max={s.limits.altareFreeDiskBytes} tone={diskPct > 85 ? 'warn' : 'good'} />
            <div className="meter-foot">Database {formatBytes(s.databaseBytes)} · WAL {formatBytes(s.walBytes)}</div>
          </div>
          <div className="meter-row">
            <div className="meter-head"><span>CPU (average since start)</span><span>{r.cpuPercent}% / {s.limits.altareFreeCpuPercent}%</span></div>
            <Meter value={r.cpuPercent} max={s.limits.altareFreeCpuPercent} tone={cpuPct > 85 ? 'warn' : 'good'} />
            <div className="meter-foot">{r.cpuCount} host CPU(s) · load average {r.loadAverage.join(' / ')} · host memory free {formatBytes(r.systemFreeMemoryBytes)} of {formatBytes(r.systemTotalMemoryBytes)}</div>
          </div>
        </Card>

        <Card>
          <CardHeader title="Deployment" sub="Runtime and hosting configuration reported by the server." />
          <dl className="detail-grid">
            <div><dt>Platform</dt><dd>{status.deployment.platform === 'altare' ? 'Altare App Hosting (Always Free)' : 'Local / self-hosted process'}</dd></div>
            <div><dt>Environment</dt><dd>{status.deployment.environment}</dd></div>
            <div><dt>Version</dt><dd>{status.backend.version} · Node {status.backend.nodeVersion}</dd></div>
            <div><dt>Public URL</dt><dd>{status.deployment.publicUrl ? <a className="link" href={status.deployment.publicUrl} target="_blank" rel="noopener noreferrer">{status.deployment.publicUrl}</a> : '—'}</dd></div>
            <div><dt>Git commit</dt><dd className="mono">{status.deployment.gitCommit ? status.deployment.gitCommit.slice(0, 12) : '—'} {status.deployment.gitBranch ? `(${status.deployment.gitBranch})` : ''}</dd></div>
            <div><dt>Health check path</dt><dd className="mono">{status.deployment.healthCheckPath}</dd></div>
            <div><dt>Sleep policy</dt><dd>{status.deployment.sleepPolicy}</dd></div>
            <div><dt>Last backup</dt><dd>{status.deployment.lastBackupAt ? `${formatDateTime(status.deployment.lastBackupAt)} · ${status.deployment.backupCount} kept` : 'No backup yet'}</dd></div>
          </dl>
          <div className="note-box compact">
            <Icon name="shield" size={15} />
            <span>{status.microsoft.tokenStorage}. Device-code flow: <code>{status.microsoft.flow}</code>, client ending <code>{status.microsoft.clientIdTail}</code>.</span>
          </div>
        </Card>
      </div>

      <div className="grid cols-2">
        <Card>
          <CardHeader title="Recent errors" sub="Server-side failures recorded in the last 100 error log entries (newest 15 shown)." right={<Badge tone={status.recentErrors.length ? 'amber' : 'green'}>{status.recentErrors.length ? `${status.recentErrors.length} shown` : 'None'}</Badge>} />
          {status.recentErrors.length === 0 ? (
            <EmptyState icon="check" title="No server errors recorded" text="Authentication failures are listed here when Microsoft, Xbox Live or Minecraft reject a step, or when an unexpected server error occurs." />
          ) : (
            <div className="row-list">
              {status.recentErrors.map((e) => (
                <div key={e.id} className="error-row">
                  <div className="error-row-head">
                    <Badge tone="red">{e.source}</Badge>
                    <span className="muted small">{formatDateTime(e.createdAt)} · {timeAgo(e.createdAt)}</span>
                  </div>
                  <div className="error-row-msg">{e.message}</div>
                  {e.detail && <div className="error-row-detail">{e.detail}</div>}
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title="Backups &amp; storage" sub="Backups are consistent SQLite snapshots stored in the data directory." />
          <dl className="detail-grid compact">
            <div><dt>Database file</dt><dd>{formatBytes(s.databaseBytes)}</dd></div>
            <div><dt>WAL journal</dt><dd>{formatBytes(s.walBytes)}</dd></div>
            <div><dt>Data directory</dt><dd>{formatBytes(s.dataDirBytes)}</dd></div>
            <div><dt>Backups kept</dt><dd>{s.backups.length} of 5</dd></div>
          </dl>
          {s.backups.length === 0 ? (
            <EmptyState icon="download" title="No backups yet" text="Use “Backup database” above. The server also creates a daily backup automatically when the data directory is writable." />
          ) : (
            <div className="row-list">
              {s.backups.map((b) => (
                <div key={b.fileName} className="item-row">
                  <div className="item-main">
                    <span className="session-icon"><Icon name="download" size={16} /></span>
                    <div>
                      <div className="item-title mono">{b.fileName}</div>
                      <div className="item-sub">{formatBytes(b.sizeBytes)} · {formatDateTime(b.createdAt)}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="note-box compact">
            <Icon name="alert" size={15} />
            <span>Altare App Hosting keeps the app's disk between restarts, but a redeploy may replace files. Download backups regularly and keep <code>TOKEN_ENCRYPTION_KEY</code> safe: encrypted tokens in a backup can only be read with the same key.</span>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title="Admin audit log" sub="Newest 15 entries. Admin actions and user sign-in events are recorded with IP address." />
        {audit.length === 0 ? (
          <EmptyState icon="shield" title="No audit events" text="Admin sign-ins, backups and user events appear here." />
        ) : (
          <div className="timeline">
            {audit.map((ev) => (
              <div key={ev.id} className="timeline-row">
                <span className={`event-icon ${ev.actorType === 'admin' ? 'blue' : ev.actorType === 'device' ? 'green' : 'gray'}`}><Icon name={ev.actorType === 'admin' ? 'admin' : ev.actorType === 'device' ? 'connections' : 'accounts'} size={14} /></span>
                <div className="timeline-main">
                  <div className="item-title">{humanizeAction(ev.action)} <Badge tone="gray">{ev.actorType}</Badge></div>
                  <div className="item-sub">{ev.detail ? `${ev.detail} · ` : ''}{formatDateTime(ev.createdAt)}{ev.ip ? ` · ${ev.ip}` : ''}</div>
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
