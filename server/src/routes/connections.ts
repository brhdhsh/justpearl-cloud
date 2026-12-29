import { Router } from 'express';
import { all, type Db } from '../db.js';
import type { AppContext } from '../flows.js';
import { requireUser } from '../security.js';
import type { DeviceRow } from '../types.js';

interface EventRow {
  id: number;
  device_id: string | null;
  type: string;
  detail: string | null;
  created_at: string;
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

export function buildConnections(ctx: AppContext, userId: string): { connections: ConnectionView[]; summary: { total: number; online: number; offline: number; revoked: number; expired: number }; events: Array<{ id: number; deviceId: string | null; type: string; detail: string | null; createdAt: string }> } {
  const now = Date.now();
  const devices = all<DeviceRow>(ctx.db, 'SELECT * FROM devices WHERE user_id = ? ORDER BY created_at DESC', userId);
  const events = all<EventRow>(ctx.db, 'SELECT id, device_id, type, detail, created_at FROM connection_events WHERE user_id = ? ORDER BY id DESC LIMIT 40', userId);

  const connections: ConnectionView[] = devices.map((d) => {
    const sessionExpired = Date.parse(d.session_expires_at) <= now;
    const online = !d.revoked_at && !sessionExpired && ctx.hub.isOnline(d.id);
    const status: ConnectionView['status'] = d.revoked_at ? 'revoked' : sessionExpired ? 'expired' : online ? 'online' : 'offline';
    const lastDisconnect = events.find((e) => e.device_id === d.id && (e.type === 'disconnected' || e.type === 'revoked'));
    return {
      id: d.id,
      name: d.name,
      status,
      online,
      pairedAt: d.created_at,
      connectedAt: online ? ctx.hub.connectedAt(d.id) : null,
      lastSeenAt: d.last_seen_at,
      sessionExpiresAt: d.session_expires_at,
      sessionExpired,
      revokedAt: d.revoked_at,
      modVersion: d.mod_version,
      minecraftVersion: d.minecraft_version,
      loader: d.loader,
      disconnectReason: status === 'online' ? null : (d.revoked_at ? 'revoked' : lastDisconnect?.detail ?? null),
      live: online ? ctx.hub.liveStatus(d.id) : null,
    };
  });

  const summary = {
    total: connections.length,
    online: connections.filter((c) => c.status === 'online').length,
    offline: connections.filter((c) => c.status === 'offline').length,
    revoked: connections.filter((c) => c.status === 'revoked').length,
    expired: connections.filter((c) => c.status === 'expired').length,
  };

  return {
    connections,
    summary,
    events: events.map((e) => ({ id: e.id, deviceId: e.device_id, type: e.type, detail: e.detail, createdAt: e.created_at })),
  };
}

export function connectionsRouter(ctx: AppContext): Router {
  const db: Db = ctx.db;
  const router = Router();
  const requireAuth = requireUser(db);

  router.get('/connections', requireAuth, (req, res) => {
    res.json(buildConnections(ctx, req.auth!.user!.id));
  });

  router.get('/devices', requireAuth, (req, res) => {
    const data = buildConnections(ctx, req.auth!.user!.id);
    res.json({ devices: data.connections, summary: data.summary });
  });

  return router;
}
