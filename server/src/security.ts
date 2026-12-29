import type { NextFunction, Request, Response } from 'express';
import type { Config } from './config.js';
import { generateSessionToken, hashSessionToken } from './crypto.js';
import { get, run, type Db } from './db.js';
import { ApiError, clientIp, parseCookies } from './http.js';
import type { SessionRow, UserRow } from './types.js';

export { parseCookies } from './http.js';

export const USER_COOKIE = 'jp_session';
export const ADMIN_COOKIE = 'jp_admin';

export interface AuthContext {
  session: SessionRow;
  user: UserRow | null;
}

export interface RequestMeta {
  ip: string;
  userAgent: string;
}

export function requestMeta(req: Request): RequestMeta {
  return { ip: clientIp(req), userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) };
}

export function createSession(
  db: Db,
  opts: { userId: string | null; kind: 'user' | 'admin'; ttlMs: number; meta: RequestMeta },
): { token: string; session: SessionRow } {
  const token = generateSessionToken();
  const now = new Date();
  const session: SessionRow = {
    id: crypto.randomUUID(),
    token_hash: hashSessionToken(token),
    user_id: opts.userId,
    kind: opts.kind,
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + opts.ttlMs).toISOString(),
    last_seen_at: now.toISOString(),
    revoked_at: null,
    user_agent: opts.meta.userAgent || null,
    ip: opts.meta.ip || null,
  };
  run(
    db,
    'INSERT INTO sessions (id, token_hash, user_id, kind, created_at, expires_at, last_seen_at, revoked_at, user_agent, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    session.id,
    session.token_hash,
    session.user_id,
    session.kind,
    session.created_at,
    session.expires_at,
    session.last_seen_at,
    null,
    session.user_agent,
    session.ip,
  );
  return { token, session };
}

export function resolveAuth(req: Request, db: Db, kind: 'user' | 'admin'): AuthContext | null {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE];
  if (!token) return null;
  const session = get<SessionRow>(db, 'SELECT * FROM sessions WHERE token_hash = ?', hashSessionToken(token));
  if (!session || session.kind !== kind) return null;
  const now = Date.now();
  if (session.revoked_at || Date.parse(session.expires_at) <= now) return null;
  let user: UserRow | null = null;
  if (kind === 'user') {
    if (!session.user_id) return null;
    const row = get<UserRow>(db, 'SELECT * FROM users WHERE id = ?', session.user_id);
    if (!row || row.disabled) return null;
    user = row;
  }
  // Touch last_seen_at at most once per minute to reduce writes.
  if (!session.last_seen_at || now - Date.parse(session.last_seen_at) > 60_000) {
    run(db, 'UPDATE sessions SET last_seen_at = ? WHERE id = ?', new Date(now).toISOString(), session.id);
  }
  return { session, user };
}

export function cookieOptions(config: Config, maxAgeMs: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.cookieSecure,
    path: '/',
    maxAge: maxAgeMs,
  };
}

export function setSessionCookie(res: Response, config: Config, kind: 'user' | 'admin', token: string, ttlMs: number): void {
  res.cookie(kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE, token, cookieOptions(config, ttlMs));
}

export function clearSessionCookie(res: Response, config: Config, kind: 'user' | 'admin'): void {
  res.clearCookie(kind === 'admin' ? ADMIN_COOKIE : USER_COOKIE, { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' });
}

export function revokeSessionByToken(db: Db, token: string): SessionRow | null {
  const session = get<SessionRow>(db, 'SELECT * FROM sessions WHERE token_hash = ?', hashSessionToken(token));
  if (!session) return null;
  if (!session.revoked_at) {
    run(db, 'UPDATE sessions SET revoked_at = ? WHERE id = ?', new Date().toISOString(), session.id);
  }
  return session;
}

export function revokeSessionById(db: Db, id: string, userId: string): boolean {
  const res = run(db, 'UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND kind = ? AND revoked_at IS NULL', new Date().toISOString(), id, userId, 'user');
  return res.changes > 0;
}

export function revokeAllUserSessions(db: Db, userId: string, exceptSessionId?: string): number {
  const now = new Date().toISOString();
  if (exceptSessionId) {
    return run(db, 'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND kind = ? AND revoked_at IS NULL AND id != ?', now, userId, 'user', exceptSessionId).changes;
  }
  return run(db, 'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND kind = ? AND revoked_at IS NULL', now, userId, 'user').changes;
}

export function requireUser(db: Db) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const auth = resolveAuth(req, db, 'user');
    if (!auth || !auth.user) {
      next(new ApiError(401, 'UNAUTHENTICATED', 'Sign in to continue.'));
      return;
    }
    req.auth = auth;
    next();
  };
}

export function requireAdmin(db: Db) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const auth = resolveAuth(req, db, 'admin');
    if (!auth) {
      next(new ApiError(401, 'ADMIN_UNAUTHENTICATED', 'Admin sign-in required.'));
      return;
    }
    req.auth = auth;
    next();
  };
}

export function audit(
  db: Db,
  entry: { actorType: 'user' | 'admin' | 'device' | 'system'; actorId?: string | null; action: string; targetType?: string | null; targetId?: string | null; ip?: string | null; detail?: string | null },
): void {
  try {
    run(
      db,
      'INSERT INTO audit_logs (actor_type, actor_id, action, target_type, target_id, ip, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      entry.actorType,
      entry.actorId ?? null,
      entry.action,
      entry.targetType ?? null,
      entry.targetId ?? null,
      entry.ip ?? null,
      entry.detail ?? null,
      new Date().toISOString(),
    );
  } catch {
    /* audit failures must not break requests */
  }
}

export function publicUser(user: UserRow) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    createdAt: user.created_at,
    updatedAt: user.updated_at,
  };
}
