import { useEffect, useState } from 'react';

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function timeAgo(iso: string | null | undefined, nowMs: number = Date.now()): string {
  if (!iso) return 'never';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'unknown';
  const diff = nowMs - ts;
  if (diff < 0) return `in ${formatDuration(-diff)}`;
  if (diff < 5000) return 'just now';
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return formatDate(iso);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(ts));
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ts));
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  return new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(new Date(ts));
}

/** Human duration, e.g. "4m 12s", "2h 05m", "3d 4h". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

export function shortId(id: string | null | undefined, head = 8): string {
  if (!id) return '—';
  return id.length <= head + 4 ? id : `${id.slice(0, head)}…`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'JP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function humanizeAction(action: string): string {
  const map: Record<string, string> = {
    'user.registered': 'Account created',
    'user.login': 'Signed in',
    'user.login_failed': 'Failed sign-in attempt',
    'user.logout': 'Signed out',
    'user.logout_all': 'Signed out of all sessions',
    'user.profile_updated': 'Profile updated',
    'user.password_changed': 'Password changed',
    'user.deleted': 'Account deleted',
    'session.revoked': 'Session revoked',
    'microsoft.flow_started': 'Microsoft sign-in started',
    'microsoft.flow_failed': 'Microsoft sign-in failed',
    'account.linked': 'Account linked',
    'account.reverified': 'Account verified again',
    'account.refreshed': 'Account token refreshed',
    'account.refresh_failed': 'Account refresh failed',
    'account.removed': 'Account removed',
    'pairing.created': 'Pairing code created',
    'pairing.redeemed': 'Pairing code redeemed',
    'pairing.revoked': 'Pairing code revoked',
    'device.paired': 'Device paired',
    'device.revoked': 'Device revoked',
  };
  return map[action] ?? action;
}

export function humanizeEvent(type: string): string {
  const map: Record<string, string> = {
    connected: 'Device connected',
    disconnected: 'Device disconnected',
    pair_redeemed: 'Pairing code redeemed',
    revoked: 'Device revoked',
    heartbeat_timeout: 'Heartbeat timeout',
    session_expired: 'Session expired',
  };
  return map[type] ?? type;
}

export function errorTitle(code: string): string {
  const map: Record<string, string> = {
    ACCOUNT_MISMATCH: 'Different Microsoft account',
    XBOX_NO_PROFILE: 'No Xbox profile',
    XBOX_CHILD_ACCOUNT: 'Child account needs a family',
    NO_JAVA_ENTITLEMENT: 'Java Edition not owned',
    NO_JAVA_PROFILE: 'No Java profile',
    NO_BEDROCK_ACCESS: 'Bedrock not available',
    DECLINED: 'Sign-in declined',
    EXPIRED: 'Code expired',
    REFRESH_EXPIRED: 'Microsoft session expired',
  };
  return map[code] ?? 'Sign-in problem';
}
