import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import supertest from 'supertest';
import { WebSocket } from 'ws';
import { createApp, type AppBundle } from '../src/app.js';
import { loadConfig, resolveRootDir } from '../src/config.js';
import { MicrosoftAuthService } from '../src/microsoft.js';

export type Agent = ReturnType<typeof supertest.agent>;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function b64url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

function fakeJwt(payload: Record<string, unknown>): string {
  return `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url(payload)}.fake-signature`;
}

export interface FakeUser {
  key: string;
  oid: string;
  email: string;
  gamertag: string;
  xuid: string;
  entitlements: string[];
  javaProfile: { id: string; name: string } | null;
  bedrockAccess: boolean;
  bedrockName: string;
  xstsError?: number;
}

interface PendingDeviceCode {
  used: boolean;
}

/**
 * In-memory stand-in for Microsoft (Live device code + token), Xbox Live, XSTS, Minecraft Java services
 * and the Minecraft Bedrock multiplayer authentication endpoint. It records every call so tests can
 * assert on the real request flow.
 */
export class FakeUpstream {
  users = new Map<string, FakeUser>();
  activeKey = 'alice';
  pendingPolls = 0;
  declineNext = false;
  /** When true, token responses omit id_token (as the real Microsoft Live device-code flow does) and return user_id only. */
  omitIdToken = false;
  refreshRevoked = new Set<string>();
  calls: Array<{ url: string; body: unknown; headers: Record<string, string> }> = [];
  private deviceCodes = new Map<string, PendingDeviceCode>();
  private deviceCounter = 0;
  private xuidCounter = 1000;

  constructor() {
    this.addUser({
      key: 'alice',
      oid: 'oid-alice',
      email: 'alice@example.com',
      entitlements: ['product_game', 'product_java'],
      javaProfile: { id: '11111111-1111-4111-8111-111111111111', name: 'AliceJava' },
      bedrockAccess: true,
      bedrockName: 'AliceBedrock',
    });
    this.addUser({
      key: 'bob',
      oid: 'oid-bob',
      email: 'bob@example.com',
      entitlements: ['product_game'],
      javaProfile: { id: '22222222-2222-4222-8222-222222222222', name: 'BobJava' },
      bedrockAccess: true,
      bedrockName: 'BobBedrock',
    });
    this.addUser({
      key: 'nomc',
      oid: 'oid-nomc',
      email: 'nomc@example.com',
      entitlements: [],
      javaProfile: null,
      bedrockAccess: false,
      bedrockName: 'NoMinecraft',
    });
    this.addUser({
      key: 'noprofile',
      oid: 'oid-noprofile',
      email: 'noprofile@example.com',
      entitlements: ['product_game'],
      javaProfile: null,
      bedrockAccess: false,
      bedrockName: 'NoProfile',
    });
    this.addUser({ key: 'noxbox', oid: 'oid-noxbox', email: 'noxbox@example.com', entitlements: [], javaProfile: null, bedrockAccess: false, bedrockName: 'NoXbox', xstsError: 2148916233 });
    this.addUser({ key: 'child', oid: 'oid-child', email: 'child@example.com', entitlements: [], javaProfile: null, bedrockAccess: false, bedrockName: 'Child', xstsError: 2148916238 });
  }

  addUser(user: Partial<FakeUser> & { key: string }): FakeUser {
    this.xuidCounter += 1;
    const full: FakeUser = {
      oid: `oid-${user.key}`,
      email: `${user.key}@example.com`,
      gamertag: `Gamertag-${user.key}`,
      xuid: `253500000000${this.xuidCounter}`,
      entitlements: [],
      javaProfile: null,
      bedrockAccess: true,
      bedrockName: `${user.key}Bedrock`,
      ...user,
    };
    this.users.set(full.key, full);
    return full;
  }

  countCalls(fragment: string): number {
    return this.calls.filter((c) => c.url.includes(fragment)).length;
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }

  private keyFromRpsTicket(ticket: string): string | null {
    const token = ticket.trim().replace(/^[td]=/, '');
    if (!token.startsWith('ms-access-')) return null;
    const key = token.slice('ms-access-'.length);
    return this.users.has(key) ? key : null;
  }

  private keyFromIdentityToken(identityToken: string): string | null {
    const m = /x=uhs-([^;]+);/.exec(identityToken);
    return m && this.users.has(m[1]) ? m[1] : null;
  }

