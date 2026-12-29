import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { Config } from './config.js';
import { hashDeviceToken } from './crypto.js';
import { get, run, type Db } from './db.js';
import type { Logger } from './logger.js';
import type { DeviceRow } from './types.js';

export type DisconnectReason = 'revoked' | 'session_expired' | 'replaced' | 'heartbeat_timeout';

interface Conn {
  deviceId: string;
  userId: string;
  name: string;
  sessionExpiresAt: string;
  connectedAt: string;
  lastActivity: number;
  socket: WebSocket;
  endReason: string | null;
  status: { inGame: boolean; player: string | null } | null;
}

interface SocketMeta {
  conn: Conn | null;
  authTimer: NodeJS.Timeout | null;
  msgWindowStart: number;
  msgCount: number;
  lastActivity: number;
}

const MAX_MESSAGES_PER_WINDOW = 120;
const MESSAGE_WINDOW_MS = 60_000;
const CLOSE_CODES: Record<DisconnectReason, number> = {
  revoked: 4403,
  session_expired: 4403,
  replaced: 4001,
  heartbeat_timeout: 4002,
};

export interface WsHubDeps {
  db: Db;
  config: Config;
  logger: Logger;
}

/** WebSocket hub for paired Minecraft mods. One active socket per device. */
export class WsHub {
  private wss: WebSocketServer | null = null;
  private readonly conns = new Map<string, Conn>();
  private readonly socketMeta = new Map<WebSocket, SocketMeta>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: WsHubDeps) {}

  attach(server: HttpServer): void {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false });
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      let pathname = '';
      try {
        pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      } catch {
        socket.destroy();
        return;
      }
      if (pathname !== '/ws') {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss!.handleUpgrade(req, socket, head, (ws) => this.handleConnection(ws, req));
    });
    const sweepMs = Math.max(250, Math.min(15_000, Math.floor(this.deps.config.heartbeatTimeoutSeconds * 1000 / 4)));
    this.sweepTimer = setInterval(() => this.sweep(), sweepMs);
    this.sweepTimer.unref?.();
  }

  async close(): Promise<void> {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    for (const conn of [...this.conns.values()]) {
      try {
        conn.socket.close(1001, 'server_shutdown');
      } catch {
        /* ignore */
      }
    }
    for (const ws of this.socketMeta.keys()) {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    }
    this.conns.clear();
    this.socketMeta.clear();
    const wss = this.wss;
    this.wss = null;
    if (wss) {
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  }

  private recordEvent(deviceId: string, userId: string, type: string, detail: string | null): void {
    try {
      run(this.deps.db, 'INSERT INTO connection_events (device_id, user_id, type, detail, created_at) VALUES (?, ?, ?, ?, ?)', deviceId, userId, type, detail, new Date().toISOString());
    } catch (err) {
      this.deps.logger.warn('Failed to record connection event', { type });
    }
  }

  private send(ws: WebSocket, payload: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        /* socket is going away */
      }
    }
  }

  private reject(ws: WebSocket, closeCode: number, code: string, message: string): void {
    const meta = this.socketMeta.get(ws);
    if (meta?.authTimer) clearTimeout(meta.authTimer);
    if (meta) meta.authTimer = null;
    this.send(ws, { type: 'error', code, message });
    try {
      ws.close(closeCode, code);
    } catch {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
    }
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const now = Date.now();
    const meta: SocketMeta = { conn: null, authTimer: null, msgWindowStart: now, msgCount: 0, lastActivity: now };
    this.socketMeta.set(ws, meta);
    meta.authTimer = setTimeout(() => {
      if (!meta.conn) this.reject(ws, 4401, 'UNAUTHORIZED', 'Authentication timeout. Send an auth message first.');
    }, this.deps.config.wsAuthTimeoutMs);
    meta.authTimer.unref?.();

    ws.on('message', (data, isBinary) => this.onMessage(ws, meta, data, isBinary));
    ws.on('close', (code) => this.onClose(ws, meta, code));
    ws.on('error', () => {
      /* close handler cleans up */
    });

    const header = req.headers.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      this.authenticate(ws, meta, header.slice(7).trim(), {});
    }
  }

  private onMessage(ws: WebSocket, meta: SocketMeta, data: WebSocket.RawData, isBinary: boolean): void {
    const now = Date.now();
    meta.lastActivity = now;
    if (now - meta.msgWindowStart > MESSAGE_WINDOW_MS) {
      meta.msgWindowStart = now;
      meta.msgCount = 0;
    }
    meta.msgCount += 1;
    if (meta.msgCount > MAX_MESSAGES_PER_WINDOW) {
      if (meta.conn) {
        const conn = meta.conn;
        conn.endReason = 'rate_limited';
        this.conns.delete(conn.deviceId);
        this.recordEvent(conn.deviceId, conn.userId, 'disconnected', 'rate_limited');
      }
      this.reject(ws, 4008, 'RATE_LIMITED', 'Too many messages.');
      return;
    }
    if (isBinary) {
      this.reject(ws, 4400, 'BAD_MESSAGE', 'Binary messages are not supported.');
      return;
    }
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(data.toString());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      msg = parsed as Record<string, unknown>;
    } catch {
      this.reject(ws, 4400, 'BAD_MESSAGE', 'Messages must be JSON objects.');
      return;
    }
    const type = typeof msg.type === 'string' ? msg.type : '';

    if (!meta.conn) {
      if (type === 'auth' && typeof msg.deviceToken === 'string') {
        this.authenticate(ws, meta, msg.deviceToken, {
          modVersion: typeof msg.modVersion === 'string' ? msg.modVersion.slice(0, 40) : undefined,
          minecraftVersion: typeof msg.minecraftVersion === 'string' ? msg.minecraftVersion.slice(0, 40) : undefined,
          loader: typeof msg.loader === 'string' ? msg.loader.slice(0, 40) : undefined,
        });
      } else {
        this.reject(ws, 4401, 'UNAUTHORIZED', 'Send an auth message with your device token first.');
      }
      return;
    }

    const conn = meta.conn;
    if (conn.endReason) return;

    if (type === 'disconnect') {
      // Local disconnect from the mod: revoke the device session so the token cannot be reused.
      conn.endReason = 'user_disconnect';
      this.conns.delete(conn.deviceId);
      run(this.deps.db, 'UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?', new Date().toISOString(), conn.deviceId);
      this.recordEvent(conn.deviceId, conn.userId, 'disconnected', 'user_disconnect');
      this.recordEvent(conn.deviceId, conn.userId, 'revoked', 'disconnected in Minecraft');
      this.send(ws, { type: 'disconnect', reason: 'user_disconnect' });
      try {
        ws.close(4000, 'user_disconnect');
      } catch {
        /* ignore */
      }
      return;
    }

    if (type === 'heartbeat' || type === 'ping') {
      const device = get<DeviceRow>(this.deps.db, 'SELECT * FROM devices WHERE id = ?', conn.deviceId);
      if (!device || device.revoked_at) {
        this.disconnectDevice(conn.deviceId, 'revoked');
        return;
      }
      if (Date.parse(device.session_expires_at) <= Date.now()) {
        this.disconnectDevice(conn.deviceId, 'session_expired');
        return;
      }
      if (type === 'heartbeat') {
        const status = (msg.status && typeof msg.status === 'object' ? msg.status : {}) as Record<string, unknown>;
        conn.status = {
          inGame: status.inGame === true,
          player: typeof status.player === 'string' ? status.player.replace(/[^\w .-]/g, '').slice(0, 32) || null : null,
        };
      }
      conn.lastActivity = Date.now();
      run(this.deps.db, 'UPDATE devices SET last_seen_at = ? WHERE id = ?', new Date().toISOString(), conn.deviceId);
      this.send(ws, {
        type: type === 'ping' ? 'pong' : 'heartbeat_ack',
        serverTime: new Date().toISOString(),
        sessionExpiresAt: device.session_expires_at,
        heartbeatIntervalSeconds: this.deps.config.heartbeatIntervalSeconds,
      });
      return;
    }

    this.send(ws, { type: 'error', code: 'UNKNOWN_MESSAGE', message: `Unknown message type "${type}".` });
  }

  private authenticate(ws: WebSocket, meta: SocketMeta, token: string, info: { modVersion?: string; minecraftVersion?: string; loader?: string }): void {
    if (meta.conn) return;
    const { db, config, logger } = this.deps;
    const device = token.length >= 16 ? get<DeviceRow>(db, 'SELECT * FROM devices WHERE token_hash = ?', hashDeviceToken(token)) : undefined;
    if (!device) {
      this.reject(ws, 4401, 'UNAUTHORIZED', 'This device token is not valid. Pair the mod again from the website.');
      return;
    }
    if (device.revoked_at) {
      this.reject(ws, 4403, 'REVOKED', 'This device pairing was revoked. Create a new pairing code on the website and pair again.');
      return;
    }
    if (Date.parse(device.session_expires_at) <= Date.now()) {
      this.reject(ws, 4403, 'SESSION_EXPIRED', 'This device session expired. Create a new pairing code on the website and pair again.');
      return;
    }

    const existing = this.conns.get(device.id);
    if (existing && existing.socket !== ws) {
      this.disconnectDevice(device.id, 'replaced');
    }

    if (meta.authTimer) clearTimeout(meta.authTimer);
    meta.authTimer = null;
    const now = new Date().toISOString();
    const conn: Conn = {
      deviceId: device.id,
      userId: device.user_id,
      name: device.name,
      sessionExpiresAt: device.session_expires_at,
      connectedAt: now,
      lastActivity: Date.now(),
      socket: ws,
      endReason: null,
      status: null,
    };
    meta.conn = conn;
    this.conns.set(device.id, conn);
    run(
      db,
      'UPDATE devices SET last_seen_at = ?, mod_version = COALESCE(?, mod_version), minecraft_version = COALESCE(?, minecraft_version), loader = COALESCE(?, loader) WHERE id = ?',
      now,
      info.modVersion ?? null,
      info.minecraftVersion ?? null,
      info.loader ?? null,
      device.id,
    );
    this.recordEvent(device.id, device.user_id, 'connected', info.minecraftVersion ? `minecraft ${info.minecraftVersion}` : null);
    logger.info('Device connected', { deviceId: device.id });
    this.send(ws, {
      type: 'welcome',
      deviceId: device.id,
      deviceName: device.name,
      sessionExpiresAt: device.session_expires_at,
      heartbeatIntervalSeconds: config.heartbeatIntervalSeconds,
      serverTime: now,
    });
  }

  private onClose(ws: WebSocket, meta: SocketMeta, code: number): void {
    if (meta.authTimer) clearTimeout(meta.authTimer);
    this.socketMeta.delete(ws);
    const conn = meta.conn;
    if (conn && this.conns.get(conn.deviceId) === conn) {
      this.conns.delete(conn.deviceId);
      this.recordEvent(conn.deviceId, conn.userId, 'disconnected', conn.endReason ?? `connection_closed_${code}`);
    }
  }

  private sweep(): void {
    const now = Date.now();
    const timeoutMs = this.deps.config.heartbeatTimeoutSeconds * 1000;
    for (const conn of [...this.conns.values()]) {
      if (Date.parse(conn.sessionExpiresAt) <= now) {
        this.disconnectDevice(conn.deviceId, 'session_expired');
      } else if (now - conn.lastActivity > timeoutMs) {
        this.disconnectDevice(conn.deviceId, 'heartbeat_timeout');
      }
    }
  }

  /** Disconnect and notify a device socket (if connected). Returns true when a socket was closed. */
  disconnectDevice(deviceId: string, reason: DisconnectReason): boolean {
    const conn = this.conns.get(deviceId);
    if (!conn) return false;
    conn.endReason = reason;
    this.conns.delete(deviceId);
    this.send(conn.socket, { type: 'disconnect', reason });
    try {
      conn.socket.close(CLOSE_CODES[reason], reason);
    } catch {
      try {
        conn.socket.terminate();
      } catch {
        /* ignore */
      }
    }
    this.recordEvent(deviceId, conn.userId, 'disconnected', reason);
    return true;
  }

  isOnline(deviceId: string): boolean {
    const conn = this.conns.get(deviceId);
    return Boolean(conn && conn.socket.readyState === WebSocket.OPEN);
  }

  connectedAt(deviceId: string): string | null {
    return this.conns.get(deviceId)?.connectedAt ?? null;
  }

  liveStatus(deviceId: string): { inGame: boolean; player: string | null } | null {
    return this.conns.get(deviceId)?.status ?? null;
  }

  onlineCount(): number {
    let n = 0;
    for (const id of this.conns.keys()) if (this.isOnline(id)) n += 1;
    return n;
  }

  stats(): { onlineDevices: number; sockets: number } {
    return { onlineDevices: this.onlineCount(), sockets: this.conns.size };
  }
}
