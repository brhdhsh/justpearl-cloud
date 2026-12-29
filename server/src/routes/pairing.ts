import { Router } from 'express';
import { z } from 'zod';
import { generateDeviceToken, generatePairingCode, hashDeviceToken, hashPairingCode, normalizePairingCode, randomId } from '../crypto.js';
import { all, get, run, transaction } from '../db.js';
import type { AppContext } from '../flows.js';
import { ApiError, asyncRoute, clientIp, createRateLimiter, parseBody } from '../http.js';
import { audit, requireUser } from '../security.js';
import type { DeviceRow, PairingCodeRow, UserRow } from '../types.js';

const createSchema = z.object({ deviceName: z.string().trim().min(1).max(40).optional() });
const redeemSchema = z.object({
  code: z.string().trim().min(4).max(24),
  deviceName: z.string().trim().min(1).max(48).optional(),
  modVersion: z.string().trim().min(1).max(40).optional(),
  minecraftVersion: z.string().trim().min(1).max(40).optional(),
  loader: z.string().trim().min(1).max(40).optional(),
});

const MAX_PENDING_CODES = 5;
const REDEEM_WINDOW_MS = 10 * 60_000;

export interface PublicDevice {
  id: string;
  name: string;
  modVersion: string | null;
  minecraftVersion: string | null;
  loader: string | null;
  pairedAt: string;
  lastSeenAt: string | null;
  sessionExpiresAt: string;
  revokedAt: string | null;
  sessionExpired: boolean;
}

export function publicDevice(row: DeviceRow, nowMs = Date.now()): PublicDevice {
  return {
    id: row.id,
    name: row.name,
    modVersion: row.mod_version,
    minecraftVersion: row.minecraft_version,
    loader: row.loader,
    pairedAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    sessionExpiresAt: row.session_expires_at,
    revokedAt: row.revoked_at,
    sessionExpired: Date.parse(row.session_expires_at) <= nowMs,
  };
}

