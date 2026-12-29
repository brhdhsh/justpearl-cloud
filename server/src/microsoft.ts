import crypto from 'node:crypto';
import type { Edition } from './types.js';

export class AuthFlowError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly stage: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'AuthFlowError';
  }
}

export interface MicrosoftTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  idToken: string | null;
  /** Opaque Microsoft account user id returned by the Live OAuth flow (which has no id_token). */
  liveUserId: string | null;
}

export interface DeviceCodeInfo {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
  message: string;
}

export type PollResult =
  | { status: 'pending' }
  | { status: 'slow_down'; intervalSeconds: number }
  | { status: 'complete'; tokens: MicrosoftTokens }
  | { status: 'error'; code: string; message: string; expired: boolean };

export interface VerifiedAccount {
  edition: Edition;
  msAccountId: string;
  msEmail: string | null;
  gamertag: string | null;
  xuid: string | null;
  profileId: string | null;
  profileName: string | null;
  entitlementVerified: boolean;
  entitlementDetail: string;
  tokenExpiresAt: string;
  refreshToken: string | null;
  accessToken: string | null;
  xstsToken: string | null;
  chain: string[] | null;
}

export interface MicrosoftEndpoints {
  deviceCode: string;
  token: string;
  xboxUserAuth: string;
  xstsAuthorize: string;
  mcLoginWithXbox: string;
  mcEntitlements: string;
  mcProfile: string;
  bedrockAuthenticate: string;
}

export const DEFAULT_ENDPOINTS: MicrosoftEndpoints = {
  deviceCode: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode',
  token: 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
  xboxUserAuth: 'https://user.auth.xboxlive.com/user/authenticate',
  xstsAuthorize: 'https://xsts.auth.xboxlive.com/xsts/authorize',
  mcLoginWithXbox: 'https://api.minecraftservices.com/authentication/login_with_xbox',
  mcEntitlements: 'https://api.minecraftservices.com/entitlements/mcstore',
  mcProfile: 'https://api.minecraftservices.com/minecraft/profile',
  bedrockAuthenticate: 'https://multiplayer.minecraft.net/authentication',
};

export interface MicrosoftAuthOptions {
  clientId: string;
  tenant: string;
  scope: string;
  /** "live" = Microsoft Live device-code flow used by the Minecraft title ID; "msal" = Azure app registration (v2 endpoint). */
  flow?: 'live' | 'msal';
  fetchImpl?: typeof fetch;
  endpoints?: Partial<MicrosoftEndpoints>;
  timeoutMs?: number;
}

interface XboxToken {
  token: string;
  uhs: string;
  xuid: string | null;
  gamertag: string | null;
  notAfter: string | null;
}

const XBOX_ERRORS: Record<number, { code: string; message: string }> = {
  2148916227: { code: 'XBOX_BANNED', message: 'Xbox has banned this account for violating its community standards.' },
  2148916229: { code: 'XBOX_RESTRICTED', message: 'This account is restricted. A guardian must allow online play at account.microsoft.com/family.' },
  2148916233: { code: 'XBOX_NO_PROFILE', message: 'This Microsoft account has no Xbox profile. Create one at https://www.xbox.com first, then try again.' },
  2148916234: { code: 'XBOX_TOS', message: 'This account has not accepted the Xbox terms of service. Sign in at https://www.xbox.com and accept them.' },
  2148916235: { code: 'XBOX_REGION', message: 'Xbox Live is not available in the region of this account.' },
  2148916236: { code: 'XBOX_AGE', message: 'This account requires age verification. Complete it at https://login.live.com, then try again.' },
  2148916237: { code: 'XBOX_PLAYTIME', message: 'This account reached its Xbox playtime limit.' },
  2148916238: { code: 'XBOX_CHILD_ACCOUNT', message: 'This is a child account. An adult must add it to a Microsoft family before it can sign in to Minecraft.' },
};

const MS_ERROR_MESSAGES: Record<string, { code: string; message: string; expired?: boolean }> = {
  expired_token: { code: 'EXPIRED', message: 'The sign-in code expired. Start a new sign-in.', expired: true },
  authorization_declined: { code: 'DECLINED', message: 'You declined the sign-in request in Microsoft.' },
  bad_verification_code: { code: 'BAD_CODE', message: 'Microsoft did not accept this sign-in code. Start a new sign-in.' },
  invalid_grant: { code: 'INVALID_GRANT', message: 'Microsoft rejected the sign-in grant. Start a new sign-in.' },
  unauthorized_client: { code: 'CLIENT_ERROR', message: 'Microsoft rejected the application client ID. Check MS_CLIENT_ID on the server.' },
  invalid_client: { code: 'CLIENT_ERROR', message: 'Microsoft rejected the application client ID. Check MS_CLIENT_ID on the server.' },
};

