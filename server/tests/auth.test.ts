import fs from 'node:fs';
import path from 'node:path';
import supertest from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { all, get } from '../src/db.js';
import type { SessionRow } from '../src/types.js';
import { createHarness, linkMicrosoft, registerUser, type Harness } from './helpers.js';

let h: Harness | null = null;

afterEach(async () => {
  if (h) await h.close();
  h = null;
});

describe('website and website authentication', () => {
  it('serves the built website and a healthy backend status', async () => {
    h = await createHarness();
    const indexHtml = fs.readFileSync(path.join(process.cwd(), '..', 'web', 'dist', 'index.html'), 'utf8');
    expect(indexHtml).toContain('JustPearl Cloud');

    const page = await supertest(h.bundle.app).get('/').expect(200);
    expect(page.headers['content-type']).toMatch(/text\/html/);
    expect(page.text).toContain('<div id="root"></div>');
    expect(page.text).toContain('/assets/');
    expect(page.headers['content-security-policy']).toContain("default-src 'self'");
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect(page.headers['x-frame-options']).toBe('DENY');

    // SPA fallback for client-side routes.
    const fallback = await supertest(h.bundle.app).get('/some/client/route').expect(200);
    expect(fallback.text).toContain('<div id="root"></div>');

    const health = await supertest(h.bundle.app).get('/api/health').expect(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.service).toBe('justpearl-cloud');
    expect(health.body.checks.database).toBe('ok');
    expect(health.body.checks.microsoftAuth).toBe('configured');
    expect(health.body.checks.websocket).toEqual({ onlineDevices: 0, sockets: 0 });
    expect(health.body.hosting.sleeping).toBe(false);
    expect(health.body.features).toMatchObject({ java: true, bedrock: true, devicePairing: true, websocket: true });

    const alias = await supertest(h.bundle.app).get('/health').expect(200);
    expect(alias.body.status).toBe('ok');

    const missingApi = await supertest(h.bundle.app).get('/api/does-not-exist').expect(404);
    expect(missingApi.body.error.code).toBe('NOT_FOUND');
    const badJson = await supertest(h.bundle.app).post('/api/auth/login').set('Content-Type', 'application/json').send('{bad json').expect(400);
    expect(badJson.body.error.code).toBe('INVALID_JSON');
  });

  it('registers a user, keeps a secure cookie session, rejects bad credentials and logs out', async () => {
    h = await createHarness();
    const agent = h.agent();

    const weak = await agent.post('/api/auth/register').send({ email: 'weak@example.com', password: 'short' }).expect(400);
    expect(weak.body.error.code).toBe('VALIDATION_ERROR');
    const badEmail = await agent.post('/api/auth/register').send({ email: 'not-an-email', password: 'password-123' }).expect(400);
    expect(badEmail.body.error.code).toBe('VALIDATION_ERROR');

    const reg = await agent.post('/api/auth/register').send({ email: 'Alex@Example.com ', password: 'password-123', displayName: 'Alex' }).expect(201);
    expect(reg.body.user.email).toBe('alex@example.com');
    expect(reg.body.user.displayName).toBe('Alex');
    expect(JSON.stringify(reg.body)).not.toContain('password_hash');
    const setCookie = String(reg.headers['set-cookie']);
    expect(setCookie).toContain('jp_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');

    const me = await agent.get('/api/auth/me').expect(200);
    expect(me.body.user.email).toBe('alex@example.com');

    const dup = await supertest(h.bundle.app).post('/api/auth/register').send({ email: 'alex@example.com', password: 'password-123' }).expect(409);
    expect(dup.body.error.code).toBe('EMAIL_IN_USE');

    await agent.post('/api/auth/logout').expect(200);
    await agent.get('/api/auth/me').expect(401);

    const wrong = await agent.post('/api/auth/login').send({ email: 'alex@example.com', password: 'wrong-password' }).expect(401);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    const unknown = await agent.post('/api/auth/login').send({ email: 'nobody@example.com', password: 'password-123' }).expect(401);
    expect(unknown.body.error.code).toBe('INVALID_CREDENTIALS');

    const login = await agent.post('/api/auth/login').send({ email: 'ALEX@example.com', password: 'password-123' }).expect(200);
    expect(login.body.user.displayName).toBe('Alex');
    await agent.get('/api/auth/me').expect(200);

    // Passwords are stored as scrypt hashes, never as plaintext.
    const userRow = get<{ password_hash: string }>(h.bundle.ctx.db, 'SELECT password_hash FROM users WHERE email = ?', 'alex@example.com')!;
    expect(userRow.password_hash.startsWith('scrypt$')).toBe(true);
    expect(userRow.password_hash).not.toContain('password-123');
  });

  it('secure logout revokes the session token so a copied cookie stops working', async () => {
    h = await createHarness();
    const agent = h.agent();
    const user = await registerUser(agent, 'alex@example.com');
    const me = await agent.get('/api/auth/me').expect(200);
    expect(me.body.user.id).toBe(user.id);
    // Grab the raw session cookie from the agent's jar by registering a separate raw request.
    const rawLogin = await supertest(h.bundle.app).post('/api/auth/login').send({ email: 'alex@example.com', password: 'password-123' }).expect(200);
    const rawCookie = String(rawLogin.headers['set-cookie']).split(';')[0];
    await supertest(h.bundle.app).get('/api/auth/me').set('Cookie', rawCookie).expect(200);

    // Log out that second session using its own cookie.
    await supertest(h.bundle.app).post('/api/auth/logout').set('Cookie', rawCookie).expect(200);
    await supertest(h.bundle.app).get('/api/auth/me').set('Cookie', rawCookie).expect(401);

    const sessions = all<SessionRow>(h.bundle.ctx.db, 'SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at ASC', user.id);
    expect(sessions.length).toBe(2);
    expect(sessions.filter((s) => s.revoked_at !== null).length).toBe(1);
    // The agent's still-valid session lists only itself.
    const list = await agent.get('/api/auth/sessions').expect(200);
    expect(list.body.sessions.length).toBe(1);
    expect(list.body.sessions[0].current).toBe(true);
    expect(JSON.stringify(list.body)).not.toContain('token_hash');
  });

  it('profile update, password change, session revocation and account deletion perform real changes', async () => {
    h = await createHarness();
    const a = h.agent();
    const user = await registerUser(a, 'alex@example.com', 'password-123', 'Alex');
    const b = h.agent();
    await b.post('/api/auth/login').send({ email: 'alex@example.com', password: 'password-123' }).expect(200);

    const patched = await a.patch('/api/auth/profile').send({ displayName: 'Alex Cloud' }).expect(200);
    expect(patched.body.user.displayName).toBe('Alex Cloud');
    const emptyName = await a.patch('/api/auth/profile').send({ displayName: '   ' }).expect(400);
    expect(emptyName.body.error.code).toBe('VALIDATION_ERROR');

    const badPw = await a.post('/api/auth/password').send({ currentPassword: 'nope', newPassword: 'new-password-456' }).expect(401);
    expect(badPw.body.error.code).toBe('INVALID_PASSWORD');
    const changed = await a.post('/api/auth/password').send({ currentPassword: 'password-123', newPassword: 'new-password-456' }).expect(200);
    expect(changed.body.otherSessionsRevoked).toBe(1);

    // Session B is revoked; the current session A stays valid.
    await b.get('/api/auth/me').expect(401);
    await a.get('/api/auth/me').expect(200);
    await b.post('/api/auth/login').send({ email: 'alex@example.com', password: 'password-123' }).expect(401);
    await b.post('/api/auth/login').send({ email: 'alex@example.com', password: 'new-password-456' }).expect(200);

    // Session listing + single-session revoke.
    const list = await a.get('/api/auth/sessions').expect(200);
    expect(list.body.sessions.length).toBe(2);
    const other = list.body.sessions.find((s: { current: boolean }) => !s.current);
    expect(other).toBeTruthy();
    await b.get('/api/auth/me').expect(200);
    // Revoke from an unrelated user must fail (404) and must not revoke.
    const stranger = h.agent();
    await registerUser(stranger, 'stranger@example.com');
    await stranger.delete(`/api/auth/sessions/${other.id}`).expect(404);
    await a.delete(`/api/auth/sessions/${other.id}`).expect(200);
    const bAfter = await b.get('/api/auth/me');
    expect(bAfter.status).toBe(401);

    // Logout everywhere.
    const c = h.agent();
    await c.post('/api/auth/login').send({ email: 'alex@example.com', password: 'new-password-456' }).expect(200);
    const allOut = await a.post('/api/auth/logout-all').expect(200);
    expect(allOut.body.revoked).toBeGreaterThanOrEqual(1);
    await a.get('/api/auth/me').expect(401);
    await c.get('/api/auth/me').expect(401);

    // Delete account requires the right password, then removes everything.
    const d = h.agent();
    await d.post('/api/auth/login').send({ email: 'alex@example.com', password: 'new-password-456' }).expect(200);
    await linkMicrosoft(d, h.upstream, 'java', 'alice');
    await d.delete('/api/auth/account').send({ password: 'wrong' }).expect(401);
    await d.delete('/api/auth/account').send({ password: 'new-password-456' }).expect(200);
    await d.get('/api/auth/me').expect(401);
    await d.post('/api/auth/login').send({ email: 'alex@example.com', password: 'new-password-456' }).expect(401);
    expect(get<{ n: number }>(h.bundle.ctx.db, 'SELECT COUNT(*) AS n FROM users WHERE id = ?', user.id)!.n).toBe(0);
    expect(get<{ n: number }>(h.bundle.ctx.db, 'SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?', user.id)!.n).toBe(0);
    expect(get<{ n: number }>(h.bundle.ctx.db, 'SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND revoked_at IS NULL', user.id)?.n ?? 0).toBe(0);
  });
});

