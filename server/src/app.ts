import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { loadConfig, type Config } from './config.js';
import { TokenCipher } from './crypto.js';
import { closeDatabase, get, openDatabase, type Db } from './db.js';
import { WsHub } from './ws.js';
import { createLogger, type Logger } from './logger.js';
import { MicrosoftAuthService } from './microsoft.js';
import type { AppContext } from './flows.js';
import { ApiError, firstForwarded } from './http.js';
import { accountsRouter } from './routes/accounts.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { connectionsRouter } from './routes/connections.js';
import { pairingRouter } from './routes/pairing.js';

export interface CreateAppOptions {
  config?: Config;
  db?: Db;
  ms?: MicrosoftAuthService;
  logger?: Logger;
  hub?: WsHub;
  silentLogger?: boolean;
}

export interface AppBundle {
  app: express.Express;
  ctx: AppContext;
  close: () => Promise<void>;
}

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

export function createApp(opts: CreateAppOptions = {}): AppBundle {
  const config = opts.config ?? loadConfig();
  const db = opts.db ?? openDatabase(config.dbPath);
  const ownsDb = !opts.db;
  const cipher = new TokenCipher(config.encryptionKey);
  const logger = opts.logger ?? createLogger(db, opts.silentLogger ?? false);
  const ms = opts.ms ?? new MicrosoftAuthService({ clientId: config.ms.clientId, tenant: config.ms.tenant, scope: config.ms.scope, flow: config.ms.flow });
  const hub = opts.hub ?? new WsHub({ db, config, logger });
  const ctx: AppContext = { config, db, cipher, ms, logger, hub, startedAt: Date.now() };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy ? 1 : false);

  // ---------- Global middleware ----------
  app.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', CSP);
    if (config.cookieSecure) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Reject cross-origin state-changing requests when a browser supplies an Origin header.
  app.use((req, _res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin !== 'null') {
      const norm = (value: string) => value.replace(/\/+$/, '');
      const allowed = new Set<string>();
      if (config.appOrigin) allowed.add(norm(config.appOrigin));
      const altareUrl = process.env.ALTARE_URL?.replace(/\/+$/, '');
      if (altareUrl) allowed.add(altareUrl);
      const host = req.get('host');
      if (host) allowed.add(norm(`${req.protocol}://${host}`));
      // Behind a reverse proxy (Altare, Cloudflare) the container sees an internal Host header.
      // Trust the forwarded host/proto so same-origin browser requests match the public address.
      const forwardedHost = firstForwarded(req.headers['x-forwarded-host']);
      const forwardedProto = firstForwarded(req.headers['x-forwarded-proto'])?.toLowerCase();
      const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : req.protocol;
      if (forwardedHost) allowed.add(norm(`${proto}://${forwardedHost}`));
      if (req.hostname) allowed.add(norm(`${req.protocol}://${req.hostname}`));
      if (!allowed.has(norm(origin))) {
        return next(new ApiError(403, 'BAD_ORIGIN', 'Cross-origin request blocked.'));
      }
    }
    return next();
  });

  app.use(express.json({ limit: '64kb', type: ['application/json', 'application/*+json'] }));

  // ---------- Health ----------
  const healthHandler = (_req: Request, res: Response) => {
    let dbOk = false;
    try {
      dbOk = get<{ ok: number }>(db, 'SELECT 1 AS ok')?.ok === 1;
    } catch {
      dbOk = false;
    }
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      service: 'justpearl-cloud',
      version: config.appVersion,
      time: new Date().toISOString(),
      uptimeSeconds: Math.floor((Date.now() - ctx.startedAt) / 1000),
      checks: {
        database: dbOk ? 'ok' : 'error',
        microsoftAuth: config.ms.clientId ? 'configured' : 'missing',
        websocket: hub.stats(),
        adminAccess: config.adminKeyHash ? 'configured' : 'disabled',
      },
      hosting: {
        platform: config.altare ? 'altare' : 'local',
        environment: config.env,
        sleeping: false,
        note: config.altare ? 'Altare App Hosting keeps apps online with no idle sleep.' : 'Running as a local Node.js process.',
      },
      features: { java: true, bedrock: true, devicePairing: true, websocket: true, sqlite: true },
    });
  };
  app.get('/api/health', healthHandler);
  app.get('/health', healthHandler);

  // ---------- API ----------
  app.use('/api/auth', authRouter(ctx));
  app.use('/api/accounts', accountsRouter(ctx));
  app.use('/api/pairing', pairingRouter(ctx));
  app.use('/api', connectionsRouter(ctx));
  app.use('/api/admin', adminRouter(ctx));

  app.use('/api', (_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'API endpoint not found.')));

  // ---------- Static website (built React app) ----------
  const indexFile = path.join(config.staticDir, 'index.html');
  if (fs.existsSync(config.staticDir)) {
    app.use(
      express.static(config.staticDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      }),
    );
  }
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    // Missing static files (for example an old /assets/*.js after a deploy) must 404, not return index.html.
    if (req.path.startsWith('/assets/') || /\.[a-z0-9]{1,8}$/i.test(req.path)) return next();
    if (!fs.existsSync(indexFile)) {
      res.status(200).json({
        service: 'justpearl-cloud',
        version: config.appVersion,
        message: 'Backend is running. The website build is not present yet. Run "npm run build" first.',
        health: '/api/health',
      });
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexFile);
  });

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
  });

  // ---------- Error handler ----------
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (err instanceof ApiError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
      return;
    }
    const anyErr = err as { type?: string; status?: number; message?: string };
    if (anyErr?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } });
      return;
    }
    if (anyErr?.type === 'entity.too.large') {
      res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' } });
      return;
    }
    logger.error('http', anyErr?.message ?? 'Unknown error', {
      method: req.method,
      path: req.path,
      stack: typeof (err as Error)?.stack === 'string' ? (err as Error).stack!.split('\n').slice(0, 4).join(' | ') : undefined,
    });
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Unexpected server error.' } });
  });

  return {
    app,
    ctx,
    close: async () => {
      await hub.close();
      if (ownsDb) closeDatabase(db);
    },
  };
}
