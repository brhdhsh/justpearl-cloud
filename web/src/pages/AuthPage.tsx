import { useState, type FormEvent } from 'react';
import { api, errorMessage, type User } from '../api';
import { Dot, Icon, Spinner } from '../ui';

interface Props {
  onAuthed: (user: User) => void;
  onAdmin: () => void;
}

export function AuthPage({ onAuthed, onAdmin }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'register' && password.length < 8) {
      setError('Use at least 8 characters for the password.');
      return;
    }
    setBusy(true);
    try {
      const res = await api<{ user: User }>(mode === 'login' ? '/api/auth/login' : '/api/auth/register', {
        method: 'POST',
        body: mode === 'login' ? { email, password } : { email, password, displayName: displayName.trim() || undefined },
      });
      onAuthed(res.user);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <section className="auth-hero">
        <div className="brand brand-lg">
          <span className="brand-mark"><Icon name="pearl" size={26} /></span>
          <span className="brand-text">
            <strong>JUSTPEARL</strong>
            <small>CLOUD 1.0</small>
          </span>
        </div>
        <h1>
          One cloud for every <span className="grad-text">pearl</span>.
        </h1>
        <p className="auth-lede">
          Link your Minecraft Java and Bedrock accounts through Microsoft, pair your Fabric mod with one-time codes and watch every device connection from one clean dashboard.
        </p>
        <ul className="auth-points">
          <li><span className="point-icon"><Icon name="shield" size={17} /></span><div><strong>Tokens stay on the server</strong><span>Microsoft and Minecraft tokens are encrypted with AES-256-GCM and never sent to the browser.</span></div></li>
          <li><span className="point-icon"><Icon name="link" size={17} /></span><div><strong>One-time pairing codes</strong><span>Short-lived codes pair a Minecraft mod device to your account. Each device gets its own isolated session.</span></div></li>
          <li><span className="point-icon"><Icon name="microsoft" size={17} /></span><div><strong>Official Microsoft sign-in</strong><span>Use Microsoft's device sign-in page. JustPearl Cloud never asks for your Microsoft password.</span></div></li>
        </ul>
        <div className="auth-pills">
          <span className="pill"><Dot tone="green" /> Java Edition</span>
          <span className="pill"><Dot tone="blue" /> Bedrock Edition</span>
          <span className="pill"><Dot tone="green" /> Fabric 1.21.8 mod</span>
        </div>
      </section>

      <section className="auth-card card">
        <div className="auth-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} onClick={() => { setMode('login'); setError(null); }}>
            Sign in
          </button>
          <button type="button" role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} onClick={() => { setMode('register'); setError(null); }}>
            Create account
          </button>
        </div>
        <h2 className="auth-title">{mode === 'login' ? 'Welcome back' : 'Create your cloud account'}</h2>
        <p className="auth-sub">
          {mode === 'login' ? 'Sign in to manage your Minecraft accounts and paired devices.' : 'Your JustPearl Cloud account protects your linked Minecraft accounts and devices.'}
        </p>
        <form onSubmit={(e) => void submit(e)} className="form-stack">
          {mode === 'register' && (
            <label className="field">
              <span className="label">Display name <em>optional</em></span>
              <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} placeholder="Alex" autoComplete="nickname" />
            </label>
          )}
          <label className="field">
            <span className="label">Email</span>
            <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
          </label>
          <label className="field">
            <span className="label">Password</span>
            <input
              className="input"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'register' ? 'At least 8 characters' : 'Your password'}
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              minLength={mode === 'register' ? 8 : 1}
            />
          </label>
          {error && <div className="form-error" role="alert">{error}</div>}
          <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
            {busy && <Spinner />}
            {mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>
        <p className="auth-note">
          Microsoft sign-in for Minecraft happens after you sign in, inside the dashboard. It uses Microsoft's official device code page.
        </p>
        <div className="auth-foot">
          <button type="button" className="link-btn" onClick={onAdmin}>
            <Icon name="admin" size={15} /> Admin dashboard
          </button>
          <span className="muted">JustPearl Cloud 1.0</span>
        </div>
      </section>
    </div>
  );
}
