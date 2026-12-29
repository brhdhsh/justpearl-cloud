-- JustPearl Cloud 1.0 - initial schema
-- All timestamps are ISO-8601 UTC strings. IDs are application-generated random IDs.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('user', 'admin')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT,
  user_agent TEXT,
  ip TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  edition TEXT NOT NULL CHECK (edition IN ('java', 'bedrock')),
  ms_account_id TEXT NOT NULL DEFAULT '',
  ms_email TEXT,
  gamertag TEXT,
  xuid TEXT,
  profile_id TEXT,
  profile_name TEXT,
  entitlement_verified INTEGER NOT NULL DEFAULT 0,
  entitlement_detail TEXT,
  auth_status TEXT NOT NULL CHECK (auth_status IN ('active', 'expired', 'reauth_required', 'error')),
  token_expires_at TEXT,
  refresh_token_enc TEXT,
  access_token_enc TEXT,
  xsts_enc TEXT,
  chain_enc TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_verified_at TEXT
);
CREATE INDEX idx_accounts_user ON accounts(user_id);
CREATE UNIQUE INDEX idx_accounts_user_edition_profile ON accounts(user_id, edition, profile_id);

CREATE TABLE pairing_codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  code_hint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  redeemed_at TEXT,
  revoked_at TEXT,
  redeemed_device_id TEXT
);
CREATE INDEX idx_pairing_codes_user ON pairing_codes(user_id);
CREATE INDEX idx_pairing_codes_expires ON pairing_codes(expires_at);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  mod_version TEXT,
  minecraft_version TEXT,
  loader TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  session_expires_at TEXT NOT NULL,
  revoked_at TEXT,
  pairing_code_id TEXT REFERENCES pairing_codes(id) ON DELETE SET NULL
);
CREATE INDEX idx_devices_user ON devices(user_id);
CREATE INDEX idx_devices_expires ON devices(session_expires_at);

CREATE TABLE connection_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_connection_events_user ON connection_events(user_id, id);
CREATE INDEX idx_connection_events_device ON connection_events(device_id, id);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  ip TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_logs_user ON audit_logs(actor_id, id);

CREATE TABLE error_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_error_logs_created ON error_logs(id);

CREATE TABLE microsoft_auth_flows (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  edition TEXT NOT NULL CHECK (edition IN ('java', 'bedrock')),
  purpose TEXT NOT NULL DEFAULT 'add' CHECK (purpose IN ('add', 'reauth')),
  target_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  device_code_enc TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'complete', 'error', 'expired')),
  error_code TEXT,
  error_message TEXT,
  interval_seconds INTEGER NOT NULL DEFAULT 5,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_polled_at TEXT,
  completed_at TEXT,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL
);
CREATE INDEX idx_flows_user ON microsoft_auth_flows(user_id, created_at);

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