  private issueTokens(key: string): Record<string, unknown> {
    const user = this.users.get(key)!;
    return {
      token_type: 'Bearer',
      scope: 'service::user.auth.xboxlive.com::MBI_SSL',
      expires_in: 3600,
      access_token: `ms-access-${key}`,
      refresh_token: `ms-refresh-${key}`,
      user_id: `live-uid-${user.oid}`,
      ...(this.omitIdToken ? {} : { id_token: fakeJwt({ oid: user.oid, sub: user.oid, email: user.email, preferred_username: user.email }) }),
    };
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    if (init?.headers) {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) headers[k.toLowerCase()] = v;
    }
    let body: unknown = null;
    if (typeof init?.body === 'string') {
      if ((headers['content-type'] ?? '').includes('application/x-www-form-urlencoded')) {
        body = Object.fromEntries(new URLSearchParams(init.body).entries());
      } else {
        try {
          body = JSON.parse(init.body);
        } catch {
          body = init.body;
        }
      }
    }
    this.calls.push({ url, body, headers });
    const b = (body ?? {}) as Record<string, unknown>;
    const form = (body ?? {}) as Record<string, string>;

    // --- Microsoft device code ---
    if (url.includes('oauth20_connect.srf')) {
      if (!form.client_id) return this.json(400, { error: 'invalid_request' });
      this.deviceCounter += 1;
      const deviceCode = `dc-${this.deviceCounter}`;
      this.deviceCodes.set(deviceCode, { used: false });
      return this.json(200, {
        device_code: deviceCode,
        user_code: 'TEST-CODE',
        verification_uri: 'https://www.microsoft.com/link',
        expires_in: 900,
        interval: 0.01,
        message: `To sign in, open https://www.microsoft.com/link and enter TEST-CODE.`,
      });
    }

    // --- Microsoft token endpoint (device code poll + refresh) ---
    if (url.includes('oauth20_token.srf')) {
      if (form.grant_type === 'refresh_token') {
        const rt = form.refresh_token ?? '';
        const key = rt.startsWith('ms-refresh-') ? rt.slice('ms-refresh-'.length) : '';
        if (!key || !this.users.has(key) || this.refreshRevoked.has(key)) {
          return this.json(400, { error: 'invalid_grant', error_description: 'The refresh token is invalid or expired.' });
        }
        return this.json(200, { ...this.issueTokens(key), refresh_token: `ms-refresh-${key}-rotated` });
      }
      if (form.grant_type === 'urn:ietf:params:oauth:grant-type:device_code') {
        const entry = this.deviceCodes.get(form.device_code);
        if (!entry || entry.used) return this.json(400, { error: 'invalid_grant', error_description: 'Bad device code.' });
        if (this.declineNext) {
          this.declineNext = false;
          entry.used = true;
          return this.json(400, { error: 'authorization_declined', error_description: 'The user declined.' });
        }
        if (this.pendingPolls > 0) {
          this.pendingPolls -= 1;
          return this.json(400, { error: 'authorization_pending', error_description: 'Waiting for the user.' });
        }
        entry.used = true;
        return this.json(200, this.issueTokens(this.activeKey));
      }
      return this.json(400, { error: 'unsupported_grant_type' });
    }

    // --- Xbox Live user authentication ---
    if (url.includes('user.auth.xboxlive.com/user/authenticate')) {
      const props = (b.Properties ?? {}) as Record<string, string>;
      const key = this.keyFromRpsTicket(props.RpsTicket ?? '');
      if (!key) return this.json(401, { message: 'Unauthorized' });
      const user = this.users.get(key)!;
      return this.json(200, {
        Token: `xbl-${key}`,
        DisplayClaims: { xui: [{ uhs: `uhs-${key}`, xid: user.xuid, gtg: user.gamertag }] },
        NotAfter: new Date(Date.now() + 3600_000).toISOString(),
      });
    }

    // --- XSTS ---
    if (url.includes('xsts.auth.xboxlive.com/xsts/authorize')) {
      const props = (b.Properties ?? {}) as { UserTokens?: string[] };
      const token = props.UserTokens?.[0] ?? '';
      const key = token.startsWith('xbl-') ? token.slice(4) : '';
      const user = this.users.get(key);
      if (!user) return this.json(401, { XErr: 2148916227, Message: 'Unknown user token' });
      if (user.xstsError) return this.json(401, { Identity: '0', XErr: user.xstsError, Message: '', Redirect: 'https://start.ui.xboxlive.com/CreateAccount' });
      const rp = String(b.RelyingParty ?? '');
      return this.json(200, {
        Token: `xsts-${rp}-${key}`,
        DisplayClaims: { xui: [{ uhs: `uhs-${key}`, xid: user.xuid, gtg: user.gamertag }] },
        NotAfter: new Date(Date.now() + 3600_000).toISOString(),
      });
    }

