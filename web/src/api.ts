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

interface ApiOptions {
  method?: string;
  body?: unknown;
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const init: RequestInit = {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  };
  if (options.body !== undefined) {
    init.headers = { ...(init.headers as Record<string, string>), 'Content-Type': 'application/json' };
    init.body = JSON.stringify(options.body);
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the JustPearl Cloud backend. Check your connection and try again.');
  }
  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `Request failed (HTTP ${res.status}).`, err?.details);
  }
  return data as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong. Try again.';
}

// ---------- Shared types ----------

export interface User {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
  updatedAt: string;
}

export type Edition = 'java' | 'bedrock';

export interface Account {
  id: string;
  edition: Edition;
  profileName: string | null;
  profileId: string | null;
  gamertag: string | null;
  xuid: string | null;
  msAccountId: string;
  msEmail: string | null;
  entitlementVerified: boolean;
  entitlementDetail: string | null;
  authStatus: 'active' | 'expired' | 'reauth_required' | 'error';
  storedAuthStatus: string;
  tokenExpiresAt: string | null;
  tokenExpired: boolean;
  reauthRequired: boolean;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  lastVerifiedAt: string | null;
}

export interface AccountsResponse {
  accounts: Account[];
  summary: { total: number; java: number; bedrock: number; active: number; needsAttention: number };
}

export interface ConnectionView {
  id: string;
  name: string;
  status: 'online' | 'offline' | 'revoked' | 'expired';
  online: boolean;
  pairedAt: string;
  connectedAt: string | null;
  lastSeenAt: string | null;
  sessionExpiresAt: string;
  sessionExpired: boolean;
  revokedAt: string | null;
  modVersion: string | null;
  minecraftVersion: string | null;
  loader: string | null;
  disconnectReason: string | null;
  live: { inGame: boolean; player: string | null } | null;
}

export interface ConnectionEvent {
  id: number;
  deviceId: string | null;
  type: string;
  detail: string | null;
  createdAt: string;
}

export interface ConnectionsResponse {
  connections: ConnectionView[];
  summary: { total: number; online: number; offline: number; revoked: number; expired: number };
  events: ConnectionEvent[];
}

export interface PairingCodeInfo {
  id: string;
  hint: string;
  status: 'active' | 'redeemed' | 'expired' | 'revoked';
  createdAt: string;
  expiresAt: string;
  redeemedAt: string | null;
  revokedAt: string | null;
  deviceId: string | null;
}

export interface StartedFlow {
  flowId: string;
  edition: Edition;
  purpose: 'add' | 'reauth';
  userCode: string;
  verificationUri: string;
  expiresInSeconds: number;
  intervalSeconds: number;
  message: string;
}

export interface FlowStatus {
  flowId: string;
  edition: Edition;
  purpose: 'add' | 'reauth';
  status: 'pending' | 'complete' | 'error' | 'expired';
  errorCode?: string | null;
  errorMessage?: string | null;
  account?: Account;
  retryAfterSeconds?: number;
}

export interface Health {
  status: 'ok' | 'degraded';
  service: string;
  version: string;
  time: string;
  uptimeSeconds: number;
  checks: {
    database: string;
    microsoftAuth: string;
    websocket: { onlineDevices: number; sockets: number };
    adminAccess: string;
  };
  hosting: { platform: string; environment: string; sleeping: boolean; note: string };
  features: Record<string, boolean>;
}

export interface SessionInfo {
  id: string;
  createdAt: string;
  lastSeenAt: string | null;
  expiresAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

export interface AuditEvent {
  id: number;
  action: string;
  targetType: string | null;
  targetId: string | null;
  detail: string | null;
  ip: string | null;
  createdAt: string;
}

export interface AdminStatus {
  generatedAt: string;
  totals: {
    registeredUsers: number;
    accounts: number;
    accountsByEdition: { java: number; bedrock: number };
    authenticatedAccounts: number;
    accountsNeedingAttention: number;
    pairedDevices: number;
    devicesTotal: number;
    devicesRevoked: number;
    devicesExpired: number;
    onlineDevices: number;
    activeWebSessions: number;
    activeAdminSessions: number;
    pendingMicrosoftFlows: number;
  };
  backend: { uptimeSeconds: number; processUptimeSeconds: number; startedAt: string; apiHealth: string; version: string; nodeVersion: string };
  deployment: {
    platform: string;
    environment: string;
    publicUrl: string | null;
    gitCommit: string | null;
    gitBranch: string | null;
    healthCheckPath: string;
    sleepPolicy: string;
    lastBackupAt: string | null;
    backupCount: number;
  };
  microsoft: { deviceCodeSignIn: string; flow: string; clientIdTail: string; tenant: string; scope: string; tokenStorage: string };
  storage: {
    databaseBytes: number;
    walBytes: number;
    dataDirBytes: number;
    backups: Array<{ fileName: string; sizeBytes: number; createdAt: string }>;
    limits: { altareFreeDiskBytes: number; altareFreeMemoryBytes: number; altareFreeCpuPercent: number };
  };
  resources: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
    externalBytes: number;
    cpuPercent: number;
    loadAverage: number[];
    cpuCount: number;
    systemTotalMemoryBytes: number;
    systemFreeMemoryBytes: number;
  };
  recentErrors: Array<{ id: number; source: string; message: string; detail: string | null; createdAt: string }>;
}
