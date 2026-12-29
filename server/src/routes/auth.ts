import { Router } from 'express';
import { z } from 'zod';
import { hashPassword, verifyPassword } from '../crypto.js';
import { all, get, run, type Db } from '../db.js';
import { beginMicrosoftFlow, pollMicrosoftFlow, type AppContext } from '../flows.js';
import { ApiError, asyncRoute, clientIp, createRateLimiter, parseBody, parseQuery } from '../http.js';
import {
  audit,
  clearSessionCookie,
  createSession,
  parseCookies,
  publicUser,
  requestMeta,
  requireUser,
  revokeAllUserSessions,
  revokeSessionById,
  revokeSessionByToken,
  setSessionCookie,
  USER_COOKIE,
} from '../security.js';
import type { AuditLogRow, SessionRow, UserRow } from '../types.js';
import { toApiError } from './util.js';

const emailSchema = z.string().trim().min(3).max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address.');
const registerSchema = z.object({
  email: emailSchema,
  password: z.string().min(8, 'Use at least 8 characters for the password.').max(200),
  displayName: z.string().trim().min(1).max(40).optional(),
});
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(200) });
const profileSchema = z.object({ displayName: z.string().trim().min(1).max(40) });
const passwordSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(8, 'Use at least 8 characters for the new password.').max(200) });
const deleteSchema = z.object({ password: z.string().min(1).max(200) });
const deviceStartSchema = z.object({
  edition: z.enum(['java', 'bedrock']),
  purpose: z.enum(['add', 'reauth']).optional().default('add'),
  accountId: z.string().min(1).max(64).optional(),
});
const deviceStatusSchema = z.object({ flowId: z.string().min(8).max(80) });

let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) dummyHashPromise = hashPassword('justpearl-dummy-password-for-timing');
  return dummyHashPromise;
}

