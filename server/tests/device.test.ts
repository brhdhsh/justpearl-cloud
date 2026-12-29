import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import supertest from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { hashDeviceToken, hashPairingCode } from '../src/crypto.js';
import { all, get, run } from '../src/db.js';
import type { DeviceRow, PairingCodeRow } from '../src/types.js';
import { createHarness, createPairingCode, linkMicrosoft, pairDevice, redeemCode, registerUser, sleep, SocketClient, waitFor, type Harness } from './helpers.js';

let h: Harness | null = null;

afterEach(async () => {
  if (h) await h.close();
  h = null;
});

const past = () => new Date(Date.now() - 60_000).toISOString();

describe('pairing system', () => {
  it('creates random, single-use pairing codes that are hashed at rest, listed without secrets and capped per user', async () => {
    h = await createHarness();
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com', 'password-123', 'Alex');

    const res = await agent.post('/api/pairing/create').send({ deviceName: 'Blueberry-PC' }).expect(201);
    expect(res.body.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(res.body.code).not.toMatch(/[01OI]/);
    expect(res.body.expiresInSeconds).toBe(300);
    expect(res.body.id).toMatch(/[0-9a-f-]{36}/);
    const ttl = Date.parse(res.body.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(290_000);
    expect(ttl).toBeLessThanOrEqual(300_000);

    const row = get<PairingCodeRow>(h.bundle.ctx.db, 'SELECT * FROM pairing_codes WHERE id = ?', res.body.id)!;
    expect(row.code_hash).toBe(hashPairingCode(res.body.code));
    expect(row.code_hash).not.toContain(res.body.code.replace('-', ''));
    expect(row.code_hint).toBe(`••••-${res.body.code.slice(-2)}`);
    expect(row.redeemed_at).toBeNull();
    expect(row.revoked_at).toBeNull();
    expect(JSON.stringify(row)).not.toContain(res.body.code);

    // Five active codes per user are allowed; the sixth is refused.
    const codes = [res.body.code as string];
    for (let i = 0; i < 4; i++) codes.push((await createPairingCode(agent)).code);
    expect(new Set(codes).size).toBe(5);
    const sixth = await agent.post('/api/pairing/create').send({}).expect(429);
    expect(sixth.body.error.code).toBe('TOO_MANY_PENDING_CODES');

    const list = await agent.get('/api/pairing').expect(200);
    expect(list.body.codes.length).toBe(5);
    for (const c of list.body.codes) {
      expect(c.status).toBe('active');
      expect(c.hint).toMatch(/^••••-[A-Z2-9]{2}$/);
      expect(Object.keys(c)).not.toContain('code_hash');
      expect(Object.keys(c)).not.toContain('code');
    }
    const rawList = JSON.stringify(list.body);
    for (const code of codes) expect(rawList).not.toContain(code);

    const audit = all<{ action: string }>(h.bundle.ctx.db, "SELECT action FROM audit_logs WHERE action = 'pairing.created'");
    expect(audit.length).toBe(5);

    // Another user does not see these codes.
    const other = h.agent();
    await registerUser(other, 'other@example.com');
    const otherList = await other.get('/api/pairing').expect(200);
    expect(otherList.body.codes.length).toBe(0);
    // Creating a code requires a session.
    await supertest(h.bundle.app).post('/api/pairing/create').send({}).expect(401);
  });

  it('expires codes, rejects revoked codes and unknown codes, and enforces one-time redemption', async () => {
    h = await createHarness();
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com', 'password-123', 'Alex');

    const badFormat = await redeemCode(h, 'nope').expect(400);
    expect(badFormat.body.error.code).toBe('INVALID_CODE_FORMAT');
    const notFound = await redeemCode(h, 'AAAA-AAAA').expect(404);
    expect(notFound.body.error.code).toBe('CODE_NOT_FOUND');

    // Expired code.
    const expired = await createPairingCode(agent, 'Old PC');
    run(h.bundle.ctx.db, 'UPDATE pairing_codes SET expires_at = ? WHERE id = ?', past(), expired.id);
    const expiredRes = await redeemCode(h, expired.code).expect(410);
    expect(expiredRes.body.error.code).toBe('CODE_EXPIRED');

    // Revoked code.
    const revoked = await createPairingCode(agent, 'Revoked PC');
    const revokeRes = await agent.delete(`/api/pairing/${revoked.id}`).expect(200);
    expect(revokeRes.body).toMatchObject({ ok: true, revoked: 'code', id: revoked.id });
    const revokedRedeem = await redeemCode(h, revoked.code).expect(410);
    expect(revokedRedeem.body.error.code).toBe('CODE_REVOKED');
    const listCodes = await agent.get('/api/pairing').expect(200);
    expect(listCodes.body.codes.find((c: { id: string }) => c.id === revoked.id).status).toBe('revoked');

    // Valid code: lowercase without the dash still works (normalisation).
    const good = await createPairingCode(agent, 'Blueberry-PC');
    const redeemed = await redeemCode(h, good.code.replace('-', '').toLowerCase(), { deviceName: 'Blueberry-PC' });
    expect(redeemed.status).toBe(201);
    const body = redeemed.body;
    expect(body.deviceId).toMatch(/[0-9a-f-]{36}/);
    expect(body.deviceToken).toMatch(/^jp_dev_[A-Za-z0-9_-]{43}$/);
    expect(body.wsUrl).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/ws$/);
    expect(body.heartbeatIntervalSeconds).toBe(25);
    expect(body.account).toEqual({ displayName: 'Alex' });
    const sessionMs = Date.parse(body.sessionExpiresAt) - Date.now();
    expect(sessionMs).toBeGreaterThan(29 * 24 * 3600_000);
    expect(sessionMs).toBeLessThanOrEqual(30 * 24 * 3600_000 + 5000);
    // The device token appears only in this response.
    expect(JSON.stringify(body)).not.toContain('tokenHash');

    const devRow = get<DeviceRow>(h.bundle.ctx.db, 'SELECT * FROM devices WHERE id = ?', body.deviceId)!;
    expect(devRow.name).toBe('Blueberry-PC');
    expect(devRow.mod_version).toBe('1.0.0');
    expect(devRow.minecraft_version).toBe('1.21.8');
    expect(devRow.loader).toBe('fabric');
    expect(devRow.pairing_code_id).toBe(good.id);
    expect(devRow.revoked_at).toBeNull();
    expect(devRow.last_seen_at).toBeNull();
    expect(devRow.token_hash).toBe(hashDeviceToken(body.deviceToken));
    expect(devRow.token_hash).not.toContain(body.deviceToken);
    expect(JSON.stringify(devRow)).not.toContain(body.deviceToken);

    const codeRow = get<PairingCodeRow>(h.bundle.ctx.db, 'SELECT * FROM pairing_codes WHERE id = ?', good.id)!;
    expect(codeRow.redeemed_at).toBeTruthy();
    expect(codeRow.redeemed_device_id).toBe(body.deviceId);

    // Replay of the same code is rejected and creates no extra device.
    const reuse = await redeemCode(h, good.code).expect(409);
    expect(reuse.body.error.code).toBe('CODE_ALREADY_USED');
    const uppercase = await redeemCode(h, good.code.toLowerCase()).expect(409);
    expect(uppercase.body.error.code).toBe('CODE_ALREADY_USED');
    expect(all(h.bundle.ctx.db, 'SELECT id FROM devices').length).toBe(1);

    // The code list marks it redeemed and links the device, without revealing the code.
    const after = await agent.get('/api/pairing').expect(200);
    const listed = after.body.codes.find((c: { id: string }) => c.id === good.id);
    expect(listed.status).toBe('redeemed');
    expect(listed.deviceId).toBe(body.deviceId);
    expect(listed.redeemedAt).toBeTruthy();
    expect(JSON.stringify(after.body)).not.toContain(good.code);

    // Events and audit trail.
    const eventTypes = all<{ type: string }>(h.bundle.ctx.db, 'SELECT type FROM connection_events WHERE device_id = ?', body.deviceId).map((e) => e.type);
    expect(eventTypes).toContain('pair_redeemed');
    const auditActions = all<{ action: string }>(h.bundle.ctx.db, 'SELECT action FROM audit_logs').map((a) => a.action);
    expect(auditActions).toContain('pairing.redeemed');
    expect(auditActions).toContain('device.paired');

    // Devices of another user are not visible or revocable.
    const other = h.agent();
    await registerUser(other, 'other@example.com');
    const otherDevices = await other.get('/api/devices').expect(200);
    expect(otherDevices.body.devices.length).toBe(0);
    await other.delete(`/api/pairing/${body.deviceId}`).expect(404);
    await other.delete(`/api/pairing/${good.id}`).expect(404);
  });
});

describe('device WebSocket communication', () => {
  it('authenticates a device, sends welcome, records heartbeats and live status, and reports disconnect', async () => {
    h = await createHarness({ withServer: true });
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com', 'password-123', 'Alex');
    const pair = await pairDevice(h, agent, 'Living Room PC');

    const ws = new SocketClient(h.port);
    await ws.opened();
    await ws.send({ type: 'auth', deviceToken: pair.deviceToken, modVersion: '1.0.0', minecraftVersion: '1.21.8', loader: 'fabric' });
    const welcome = await ws.waitMessage('welcome');
    expect(welcome.type).toBe('welcome');
    expect(welcome.deviceId).toBe(pair.deviceId);
    expect(welcome.deviceName).toBe('Living Room PC');
    expect(welcome.sessionExpiresAt).toBe(pair.sessionExpiresAt);
    expect(welcome.heartbeatIntervalSeconds).toBe(25);
    expect(typeof welcome.serverTime).toBe('string');
    expect(ws.messages.some((m) => m.type === 'error')).toBe(false);

    let conns = (await agent.get('/api/connections').expect(200)).body;
    expect(conns.summary).toEqual({ total: 1, online: 1, offline: 0, revoked: 0, expired: 0 });
    let c = conns.connections[0];
    expect(c.id).toBe(pair.deviceId);
    expect(c.status).toBe('online');
    expect(c.online).toBe(true);
    expect(c.connectedAt).toBeTruthy();
    expect(c.disconnectReason).toBeNull();
    expect(c.modVersion).toBe('1.0.0');
    expect(c.minecraftVersion).toBe('1.21.8');
    expect(c.loader).toBe('fabric');
    expect(c.live).toBeNull();
    expect(c.pairedAt).toBeTruthy();
    expect(conns.events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['pair_redeemed', 'connected']));

    const health = await supertest(h.bundle.app).get('/api/health').expect(200);
    expect(health.body.checks.websocket).toEqual({ onlineDevices: 1, sockets: 1 });

    // Heartbeat: acknowledged, last_seen_at updated, live game state exposed.
    await ws.send({ type: 'heartbeat', status: { inGame: true, player: 'Alex' } });
    const ack = await ws.waitMessage('heartbeat_ack');
    expect(ack.sessionExpiresAt).toBe(pair.sessionExpiresAt);
    expect(ack.heartbeatIntervalSeconds).toBe(25);
    expect(typeof ack.serverTime).toBe('string');

    conns = (await agent.get('/api/connections').expect(200)).body;
    c = conns.connections[0];
    expect(c.live).toEqual({ inGame: true, player: 'Alex' });
    expect(c.lastSeenAt).toBeTruthy();
    const devRow = get<DeviceRow>(h.bundle.ctx.db, 'SELECT * FROM devices WHERE id = ?', pair.deviceId)!;
    expect(devRow.last_seen_at).toBeTruthy();
    expect(Date.now() - Date.parse(devRow.last_seen_at!)).toBeLessThan(5000);

    await ws.send({ type: 'ping' });
    await ws.waitMessage('pong');
    await ws.send({ type: 'mystery' });
    const unknown = await ws.waitMessage('error');
    expect(unknown.code).toBe('UNKNOWN_MESSAGE');
    expect(ws.closed).toBe(false);

    // Normal socket close marks the device offline and records the disconnect.
    ws.close();
    expect(await ws.waitClosed()).toBe(1000);
    let offline = false;
    for (let i = 0; i < 60 && !offline; i++) {
      conns = (await agent.get('/api/connections').expect(200)).body;
      offline = conns.connections[0].status === 'offline';
      if (!offline) await sleep(25);
    }
    expect(offline).toBe(true);
    expect(conns.summary).toEqual({ total: 1, online: 0, offline: 1, revoked: 0, expired: 0 });
    c = conns.connections[0];
    expect(c.online).toBe(false);
    expect(c.connectedAt).toBeNull();
    expect(c.live).toBeNull();
    expect(c.disconnectReason).toMatch(/^connection_closed_/);
    expect(conns.events[0].type).toBe('disconnected');

    const healthAfter = await supertest(h.bundle.app).get('/api/health').expect(200);
    expect(healthAfter.body.checks.websocket.onlineDevices).toBe(0);
  });

  it('handles reconnection: a newer socket replaces the old one, invalid tokens are rejected, and header auth works', async () => {
    h = await createHarness({ withServer: true });
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com');
    const pair = await pairDevice(h, agent, 'Reconnect PC');
    const authMsg = { type: 'auth', deviceToken: pair.deviceToken, modVersion: '1.0.0', minecraftVersion: '1.21.8', loader: 'fabric' };

    const c1 = new SocketClient(h.port);
    await c1.send(authMsg);
    await c1.waitMessage('welcome');

    // A reconnecting client with the same device token takes over the session.
    const c2 = new SocketClient(h.port);
    await c2.send(authMsg);
    expect((await c2.waitMessage('welcome')).deviceId).toBe(pair.deviceId);
    const replaced = await c1.waitMessage('disconnect');
    expect(replaced.reason).toBe('replaced');
    expect(await c1.waitClosed()).toBe(4001);
    let conns = (await agent.get('/api/connections').expect(200)).body;
    expect(conns.summary.online).toBe(1);
    expect(conns.connections[0].online).toBe(true);

    // Unknown device token.
    const bad = new SocketClient(h.port);
    await bad.send({ type: 'auth', deviceToken: 'jp_dev_this-token-is-not-valid-000000000000000000000' });
    const badErr = await bad.waitMessage('error');
    expect(badErr.code).toBe('UNAUTHORIZED');
    expect(await bad.waitClosed()).toBe(4401);

    // First message must be auth.
    const noAuth = new SocketClient(h.port);
    await noAuth.send({ type: 'heartbeat' });
    const noAuthErr = await noAuth.waitMessage('error');
    expect(noAuthErr.code).toBe('UNAUTHORIZED');
    expect(await noAuth.waitClosed()).toBe(4401);

    // Malformed JSON.
    const garbage = new SocketClient(h.port);
    await garbage.opened();
    garbage.ws.send('this is not json');
    const garbageErr = await garbage.waitMessage('error');
    expect(garbageErr.code).toBe('BAD_MESSAGE');
    expect(await garbage.waitClosed()).toBe(4400);

    // Authorization: Bearer header (alternative to the auth message).
    const c3 = new SocketClient(h.port, { headers: { Authorization: `Bearer ${pair.deviceToken}` } });
    expect((await c3.waitMessage('welcome')).deviceId).toBe(pair.deviceId);
    expect((await c2.waitMessage('disconnect')).reason).toBe('replaced');
    expect(await c2.waitClosed()).toBe(4001);

    // Closing and connecting again counts as a new connection event.
    c3.close();
    expect(await c3.waitClosed()).toBe(1000);
    let offline = false;
    for (let i = 0; i < 60 && !offline; i++) {
      conns = (await agent.get('/api/connections').expect(200)).body;
      offline = conns.connections[0].status === 'offline';
      if (!offline) await sleep(25);
    }
    expect(offline).toBe(true);

    const c4 = new SocketClient(h.port);
    await c4.send(authMsg);
    expect((await c4.waitMessage('welcome')).deviceId).toBe(pair.deviceId);
    conns = (await agent.get('/api/connections').expect(200)).body;
    expect(conns.summary).toMatchObject({ online: 1, offline: 0 });
    expect(conns.events.filter((e: { type: string }) => e.type === 'connected').length).toBeGreaterThanOrEqual(4);
    c4.close();
    await c4.waitClosed();

    // Repeated bad auth does not affect the valid device session.
    conns = (await agent.get('/api/connections').expect(200)).body;
    expect(conns.connections.length).toBe(1);
    expect(get<DeviceRow>(h.bundle.ctx.db, 'SELECT * FROM devices WHERE id = ?', pair.deviceId)!.revoked_at).toBeNull();
  });

  it('revoking from the website or disconnecting from the mod closes the socket and blocks the token', async () => {
    h = await createHarness({ withServer: true });
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com', 'password-123', 'Alex');

    // --- Website revoke ---
    const pair1 = await pairDevice(h, agent, 'PC One');
    const s1 = new SocketClient(h.port);
    await s1.send({ type: 'auth', deviceToken: pair1.deviceToken, modVersion: '1.0.0', minecraftVersion: '1.21.8', loader: 'fabric' });
    await s1.waitMessage('welcome');

    const stranger = h.agent();
    await registerUser(stranger, 'stranger@example.com');
    await stranger.delete(`/api/pairing/${pair1.deviceId}`).expect(404);

    const del = await agent.delete(`/api/pairing/${pair1.deviceId}`).expect(200);
    expect(del.body).toMatchObject({ ok: true, revoked: 'device', id: pair1.deviceId });
    const disc = await s1.waitMessage('disconnect');
    expect(disc.reason).toBe('revoked');
    expect(await s1.waitClosed()).toBe(4403);

    let conns = (await agent.get('/api/connections').expect(200)).body;
    expect(conns.summary).toEqual({ total: 1, online: 0, offline: 0, revoked: 1, expired: 0 });
    let c = conns.connections[0];
    expect(c.status).toBe('revoked');
    expect(c.online).toBe(false);
    expect(c.revokedAt).toBeTruthy();
    const devRow = get<DeviceRow>(h.bundle.ctx.db, 'SELECT * FROM devices WHERE id = ?', pair1.deviceId)!;
    expect(devRow.revoked_at).toBeTruthy();
    // The originating pairing code is marked revoked too, so the list is consistent.
    const codeRow = get<PairingCodeRow>(h.bundle.ctx.db, 'SELECT * FROM pairing_codes WHERE id = ?', pair1.code.id)!;
    expect(codeRow.revoked_at).toBeTruthy();
    expect(conns.events.some((e: { type: string; detail: string | null }) => e.type === 'revoked')).toBe(true);
    expect(conns.events.some((e: { type: string; detail: string | null }) => e.type === 'disconnected' && e.detail === 'revoked')).toBe(true);

    // The revoked token cannot reconnect.
    const s1b = new SocketClient(h.port);
    await s1b.send({ type: 'auth', deviceToken: pair1.deviceToken });
    const revokedErr = await s1b.waitMessage('error');
    expect(revokedErr.code).toBe('REVOKED');
    expect(await s1b.waitClosed()).toBe(4403);

    // Revoking twice is idempotent and reports the same device.
    const delAgain = await agent.delete(`/api/pairing/${pair1.deviceId}`).expect(200);
    expect(delAgain.body.revoked).toBe('device');

    // --- Local disconnect from the mod (`/justpearl disconnect`) ---
    const pair2 = await pairDevice(h, agent, 'PC Two');
    const s2 = new SocketClient(h.port);
    await s2.send({ type: 'auth', deviceToken: pair2.deviceToken, modVersion: '1.0.0', minecraftVersion: '1.21.8', loader: 'fabric' });
    await s2.waitMessage('welcome');
    await s2.send({ type: 'disconnect', reason: 'user_disconnect' });
    const localDisc = await s2.waitMessage('disconnect');
    expect(localDisc.reason).toBe('user_disconnect');
    expect(await s2.waitClosed()).toBe(4000);
    const row2 = get<DeviceRow>(h.bundle.ctx.db, 'SELECT * FROM devices WHERE id = ?', pair2.deviceId)!;
    expect(row2.revoked_at).toBeTruthy();
    conns = (await agent.get('/api/connections').expect(200)).body;
    c = conns.connections.find((x: { id: string }) => x.id === pair2.deviceId);
    expect(c.status).toBe('revoked');
    expect(conns.events.some((e: { type: string; detail: string | null }) => e.type === 'disconnected' && e.detail === 'user_disconnect')).toBe(true);

    const s2b = new SocketClient(h.port);
    await s2b.send({ type: 'auth', deviceToken: pair2.deviceToken });
    expect((await s2b.waitMessage('error')).code).toBe('REVOKED');
    expect(await s2b.waitClosed()).toBe(4403);

    await agent.delete('/api/pairing/00000000-0000-4000-8000-000000000000').expect(404);
  });

  it('detects silent devices with heartbeat timeouts and expired device sessions', async () => {
    h = await createHarness({ withServer: true, heartbeatTimeoutSeconds: 0.35 });
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com');

    // 1. Silent device: no heartbeat within the timeout -> server disconnects it (code 4002).
    const pair1 = await pairDevice(h, agent, 'Silent PC');
    const s1 = new SocketClient(h.port);
    await s1.send({ type: 'auth', deviceToken: pair1.deviceToken, modVersion: '1.0.0', minecraftVersion: '1.21.8', loader: 'fabric' });
    await s1.waitMessage('welcome');
    const timeoutDisc = await s1.waitMessage('disconnect', 3000);
    expect(timeoutDisc.reason).toBe('heartbeat_timeout');
    expect(await s1.waitClosed()).toBe(4002);
    let conns = (await agent.get('/api/connections').expect(200)).body;
    let c1 = conns.connections.find((c: { id: string }) => c.id === pair1.deviceId);
    expect(c1.status).toBe('offline');
    expect(c1.disconnectReason).toBe('heartbeat_timeout');
    expect(conns.events.some((e: { type: string; detail: string | null }) => e.type === 'disconnected' && e.detail === 'heartbeat_timeout')).toBe(true);

    // 2. Device whose session already expired cannot authenticate.
    const pair2 = await pairDevice(h, agent, 'Expired PC');
    run(h.bundle.ctx.db, 'UPDATE devices SET session_expires_at = ? WHERE id = ?', past(), pair2.deviceId);
    const s2 = new SocketClient(h.port);
    await s2.send({ type: 'auth', deviceToken: pair2.deviceToken });
    const expiredErr = await s2.waitMessage('error');
    expect(expiredErr.code).toBe('SESSION_EXPIRED');
    expect(await s2.waitClosed()).toBe(4403);
    conns = (await agent.get('/api/connections').expect(200)).body;
    const c2 = conns.connections.find((c: { id: string }) => c.id === pair2.deviceId);
    expect(c2.status).toBe('expired');
    expect(c2.sessionExpired).toBe(true);
    expect(conns.summary.expired).toBe(1);

    // 3. A connected device whose session expires mid-connection is disconnected on its next heartbeat.
    const pair3 = await pairDevice(h, agent, 'Mid-session PC');
    const s3 = new SocketClient(h.port);
    await s3.send({ type: 'auth', deviceToken: pair3.deviceToken, modVersion: '1.0.0', minecraftVersion: '1.21.8', loader: 'fabric' });
    await s3.waitMessage('welcome');
    run(h.bundle.ctx.db, 'UPDATE devices SET session_expires_at = ? WHERE id = ?', past(), pair3.deviceId);
    await s3.send({ type: 'heartbeat', status: { inGame: false } });
    const midDisc = await s3.waitMessage('disconnect');
    expect(midDisc.reason).toBe('session_expired');
    expect(await s3.waitClosed()).toBe(4403);
    c1 = (await agent.get('/api/connections').expect(200)).body.connections.find((c: { id: string }) => c.id === pair3.deviceId);
    expect(c1.status).toBe('expired');
  });
});

