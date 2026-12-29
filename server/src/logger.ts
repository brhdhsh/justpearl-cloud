import type { Db } from './db.js';
import { run } from './db.js';

const REDACT_KEY_RE = /(token|secret|password|authorization|cookie|device_code|client_secret|refresh|rps|identitytoken|api[_-]?key)/i;

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Never print long token-like strings.
    if (value.length > 400) return `[redacted ${value.length} chars]`;
    if (/^(jp_dev_|jp_ses_|eyJ)/.test(value)) return '[redacted]';
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redactValue(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = REDACT_KEY_RE.test(k) ? '[redacted]' : redactValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

export function sanitizeErrorMessage(message: string): string {
  return message
    .replace(/jp_dev_[A-Za-z0-9_-]+/g, '[device-token]')
    .replace(/jp_ses_[A-Za-z0-9_-]+/g, '[session-token]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[jwt]')
    .slice(0, 500);
}

export interface Logger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(source: string, message: string, meta?: Record<string, unknown>): void;
  recordError(source: string, message: string, detail?: string): void;
}

export function createLogger(db: Db | null, silent = false): Logger {
  const write = (level: string, message: string, meta?: Record<string, unknown>) => {
    if (silent) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), level, message, ...(meta ? { meta: redactValue(meta) } : {}) });
    if (level === 'error') process.stderr.write(line + '\n');
    else process.stdout.write(line + '\n');
  };

  const recordError = (source: string, message: string, detail?: string) => {
    if (!db) return;
    try {
      const safeMessage = sanitizeErrorMessage(message);
      const safeDetail = detail ? sanitizeErrorMessage(detail) : null;
      run(db, 'INSERT INTO error_logs (source, message, detail, created_at) VALUES (?, ?, ?, ?)', source, safeMessage, safeDetail, new Date().toISOString());
    } catch {
      /* logging must never crash the app */
    }
  };

  return {
    info(message, meta) {
      write('info', message, meta);
    },
    warn(message, meta) {
      write('warn', message, meta);
    },
    error(source, message, meta) {
      const safeMessage = sanitizeErrorMessage(message);
      write('error', message, { source, ...(meta ?? {}) });
      recordError(source, safeMessage, meta ? JSON.stringify(redactValue(meta)) : undefined);
    },
    recordError,
  };
}
