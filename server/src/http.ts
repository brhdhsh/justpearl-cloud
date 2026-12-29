import type { NextFunction, Request, Response } from 'express';
import type { ZodType } from 'zod';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function asyncRoute(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/** Validate req.body with zod; on failure throw a 400 VALIDATION_ERROR. */
export function parseBody<T>(schema: ZodType<T>, req: Request): T {
  const result = schema.safeParse(req.body ?? {});
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw new ApiError(400, 'VALIDATION_ERROR', issues[0] ? `Invalid request: ${issues[0].message}` : 'Invalid request.', issues);
  }
  return result.data;
}

export function parseQuery<T>(schema: ZodType<T>, req: Request): T {
  const result = schema.safeParse(req.query ?? {});
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    throw new ApiError(400, 'VALIDATION_ERROR', issues[0] ? `Invalid request: ${issues[0].message}` : 'Invalid request.', issues);
  }
  return result.data;
}

export function clientIp(req: Request): string {
  const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/** First value of a possibly comma-separated proxy header (for example X-Forwarded-Host). */
export function firstForwarded(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return null;
  const first = raw.split(',')[0]?.trim();
  return first ? first : null;
}

/**
 * Public origin of the request as visitors see it.
 * Uses APP_ORIGIN, then ALTARE_URL, then reverse-proxy headers (X-Forwarded-Proto / X-Forwarded-Host),
 * then the request's own protocol and Host header.
 */
export function publicOrigin(req: Request, appOrigin?: string | null): string {
  const configured = appOrigin ?? process.env.APP_ORIGIN;
  if (configured) return configured.replace(/\/+$/, '');
  const altareUrl = process.env.ALTARE_URL;
  if (altareUrl) return altareUrl.replace(/\/+$/, '');
  const forwardedProto = firstForwarded(req.headers['x-forwarded-proto'])?.toLowerCase();
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : req.protocol;
  const host = firstForwarded(req.headers['x-forwarded-host']) ?? req.get('host') ?? 'localhost';
  return `${proto}://${host}`.replace(/\/+$/, '');
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}

export interface RateLimitOptions {
  name: string;
  windowMs: number;
  max: number;
  message?: string;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/** Small in-memory fixed-window rate limiter. Keyed by client IP + limiter name. */
export function createRateLimiter(opts: RateLimitOptions) {
  const buckets = new Map<string, Bucket>();
  let lastSweep = Date.now();
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    if (now - lastSweep > 60_000) {
      lastSweep = now;
      for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
    }
    const key = `${opts.name}:${clientIp(req)}`;
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + opts.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > opts.max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: { code: 'RATE_LIMITED', message: opts.message ?? 'Too many requests. Wait a moment and try again.', retryAfterSeconds: retryAfter } });
      return;
    }
    next();
  };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: import('./security.js').AuthContext;
      requestId?: string;
    }
  }
}
