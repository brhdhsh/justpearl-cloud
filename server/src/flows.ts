import type { Config } from './config.js';
import { randomId, TokenCipher } from './crypto.js';
import { get, run, type Db } from './db.js';
import type { Logger } from './logger.js';
import { AuthFlowError, type MicrosoftAuthService, type VerifiedAccount } from './microsoft.js';
import { audit } from './security.js';
import type { AccountRow, Edition, FlowRow, UserRow } from './types.js';
import type { WsHub } from './ws.js';

export interface AppContext {
  config: Config;
  db: Db;
  cipher: TokenCipher;
  ms: MicrosoftAuthService;
  logger: Logger;
  hub: WsHub;
  startedAt: number;
}

export interface PublicAccount {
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
  storedAuthStatus: AccountRow['auth_status'];
  tokenExpiresAt: string | null;
  tokenExpired: boolean;
  reauthRequired: boolean;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  lastVerifiedAt: string | null;
}

export function publicAccount(row: AccountRow, nowMs = Date.now()): PublicAccount {
  const tokenExpired = Boolean(row.token_expires_at && Date.parse(row.token_expires_at) <= nowMs);
  const effectiveStatus = row.auth_status === 'active' && tokenExpired ? 'expired' : row.auth_status;
  return {
    id: row.id,
    edition: row.edition,
    profileName: row.profile_name,
    profileId: row.profile_id,
    gamertag: row.gamertag,
    xuid: row.xuid,
    msAccountId: row.ms_account_id,
    msEmail: row.ms_email,
    entitlementVerified: Boolean(row.entitlement_verified),
    entitlementDetail: row.entitlement_detail,
    authStatus: effectiveStatus,
    storedAuthStatus: row.auth_status,
    tokenExpiresAt: row.token_expires_at,
    tokenExpired,
    reauthRequired: effectiveStatus === 'reauth_required' || effectiveStatus === 'error',
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastVerifiedAt: row.last_verified_at,
  };
}

/**
 * Store a verified Microsoft/Xbox/Minecraft result as an account.
 * - purpose "add": reuse an existing row for the same user + edition + Minecraft profile, else insert.
 * - purpose "reauth": only update the target account and only when it is the same Microsoft/Minecraft identity.
 */
