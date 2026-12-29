import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { createBackup, listBackups } from '../backup.js';
import { secretMatchesHash } from '../crypto.js';
import { all, get, run } from '../db.js';
import type { AppContext } from '../flows.js';
import { ApiError, asyncRoute, clientIp, createRateLimiter, parseBody, publicOrigin } from '../http.js';
import { audit, clearSessionCookie, createSession, parseCookies, requireAdmin, setSessionCookie, ADMIN_COOKIE, revokeSessionByToken } from '../security.js';
import type { AuditLogRow, ErrorLogRow, SessionRow } from '../types.js';

const loginSchema = z.object({ adminKey: z.string().min(1).max(200) });

function dirSizeBytes(dir: string): number {
  let total = 0;
  const walk = (d: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      try {
        if (e.isDirectory()) walk(p, depth + 1);
        else if (e.isFile()) total += fs.statSync(p).size;
      } catch {
        /* ignore */
      }
    }
  };
  walk(dir, 0);
  return total;
}

function fileSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function count(ctx: AppContext, sql: string, ...params: string[]): number {
  const row = get<{ n: number }>(ctx.db, sql, ...params);
  return Number(row?.n ?? 0);
}

export function adminRouter(ctx: AppContext): Router {
  const { db, config, hub, logger } = ctx;
  const router = Router();
  const requireAuthAdmin = requireAdmin(db);
  const loginLimit = createRateLimiter({ name: 'admin-login', windowMs: 5 * 60_000, max: 8, message: 'Too many admin sign-in attempts. Wait a few minutes and try again.' });
  const backupLimit = createRateLimiter({ name: 'admin-backup', windowMs: 60 * 60_000, max: 10 });

  router.post('/login', loginLimit, (req, res) => {
    if (!config.adminKeyHash) {
      throw new ApiError(503, 'ADMIN_NOT_CONFIGURED', 'Admin access is disabled because ADMIN_KEY is not set on the server.');
    }
    const body = parseBody(loginSchema, req);
    if (!secretMatchesHash(body.adminKey, config.adminKeyHash)) {
      audit(db, { actorType: 'admin', actorId: null, action: 'admin.login_failed', ip: clientIp(req) });
      throw new ApiError(401, 'INVALID_ADMIN_KEY', 'The admin key is incorrect.');
    }
    const { token, session } = createSession(db, { userId: null, kind: 'admin', ttlMs: config.adminSessionTtlMs, meta: { ip: clientIp(req), userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) } });
    setSessionCookie(res, config, 'admin', token, config.adminSessionTtlMs);
    audit(db, { actorType: 'admin', actorId: session.id, action: 'admin.login', ip: clientIp(req) });
    res.json({ ok: true, expiresAt: session.expires_at });
  });

  router.post('/logout', (req, res) => {
    const token = parseCookies(req.headers.cookie)[ADMIN_COOKIE];
    if (token) {
      const session = revokeSessionByToken(db, token);
      if (session) audit(db, { actorType: 'admin', actorId: session.id, action: 'admin.logout', ip: clientIp(req) });
    }
    clearSessionCookie(res, config, 'admin');
    res.json({ ok: true });
  });

  router.get('/status', requireAuthAdmin, (req, res) => {
    const nowIso = new Date().toISOString();
    const now = Date.now();
    const accountsTotal = count(ctx, 'SELECT COUNT(*) AS n FROM accounts');
    const accountsActive = count(ctx, "SELECT COUNT(*) AS n FROM accounts WHERE auth_status = 'active' AND (token_expires_at IS NULL OR token_expires_at > ?)", nowIso);
    const accountsNeedAttention = count(ctx, "SELECT COUNT(*) AS n FROM accounts WHERE auth_status IN ('expired', 'reauth_required', 'error') OR (auth_status = 'active' AND token_expires_at IS NOT NULL AND token_expires_at <= ?)", nowIso);
    const devicesTotal = count(ctx, 'SELECT COUNT(*) AS n FROM devices');
    const devicesActive = count(ctx, 'SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL AND session_expires_at > ?', nowIso);
    const devicesRevoked = count(ctx, 'SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NOT NULL');
    const devicesExpired = count(ctx, 'SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL AND session_expires_at <= ?', nowIso);
    const activeWebSessions = count(ctx, "SELECT COUNT(*) AS n FROM sessions WHERE kind = 'user' AND revoked_at IS NULL AND expires_at > ?", nowIso);
    const activeAdminSessions = count(ctx, "SELECT COUNT(*) AS n FROM sessions WHERE kind = 'admin' AND revoked_at IS NULL AND expires_at > ?", nowIso);
    const pendingFlows = count(ctx, "SELECT COUNT(*) AS n FROM microsoft_auth_flows WHERE status = 'pending' AND expires_at > ?", nowIso);
    const usersTotal = count(ctx, 'SELECT COUNT(*) AS n FROM users');

    let dbOk = false;
    try {
      dbOk = get<{ ok: number }>(db, 'SELECT 1 AS ok')?.ok === 1;
    } catch {
      dbOk = false;
    }

    const errors = all<ErrorLogRow>(db, 'SELECT id, source, message, detail, created_at FROM error_logs ORDER BY id DESC LIMIT 15');
    const lastBackup = get<{ value: string }>(db, "SELECT value FROM meta WHERE key = 'last_backup_at'");
    const cpu = process.cpuUsage();
    const mem = process.memoryUsage();
    const uptimeSec = Math.max(1, process.uptime());
    const backups = listBackups(ctx);

    res.json({
      generatedAt: nowIso,
      totals: {
        registeredUsers: usersTotal,
        accounts: accountsTotal,
        accountsByEdition: {
          java: count(ctx, "SELECT COUNT(*) AS n FROM accounts WHERE edition = 'java'"),
          bedrock: count(ctx, "SELECT COUNT(*) AS n FROM accounts WHERE edition = 'bedrock'"),
        },
        authenticatedAccounts: accountsActive,
        accountsNeedingAttention: accountsNeedAttention,
        pairedDevices: devicesActive,
        devicesTotal,
        devicesRevoked,
        devicesExpired,
        onlineDevices: hub.onlineCount(),
        activeWebSessions,
        activeAdminSessions,
        pendingMicrosoftFlows: pendingFlows,
      },
      backend: {
        uptimeSeconds: Math.floor((now - ctx.startedAt) / 1000),
        processUptimeSeconds: Math.floor(uptimeSec),
        startedAt: new Date(ctx.startedAt).toISOString(),
        apiHealth: dbOk ? 'ok' : 'degraded',
        version: config.appVersion,
        nodeVersion: process.version,
      },
      deployment: {
        platform: config.altare ? 'altare' : 'local',
        environment: config.env,
        publicUrl: publicOrigin(req, config.appOrigin) || null,
        gitCommit: process.env.ALTARE_GIT_COMMIT_SHA ?? null,
        gitBranch: process.env.ALTARE_GIT_BRANCH ?? null,
        healthCheckPath: '/api/health',
        sleepPolicy: config.altare ? 'Always on: Altare App Hosting apps do not sleep when idle' : 'Local process (always on while running)',
        lastBackupAt: lastBackup?.value ?? null,
        backupCount: backups.length,
      },
      microsoft: {
        deviceCodeSignIn: 'configured',
        flow: config.ms.flow,
        clientIdTail: config.ms.clientId.slice(-4),
        tenant: config.ms.tenant,
        scope: config.ms.scope,
        tokenStorage: 'AES-256-GCM encrypted at rest; never sent to the browser',
      },
      storage: {
        databaseBytes: fileSize(config.dbPath),
        walBytes: fileSize(`${config.dbPath}-wal`),
        dataDirBytes: dirSizeBytes(config.dataDir),
        backups: backups.slice(0, 5),
        limits: { altareFreeDiskBytes: 15 * 1024 ** 3, altareFreeMemoryBytes: 4 * 1024 ** 3, altareFreeCpuPercent: 125 },
      },
      resources: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        externalBytes: mem.external,
        cpuPercent: Math.round(((cpu.user + cpu.system) / 1_000_000 / uptimeSec) * 100 * 10) / 10,
        loadAverage: os.loadavg().map((n) => Math.round(n * 100) / 100),
        cpuCount: os.cpus().length,
        systemTotalMemoryBytes: os.totalmem(),
        systemFreeMemoryBytes: os.freemem(),
      },
      recentErrors: errors.map((e) => ({ id: e.id, source: e.source, message: e.message, detail: e.detail, createdAt: e.created_at })),
    });
  });

  router.get('/errors', requireAuthAdmin, (req, res) => {
    const errors = all<ErrorLogRow>(db, 'SELECT id, source, message, detail, created_at FROM error_logs ORDER BY id DESC LIMIT 100');
    res.json({ errors: errors.map((e) => ({ id: e.id, source: e.source, message: e.message, detail: e.detail, createdAt: e.created_at })) });
  });

  router.get('/audit', requireAuthAdmin, (req, res) => {
    const rows = all<AuditLogRow>(db, 'SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100');
    res.json({
      events: rows.map((r) => ({ id: r.id, actorType: r.actor_type, actorId: r.actor_id, action: r.action, targetType: r.target_type, targetId: r.target_id, detail: r.detail, ip: r.ip, createdAt: r.created_at })),
    });
  });

  router.get('/sessions', requireAuthAdmin, (_req, res) => {
    const rows = all<SessionRow>(db, 'SELECT * FROM sessions WHERE revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 100', new Date().toISOString());
    res.json({
      sessions: rows.map((s) => ({ id: s.id, kind: s.kind, userId: s.user_id, createdAt: s.created_at, lastSeenAt: s.last_seen_at, expiresAt: s.expires_at, ip: s.ip, userAgent: s.user_agent })),
    });
  });

  router.get('/backup', requireAuthAdmin, backupLimit, (req, res, next) => {
    try {
      const backup = createBackup(ctx);
      audit(db, { actorType: 'admin', actorId: req.auth!.session.id, action: 'admin.backup_created', targetType: 'backup', targetId: backup.fileName, ip: clientIp(req), detail: `${backup.sizeBytes} bytes` });
      res.download(backup.filePath, backup.fileName, (err) => {
        if (err) logger.warn('Backup download interrupted', { fileName: backup.fileName });
      });
    } catch (err) {
      logger.error('admin-backup', err instanceof Error ? err.message : 'Backup failed');
      next(new ApiError(500, 'BACKUP_FAILED', 'The backup could not be created. Check disk space and write permissions on the data directory.'));
    }
  });

  return router;
}

export { asyncRoute, run };