describe('persistence and restart recovery', () => {
  it('keeps users, sessions, encrypted accounts and device tokens across a full server restart', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justpearl-restart-'));
    const first = await createHarness({ dataDir });
    const agent = first.agent();
    const user = await registerUser(agent, 'alex@example.com', 'password-123', 'Alex');
    const account = (await linkMicrosoft(agent, first.upstream, 'java', 'alice')).status.account;
    const pair = await pairDevice(first, agent, 'Persistent PC');
    const rawLogin = await supertest(first.bundle.app).post('/api/auth/login').send({ email: 'alex@example.com', password: 'password-123' }).expect(200);
    const cookie = String(rawLogin.headers['set-cookie']).split(';')[0];
    await supertest(first.bundle.app).get('/api/auth/me').set('Cookie', cookie).expect(200);
    const firstAccountRow = get<AccountRowLite>(first.bundle.ctx.db, 'SELECT refresh_token_enc, access_token_enc FROM accounts WHERE id = ?', account.id)!;
    await first.close({ keepData: true });
    expect(fs.existsSync(path.join(dataDir, 'justpearl.db'))).toBe(true);

    // "Restart": brand-new app, database handle, WebSocket hub and cipher built from the same data directory and key.
    h = await createHarness({ dataDir, withServer: true });
    expect(h.upstream.calls.length).toBe(0);

    // The copied session cookie still authenticates.
    const me = await supertest(h.bundle.app).get('/api/auth/me').set('Cookie', cookie).expect(200);
    expect(me.body.user.id).toBe(user.id);
    // Password login still works and duplicate registration is still refused.
    await supertest(h.bundle.app).post('/api/auth/register').send({ email: 'alex@example.com', password: 'password-123' }).expect(409);
    await supertest(h.bundle.app).post('/api/auth/login').send({ email: 'alex@example.com', password: 'password-123' }).expect(200);

    // Accounts survive and encrypted tokens are still readable with the same key (refresh re-verifies with upstream).
    const accounts = await supertest(h.bundle.app).get('/api/accounts').set('Cookie', cookie).expect(200);
    expect(accounts.body.accounts.length).toBe(1);
    expect(accounts.body.accounts[0]).toMatchObject({ id: account.id, profileName: 'AliceJava', authStatus: 'active', entitlementVerified: true });
    const secondAccountRow = get<AccountRowLite>(h.bundle.ctx.db, 'SELECT refresh_token_enc, access_token_enc FROM accounts WHERE id = ?', account.id)!;
    expect(secondAccountRow.refresh_token_enc).toBe(firstAccountRow.refresh_token_enc);
    expect(h.bundle.ctx.cipher.decrypt(secondAccountRow.refresh_token_enc!)).toBe('ms-refresh-alice');
    const refreshed = await supertest(h.bundle.app).post(`/api/accounts/${account.id}/refresh`).set('Cookie', cookie).expect(200);
    expect(refreshed.body.refreshed).toBe(true);
    expect(refreshed.body.account.authStatus).toBe('active');

    // The device token issued before the restart still opens an authenticated WebSocket.
    const ws = new SocketClient(h.port);
    await ws.send({ type: 'auth', deviceToken: pair.deviceToken, modVersion: '1.0.0', minecraftVersion: '1.21.8', loader: 'fabric' });
    const welcome = await ws.waitMessage('welcome');
    expect(welcome.deviceId).toBe(pair.deviceId);
    const conns = await supertest(h.bundle.app).get('/api/connections').set('Cookie', cookie).expect(200);
    expect(conns.body.summary).toMatchObject({ total: 1, online: 1 });
    ws.close();
    await ws.waitClosed();

    // Pairing code from before the restart is still recorded as redeemed and cannot be reused.
    const reuse = await redeemCode(h, pair.code.code).expect(409);
    expect(reuse.body.error.code).toBe('CODE_ALREADY_USED');
  });
});

interface AccountRowLite {
  refresh_token_enc: string | null;
  access_token_enc: string | null;
}