    // --- Minecraft Java: login ---
    if (url.includes('api.minecraftservices.com/authentication/login_with_xbox')) {
      const key = this.keyFromIdentityToken(String(b.identityToken ?? ''));
      if (!key) return this.json(401, { error: 'Unauthorized' });
      return this.json(200, { access_token: `mc-access-${key}`, expires_in: 86400, token_type: 'Bearer' });
    }

    // --- Minecraft Java: entitlements ---
    if (url.includes('api.minecraftservices.com/entitlements/mcstore')) {
      const key = (headers.authorization ?? '').replace(/^Bearer\s+/, '').replace(/^mc-access-/, '');
      const user = this.users.get(key);
      if (!user) return this.json(401, { error: 'Unauthorized' });
      return this.json(200, { items: user.entitlements.map((name) => ({ name, signature: 'sig' })), signature: 'sig', keyId: 'key' });
    }

    // --- Minecraft Java: profile ---
    if (url.includes('api.minecraftservices.com/minecraft/profile')) {
      const key = (headers.authorization ?? '').replace(/^Bearer\s+/, '').replace(/^mc-access-/, '');
      const user = this.users.get(key);
      if (!user) return this.json(401, { error: 'Unauthorized' });
      if (!user.javaProfile) return this.json(404, { error: 'NOT_FOUND', errorMessage: 'The server could not find the requested resource' });
      return this.json(200, { id: user.javaProfile.id, name: user.javaProfile.name, skins: [], capes: [] });
    }

    // --- Minecraft Bedrock: authentication chain ---
    if (url.includes('multiplayer.minecraft.net/authentication')) {
      const auth = headers.authorization ?? '';
      const m = /x=uhs-([^;]+);/.exec(auth);
      const user = m ? this.users.get(m[1]) : undefined;
      if (!user || !user.bedrockAccess) return this.json(401, { error: 'Unauthorized' });
      const now = Math.floor(Date.now() / 1000);
      return this.json(200, {
        chain: [
          fakeJwt({ exp: now + 3600, nbf: now - 10, identityPublicKey: b.identityPublicKey }),
          fakeJwt({ extraData: { displayName: user.bedrockName, XUID: user.xuid, titleId: '1739', identityPublicKey: b.identityPublicKey } }),
        ],
      });
    }

    throw new Error(`FakeUpstream: unexpected request ${method} ${url}`);
  };
}

export interface HarnessOptions {
  withServer?: boolean;
  dataDir?: string;
  pairingTtlMs?: number;
  heartbeatTimeoutSeconds?: number;
  adminKey?: string | null;
}

export interface Harness {
  upstream: FakeUpstream;
  bundle: AppBundle;
  dataDir: string;
  agent: () => Agent;
  port: number;
  close: (opts?: { keepData?: boolean }) => Promise<void>;
}