export function pairingRouter(ctx: AppContext): Router {
  const { db, config, hub } = ctx;
  const router = Router();
  const requireAuth = requireUser(db);
  const createLimit = createRateLimiter({ name: 'pairing-create', windowMs: 10 * 60_000, max: 30 });
  const redeemLimit = createRateLimiter({ name: 'pairing-redeem', windowMs: REDEEM_WINDOW_MS, max: 20, message: 'Too many pairing attempts. Wait a few minutes and try again.' });

  router.post(
    '/create',
    requireAuth,
    createLimit,
    (req, res) => {
      const user = req.auth!.user!;
      const body = parseBody(createSchema, req);
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const pendingRow = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM pairing_codes WHERE user_id = ? AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > ?', user.id, nowIso);
      if (Number(pendingRow?.n ?? 0) >= MAX_PENDING_CODES) {
        throw new ApiError(429, 'TOO_MANY_PENDING_CODES', 'You already have 5 active pairing codes. Wait for one to expire or revoke one first.');
      }
      let code = '';
      let hash = '';
      for (let attempt = 0; attempt < 8; attempt++) {
        code = generatePairingCode();
        hash = hashPairingCode(code);
        if (!get<{ id: string }>(db, 'SELECT id FROM pairing_codes WHERE code_hash = ?', hash)) break;
        if (attempt === 7) throw new ApiError(500, 'CODE_GENERATION_FAILED', 'Could not generate a unique pairing code. Try again.');
      }
      const id = randomId();
      const expiresAt = new Date(now + config.pairingTtlMs).toISOString();
      const hint = `••••-${code.slice(-2)}`;
      run(db, 'INSERT INTO pairing_codes (id, user_id, code_hash, code_hint, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', id, user.id, hash, hint, nowIso, expiresAt);
      audit(db, { actorType: 'user', actorId: user.id, action: 'pairing.created', targetType: 'pairing_code', targetId: id, ip: clientIp(req), detail: body.deviceName ?? null });
      res.status(201).json({ id, code, expiresAt, expiresInSeconds: Math.round(config.pairingTtlMs / 1000), deviceName: body.deviceName ?? null });
    },
  );

  router.get('/', requireAuth, (req, res) => {
    const user = req.auth!.user!;
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const rows = all<PairingCodeRow>(db, 'SELECT * FROM pairing_codes WHERE user_id = ? ORDER BY created_at DESC LIMIT 25', user.id);
    res.json({
      codes: rows.map((r) => ({
        id: r.id,
        hint: r.code_hint,
        status: r.revoked_at ? 'revoked' : r.redeemed_at ? 'redeemed' : Date.parse(r.expires_at) <= now ? 'expired' : 'active',
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        redeemedAt: r.redeemed_at,
        revokedAt: r.revoked_at,
        deviceId: r.redeemed_device_id,
      })),
    });
  });

  // Called by the Minecraft mod. Public, rate-limited, one-time codes.
  router.post(
    '/redeem',
    redeemLimit,
    asyncRoute(async (req, res) => {
      const body = parseBody(redeemSchema, req);
      const normalized = normalizePairingCode(body.code);
      if (!normalized) throw new ApiError(400, 'INVALID_CODE_FORMAT', 'That is not a valid pairing code. Codes look like ABCD-EFGH.');
      const codeHash = hashPairingCode(normalized);
      const now = Date.now();
      const nowIso = new Date(now).toISOString();

      const outcome = transaction(db, () => {
        const codeRow = get<PairingCodeRow>(db, 'SELECT * FROM pairing_codes WHERE code_hash = ?', codeHash);
        if (!codeRow) return { error: new ApiError(404, 'CODE_NOT_FOUND', 'Pairing code not found. Check the code on the website.') };
        if (codeRow.revoked_at) return { error: new ApiError(410, 'CODE_REVOKED', 'This pairing code was revoked. Create a new code on the website.') };
        if (codeRow.redeemed_at) return { error: new ApiError(409, 'CODE_ALREADY_USED', 'This pairing code was already used. Create a new code on the website.') };
        if (Date.parse(codeRow.expires_at) <= now) return { error: new ApiError(410, 'CODE_EXPIRED', 'This pairing code expired. Create a new code on the website.') };
        const user = get<UserRow>(db, 'SELECT * FROM users WHERE id = ?', codeRow.user_id);
        if (!user || user.disabled) return { error: new ApiError(404, 'CODE_NOT_FOUND', 'Pairing code not found. Check the code on the website.') };

        const deviceId = randomId();
        const deviceToken = generateDeviceToken();
        const sessionExpiresAt = new Date(now + config.deviceSessionTtlMs).toISOString();
        const deviceName = (body.deviceName?.trim() || `Minecraft device`).slice(0, 48);
        const claimed = run(db, 'UPDATE pairing_codes SET redeemed_at = ?, redeemed_device_id = ? WHERE id = ? AND redeemed_at IS NULL AND revoked_at IS NULL', nowIso, deviceId, codeRow.id);
        if (claimed.changes !== 1) return { error: new ApiError(409, 'CODE_ALREADY_USED', 'This pairing code was already used. Create a new code on the website.') };
        run(
          db,
          'INSERT INTO devices (id, user_id, name, token_hash, mod_version, minecraft_version, loader, created_at, last_seen_at, session_expires_at, revoked_at, pairing_code_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)',
          deviceId,
          user.id,
          deviceName,
          hashDeviceToken(deviceToken),
          body.modVersion ?? null,
          body.minecraftVersion ?? null,
          body.loader ?? null,
          nowIso,
          sessionExpiresAt,
          codeRow.id,
        );
        run(db, 'INSERT INTO connection_events (device_id, user_id, type, detail, created_at) VALUES (?, ?, ?, ?, ?)', deviceId, user.id, 'pair_redeemed', body.minecraftVersion ?? null, nowIso);
        audit(db, { actorType: 'device', actorId: deviceId, action: 'pairing.redeemed', targetType: 'device', targetId: deviceId, ip: clientIp(req), detail: `${body.loader ?? 'unknown'} ${body.modVersion ?? ''}`.trim() });
        return { deviceId, deviceToken, sessionExpiresAt, displayName: user.display_name };
      });
      if ('error' in outcome && outcome.error) throw outcome.error;
      const ok = outcome as { deviceId: string; deviceToken: string; sessionExpiresAt: string; displayName: string };
      audit(db, { actorType: 'device', actorId: ok.deviceId, action: 'device.paired', targetType: 'device', targetId: ok.deviceId, ip: clientIp(req) });
      const wsProto = req.protocol === 'https' ? 'wss' : 'ws';
      const baseUrl = config.appOrigin ?? `${req.protocol}://${req.get('host')}`;
      res.status(201).json({
        deviceId: ok.deviceId,
        deviceToken: ok.deviceToken,
        sessionExpiresAt: ok.sessionExpiresAt,
        wsUrl: `${baseUrl.replace(/^http/i, 'ws')}/ws`,
        heartbeatIntervalSeconds: config.heartbeatIntervalSeconds,
        account: { displayName: ok.displayName },
      });
    }),
  );

  // Revoke a device (id = device id) or a pending pairing code (id = code id).
  router.delete('/:id', requireAuth, (req, res) => {
    const user = req.auth!.user!;
    const id = String(req.params.id).slice(0, 64);
    const nowIso = new Date().toISOString();
    const device = get<DeviceRow>(db, 'SELECT * FROM devices WHERE id = ? AND user_id = ?', id, user.id);
    if (device) {
      if (!device.revoked_at) {
        run(db, 'UPDATE devices SET revoked_at = ? WHERE id = ?', nowIso, device.id);
        run(db, 'UPDATE pairing_codes SET revoked_at = COALESCE(revoked_at, ?) WHERE redeemed_device_id = ?', nowIso, device.id);
        const wasOnline = hub.disconnectDevice(device.id, 'revoked');
        run(db, 'INSERT INTO connection_events (device_id, user_id, type, detail, created_at) VALUES (?, ?, ?, ?, ?)', device.id, user.id, 'revoked', wasOnline ? 'revoked while connected' : 'revoked', nowIso);
        audit(db, { actorType: 'user', actorId: user.id, action: 'device.revoked', targetType: 'device', targetId: device.id, ip: clientIp(req) });
      }
      res.json({ ok: true, revoked: 'device', id: device.id });
      return;
    }
    const codeRow = get<PairingCodeRow>(db, 'SELECT * FROM pairing_codes WHERE id = ? AND user_id = ?', id, user.id);
    if (!codeRow) throw new ApiError(404, 'PAIRING_NOT_FOUND', 'Pairing not found.');
    if (!codeRow.redeemed_at && !codeRow.revoked_at) {
      run(db, 'UPDATE pairing_codes SET revoked_at = ? WHERE id = ?', nowIso, codeRow.id);
      audit(db, { actorType: 'user', actorId: user.id, action: 'pairing.revoked', targetType: 'pairing_code', targetId: codeRow.id, ip: clientIp(req) });
    }
    res.json({ ok: true, revoked: 'code', id: codeRow.id });
  });

  return router;
}
