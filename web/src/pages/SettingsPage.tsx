import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, errorMessage, type Health, type User } from '../api';
import { formatDate } from '../format';
import { Badge, Card, CardHeader, ConfirmButton, Icon, Spinner, useToast } from '../ui';
import type { PageProps } from './pageProps';

type Msg = { kind: 'error' | 'success'; text: string } | null;

export function SettingsPage({ user, navigate, onUnauthorized, onUserUpdated }: PageProps) {
  const toast = useToast();
  const [displayName, setDisplayName] = useState(user.displayName);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMsg, setProfileMsg] = useState<Msg>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<Msg>(null);

  const [health, setHealth] = useState<Health | null>(null);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteMsg, setDeleteMsg] = useState<string | null>(null);

  useEffect(() => {
    api<Health>('/api/health').then(setHealth).catch(() => undefined);
  }, []);

  const handleUnauthorized = (err: unknown): boolean => {
    if (err instanceof ApiError && err.status === 401) {
      onUnauthorized();
      return true;
    }
    return false;
  };

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    if (!displayName.trim()) {
      setProfileMsg({ kind: 'error', text: 'Display name cannot be empty.' });
      return;
    }
    setProfileBusy(true);
    try {
      const res = await api<{ user: User }>('/api/auth/profile', { method: 'PATCH', body: { displayName: displayName.trim() } });
      onUserUpdated(res.user);
      setProfileMsg({ kind: 'success', text: 'Display name updated.' });
      toast('Profile saved.', 'success');
    } catch (err) {
      if (handleUnauthorized(err)) return;
      setProfileMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setProfileBusy(false);
    }
  };

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPwMsg(null);
    if (newPassword.length < 8) {
      setPwMsg({ kind: 'error', text: 'The new password must have at least 8 characters.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwMsg({ kind: 'error', text: 'The new passwords do not match.' });
      return;
    }
    setPwBusy(true);
    try {
      const res = await api<{ ok: boolean; otherSessionsRevoked: number }>('/api/auth/password', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwMsg({ kind: 'success', text: `Password changed. ${res.otherSessionsRevoked} other session(s) were signed out.` });
      toast('Password changed.', 'success');
    } catch (err) {
      if (handleUnauthorized(err)) return;
      setPwMsg({ kind: 'error', text: errorMessage(err) });
    } finally {
      setPwBusy(false);
    }
  };

  // Errors are thrown with a user-facing message so ConfirmButton shows them inside the dialog.
  const deleteAccount = async () => {
    setDeleteMsg(null);
    if (!deletePassword) {
      const text = 'Enter your password to confirm.';
      setDeleteMsg(text);
      throw new Error(text);
    }
    try {
      await api('/api/auth/account', { method: 'DELETE', body: { password: deletePassword } });
      toast('Your JustPearl Cloud account and all linked data were deleted.', 'success');
      onUnauthorized();
    } catch (err) {
      if (handleUnauthorized(err)) return;
      const text = errorMessage(err);
      setDeleteMsg(text);
      toast(text, 'error');
      throw new Error(text);
    }
  };

  return (
    <div className="stack">
      <div className="grid cols-2">
        <Card>
          <CardHeader title="Profile" sub="Shown in the dashboard and to paired mods as your account name." />
          <form className="form-stack" onSubmit={(e) => void saveProfile(e)}>
            <label className="field">
              <span className="label">Display name</span>
              <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} required />
            </label>
            <label className="field">
              <span className="label">Email <em>sign-in name, cannot be changed</em></span>
              <input className="input" value={user.email} readOnly disabled />
            </label>
            {profileMsg && <div className={profileMsg.kind === 'success' ? 'form-success' : 'form-error'} role="status">{profileMsg.text}</div>}
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={profileBusy || displayName.trim() === user.displayName}>
                {profileBusy && <Spinner />} Save profile
              </button>
            </div>
          </form>
          <div className="note-box compact">
            <Icon name="clock" size={15} />
            <span>Account created {formatDate(user.createdAt)}.</span>
          </div>
        </Card>

        <Card>
          <CardHeader title="Password" sub="Changing your password signs out every other website session." />
          <form className="form-stack" onSubmit={(e) => void changePassword(e)}>
            <label className="field">
              <span className="label">Current password</span>
              <input className="input" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" required />
            </label>
            <div className="grid cols-2 tight">
              <label className="field">
                <span className="label">New password</span>
                <input className="input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" minLength={8} required />
              </label>
              <label className="field">
                <span className="label">Confirm new password</span>
                <input className="input" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} autoComplete="new-password" minLength={8} required />
              </label>
            </div>
            {pwMsg && <div className={pwMsg.kind === 'success' ? 'form-success' : 'form-error'} role="status">{pwMsg.text}</div>}
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={pwBusy}>
                {pwBusy && <Spinner />} Change password
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => navigate('#/security')}>Manage sessions</button>
            </div>
          </form>
        </Card>
      </div>

      <Card>
        <CardHeader title="Deployment" sub="Where this instance runs and which services it uses." />
        <dl className="detail-grid">
          <div><dt>Hosting platform</dt><dd>{health ? (health.hosting.platform === 'altare' ? 'Altare App Hosting' : 'Local Node.js process') : '…'}</dd></div>
          <div><dt>Backend version</dt><dd>{health?.version ?? '…'}</dd></div>
          <div><dt>Environment</dt><dd>{health?.hosting.environment ?? '…'}</dd></div>
          <div><dt>Website origin</dt><dd className="mono">{window.location.origin}</dd></div>
          <div><dt>API base</dt><dd className="mono">{window.location.origin}/api</dd></div>
          <div><dt>WebSocket endpoint</dt><dd className="mono">{`${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`}</dd></div>
          <div><dt>Database</dt><dd>SQLite on the server (WAL mode) — {health?.checks.database === 'ok' ? 'healthy' : 'unknown'}</dd></div>
          <div><dt>Idle sleep</dt><dd>{health ? (health.hosting.sleeping ? 'Sleeping' : 'Never sleeps while hosted on Altare') : '…'}</dd></div>
        </dl>
        {health && (
          <div className="note-box compact">
            <Icon name="shield" size={15} />
            <span>{health.hosting.note}</span>
          </div>
        )}
      </Card>

      <Card tone="danger">
        <CardHeader title="Delete JustPearl Cloud account" sub="This removes your login, linked Minecraft accounts, encrypted tokens, pairing codes and devices." right={<Badge tone="red">Danger zone</Badge>} />
        <div className="form-stack">
          <label className="field">
            <span className="label">Confirm with your password</span>
            <input className="input" type="password" value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} autoComplete="current-password" placeholder="Your password" />
          </label>
          {deleteMsg && <div className="form-error" role="alert">{deleteMsg}</div>}
          <div className="form-actions">
            <ConfirmButton
              danger
              title="Delete your account permanently?"
              confirmLabel="Delete everything"
              message={<p>This cannot be undone. All linked Java and Bedrock accounts, tokens, pairing codes and paired devices are deleted. Connected mods are disconnected.</p>}
              onConfirm={deleteAccount}
            >
              <Icon name="trash" size={15} /> Delete account
            </ConfirmButton>
          </div>
        </div>
      </Card>
    </div>
  );
}
