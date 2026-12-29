import { afterEach, describe, expect, it } from 'vitest';
import { all, get, run } from '../src/db.js';
import type { AccountRow, AuditLogRow, FlowRow } from '../src/types.js';
import { createHarness, linkMicrosoft, pollFlow, registerUser, sleep, startFlow, type Harness } from './helpers.js';

let h: Harness | null = null;

afterEach(async () => {
  if (h) await h.close();
  h = null;
});

const UUID_ALICE = '11111111-1111-4111-8111-111111111111';
const UUID_BOB = '22222222-2222-4222-8222-222222222222';

describe('Microsoft device-code sign-in', () => {
  it('starts a sign-in with a user code, keeps the device code on the server and requires a user session', async () => {
    h = await createHarness();
    await (await import('supertest')).default(h.bundle.app).post('/api/auth/device/start').send({ edition: 'java' }).expect(401);

    const agent = h.agent();
    await registerUser(agent, 'alex@example.com');
    const invalid = await agent.post('/api/auth/device/start').send({ edition: 'switch' }).expect(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');

    const res = await agent.post('/api/auth/device/start').send({ edition: 'java' }).expect(201);
    const body = res.body;
    expect(body.flowId).toMatch(/[0-9a-f-]{36}/);
    expect(body.userCode).toBe('TEST-CODE');
    expect(body.verificationUri).toBe('https://www.microsoft.com/link');
    expect(body.expiresInSeconds).toBe(900);
    expect(body.intervalSeconds).toBeGreaterThan(0);
    expect(body.edition).toBe('java');
    expect(body.purpose).toBe('add');
    expect(body.message).toContain('https://www.microsoft.com/link');
    // The device code must never be sent to the browser.
    expect(JSON.stringify(body)).not.toContain('dc-1');
    expect(Object.keys(body)).not.toContain('deviceCode');
    expect(Object.keys(body)).not.toContain('device_code');

    const row = get<FlowRow>(h.bundle.ctx.db, 'SELECT * FROM microsoft_auth_flows WHERE id = ?', body.flowId)!;
    expect(row.status).toBe('pending');
    expect(row.device_code_enc).toBeTruthy();
    expect(row.device_code_enc).toMatch(/^v1\./);
    expect(row.device_code_enc).not.toContain('dc-1');
    expect(h.bundle.ctx.cipher.decrypt(row.device_code_enc!)).toBe('dc-1');

    // The upstream call used the Live device-code endpoint with the configured client and scope.
    const call = h.upstream.calls.find((c) => c.url.includes('oauth20_connect.srf'))!;
    expect(call).toBeTruthy();
    expect(call.body).toMatchObject({ client_id: 'test-client', scope: 'service::user.auth.xboxlive.com::MBI_SSL', response_type: 'device_code' });

    const audit = all<AuditLogRow>(h.bundle.ctx.db, "SELECT * FROM audit_logs WHERE action = 'microsoft.flow_started'");
    expect(audit.length).toBe(1);

    // Another user cannot poll this flow.
    const other = h.agent();
    await registerUser(other, 'other@example.com');
    const stolen = await pollFlow(other, body.flowId).expect(404);
    expect(stolen.body.error.code).toBe('FLOW_NOT_FOUND');
    const missing = await pollFlow(agent, '00000000-0000-4000-8000-000000000000').expect(404);
    expect(missing.body.error.code).toBe('FLOW_NOT_FOUND');
  });

  it('reports pending, then verifies Java entitlement and profile, and stores tokens encrypted', async () => {
    h = await createHarness();
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com');

    h.upstream.activeKey = 'alice';
    h.upstream.pendingPolls = 1;
    const flow = await startFlow(agent, 'java');

    const first = await pollFlow(agent, flow.flowId).expect(200);
    expect(first.body.status).toBe('pending');
    expect(first.body.account).toBeUndefined();
    expect(h.upstream.countCalls('oauth20_token.srf')).toBe(1);

    // An immediate second poll is throttled by the backend (it does not hit Microsoft again).
    const throttled = await pollFlow(agent, flow.flowId).expect(200);
    expect(throttled.body.status).toBe('pending');
    expect(h.upstream.countCalls('oauth20_token.srf')).toBe(1);

    // The stored polling interval has a 1 second floor, so wait past it before the next poll.
    await sleep(1100);
    const done = await pollFlow(agent, flow.flowId).expect(200);
    expect(done.body.status).toBe('complete');
    const account = done.body.account;
    expect(account.edition).toBe('java');
    expect(account.profileName).toBe('AliceJava');
    expect(account.profileId).toBe(UUID_ALICE);
    expect(account.gamertag).toBe('Gamertag-alice');
    expect(account.xuid).toBe(h.upstream.users.get('alice')!.xuid);
    expect(account.msAccountId).toBe('oid-alice');
    expect(account.msEmail).toBe('alice@example.com');
    expect(account.entitlementVerified).toBe(true);
    expect(account.entitlementDetail).toContain('product_game');
    expect(account.authStatus).toBe('active');
    expect(account.tokenExpired).toBe(false);
    const expMs = Date.parse(account.tokenExpiresAt);
    expect(expMs).toBeGreaterThan(Date.now() + 23 * 3600_000);
    expect(expMs).toBeLessThanOrEqual(Date.now() + 24 * 3600_000 + 5000);
    // No token material in API responses.
    const raw = JSON.stringify(done.body);
    for (const secret of ['mc-access-alice', 'ms-refresh-alice', 'ms-access-alice', 'xsts-', 'refresh_token', 'access_token', 'eyJ']) {
      expect(raw).not.toContain(secret);
    }
    for (const key of ['refreshToken', 'accessToken', 'xstsToken', 'chain', 'refresh_token_enc', 'access_token_enc']) {
      expect(Object.keys(account)).not.toContain(key);
    }

    // Encrypted at rest, decryptable with the server key.
    const row = get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', account.id)!;
    expect(row.refresh_token_enc).toMatch(/^v1\./);
    expect(row.access_token_enc).toMatch(/^v1\./);
    expect(row.xsts_enc).toMatch(/^v1\./);
    expect(row.refresh_token_enc).not.toContain('ms-refresh-alice');
    expect(h.bundle.ctx.cipher.decrypt(row.refresh_token_enc!)).toBe('ms-refresh-alice');
    expect(h.bundle.ctx.cipher.decrypt(row.access_token_enc!)).toBe('mc-access-alice');
    expect(h.bundle.ctx.cipher.decrypt(row.xsts_enc!)).toContain('xsts-rp://api.minecraftservices.com/-alice');
    expect(row.chain_enc).toBeNull();
    expect(row.entitlement_verified).toBe(1);

    // The full chain really happened, in order, against the expected relying party.
    const urls = h.upstream.calls.map((c) => c.url);
    const idx = (fragment: string) => urls.findIndex((u) => u.includes(fragment));
    expect(idx('user.auth.xboxlive.com/user/authenticate')).toBeGreaterThan(-1);
    expect(idx('xsts.auth.xboxlive.com/xsts/authorize')).toBeGreaterThan(idx('user.auth.xboxlive.com/user/authenticate'));
    expect(idx('api.minecraftservices.com/authentication/login_with_xbox')).toBeGreaterThan(idx('xsts.auth.xboxlive.com/xsts/authorize'));
    expect(idx('entitlements/mcstore')).toBeGreaterThan(idx('login_with_xbox'));
    expect(idx('minecraft/profile')).toBeGreaterThan(idx('entitlements/mcstore'));
    const xstsCall = h.upstream.calls.find((c) => c.url.includes('xsts.auth.xboxlive.com'))!;
    expect((xstsCall.body as { RelyingParty: string }).RelyingParty).toBe('rp://api.minecraftservices.com/');
    const userCall = h.upstream.calls.find((c) => c.url.includes('user.auth.xboxlive.com'))!;
    expect((userCall.body as { Properties: { RpsTicket: string } }).Properties.RpsTicket).toBe('t=ms-access-alice');

    // Listing + single account show the same safe data.
    const list = await agent.get('/api/accounts').expect(200);
    expect(list.body.accounts.length).toBe(1);
    expect(list.body.summary).toEqual({ total: 1, java: 1, bedrock: 0, active: 1, needsAttention: 0 });
    const one = await agent.get(`/api/accounts/${account.id}`).expect(200);
    expect(one.body.account.profileName).toBe('AliceJava');
    expect(JSON.stringify(one.body)).not.toContain('mc-access');

    const audit = all<AuditLogRow>(h.bundle.ctx.db, "SELECT * FROM audit_logs WHERE action = 'account.linked'");
    expect(audit.length).toBe(1);

    // Polling a completed flow returns the same result without calling Microsoft again.
    const again = await pollFlow(agent, flow.flowId).expect(200);
    expect(again.body.status).toBe('complete');
    expect(again.body.account.id).toBe(account.id);
    expect(h.upstream.countCalls('oauth20_token.srf')).toBe(2);
    // The device code is wiped after completion.
    const flowRow = get<FlowRow>(h.bundle.ctx.db, 'SELECT * FROM microsoft_auth_flows WHERE id = ?', flow.flowId)!;
    expect(flowRow.device_code_enc).toBeNull();
    expect(flowRow.status).toBe('complete');
  });

  it('handles declined sign-in, expired codes, Xbox profile errors, missing entitlement and missing Java profile', async () => {
    h = await createHarness();
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com');

    // 1. User declines on the Microsoft page.
    h.upstream.declineNext = true;
    h.upstream.pendingPolls = 0;
    const f1 = await startFlow(agent, 'java');
    const declined = await pollFlow(agent, f1.flowId).expect(200);
    expect(declined.body.status).toBe('error');
    expect(declined.body.errorCode).toBe('DECLINED');
    expect(declined.body.errorMessage).toMatch(/declined/i);

    // 2. Account without an Xbox profile -> real Microsoft XErr 2148916233.
    h.upstream.activeKey = 'noxbox';
    const f2 = await startFlow(agent, 'java');
    const noXbox = await pollFlow(agent, f2.flowId).expect(200);
    expect(noXbox.body.status).toBe('error');
    expect(noXbox.body.errorCode).toBe('XBOX_NO_PROFILE');
    expect(noXbox.body.errorMessage).toMatch(/no Xbox profile/i);

    // 3. Child account -> XErr 2148916238.
    h.upstream.activeKey = 'child';
    const f3 = await startFlow(agent, 'java');
    const child = await pollFlow(agent, f3.flowId).expect(200);
    expect(child.body.errorCode).toBe('XBOX_CHILD_ACCOUNT');
    expect(child.body.errorMessage).toMatch(/child account/i);

    // 4. Xbox sign-in succeeds, but the account does not own Java Edition.
    h.upstream.activeKey = 'nomc';
    const f4 = await startFlow(agent, 'java');
    const noEnt = await pollFlow(agent, f4.flowId).expect(200);
    expect(noEnt.body.status).toBe('error');
    expect(noEnt.body.errorCode).toBe('NO_JAVA_ENTITLEMENT');
    expect(noEnt.body.errorMessage).toMatch(/not entitled to Minecraft: Java Edition/i);

    // 5. Entitled, but no Minecraft profile exists yet.
    h.upstream.activeKey = 'noprofile';
    const f5 = await startFlow(agent, 'java');
    const noProfile = await pollFlow(agent, f5.flowId).expect(200);
    expect(noProfile.body.status).toBe('error');
    expect(noProfile.body.errorCode).toBe('NO_JAVA_PROFILE');

    // 6. A flow whose code expired before the user approved it.
    const f6 = await startFlow(agent, 'java');
    run(h.bundle.ctx.db, 'UPDATE microsoft_auth_flows SET expires_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), f6.flowId);
    const expired = await pollFlow(agent, f6.flowId).expect(200);
    expect(expired.body.status).toBe('expired');
    expect(expired.body.errorCode).toBe('EXPIRED');
    const expiredRow = get<FlowRow>(h.bundle.ctx.db, 'SELECT * FROM microsoft_auth_flows WHERE id = ?', f6.flowId)!;
    expect(expiredRow.device_code_enc).toBeNull();

    // No account was ever saved from a failed sign-in.
    const accounts = await agent.get('/api/accounts').expect(200);
    expect(accounts.body.accounts.length).toBe(0);

    // Failed attempts are recorded for the user audit log and admin error log, without tokens.
    const userEvents = await agent.get('/api/auth/events').expect(200);
    const failed = userEvents.body.events.filter((e: { action: string }) => e.action === 'microsoft.flow_failed');
    expect(failed.length).toBeGreaterThanOrEqual(5);
    const admin = h.agent();
    await admin.post('/api/admin/login').send({ adminKey: 'test-admin-key-123456' }).expect(200);
    const status = await admin.get('/api/admin/status').expect(200);
    const errors = status.body.recentErrors as Array<{ source: string; message: string; detail: string | null }>;
    expect(errors.some((e) => e.source === 'microsoft-auth' && e.message.includes('XBOX_NO_PROFILE'))).toBe(true);
    expect(errors.some((e) => e.source === 'microsoft-auth' && e.message.includes('NO_JAVA_ENTITLEMENT'))).toBe(true);
    const rawErrors = JSON.stringify(errors);
    for (const secret of ['ms-access-', 'ms-refresh-', 'mc-access-', 'eyJ', 'xsts-']) expect(rawErrors).not.toContain(secret);
  });

  it('identifies Bedrock accounts from the authentication chain (gamertag, XUID, title) and rejects accounts without Bedrock', async () => {
    h = await createHarness();
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com');

    const { flow, status } = await linkMicrosoft(agent, h.upstream, 'bedrock', 'alice');
    expect(flow.edition).toBe('bedrock');
    expect(status.status).toBe('complete');
    const account = status.account;
    const alice = h.upstream.users.get('alice')!;
    expect(account.edition).toBe('bedrock');
    expect(account.profileName).toBe('AliceBedrock');
    expect(account.gamertag).toBe('AliceBedrock');
    expect(account.xuid).toBe(alice.xuid);
    expect(account.profileId).toBe(alice.xuid);
    expect(account.msAccountId).toBe('oid-alice');
    expect(account.entitlementVerified).toBe(true);
    expect(account.entitlementDetail).toBe('Bedrock authentication chain issued (titleId 1739)');
    const expMs = Date.parse(account.tokenExpiresAt);
    expect(expMs).toBeGreaterThan(Date.now() + 50 * 60_000);
    expect(expMs).toBeLessThanOrEqual(Date.now() + 61 * 60_000);
    const raw = JSON.stringify(status);
    for (const secret of ['ms-refresh-alice', 'ms-access-alice', 'extraData', 'identityPublicKey', 'xsts-', 'eyJ']) expect(raw).not.toContain(secret);

    // Relying party + identityPublicKey were used correctly.
    const xstsCall = h.upstream.calls.find((c) => c.url.includes('xsts.auth.xboxlive.com'))!;
    expect((xstsCall.body as { RelyingParty: string }).RelyingParty).toBe('https://multiplayer.minecraft.net/');
    const bedrockCall = h.upstream.calls.find((c) => c.url.includes('multiplayer.minecraft.net/authentication'))!;
    expect(bedrockCall.headers.authorization).toMatch(/^XBL3\.0 x=uhs-alice;xsts-https:\/\/multiplayer\.minecraft\.net\/-alice$/);
    const identityKey = (bedrockCall.body as { identityPublicKey: string }).identityPublicKey;
    expect(typeof identityKey).toBe('string');
    expect(identityKey.length).toBeGreaterThan(60);

    const row = get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', account.id)!;
    expect(row.chain_enc).toMatch(/^v1\./);
    expect(row.access_token_enc).toBeNull();
    expect(row.xsts_enc).toMatch(/^v1\./);
    const chain = JSON.parse(h.bundle.ctx.cipher.decrypt(row.chain_enc!)) as string[];
    expect(Array.isArray(chain)).toBe(true);
    expect(chain.length).toBe(2);
    const payload = JSON.parse(Buffer.from(chain[1].split('.')[1], 'base64url').toString('utf8'));
    expect(payload.extraData).toMatchObject({ displayName: 'AliceBedrock', XUID: alice.xuid, titleId: '1739' });
    expect(payload.extraData.identityPublicKey).toBe(identityKey);
    expect(h.bundle.ctx.cipher.decrypt(row.refresh_token_enc!)).toBe('ms-refresh-alice');

    // An account without Bedrock access is rejected with a clear error.
    h.upstream.activeKey = 'nomc';
    h.upstream.pendingPolls = 0;
    const f2 = await startFlow(agent, 'bedrock');
    const rejected = await pollFlow(agent, f2.flowId).expect(200);
    expect(rejected.body.status).toBe('error');
    expect(rejected.body.errorCode).toBe('NO_BEDROCK_ACCESS');
    expect(rejected.body.errorMessage).toMatch(/Minecraft Bedrock rejected this account/i);
    const accounts = await agent.get('/api/accounts').expect(200);
    expect(accounts.body.accounts.length).toBe(1);
  });
});

describe('account isolation, re-authentication and token refresh', () => {
  it('keeps multiple accounts, editions and users isolated and rejects re-authenticating with another Microsoft account', async () => {
    h = await createHarness();
    const a = h.agent();
    await registerUser(a, 'alex@example.com', 'password-123', 'Alex');

    const aliceJava = (await linkMicrosoft(a, h.upstream, 'java', 'alice')).status.account;
    const bobJava = (await linkMicrosoft(a, h.upstream, 'java', 'bob')).status.account;
    const aliceBedrock = (await linkMicrosoft(a, h.upstream, 'bedrock', 'alice')).status.account;

    expect(aliceJava.profileName).toBe('AliceJava');
    expect(bobJava.profileName).toBe('BobJava');
    expect(aliceBedrock.profileName).toBe('AliceBedrock');
    expect(new Set([aliceJava.id, bobJava.id, aliceBedrock.id]).size).toBe(3);
    expect(aliceJava.id).not.toBe(aliceBedrock.id);
    expect(aliceJava.msAccountId).toBe(aliceBedrock.msAccountId);

    let list = await a.get('/api/accounts').expect(200);
    expect(list.body.accounts.length).toBe(3);
    expect(list.body.summary).toMatchObject({ total: 3, java: 2, bedrock: 1, active: 3, needsAttention: 0 });

    // Each row keeps its own encrypted token: alice's Java row holds mc-access-alice, bob's holds mc-access-bob.
    const aliceRow = get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', aliceJava.id)!;
    const bobRow = get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', bobJava.id)!;
    expect(h.bundle.ctx.cipher.decrypt(aliceRow.access_token_enc!)).toBe('mc-access-alice');
    expect(h.bundle.ctx.cipher.decrypt(bobRow.access_token_enc!)).toBe('mc-access-bob');

    // Linking Alice again updates the existing record instead of creating a duplicate.
    const again = (await linkMicrosoft(a, h.upstream, 'java', 'alice')).status.account;
    expect(again.id).toBe(aliceJava.id);
    list = await a.get('/api/accounts').expect(200);
    expect(list.body.accounts.length).toBe(3);

    // A different website user linking the same Microsoft account gets a separate, isolated record.
    const b = h.agent();
    await registerUser(b, 'bob-user@example.com');
    const bAlice = (await linkMicrosoft(b, h.upstream, 'java', 'alice')).status.account;
    expect(bAlice.id).not.toBe(aliceJava.id);
    const bList = await b.get('/api/accounts').expect(200);
    expect(bList.body.accounts.length).toBe(1);
    expect(bList.body.accounts[0].id).toBe(bAlice.id);

    // User B cannot read, refresh or delete user A's accounts.
    await b.get(`/api/accounts/${aliceJava.id}`).expect(404);
    await b.post(`/api/accounts/${aliceJava.id}/refresh`).expect(404);
    await b.delete(`/api/accounts/${aliceJava.id}`).expect(404);
    expect(get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', aliceJava.id)).toBeTruthy();
    const aListAfter = await a.get('/api/accounts').expect(200);
    expect(aListAfter.body.accounts.length).toBe(3);

    // Re-authenticating Alice's Java account with Bob's Microsoft account is rejected and changes nothing.
    const before = get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', aliceJava.id)!;
    const mismatch = await linkMicrosoft(a, h.upstream, 'java', 'bob', { purpose: 'reauth', accountId: aliceJava.id });
    expect(mismatch.status.status).toBe('error');
    expect(mismatch.status.errorCode).toBe('ACCOUNT_MISMATCH');
    expect(mismatch.status.account).toBeUndefined();
    const afterMismatch = get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', aliceJava.id)!;
    expect(afterMismatch.profile_name).toBe('AliceJava');
    expect(afterMismatch.refresh_token_enc).toBe(before.refresh_token_enc);
    expect(afterMismatch.last_verified_at).toBe(before.last_verified_at);
    expect(afterMismatch.auth_status).toBe('active');

    // Re-authenticating with the wrong edition is rejected at flow start.
    const wrongEdition = await a.post('/api/auth/device/start').send({ edition: 'bedrock', purpose: 'reauth', accountId: aliceJava.id }).expect(409);
    expect(wrongEdition.body.error.code).toBe('ACCOUNT_MISMATCH');
    const missingAccount = await a.post('/api/auth/device/start').send({ edition: 'java', purpose: 'reauth', accountId: '00000000-0000-4000-8000-000000000000' }).expect(404);
    expect(missingAccount.body.error.code).toBe('ACCOUNT_MISSING');
    // Another user's account cannot be targeted for reauth.
    const targetOther = await b.post('/api/auth/device/start').send({ edition: 'java', purpose: 'reauth', accountId: aliceJava.id }).expect(404);
    expect(targetOther.body.error.code).toBe('ACCOUNT_MISSING');

    // Re-authenticating with the right account succeeds and keeps the same record.
    const reverifiedBefore = all<AuditLogRow>(h.bundle.ctx.db, "SELECT * FROM audit_logs WHERE action = 'account.reverified'").length;
    const good = await linkMicrosoft(a, h.upstream, 'java', 'alice', { purpose: 'reauth', accountId: aliceJava.id });
    expect(good.status.status).toBe('complete');
    expect(good.status.account.id).toBe(aliceJava.id);
    expect(good.status.account.authStatus).toBe('active');
    const reverified = all<AuditLogRow>(h.bundle.ctx.db, "SELECT * FROM audit_logs WHERE action = 'account.reverified'");
    expect(reverified.length).toBe(reverifiedBefore + 1);
    expect(reverified.at(-1)!.target_id).toBe(aliceJava.id);
    list = await a.get('/api/accounts').expect(200);
    expect(list.body.accounts.length).toBe(3);
  });

  it('POST /api/accounts starts a Microsoft sign-in for adding an account (no fake account creation)', async () => {
    h = await createHarness();
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com');
    const res = await agent.post('/api/accounts').send({ edition: 'bedrock' }).expect(201);
    expect(res.body.edition).toBe('bedrock');
    expect(res.body.purpose).toBe('add');
    expect(res.body.userCode).toBe('TEST-CODE');
    expect(res.body.flowId).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain('dc-');
    // Extra client-supplied profile fields are ignored: only verified Microsoft data is ever stored.
    const extraFields = await agent.post('/api/accounts').send({ edition: 'java', profileName: 'Fake', entitlementVerified: true }).expect(201);
    expect(extraFields.body.purpose).toBe('add');
    expect(extraFields.body.userCode).toBe('TEST-CODE');
    const before = await agent.get('/api/accounts').expect(200);
    expect(before.body.accounts.length).toBe(0);
    const rejected = await agent.post('/api/accounts').send({ edition: 'xbox' }).expect(400);
    expect(rejected.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('refreshes tokens through the saved Microsoft refresh token and marks expired or revoked sessions honestly', async () => {
    h = await createHarness();
    const agent = h.agent();
    await registerUser(agent, 'alex@example.com');
    const alice = (await linkMicrosoft(agent, h.upstream, 'java', 'alice')).status.account;
    const bob = (await linkMicrosoft(agent, h.upstream, 'java', 'bob')).status.account;

    const beforeRow = get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', alice.id)!;
    const refreshed = await agent.post(`/api/accounts/${alice.id}/refresh`).expect(200);
    expect(refreshed.body.refreshed).toBe(true);
    expect(refreshed.body.account.id).toBe(alice.id);
    expect(refreshed.body.account.authStatus).toBe('active');
    const afterRow = get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', alice.id)!;
    // Microsoft rotated the refresh token; the new one is encrypted and stored.
    expect(afterRow.refresh_token_enc).not.toBe(beforeRow.refresh_token_enc);
    expect(h.bundle.ctx.cipher.decrypt(afterRow.refresh_token_enc!)).toBe('ms-refresh-alice-rotated');
    expect(h.bundle.ctx.cipher.decrypt(afterRow.access_token_enc!)).toBe('mc-access-alice');
    const refreshCall = h.upstream.calls.filter((c) => c.url.includes('oauth20_token.srf')).at(-1)!;
    expect(refreshCall.body).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'ms-refresh-alice', client_id: 'test-client' });
    const audit = all<AuditLogRow>(h.bundle.ctx.db, "SELECT * FROM audit_logs WHERE action = 'account.refreshed'");
    expect(audit.length).toBe(1);

    // A short-lived token that has expired is reported as expired (never shown as active).
    run(h.bundle.ctx.db, "UPDATE accounts SET token_expires_at = ? WHERE id = ?", new Date(Date.now() - 60_000).toISOString(), bob.id);
    let list = await agent.get('/api/accounts').expect(200);
    const bobView = list.body.accounts.find((a: { id: string }) => a.id === bob.id);
    expect(bobView.authStatus).toBe('expired');
    expect(bobView.tokenExpired).toBe(true);
    expect(bobView.storedAuthStatus).toBe('active');
    expect(list.body.summary).toMatchObject({ total: 2, active: 1, needsAttention: 1 });
    // Refreshing the expired account restores it.
    const bobRefresh = await agent.post(`/api/accounts/${bob.id}/refresh`).expect(200);
    expect(bobRefresh.body.refreshed).toBe(true);
    expect(bobRefresh.body.account.authStatus).toBe('active');

    // When Microsoft revokes the refresh token, the account needs a new sign-in.
    h.upstream.refreshRevoked.add('alice');
    const failed = await agent.post(`/api/accounts/${alice.id}/refresh`).expect(200);
    expect(failed.body.refreshed).toBe(false);
    expect(failed.body.error.code).toBe('REFRESH_EXPIRED');
    expect(failed.body.account.authStatus).toBe('reauth_required');
    expect(failed.body.account.reauthRequired).toBe(true);
    expect(failed.body.account.lastError).toMatch(/expired or was revoked/i);
    list = await agent.get('/api/accounts').expect(200);
    expect(list.body.summary.needsAttention).toBe(1);
    const failedRow = get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', alice.id)!;
    expect(failedRow.auth_status).toBe('reauth_required');

    // A new Microsoft sign-in fixes the account.
    const fixed = await linkMicrosoft(agent, h.upstream, 'java', 'alice', { purpose: 'reauth', accountId: alice.id });
    expect(fixed.status.status).toBe('complete');
    expect(fixed.status.account.authStatus).toBe('active');
    expect(fixed.status.account.lastError).toBeNull();

    // Removing an account deletes the row; a second delete is a 404.
    await agent.delete(`/api/accounts/${bob.id}`).expect(200);
    await agent.delete(`/api/accounts/${bob.id}`).expect(404);
    expect(get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', bob.id)).toBeUndefined();
    list = await agent.get('/api/accounts').expect(200);
    expect(list.body.accounts.length).toBe(1);
  });
});

describe('Microsoft Live flow without id_token', () => {
  it('uses the opaque user_id as the Microsoft account id, stores no e-mail and still verifies re-authentication', async () => {
    h = await createHarness();
    h.upstream.omitIdToken = true;
    const agent = h.agent();
    await registerUser(agent, 'live@example.com');

    const first = await linkMicrosoft(agent, h.upstream, 'java', 'alice');
    expect(first.status.status).toBe('complete');
    expect(first.status.account.authStatus).toBe('active');
    expect(first.status.account.msEmail).toBeNull();
    const row = get<AccountRow>(h.bundle.ctx.db, 'SELECT * FROM accounts WHERE id = ?', first.status.account.id)!;
    expect(row.ms_account_id).toBe('live:live-uid-oid-alice');
    expect(row.ms_email).toBeNull();
    expect(row.profile_id).toBe(UUID_ALICE);

    // Without id_token the account still matches on user_id: a second sign-in updates the same row.
    const second = await linkMicrosoft(agent, h.upstream, 'java', 'alice');
    expect(second.status.status).toBe('complete');
    expect(second.status.account.id).toBe(first.status.account.id);
    const list = await agent.get('/api/accounts').expect(200);
    expect(list.body.accounts.length).toBe(1);
    expect(list.body.accounts[0].msEmail).toBeNull();

    // Revoke the refresh token to force re-authentication, then re-authenticate with the same Live identity.
    h.upstream.refreshRevoked.add('alice');
    await agent.post(`/api/accounts/${first.status.account.id}/refresh`).expect(200);
    const reauth = await linkMicrosoft(agent, h.upstream, 'java', 'alice', { purpose: 'reauth', accountId: first.status.account.id });
    expect(reauth.status.status).toBe('complete');
    expect(reauth.status.account.authStatus).toBe('active');

    // A different Microsoft account cannot re-authenticate this profile.
    h.upstream.refreshRevoked.add('alice');
    await agent.post(`/api/accounts/${first.status.account.id}/refresh`).expect(200);
    const hijack = await linkMicrosoft(agent, h.upstream, 'java', 'bob', { purpose: 'reauth', accountId: first.status.account.id });
    expect(hijack.status.status).toBe('error');
    expect(hijack.status.errorCode).toBe('ACCOUNT_MISMATCH');
  });
});