export function authRouter(ctx: AppContext): Router {
  const { db, config } = ctx;
  const router = Router();
  const requireAuth = requireUser(db);

  const registerLimit = createRateLimiter({ name: 'register', windowMs: 10 * 60_000, max: 20 });
  const loginLimit = createRateLimiter({ name: 'login', windowMs: 5 * 60_000, max: 20, message: 'Too many sign-in attempts. Wait a few minutes and try again.' });
  const deviceStartLimit = createRateLimiter({ name: 'device-start', windowMs: 10 * 60_000, max: 30 });
  const deviceStatusLimit = createRateLimiter({ name: 'device-status', windowMs: 60_000, max: 180 });

  // ---------- Website user accounts ----------

  router.post(
    '/register',
    registerLimit,
    asyncRoute(async (req, res) => {
      const body = parseBody(registerSchema, req);
      const email = body.email.toLowerCase();
      const existing = get<UserRow>(db, 'SELECT * FROM users WHERE email = ?', email);
      if (existing) throw new ApiError(409, 'EMAIL_IN_USE', 'An account with this email already exists. Sign in instead.');
      const now = new Date().toISOString();
      const user: UserRow = {
        id: crypto.randomUUID(),
        email,
        display_name: body.displayName?.trim() || email.split('@')[0].slice(0, 40),
        password_hash: await hashPassword(body.password),
        created_at: now,
        updated_at: now,
        disabled: 0,
      };
      try {
        run(db, 'INSERT INTO users (id, email, display_name, password_hash, created_at, updated_at, disabled) VALUES (?, ?, ?, ?, ?, ?, 0)', user.id, user.email, user.display_name, user.password_hash, user.created_at, user.updated_at);
      } catch (err) {
        if (err instanceof Error && /UNIQUE/i.test(err.message)) throw new ApiError(409, 'EMAIL_IN_USE', 'An account with this email already exists. Sign in instead.');
        throw err;
      }
      const meta = requestMeta(req);
      const { token } = createSession(db, { userId: user.id, kind: 'user', ttlMs: config.sessionTtlMs, meta });
      setSessionCookie(res, config, 'user', token, config.sessionTtlMs);
      audit(db, { actorType: 'user', actorId: user.id, action: 'user.registered', targetType: 'user', targetId: user.id, ip: meta.ip });
      res.status(201).json({ user: publicUser(user) });
    }),
  );

  router.post(
    '/login',
    loginLimit,
    asyncRoute(async (req, res) => {
      const body = parseBody(loginSchema, req);
      const email = body.email.toLowerCase();
      const user = get<UserRow>(db, 'SELECT * FROM users WHERE email = ?', email);
      const ok = user ? await verifyPassword(body.password, user.password_hash) : await verifyPassword(body.password, await getDummyHash());
      if (!user || !ok) {
        audit(db, { actorType: 'user', actorId: user?.id ?? null, action: 'user.login_failed', targetType: 'user', targetId: user?.id ?? null, ip: clientIp(req) });
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
      }
      if (user.disabled) throw new ApiError(403, 'ACCOUNT_DISABLED', 'This account is disabled.');
      const meta = requestMeta(req);
      const { token } = createSession(db, { userId: user.id, kind: 'user', ttlMs: config.sessionTtlMs, meta });
      setSessionCookie(res, config, 'user', token, config.sessionTtlMs);
      audit(db, { actorType: 'user', actorId: user.id, action: 'user.login', targetType: 'user', targetId: user.id, ip: meta.ip });
      res.json({ user: publicUser(user) });
    }),
  );

  router.post('/logout', (req, res) => {
    const token = parseCookies(req.headers.cookie)[USER_COOKIE];
    if (token) {
      const session = revokeSessionByToken(db, token);
      if (session?.user_id) audit(db, { actorType: 'user', actorId: session.user_id, action: 'user.logout', ip: clientIp(req) });
    }
    clearSessionCookie(res, config, 'user');
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: publicUser(req.auth!.user!) });
  });

  router.patch('/profile', requireAuth, (req, res) => {
    const body = parseBody(profileSchema, req);
    const user = req.auth!.user!;
    const now = new Date().toISOString();
    run(db, 'UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?', body.displayName.trim(), now, user.id);
    const updated = get<UserRow>(db, 'SELECT * FROM users WHERE id = ?', user.id)!;
    audit(db, { actorType: 'user', actorId: user.id, action: 'user.profile_updated', ip: clientIp(req) });
    res.json({ user: publicUser(updated) });
  });

  router.post(
    '/password',
    requireAuth,
    asyncRoute(async (req, res) => {
      const body = parseBody(passwordSchema, req);
      const user = req.auth!.user!;
      const ok = await verifyPassword(body.currentPassword, user.password_hash);
      if (!ok) throw new ApiError(401, 'INVALID_PASSWORD', 'The current password is incorrect.');
      const now = new Date().toISOString();
      run(db, 'UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', await hashPassword(body.newPassword), now, user.id);
      const revoked = revokeAllUserSessions(db, user.id, req.auth!.session.id);
      audit(db, { actorType: 'user', actorId: user.id, action: 'user.password_changed', ip: clientIp(req), detail: `${revoked} other session(s) signed out` });
      res.json({ ok: true, otherSessionsRevoked: revoked });
    }),
  );

  router.get('/sessions', requireAuth, (req, res) => {
    const user = req.auth!.user!;
    const rows = all<SessionRow>(db, "SELECT * FROM sessions WHERE user_id = ? AND kind = 'user' AND revoked_at IS NULL AND expires_at > ? ORDER BY COALESCE(last_seen_at, created_at) DESC", user.id, new Date().toISOString());
    res.json({
      sessions: rows.map((s) => ({
        id: s.id,
        createdAt: s.created_at,
        lastSeenAt: s.last_seen_at,
        expiresAt: s.expires_at,
        ip: s.ip,
        userAgent: s.user_agent,
        current: s.id === req.auth!.session.id,
      })),
    });
  });

  router.delete('/sessions/:id', requireAuth, (req, res) => {
    const user = req.auth!.user!;
    const id = String(req.params.id).slice(0, 64);
    const ok = revokeSessionById(db, id, user.id);
    if (!ok) throw new ApiError(404, 'SESSION_NOT_FOUND', 'Session not found.');
    if (id === req.auth!.session.id) clearSessionCookie(res, config, 'user');
    audit(db, { actorType: 'user', actorId: user.id, action: 'session.revoked', targetType: 'session', targetId: id, ip: clientIp(req) });
    res.json({ ok: true });
  });

  router.post('/logout-all', requireAuth, (req, res) => {
    const user = req.auth!.user!;
    const revoked = revokeAllUserSessions(db, user.id);
    clearSessionCookie(res, config, 'user');
    audit(db, { actorType: 'user', actorId: user.id, action: 'user.logout_all', ip: clientIp(req), detail: `${revoked} session(s)` });
    res.json({ ok: true, revoked });
  });

  router.delete(
    '/account',
    requireAuth,
    asyncRoute(async (req, res) => {
      const body = parseBody(deleteSchema, req);
      const user = req.auth!.user!;
      const ok = await verifyPassword(body.password, user.password_hash);
      if (!ok) throw new ApiError(401, 'INVALID_PASSWORD', 'The password is incorrect.');
      run(db, 'DELETE FROM users WHERE id = ?', user.id);
      clearSessionCookie(res, config, 'user');
      audit(db, { actorType: 'user', actorId: null, action: 'user.deleted', targetType: 'user', targetId: user.id, ip: clientIp(req) });
      res.json({ ok: true });
    }),
  );

  router.get('/events', requireAuth, (req, res) => {
    const user = req.auth!.user!;
    const rows = all<AuditLogRow>(db, "SELECT * FROM audit_logs WHERE actor_type = 'user' AND actor_id = ? ORDER BY id DESC LIMIT 50", user.id);
    res.json({
      events: rows.map((r) => ({ id: r.id, action: r.action, targetType: r.target_type, targetId: r.target_id, detail: r.detail, ip: r.ip, createdAt: r.created_at })),
    });
  });

  // ---------- Microsoft device-code sign-in (server-side only) ----------

  router.post(
    '/device/start',
    requireAuth,
    deviceStartLimit,
    asyncRoute(async (req, res) => {
      const body = parseBody(deviceStartSchema, req);
      try {
        const flow = await beginMicrosoftFlow(ctx, req.auth!.user!, { edition: body.edition, purpose: body.purpose, accountId: body.accountId }, clientIp(req));
        res.status(201).json(flow);
      } catch (err) {
        throw toApiError(ctx, err);
      }
    }),
  );

  router.get(
    '/device/status',
    requireAuth,
    deviceStatusLimit,
    asyncRoute(async (req, res) => {
      const query = parseQuery(deviceStatusSchema, req);
      try {
        const status = await pollMicrosoftFlow(ctx, req.auth!.user!, query.flowId, clientIp(req));
        res.json(status);
      } catch (err) {
        throw toApiError(ctx, err);
      }
    }),
  );

  return router;
}

export function listActiveSessionCount(db: Db): number {
  const row = get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM sessions WHERE kind = 'user' AND revoked_at IS NULL AND expires_at > ?", new Date().toISOString());
  return Number(row?.n ?? 0);
}