function decodeJwtPayload(jwt: string | null | undefined): Record<string, unknown> | null {
  if (!jwt || typeof jwt !== 'string') return null;
  const parts = jwt.split('.');
  if (parts.length < 2) return null;
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function describeXboxError(xerr: number | undefined): { code: string; message: string } {
  if (xerr && XBOX_ERRORS[xerr]) return XBOX_ERRORS[xerr];
  return {
    code: 'XSTS_FAILED',
    message: `Xbox Live did not authorize this sign-in${xerr ? ` (XErr ${xerr})` : ''}. Try again later.`,
  };
}

/**
 * Server-side implementation of the official Microsoft device-code sign-in followed by
 * Xbox Live, XSTS and Minecraft Java / Bedrock authorization. Access tokens never leave this class
 * except to be encrypted and stored by the caller.
 */
export class MicrosoftAuthService {
  private readonly http: typeof fetch;
  private readonly endpoints: MicrosoftEndpoints;
  private readonly timeoutMs: number;
  readonly clientId: string;
  readonly scope: string;
  readonly flow: 'live' | 'msal';

  constructor(private readonly opts: MicrosoftAuthOptions) {
    this.http = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15000;
    this.clientId = opts.clientId;
    this.scope = opts.scope;
    this.flow = opts.flow ?? 'live';
    const tenant = encodeURIComponent(opts.tenant || 'consumers');
    const base = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;
    const defaults: MicrosoftEndpoints = this.flow === 'live'
      ? { ...DEFAULT_ENDPOINTS, deviceCode: 'https://login.live.com/oauth20_connect.srf', token: 'https://login.live.com/oauth20_token.srf' }
      : { ...DEFAULT_ENDPOINTS, deviceCode: `${base}/devicecode`, token: `${base}/token` };
    this.endpoints = { ...defaults, ...(opts.endpoints ?? {}) };
  }

  private async request(url: string, init: RequestInit): Promise<{ res: Response; data: Record<string, unknown> | null }> {
    let res: Response;
    try {
      res = await this.http(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      throw new AuthFlowError('NETWORK', 'Could not reach the Microsoft, Xbox or Minecraft service. Check the server connection and try again.', 'network', undefined);
    }
    let data: Record<string, unknown> | null = null;
    try {
      const json = await res.json();
      if (json && typeof json === 'object') data = json as Record<string, unknown>;
    } catch {
      data = null;
    }
    return { res, data };
  }

  private postForm(url: string, fields: Record<string, string>): Promise<{ res: Response; data: Record<string, unknown> | null }> {
    return this.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(fields).toString(),
    });
  }

  private postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ res: Response; data: Record<string, unknown> | null }> {
    return this.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }

  // ---------- Microsoft device code flow ----------

  async startDeviceCode(): Promise<DeviceCodeInfo> {
    const { res, data } = await this.postForm(this.endpoints.deviceCode, {
      client_id: this.clientId,
      scope: this.scope,
      ...(this.flow === 'live' ? { response_type: 'device_code' } : {}),
    });
    const deviceCode = str(data?.device_code);
    const userCode = str(data?.user_code);
    if (!res.ok || !deviceCode || !userCode) {
      const desc = str(data?.error_description) ?? str(data?.error) ?? `HTTP ${res.status}`;
      throw new AuthFlowError('MS_START_FAILED', `Microsoft sign-in could not start: ${desc}`, 'device-code', res.status);
    }
    const verificationUri = str(data?.verification_uri) ?? str(data?.verification_url) ?? 'https://microsoft.com/devicelogin';
    const expiresIn = Number(data?.expires_in) > 0 ? Number(data?.expires_in) : 900;
    const interval = Number(data?.interval) > 0 ? Number(data?.interval) : 5;
    return {
      deviceCode,
      userCode,
      verificationUri,
      expiresIn,
      interval,
      message: str(data?.message) ?? `Open ${verificationUri} and enter the code ${userCode} to sign in.`,
    };
  }

  private tokensFrom(data: Record<string, unknown>, previousRefresh: string | null): MicrosoftTokens {
    const accessToken = str(data.access_token);
    if (!accessToken) throw new AuthFlowError('TOKEN_MISSING', 'Microsoft returned no access token.', 'token');
    return {
      accessToken,
      refreshToken: str(data.refresh_token) ?? previousRefresh,
      expiresIn: Number(data.expires_in) > 0 ? Number(data.expires_in) : 3600,
      idToken: str(data.id_token),
      liveUserId: str(data.user_id),
    };
  }

  async pollDeviceCode(deviceCode: string): Promise<PollResult> {
    const { res, data } = await this.postForm(this.endpoints.token, {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: this.clientId,
      device_code: deviceCode,
      scope: this.scope,
    });
    if (res.ok && data && str(data.access_token)) {
      return { status: 'complete', tokens: this.tokensFrom(data, null) };
    }
    const error = str(data?.error) ?? `http_${res.status}`;
    if (error === 'authorization_pending') return { status: 'pending' };
    if (error === 'slow_down') {
      const interval = Number(data?.interval) > 0 ? Number(data?.interval) : 10;
      return { status: 'slow_down', intervalSeconds: interval };
    }
    if (error === 'temporarily_unavailable') return { status: 'pending' };
    const mapped = MS_ERROR_MESSAGES[error];
    if (mapped) return { status: 'error', code: mapped.code, message: mapped.message, expired: Boolean(mapped.expired) };
    return {
      status: 'error',
      code: 'MS_ERROR',
      message: `Microsoft sign-in failed (${error}). Start a new sign-in.`,
      expired: false,
    };
  }

  async refreshMicrosoftToken(refreshToken: string): Promise<MicrosoftTokens> {
    const { res, data } = await this.postForm(this.endpoints.token, {
      grant_type: 'refresh_token',
      client_id: this.clientId,
      refresh_token: refreshToken,
      scope: this.scope,
    });
    if (!res.ok || !data || !str(data.access_token)) {
      const error = str(data?.error) ?? `http_${res.status}`;
      if (error === 'invalid_grant' || error === 'interaction_required' || error === 'consent_required') {
        throw new AuthFlowError('REFRESH_EXPIRED', 'The saved Microsoft session expired or was revoked. Sign in again to reconnect this account.', 'refresh', res.status);
      }
      throw new AuthFlowError('REFRESH_FAILED', `Microsoft token refresh failed (${error}).`, 'refresh', res.status);
    }
    return this.tokensFrom(data, refreshToken);
  }

  // ---------- Xbox Live ----------

  private async xboxUserAuthenticate(msAccessToken: string): Promise<XboxToken> {
    const { res, data } = await this.postJson(
      this.endpoints.xboxUserAuth,
      {
        Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `${this.flow === 'live' ? 't=' : 'd='}${msAccessToken}` },
        RelyingParty: 'http://auth.xboxlive.com',
        TokenType: 'JWT',
      },
      { 'x-xbl-contract-version': '1' },
    );
    const token = str(data?.Token);
    const claims = (data?.DisplayClaims as { xui?: Array<Record<string, unknown>> } | undefined)?.xui?.[0];
    const uhs = str(claims?.uhs);
    if (!res.ok || !token || !uhs) {
      throw new AuthFlowError('XBOX_AUTH_FAILED', 'Xbox Live rejected the Microsoft sign-in. Try again.', 'xbox-user', res.status);
    }
    return {
      token,
      uhs,
      xuid: str(claims?.xid),
      gamertag: str(claims?.gtg),
      notAfter: str(data?.NotAfter),
    };
  }

  private async xboxXsts(relyingParty: string, xblToken: string): Promise<XboxToken> {
    const { res, data } = await this.postJson(
      this.endpoints.xstsAuthorize,
      {
        Properties: { SandboxId: 'RETAIL', UserTokens: [xblToken] },
        RelyingParty: relyingParty,
        TokenType: 'JWT',
      },
      { 'x-xbl-contract-version': '1' },
    );
    const token = str(data?.Token);
    const claims = (data?.DisplayClaims as { xui?: Array<Record<string, unknown>> } | undefined)?.xui?.[0];
    const uhs = str(claims?.uhs);
    if (!res.ok || !token || !uhs) {
      const xerr = Number(data?.XErr);
      const mapped = describeXboxError(Number.isFinite(xerr) && xerr !== 0 ? xerr : undefined);
      throw new AuthFlowError(mapped.code, mapped.message, 'xsts', res.status);
    }
    return {
      token,
      uhs,
      xuid: str(claims?.xid),
      gamertag: str(claims?.gtg),
      notAfter: str(data?.NotAfter),
    };
  }

  // ---------- Java Edition ----------

  private async completeJava(ms: MicrosoftTokens, msAccountId: string, msEmail: string | null): Promise<VerifiedAccount> {
    const xbl = await this.xboxUserAuthenticate(ms.accessToken);
    const xsts = await this.xboxXsts('rp://api.minecraftservices.com/', xbl.token);

    const login = await this.postJson(
      this.endpoints.mcLoginWithXbox,
      { identityToken: `XBL3.0 x=${xsts.uhs};${xsts.token}` },
      { 'User-Agent': 'MinecraftLauncher/2.2.10675' },
    );
    const mcAccessToken = str(login.data?.access_token);
    if (!login.res.ok || !mcAccessToken) {
      throw new AuthFlowError(
        'JAVA_LOGIN_FAILED',
        'Xbox Live sign-in succeeded, but Minecraft Java Edition services did not accept the login.',
        'java-login',
        login.res.status,
      );
    }
    const mcExpiresIn = Number(login.data?.expires_in) > 0 ? Number(login.data?.expires_in) : 86400;

    const ent = await this.request(`${this.endpoints.mcEntitlements}?requestId=${crypto.randomUUID()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${mcAccessToken}`, Accept: 'application/json', 'User-Agent': 'MinecraftLauncher/2.2.10675' },
    });
    if (!ent.res.ok) {
      throw new AuthFlowError('ENTITLEMENT_CHECK_FAILED', 'Could not check the Minecraft Java Edition entitlement for this account. Try again.', 'entitlements', ent.res.status);
    }
    const items = Array.isArray(ent.data?.items) ? (ent.data.items as Array<{ name?: unknown }>) : [];
    const names = items.map((i) => str(i?.name)).filter((n): n is string => Boolean(n));
    if (names.length === 0) {
      throw new AuthFlowError(
        'NO_JAVA_ENTITLEMENT',
        'This Microsoft account is not entitled to Minecraft: Java Edition. Buy the game or sign in with the account that owns it.',
        'entitlements',
      );
    }

    const profile = await this.request(this.endpoints.mcProfile, {
      method: 'GET',
      headers: { Authorization: `Bearer ${mcAccessToken}`, Accept: 'application/json', 'User-Agent': 'MinecraftLauncher/2.2.10675' },
    });
    if (profile.res.status === 404) {
      throw new AuthFlowError('NO_JAVA_PROFILE', 'This account owns Java Edition but has no Minecraft profile yet. Create a Java profile in the Minecraft Launcher first.', 'profile', 404);
    }
    const profileId = str(profile.data?.id);
    const profileName = str(profile.data?.name);
    if (!profile.res.ok || !profileId || !profileName) {
      throw new AuthFlowError('PROFILE_FAILED', 'Could not read the Minecraft Java profile for this account. Try again.', 'profile', profile.res.status);
    }

    return {
      edition: 'java',
      msAccountId: msAccountId || profileId,
      msEmail,
      gamertag: xsts.gamertag ?? xbl.gamertag,
      xuid: xsts.xuid ?? xbl.xuid,
      profileId,
      profileName,
      entitlementVerified: true,
      entitlementDetail: `Java Edition entitlement verified (${names.join(', ')})`,
      tokenExpiresAt: new Date(Date.now() + mcExpiresIn * 1000).toISOString(),
      refreshToken: ms.refreshToken,
      accessToken: mcAccessToken,
      xstsToken: xsts.token,
      chain: null,
    };
  }

  // ---------- Bedrock Edition ----------

  private async completeBedrock(ms: MicrosoftTokens, msAccountId: string, msEmail: string | null): Promise<VerifiedAccount> {
    const xbl = await this.xboxUserAuthenticate(ms.accessToken);
    const xsts = await this.xboxXsts('https://multiplayer.minecraft.net/', xbl.token);

    // The Bedrock authentication endpoint expects a fresh P-256 public key (base64 SPKI) as identityPublicKey.
    const keyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const identityPublicKey = keyPair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

    const auth = await this.postJson(
      this.endpoints.bedrockAuthenticate,
      { identityPublicKey },
      { Authorization: `XBL3.0 x=${xsts.uhs};${xsts.token}`, 'User-Agent': 'MCPE/UWP' },
    );
    const chain = Array.isArray(auth.data?.chain) ? (auth.data.chain as unknown[]).filter((c): c is string => typeof c === 'string') : [];
    if (auth.res.status === 401 || auth.res.status === 403) {
      throw new AuthFlowError(
        'NO_BEDROCK_ACCESS',
        'Xbox Live sign-in succeeded, but Minecraft Bedrock rejected this account. It may not own Minecraft Bedrock or have a Bedrock profile.',
        'bedrock-authenticate',
        auth.res.status,
      );
    }
    if (!auth.res.ok || chain.length === 0) {
      throw new AuthFlowError('BEDROCK_AUTH_FAILED', `Minecraft Bedrock authentication failed${auth.res.status ? ` (HTTP ${auth.res.status})` : ''}. Try again.`, 'bedrock-authenticate', auth.res.status);
    }

    let displayName: string | null = null;
    let xuid: string | null = null;
    let titleId: string | null = null;
    for (const jwt of chain.slice(1)) {
      const payload = decodeJwtPayload(jwt);
      const extra = payload?.extraData as Record<string, unknown> | undefined;
      if (extra) {
        displayName = displayName ?? str(extra.displayName) ?? str(extra.GamerTag);
        xuid = xuid ?? str(extra.XUID) ?? str(extra.xuid);
        titleId = titleId ?? str(extra.titleId);
      }
    }
    displayName = displayName ?? xsts.gamertag ?? xbl.gamertag;
    xuid = xuid ?? xsts.xuid ?? xbl.xuid;
    if (!displayName && !xuid) {
      throw new AuthFlowError('BEDROCK_PROFILE_MISSING', 'Minecraft Bedrock authorized the account but returned no Bedrock profile.', 'bedrock-profile');
    }

    const chain0 = decodeJwtPayload(chain[0]);
    const expMs = chain0 && Number(chain0.exp) > 0 ? Number(chain0.exp) * 1000 : Date.now() + 60 * 60 * 1000;

    return {
      edition: 'bedrock',
      msAccountId: msAccountId || xuid || `bedrock:${displayName}`,
      msEmail,
      gamertag: displayName ?? xsts.gamertag,
      xuid: xuid ?? xsts.xuid,
      profileId: xuid ?? `bedrock:${(displayName ?? msAccountId).toLowerCase()}`,
      profileName: displayName ?? 'Bedrock Player',
      entitlementVerified: true,
      entitlementDetail: `Bedrock authentication chain issued${titleId ? ` (titleId ${titleId})` : ''}`,
      tokenExpiresAt: new Date(expMs).toISOString(),
      refreshToken: ms.refreshToken,
      accessToken: null,
      xstsToken: xsts.token,
      chain,
    };
  }

  /** Complete Xbox Live + XSTS + Minecraft verification for an edition. Throws AuthFlowError on any failure. */
  async completeAuth(edition: Edition, ms: MicrosoftTokens): Promise<VerifiedAccount> {
    const claims = decodeJwtPayload(ms.idToken);
    const oid = str(claims?.oid) ?? str(claims?.sub);
    // The default Microsoft Live flow returns no id_token and no e-mail. It identifies the account by the
    // opaque user_id from the token endpoint; Entra (msal flow) tokens carry oid / email claims instead.
    const msAccountId = oid ?? (ms.liveUserId ? `live:${ms.liveUserId}` : '');
    const msEmail = str(claims?.email) ?? str(claims?.preferred_username);
    if (edition === 'java') return this.completeJava(ms, msAccountId, msEmail);
    if (edition === 'bedrock') return this.completeBedrock(ms, msAccountId, msEmail);
    throw new AuthFlowError('BAD_EDITION', 'Unknown account edition.', 'complete');
  }

  /** Refresh a stored account: Microsoft refresh token -> new Microsoft token -> full verification again. */
  async refreshAccount(edition: Edition, refreshToken: string): Promise<{ ms: MicrosoftTokens; account: VerifiedAccount }> {
    const ms = await this.refreshMicrosoftToken(refreshToken);
    const account = await this.completeAuth(edition, ms);
    return { ms, account };
  }
}