describe('authorization and admin dashboard', () => {
  it('rejects unauthenticated API access and keeps admin sessions separate from user sessions', async () => {
    h = await createHarness();
    const anon = supertest(h.bundle.app);
    for (const path of ['/api/accounts', '/api/connections', '/api/devices', '/api/pairing', '/api/auth/sessions', '/api/auth/events', '/api/admin/status', '/api/admin/errors', '/api/admin/audit']) {
      const res = await anon.get(path);
      expect(res.status, `GET ${path}`).toBe(401);
    }
    await anon.post('/api/accounts').send({ edition: 'java' }).expect(401);
    await anon.post('/api/auth/device/start').send({ edition: 'java' }).expect(401);
    await anon.post('/api/pairing/create').send({}).expect(401);
    await anon.get('/api/admin/backup').expect(401);

    const user = h.agent();
    await registerUser(user, 'alex@example.com');
    // A normal user session is not an admin session.
    const asUser = await user.get('/api/admin/status').expect(401);
    expect(asUser.body.error.code).toBe('ADMIN_UNAUTHENTICATED');
    await user.get('/api/admin/backup').expect(401);

    const admin = h.agent();
    const badKey = await admin.post('/api/admin/login').send({ adminKey: 'wrong-admin-key' }).expect(401);
    expect(badKey.body.error.code).toBe('INVALID_ADMIN_KEY');
    const login = await admin.post('/api/admin/login').send({ adminKey: 'test-admin-key-123456' }).expect(200);
    expect(String(login.headers['set-cookie'])).toContain('jp_admin=');
    await admin.get('/api/admin/status').expect(200);

    // The admin cookie does not authenticate normal user endpoints.
    const adminAsUser = await admin.get('/api/accounts').expect(401);
    expect(adminAsUser.body.error.code).toBe('UNAUTHENTICATED');
    // And the user's cookie is not stored in the admin agent, so admin logout does not affect the user.
    await admin.post('/api/admin/logout').expect(200);
    await admin.get('/api/admin/status').expect(401);
    await user.get('/api/auth/me').expect(200);

    // Cross-origin state-changing requests with a foreign Origin header are blocked.
    const csrf = await user.post('/api/pairing/create').set('Origin', 'https://evil.example').send({});
    expect(csrf.status).toBe(403);
    expect(csrf.body.error.code).toBe('BAD_ORIGIN');
  });

  it('works behind a reverse proxy: accepts the public Origin via X-Forwarded headers and returns the public WebSocket URL', async () => {
    h = await createHarness();
    const app = supertest(h.bundle.app);
    const proxy = {
      Host: 'internal-node:28924',
      'X-Forwarded-Host': 'justpearl-cloud.go.altare.global',
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-For': '203.0.113.9',
    };
    const publicOrigin = 'https://justpearl-cloud.go.altare.global';

    // Register from the public site while the container only sees its internal host.
    const reg = await app
      .post('/api/auth/register')
      .set({ ...proxy, Origin: publicOrigin })
      .send({ email: 'proxy@example.com', password: 'CorrectHorseBattery99!', displayName: 'Proxy User' })
      .expect(201);
    const cookie = String(reg.headers['set-cookie']).split(';')[0];

    // A foreign origin is still rejected, even with forwarded headers present.
    const evil = await app.post('/api/pairing/create').set({ ...proxy, Cookie: cookie, Origin: 'https://evil.example' }).send({});
    expect(evil.status).toBe(403);
    expect(evil.body.error.code).toBe('BAD_ORIGIN');

    const created = await app.post('/api/pairing/create').set({ ...proxy, Cookie: cookie, Origin: publicOrigin }).send({}).expect(201);
    const redeemed = await app
      .post('/api/pairing/redeem')
      .set({ ...proxy, Origin: publicOrigin })
      .send({ code: created.body.code, deviceName: 'Proxy PC', modVersion: '1.0.0', minecraftVersion: '1.21.8', loader: 'fabric' })
      .expect(201);
    expect(redeemed.body.wsUrl).toBe('wss://justpearl-cloud.go.altare.global/ws');

    // Admin status reports the public URL derived from the forwarded headers.
    const admin = supertest.agent(h.bundle.app);
    await admin.post('/api/admin/login').set(proxy).send({ adminKey: 'test-admin-key-123456' }).expect(200);
    const status = await admin.get('/api/admin/status').set(proxy).expect(200);
    expect(status.body.deployment.publicUrl).toBe(publicOrigin);
  });

  it('admin access is disabled with a clear message when ADMIN_KEY is not configured', async () => {
    h = await createHarness({ adminKey: null });
    const res = await supertest(h.bundle.app).post('/api/admin/login').send({ adminKey: 'anything' }).expect(503);
    expect(res.body.error.code).toBe('ADMIN_NOT_CONFIGURED');
    expect(res.body.error.message).toMatch(/ADMIN_KEY/);
    const health = await supertest(h.bundle.app).get('/api/health').expect(200);
    expect(health.body.checks.adminAccess).toBe('disabled');
  });

  it('admin status reports real counts, resources and deployment data, and creates a downloadable backup', async () => {
    h = await createHarness();
    const user = h.agent();
    await registerUser(user, 'alex@example.com', 'password-123', 'Alex');
    await linkMicrosoft(user, h.upstream, 'java', 'alice');

    const admin = h.agent();
    await admin.post('/api/admin/login').send({ adminKey: 'test-admin-key-123456' }).expect(200);
    const status = await admin.get('/api/admin/status').expect(200);
    const b = status.body;
    expect(b.totals.registeredUsers).toBe(1);
    expect(b.totals.accounts).toBe(1);
    expect(b.totals.accountsByEdition).toEqual({ java: 1, bedrock: 0 });
    expect(b.totals.authenticatedAccounts).toBe(1);
    expect(b.totals.accountsNeedingAttention).toBe(0);
    expect(b.totals.pairedDevices).toBe(0);
    expect(b.totals.onlineDevices).toBe(0);
    expect(b.totals.activeWebSessions).toBe(1);
    expect(b.totals.activeAdminSessions).toBe(1);
    expect(b.backend.apiHealth).toBe('ok');
    expect(b.backend.version).toBe('1.0.0');
    expect(b.backend.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(b.deployment.platform).toBe('local');
    expect(b.deployment.healthCheckPath).toBe('/api/health');
    expect(b.deployment.sleepPolicy).toMatch(/Local process/);
    expect(b.microsoft.deviceCodeSignIn).toBe('configured');
    expect(b.microsoft.flow).toBe('live');
    expect(b.storage.databaseBytes).toBeGreaterThan(0);
    expect(b.storage.limits.altareFreeDiskBytes).toBe(15 * 1024 ** 3);
    expect(b.resources.rssBytes).toBeGreaterThan(0);
    expect(b.resources.heapUsedBytes).toBeGreaterThan(0);
    expect(Array.isArray(b.recentErrors)).toBe(true);
    // The admin payload never contains token material.
    const raw = JSON.stringify(status.body);
    for (const secret of ['mc-access-alice', 'ms-refresh-alice', 'ms-access-alice', 'xsts-', 'eyJ']) {
      expect(raw).not.toContain(secret);
    }

    const backup = await admin.get('/api/admin/backup').buffer().parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(backup.status).toBe(200);
    expect(String(backup.headers['content-disposition'])).toMatch(/attachment; filename="?justpearl-.*\.db"?/);
    const body = backup.body as Buffer;
    expect(body.length).toBeGreaterThan(1000);
    // SQLite database files start with this header.
    expect(body.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');

    const after = await admin.get('/api/admin/status').expect(200);
    expect(after.body.storage.backups.length).toBe(1);
    expect(after.body.deployment.lastBackupAt).toBeTruthy();
    expect(after.body.deployment.backupCount).toBe(1);
    const backupFile = path.join(h.dataDir, 'backups', after.body.storage.backups[0].fileName);
    expect(fs.existsSync(backupFile)).toBe(true);

    const audit = await admin.get('/api/admin/audit').expect(200);
    const actions = audit.body.events.map((e: { action: string }) => e.action);
    expect(actions).toContain('admin.login');
    expect(actions).toContain('admin.backup_created');
    expect(actions).toContain('account.linked');
    // Admin audit entries never leak token values.
    expect(JSON.stringify(audit.body)).not.toContain('ms-refresh');
  });
});
