export type Edition = 'java' | 'bedrock';

export interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  created_at: string;
  updated_at: string;
  disabled: number;
}

export interface SessionRow {
  id: string;
  token_hash: string;
  user_id: string | null;
  kind: 'user' | 'admin';
  created_at: string;
  expires_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
  user_agent: string | null;
  ip: string | null;
}

export interface AccountRow {
  id: string;
  user_id: string;
  edition: Edition;
  ms_account_id: string;
  ms_email: string | null;
  gamertag: string | null;
  xuid: string | null;
  profile_id: string | null;
  profile_name: string | null;
  entitlement_verified: number;
  entitlement_detail: string | null;
  auth_status: 'active' | 'expired' | 'reauth_required' | 'error';
  token_expires_at: string | null;
  refresh_token_enc: string | null;
  access_token_enc: string | null;
  xsts_enc: string | null;
  chain_enc: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  last_verified_at: string | null;
}

export interface DeviceRow {
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  mod_version: string | null;
  minecraft_version: string | null;
  loader: string | null;
  created_at: string;
  last_seen_at: string | null;
  session_expires_at: string;
  revoked_at: string | null;
  pairing_code_id: string | null;
}

export interface PairingCodeRow {
  id: string;
  user_id: string;
  code_hash: string;
  code_hint: string;
  created_at: string;
  expires_at: string;
  redeemed_at: string | null;
  revoked_at: string | null;
  redeemed_device_id: string | null;
}

export interface FlowRow {
  id: string;
  user_id: string;
  edition: Edition;
  purpose: 'add' | 'reauth';
  target_account_id: string | null;
  device_code_enc: string | null;
  status: 'pending' | 'complete' | 'error' | 'expired';
  error_code: string | null;
  error_message: string | null;
  interval_seconds: number;
  created_at: string;
  expires_at: string;
  last_polled_at: string | null;
  completed_at: string | null;
  account_id: string | null;
}

export interface ErrorLogRow {
  id: number;
  source: string;
  message: string;
  detail: string | null;
  created_at: string;
}

export interface AuditLogRow {
  id: number;
  actor_type: string;
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  ip: string | null;
  detail: string | null;
  created_at: string;
}