export function saveVerifiedAccount(
  ctx: AppContext,
  userId: string,
  verified: VerifiedAccount,
  opts: { purpose: 'add' | 'reauth'; targetAccountId?: string | null },
): { account: AccountRow; created: boolean } {
  const now = new Date().toISOString();
  const encRefresh = verified.refreshToken ? ctx.cipher.encrypt(verified.refreshToken) : null;
  const encAccess = verified.accessToken ? ctx.cipher.encrypt(verified.accessToken) : null;
  const encXsts = verified.xstsToken ? ctx.cipher.encrypt(verified.xstsToken) : null;
  const encChain = verified.chain ? ctx.cipher.encrypt(JSON.stringify(verified.chain)) : null;

  let target: AccountRow | undefined;
  if (opts.purpose === 'reauth') {
    if (!opts.targetAccountId) throw new AuthFlowError('ACCOUNT_MISSING', 'No account was selected for re-authentication.', 'save');
    target = get<AccountRow>(ctx.db, 'SELECT * FROM accounts WHERE id = ? AND user_id = ?', opts.targetAccountId, userId);
    if (!target) throw new AuthFlowError('ACCOUNT_MISSING', 'The account to re-authenticate no longer exists.', 'save');
    if (target.edition !== verified.edition) {
      throw new AuthFlowError('ACCOUNT_MISMATCH', 'The sign-in edition does not match this account.', 'save');
    }
    const sameMs = target.ms_account_id && verified.msAccountId && target.ms_account_id === verified.msAccountId;
    const sameProfile = target.profile_id && verified.profileId && target.profile_id === verified.profileId;
    if (!sameMs && !sameProfile) {
      throw new AuthFlowError(
        'ACCOUNT_MISMATCH',
        'You signed in with a different Microsoft account. Sign in with the Microsoft account that this profile belongs to, or add the other account as a new account.',
        'save',
      );
    }
  } else {
    target = get<AccountRow>(
      ctx.db,
      `SELECT * FROM accounts WHERE user_id = ? AND edition = ? AND (
         (profile_id IS NOT NULL AND profile_id = ?) OR
         (ms_account_id != '' AND ms_account_id = ?)
       ) ORDER BY created_at ASC LIMIT 1`,
      userId,
      verified.edition,
      verified.profileId,
      verified.msAccountId,
    );
  }

  if (target) {
    run(
      ctx.db,
      `UPDATE accounts SET
         ms_account_id = ?, ms_email = ?, gamertag = ?, xuid = ?, profile_id = ?, profile_name = ?,
         entitlement_verified = ?, entitlement_detail = ?, auth_status = 'active', token_expires_at = ?,
         refresh_token_enc = COALESCE(?, refresh_token_enc), access_token_enc = ?, xsts_enc = ?, chain_enc = ?,
         last_error = NULL, updated_at = ?, last_verified_at = ?
       WHERE id = ?`,
      verified.msAccountId,
      verified.msEmail,
      verified.gamertag,
      verified.xuid,
      verified.profileId,
      verified.profileName,
      verified.entitlementVerified ? 1 : 0,
      verified.entitlementDetail,
      verified.tokenExpiresAt,
      encRefresh,
      encAccess,
      encXsts,
      encChain,
      now,
      now,
      target.id,
    );
    const updated = get<AccountRow>(ctx.db, 'SELECT * FROM accounts WHERE id = ?', target.id)!;
    return { account: updated, created: false };
  }

  const id = randomId();
  run(
    ctx.db,
    `INSERT INTO accounts (
       id, user_id, edition, ms_account_id, ms_email, gamertag, xuid, profile_id, profile_name,
       entitlement_verified, entitlement_detail, auth_status, token_expires_at,
       refresh_token_enc, access_token_enc, xsts_enc, chain_enc, last_error, created_at, updated_at, last_verified_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    id,
    userId,
    verified.edition,
    verified.msAccountId,
    verified.msEmail,
    verified.gamertag,
    verified.xuid,
    verified.profileId,
    verified.profileName,
    verified.entitlementVerified ? 1 : 0,
    verified.entitlementDetail,
    verified.tokenExpiresAt,
    encRefresh,
    encAccess,
    encXsts,
    encChain,
    now,
    now,
    now,
  );
  const created = get<AccountRow>(ctx.db, 'SELECT * FROM accounts WHERE id = ?', id)!;
  return { account: created, created: true };
}

export interface StartFlowInput {
  edition: Edition;
  purpose: 'add' | 'reauth';
  accountId?: string | null;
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

/** Start a Microsoft device-code sign-in flow for the user. */
export async function beginMicrosoftFlow(ctx: AppContext, user: UserRow, input: StartFlowInput, ip: string | null): Promise<StartedFlow> {
  let targetAccountId: string | null = null;
  if (input.purpose === 'reauth') {
    if (!input.accountId) throw new AuthFlowError('ACCOUNT_MISSING', 'Choose the account you want to re-authenticate.', 'start');
    const target = get<AccountRow>(ctx.db, 'SELECT * FROM accounts WHERE id = ? AND user_id = ?', input.accountId, user.id);
    if (!target) throw new AuthFlowError('ACCOUNT_MISSING', 'Account not found.', 'start');
    if (target.edition !== input.edition) throw new AuthFlowError('ACCOUNT_MISMATCH', 'The sign-in edition does not match this account.', 'start');
    targetAccountId = target.id;
  }

  const dc = await ctx.ms.startDeviceCode();
  const now = Date.now();
  const flowId = randomId();
  // Cap pending flows per user to 8: expire the oldest pending ones first.
  const pending = (ctx.db.prepare("SELECT id FROM microsoft_auth_flows WHERE user_id = ? AND status = 'pending' ORDER BY created_at ASC").all(user.id) as Array<{ id: string }>);
  for (const row of pending.slice(0, Math.max(0, pending.length - 7))) {
    run(ctx.db, "UPDATE microsoft_auth_flows SET status = 'expired', error_code = 'SUPERSEDED', error_message = 'A newer sign-in was started.', completed_at = ? WHERE id = ?", new Date().toISOString(), row.id);
  }
  run(
    ctx.db,
    `INSERT INTO microsoft_auth_flows (id, user_id, edition, purpose, target_account_id, device_code_enc, status, interval_seconds, created_at, expires_at, last_polled_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    flowId,
    user.id,
    input.edition,
    input.purpose,
    targetAccountId,
    ctx.cipher.encrypt(dc.deviceCode),
    dc.interval,
    new Date(now).toISOString(),
    new Date(now + dc.expiresIn * 1000).toISOString(),
    null,
  );
  audit(ctx.db, { actorType: 'user', actorId: user.id, action: 'microsoft.flow_started', targetType: 'flow', targetId: flowId, ip, detail: `${input.edition} ${input.purpose}` });

  return {
    flowId,
    edition: input.edition,
    purpose: input.purpose,
    userCode: dc.userCode,
    verificationUri: dc.verificationUri,
    expiresInSeconds: dc.expiresIn,
    intervalSeconds: dc.interval,
    message: dc.message,
  };
}

export interface FlowStatusResponse {
  flowId: string;
  edition: Edition;
  purpose: 'add' | 'reauth';
  status: 'pending' | 'complete' | 'error' | 'expired';
  errorCode?: string | null;
  errorMessage?: string | null;
  account?: PublicAccount;
  retryAfterSeconds?: number;
}

function flowResponse(ctx: AppContext, flow: FlowRow): FlowStatusResponse {
  const base: FlowStatusResponse = { flowId: flow.id, edition: flow.edition, purpose: flow.purpose, status: flow.status };
  if (flow.status === 'error' || flow.status === 'expired') {
    base.errorCode = flow.error_code;
    base.errorMessage = flow.error_message;
  }
  if (flow.status === 'complete' && flow.account_id) {
    const account = get<AccountRow>(ctx.db, 'SELECT * FROM accounts WHERE id = ? AND user_id = ?', flow.account_id, flow.user_id);
    if (account) base.account = publicAccount(account);
  }
  return base;
}

/**
 * Poll a pending Microsoft sign-in flow. Respects the provider interval, so repeated UI polling does not
 * hit Microsoft more often than allowed. Completes Xbox Live + Minecraft verification and stores the account.
 */
export async function pollMicrosoftFlow(ctx: AppContext, user: UserRow, flowId: string, ip: string | null): Promise<FlowStatusResponse> {
  const flow = get<FlowRow>(ctx.db, 'SELECT * FROM microsoft_auth_flows WHERE id = ? AND user_id = ?', flowId, user.id);
  if (!flow) throw new AuthFlowError('FLOW_NOT_FOUND', 'Sign-in not found.', 'poll');
  if (flow.status !== 'pending') return flowResponse(ctx, flow);

  const now = Date.now();
  if (now >= Date.parse(flow.expires_at)) {
    run(ctx.db, "UPDATE microsoft_auth_flows SET status = 'expired', error_code = 'EXPIRED', error_message = 'The sign-in code expired. Start a new sign-in.', completed_at = ?, device_code_enc = NULL WHERE id = ?", new Date(now).toISOString(), flow.id);
    return flowResponse(ctx, { ...flow, status: 'expired', error_code: 'EXPIRED', error_message: 'The sign-in code expired. Start a new sign-in.' });
  }
  const intervalMs = Math.max(1, flow.interval_seconds) * 1000;
  if (flow.last_polled_at && now - Date.parse(flow.last_polled_at) < intervalMs) {
    return { ...flowResponse(ctx, flow), status: 'pending', retryAfterSeconds: Math.max(1, Math.ceil((Date.parse(flow.last_polled_at) + intervalMs - now) / 1000)) };
  }
  run(ctx.db, 'UPDATE microsoft_auth_flows SET last_polled_at = ? WHERE id = ?', new Date(now).toISOString(), flow.id);

  const deviceCode = ctx.cipher.decrypt(flow.device_code_enc ?? '');
  const result = await ctx.ms.pollDeviceCode(deviceCode);

  if (result.status === 'pending') return { ...flowResponse(ctx, flow), status: 'pending', retryAfterSeconds: flow.interval_seconds };
  if (result.status === 'slow_down') {
    run(ctx.db, 'UPDATE microsoft_auth_flows SET interval_seconds = ? WHERE id = ?', Math.max(1, result.intervalSeconds), flow.id);
    return { ...flowResponse(ctx, flow), status: 'pending', retryAfterSeconds: Math.max(1, result.intervalSeconds) };
  }
  if (result.status === 'error') {
    const status = result.expired ? 'expired' : 'error';
    run(ctx.db, 'UPDATE microsoft_auth_flows SET status = ?, error_code = ?, error_message = ?, completed_at = ?, device_code_enc = NULL WHERE id = ?', status, result.code, result.message, new Date().toISOString(), flow.id);
    audit(ctx.db, { actorType: 'user', actorId: user.id, action: 'microsoft.flow_failed', targetType: 'flow', targetId: flow.id, ip, detail: result.code });
    if (result.code !== 'DECLINED' && result.code !== 'EXPIRED' && result.code !== 'INVALID_GRANT') {
      ctx.logger.recordError('microsoft-auth', `Flow failed at token poll: ${result.code}`);
    }
    return flowResponse(ctx, { ...flow, status, error_code: result.code, error_message: result.message });
  }

  // Microsoft sign-in complete. Now verify Xbox Live + Minecraft for the requested edition.
  try {
    const verified = await ctx.ms.completeAuth(flow.edition, result.tokens);
    const { account, created } = saveVerifiedAccount(ctx, user.id, verified, { purpose: flow.purpose, targetAccountId: flow.target_account_id });
    run(
      ctx.db,
      "UPDATE microsoft_auth_flows SET status = 'complete', account_id = ?, completed_at = ?, device_code_enc = NULL, error_code = NULL, error_message = NULL WHERE id = ?",
      account.id,
      new Date().toISOString(),
      flow.id,
    );
    audit(ctx.db, {
      actorType: 'user',
      actorId: user.id,
      action: created ? 'account.linked' : 'account.reverified',
      targetType: 'account',
      targetId: account.id,
      ip,
      detail: `${account.edition}:${account.profile_name ?? account.id}`,
    });
    const updatedFlow = get<FlowRow>(ctx.db, 'SELECT * FROM microsoft_auth_flows WHERE id = ?', flow.id)!;
    return flowResponse(ctx, updatedFlow);
  } catch (err) {
    const code = err instanceof AuthFlowError ? err.code : 'AUTH_FAILED';
    const message = err instanceof AuthFlowError ? err.message : 'Microsoft sign-in could not be completed for Minecraft. Try again.';
    const stage = err instanceof AuthFlowError ? err.stage : 'complete';
    run(ctx.db, "UPDATE microsoft_auth_flows SET status = 'error', error_code = ?, error_message = ?, completed_at = ?, device_code_enc = NULL WHERE id = ?", code, message, new Date().toISOString(), flow.id);
    audit(ctx.db, { actorType: 'user', actorId: user.id, action: 'microsoft.flow_failed', targetType: 'flow', targetId: flow.id, ip, detail: code });
    ctx.logger.recordError('microsoft-auth', `Verification failed: ${code} at ${stage}`);
    return flowResponse(ctx, { ...flow, status: 'error', error_code: code, error_message: message });
  }
}

/** Refresh an account with its stored Microsoft refresh token and re-verify it with Xbox Live + Minecraft. */
export async function refreshAccountTokens(ctx: AppContext, account: AccountRow, ip: string | null): Promise<{ account: PublicAccount; refreshed: boolean; error?: { code: string; message: string } }> {
  const fail = (code: string, message: string, status: AccountRow['auth_status']) => {
    const now = new Date().toISOString();
    run(ctx.db, 'UPDATE accounts SET auth_status = ?, last_error = ?, updated_at = ? WHERE id = ?', status, message, now, account.id);
    audit(ctx.db, { actorType: 'user', actorId: account.user_id, action: 'account.refresh_failed', targetType: 'account', targetId: account.id, ip, detail: code });
    const row = get<AccountRow>(ctx.db, 'SELECT * FROM accounts WHERE id = ?', account.id)!;
    return { account: publicAccount(row), refreshed: false, error: { code, message } };
  };
  if (!account.refresh_token_enc) {
    return fail('NO_REFRESH_TOKEN', 'No saved Microsoft session exists for this account. Re-authenticate to continue.', 'reauth_required');
  }
  try {
    const refreshToken = ctx.cipher.decrypt(account.refresh_token_enc);
    const verified = await ctx.ms.refreshAccount(account.edition, refreshToken);
    const { account: updated } = saveVerifiedAccount(ctx, account.user_id, verified.account, { purpose: 'reauth', targetAccountId: account.id });
    audit(ctx.db, { actorType: 'user', actorId: account.user_id, action: 'account.refreshed', targetType: 'account', targetId: account.id, ip });
    return { account: publicAccount(updated), refreshed: true };
  } catch (err) {
    if (err instanceof AuthFlowError) {
      if (err.code === 'REFRESH_EXPIRED' || err.code === 'ACCOUNT_MISMATCH' || err.code === 'NETWORK') {
        const status = err.code === 'NETWORK' ? 'error' : 'reauth_required';
        if (err.code === 'NETWORK') ctx.logger.recordError('account-refresh', `Network failure while refreshing ${account.id}`);
        return fail(err.code, err.message, status);
      }
      ctx.logger.recordError('account-refresh', `${err.code} at ${err.stage}`);
      return fail(err.code, err.message, 'error');
    }
    ctx.logger.recordError('account-refresh', err instanceof Error ? err.message : 'Unknown refresh error');
    return fail('REFRESH_FAILED', 'Token refresh failed. Try again.', 'error');
  }
}
