import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface Config {
  env: string;
  production: boolean;
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  staticDir: string;
  appOrigin: string | null;
  cookieSecure: boolean;
  trustProxy: boolean;
  encryptionKey: Buffer;
  adminKeyHash: string | null;
  ms: {
    clientId: string;
    tenant: string;
    scope: string;
    flow: 'live' | 'msal';
  };
  sessionTtlMs: number;
  adminSessionTtlMs: number;
  pairingTtlMs: number;
  deviceSessionTtlMs: number;
  flowTtlMs: number;
  heartbeatIntervalSeconds: number;
  heartbeatTimeoutSeconds: number;
  wsAuthTimeoutMs: number;
  altare: boolean;
  appVersion: string;
  autoRefreshExpiredAccounts: boolean;
}

export const APP_VERSION = '1.0.0';
export const DEFAULT_MS_CLIENT_ID = '389b1b32-b5d5-43b2-bddc-84ce938d6737';
export const DEFAULT_MS_SCOPE = 'XboxLive.signin offline_access';
/** Microsoft Live device-code flow for the Minecraft title ID (works without registering an Azure app). */
export const LIVE_MS_CLIENT_ID = '00000000402b5328';
export const LIVE_MS_SCOPE = 'service::user.auth.xboxlive.com::MBI_SSL';

function parseDurationMs(value: string | undefined, fallbackMs: number): number {
  if (!value) return fallbackMs;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallbackMs;
  // Values below 10_000 are treated as seconds by the dedicated *_SECONDS variables only.
  return n;
}

function parseKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
  const b = Buffer.from(trimmed, 'base64');
  if (b.length === 32) return b;
  throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes encoded as base64 or 64 hex characters.');
}

/** Load or create the local encryption key file (mode 0600). */
export function loadOrCreateKeyFile(dataDir: string): Buffer {
  const keyPath = path.join(dataDir, '.encryption-key');
  try {
    const existing = fs.readFileSync(keyPath, 'utf8').trim();
    const key = Buffer.from(existing, 'base64');
    if (key.length === 32) return key;
  } catch {
    /* create below */
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key.toString('base64') + '\n', { mode: 0o600 });
  return key;
}

export function resolveRootDir(): string {
  // server/src/config.ts -> server ; server/dist/config.js -> server ; both are two levels below the repo root.
  return path.resolve(import.meta.dirname, '..', '..');
}

export interface ConfigOverrides {
  env?: Record<string, string | undefined>;
  dataDir?: string;
  dbPath?: string;
  encryptionKey?: Buffer;
  adminKey?: string | null;
  msClientId?: string;
  msTenant?: string;
  msScope?: string;
  msFlow?: 'live' | 'msal';
  msFetch?: typeof fetch;
  staticDir?: string;
  sessionTtlMs?: number;
  adminSessionTtlMs?: number;
  pairingTtlMs?: number;
  deviceSessionTtlMs?: number;
  flowTtlMs?: number;
  heartbeatIntervalSeconds?: number;
  heartbeatTimeoutSeconds?: number;
  autoRefreshExpiredAccounts?: boolean;
  production?: boolean;
  cookieSecure?: boolean;
}

export function loadConfig(overrides: ConfigOverrides = {}): Config {
  const env = overrides.env ?? process.env;
  const rootDir = resolveRootDir();
  const nodeEnv = env.NODE_ENV ?? 'development';
  const production = overrides.production ?? nodeEnv === 'production';
  const dataDir = overrides.dataDir ?? (env.DATA_DIR ? path.resolve(env.DATA_DIR) : path.join(rootDir, 'data'));
  const dbPath = overrides.dbPath ?? env.DB_PATH ?? path.join(dataDir, 'justpearl.db');

  let encryptionKey: Buffer;
  if (overrides.encryptionKey) {
    encryptionKey = overrides.encryptionKey;
  } else if (env.TOKEN_ENCRYPTION_KEY) {
    encryptionKey = parseKey(env.TOKEN_ENCRYPTION_KEY);
  } else if (env.SESSION_SECRET) {
    encryptionKey = crypto.createHash('sha256').update(env.SESSION_SECRET).digest();
  } else {
    encryptionKey = loadOrCreateKeyFile(dataDir);
  }

  const adminKeyRaw = overrides.adminKey !== undefined ? overrides.adminKey : env.ADMIN_KEY ?? null;
  const adminKeyHash = adminKeyRaw && adminKeyRaw.length >= 8
    ? crypto.createHash('sha256').update(adminKeyRaw).digest('hex')
    : null;

  const msFlow: 'live' | 'msal' = overrides.msFlow ?? (env.MS_FLOW === 'msal' || env.MS_FLOW === 'live' ? env.MS_FLOW : env.MS_CLIENT_ID ? 'msal' : 'live');
  const msClientId = overrides.msClientId ?? env.MS_CLIENT_ID ?? (msFlow === 'live' ? LIVE_MS_CLIENT_ID : DEFAULT_MS_CLIENT_ID);
  const msScope = overrides.msScope ?? env.MS_SCOPE ?? (msFlow === 'live' ? LIVE_MS_SCOPE : DEFAULT_MS_SCOPE);

  const appOrigin = env.APP_ORIGIN ? env.APP_ORIGIN.replace(/\/+$/, '') : null;
  const cookieSecure = overrides.cookieSecure ?? (env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : production || Boolean(appOrigin?.startsWith('https://')));

  return {
    env: nodeEnv,
    production,
    port: Number(env.PORT ?? env.APP_PORT ?? 3000),
    host: env.HOST ?? '0.0.0.0',
    dataDir,
    dbPath,
    staticDir: overrides.staticDir ?? path.join(rootDir, 'web', 'dist'),
    appOrigin,
    cookieSecure,
    trustProxy: env.TRUST_PROXY !== 'false',
    encryptionKey,
    adminKeyHash,
    ms: {
      clientId: msClientId,
      tenant: overrides.msTenant ?? env.MS_TENANT ?? 'consumers',
      scope: msScope,
      flow: msFlow,
    },
    sessionTtlMs: overrides.sessionTtlMs ?? parseDurationMs(env.SESSION_TTL_MS, 7 * 24 * 60 * 60 * 1000),
    adminSessionTtlMs: overrides.adminSessionTtlMs ?? parseDurationMs(env.ADMIN_SESSION_TTL_MS, 12 * 60 * 60 * 1000),
    pairingTtlMs: overrides.pairingTtlMs ?? parseDurationMs(env.PAIRING_TTL_MS, 5 * 60 * 1000),
    deviceSessionTtlMs: overrides.deviceSessionTtlMs ?? parseDurationMs(env.DEVICE_SESSION_TTL_MS, 30 * 24 * 60 * 60 * 1000),
    flowTtlMs: overrides.flowTtlMs ?? 15 * 60 * 1000,
    heartbeatIntervalSeconds: overrides.heartbeatIntervalSeconds ?? Number(env.HEARTBEAT_INTERVAL_SECONDS ?? 25),
    heartbeatTimeoutSeconds: overrides.heartbeatTimeoutSeconds ?? Number(env.HEARTBEAT_TIMEOUT_SECONDS ?? 90),
    wsAuthTimeoutMs: Number(env.WS_AUTH_TIMEOUT_MS ?? 10000),
    altare: env.ALTARE === '1',
    appVersion: env.APP_VERSION ?? APP_VERSION,
    autoRefreshExpiredAccounts: overrides.autoRefreshExpiredAccounts ?? env.AUTO_REFRESH_ACCOUNTS !== 'false',
  };
}