export async function createHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const upstream = new FakeUpstream();
  const dataDir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'justpearl-test-'));
  const config = loadConfig({
    env: { NODE_ENV: 'test' },
    dataDir,
    staticDir: path.join(resolveRootDir(), 'web', 'dist'),
    encryptionKey: Buffer.alloc(32, 9),
    adminKey: opts.adminKey === undefined ? 'test-admin-key-123456' : opts.adminKey,
    msClientId: 'test-client',
    msFlow: 'live',
    msScope: 'service::user.auth.xboxlive.com::MBI_SSL',
    autoRefreshExpiredAccounts: false,
    cookieSecure: false,
    production: false,
    pairingTtlMs: opts.pairingTtlMs,
    heartbeatTimeoutSeconds: opts.heartbeatTimeoutSeconds,
  });
  const ms = new MicrosoftAuthService({
    clientId: config.ms.clientId,
    tenant: 'consumers',
    scope: config.ms.scope,
    flow: 'live',
    fetchImpl: upstream.fetch,
  });
  const bundle = createApp({ config, ms, silentLogger: true });
  let server: http.Server | null = null;
  let port = 0;
  if (opts.withServer) {
    server = http.createServer(bundle.app);
    bundle.ctx.hub.attach(server);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as AddressInfo).port;
  }
  const httpServer = server;
  return {
    upstream,
    bundle,
    dataDir,
    agent: () => supertest.agent(bundle.app),
    port,
    close: async (closeOpts) => {
      await bundle.close();
      if (httpServer) {
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
      if (!closeOpts?.keepData) fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export async function registerUser(agent: Agent, email: string, password = 'password-123', displayName?: string): Promise<{ id: string; email: string; displayName: string }> {
  const res = await agent.post('/api/auth/register').send({ email, password, ...(displayName ? { displayName } : {}) });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.user;
}

export interface StartedFlowBody {
  flowId: string;
  edition: 'java' | 'bedrock';
  purpose: 'add' | 'reauth';
  userCode: string;
  verificationUri: string;
  expiresInSeconds: number;
  intervalSeconds: number;
  message: string;
}

export async function startFlow(agent: Agent, edition: 'java' | 'bedrock', extra: Record<string, unknown> = {}): Promise<StartedFlowBody> {
  const res = await agent.post('/api/auth/device/start').send({ edition, ...extra });
  if (res.status !== 201) throw new Error(`device start failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export function pollFlow(agent: Agent, flowId: string) {
  return agent.get(`/api/auth/device/status?flowId=${encodeURIComponent(flowId)}`);
}

/** Start a Microsoft flow for the given fake user, poll it, and return the final status body. */
export async function linkMicrosoft(agent: Agent, upstream: FakeUpstream, edition: 'java' | 'bedrock', userKey: string, extra: Record<string, unknown> = {}) {
  upstream.activeKey = userKey;
  upstream.pendingPolls = 0;
  const flow = await startFlow(agent, edition, extra);
  const res = await pollFlow(agent, flow.flowId);
  if (res.status !== 200) throw new Error(`flow poll failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { flow, status: res.body };
}

export async function createPairingCode(agent: Agent, deviceName?: string) {
  const res = await agent.post('/api/pairing/create').send(deviceName ? { deviceName } : {});
  if (res.status !== 201) throw new Error(`pairing create failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; code: string; expiresAt: string; expiresInSeconds: number };
}

export function redeemCode(h: Harness, code: string, extra: Record<string, unknown> = {}) {
  return supertest(h.bundle.app)
    .post('/api/pairing/redeem')
    .send({ code, deviceName: 'Test PC', modVersion: '1.0.0', minecraftVersion: '1.21.8', loader: 'fabric', ...extra });
}

export async function pairDevice(h: Harness, agent: Agent, deviceName = 'Test PC') {
  const created = await createPairingCode(agent, deviceName);
  const res = await redeemCode(h, created.code, { deviceName });
  if (res.status !== 201) throw new Error(`redeem failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { code: created, ...(res.body as { deviceId: string; deviceToken: string; sessionExpiresAt: string; wsUrl: string; heartbeatIntervalSeconds: number; account: { displayName: string } }) };
}

export async function waitFor(condition: () => boolean, label: string, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(10);
  }
}

/** Minimal WebSocket test client for the /ws device protocol. */
export class SocketClient {
  ws: WebSocket;
  messages: Array<Record<string, unknown>> = [];
  closed = false;
  closeCode: number | null = null;
  closeReason = '';

  constructor(port: number, options: { headers?: Record<string, string>; path?: string } = {}) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${options.path ?? '/ws'}`, { headers: options.headers });
    this.ws.on('message', (data) => {
      try {
        this.messages.push(JSON.parse(data.toString()) as Record<string, unknown>);
      } catch {
        this.messages.push({ type: '__unparsed__', raw: data.toString() });
      }
    });
    this.ws.on('close', (code, reason) => {
      this.closed = true;
      this.closeCode = code;
      this.closeReason = reason.toString();
    });
    this.ws.on('error', () => undefined);
  }

  async opened(): Promise<void> {
    await waitFor(() => this.ws.readyState === WebSocket.OPEN, 'socket open');
  }

  async send(obj: unknown): Promise<void> {
    await this.opened();
    this.ws.send(JSON.stringify(obj));
  }

  async waitMessage(type: string, timeoutMs = 4000): Promise<Record<string, unknown>> {
    await waitFor(() => this.messages.some((m) => m.type === type), `ws message "${type}" (got: ${this.messages.map((m) => m.type).join(',')})`, timeoutMs);
    return this.messages.find((m) => m.type === type)!;
  }

  async waitClosed(timeoutMs = 4000): Promise<number | null> {
    await waitFor(() => this.closed, 'socket close', timeoutMs);
    return this.closeCode;
  }

  close(): void {
    try {
      this.ws.close(1000);
    } catch {
      /* ignore */
    }
  }
}
