# JustPearl Cloud 1.0

Universal Minecraft **Java + Bedrock** account management and device connection platform: a React website, a Node.js backend with WebSocket support, and the **JustPearl Cloud Controller** Fabric mod, all on one consistent API and authentication architecture. Built for **Altare Always Free** ($0, no card, no paid services).

**Live deployment:** https://justpearl-cloud.go.altare.global (WebSocket `wss://justpearl-cloud.go.altare.global/ws`, health `/api/health`). See [DEPLOYMENT.md](DEPLOYMENT.md) for the deploy record and live verification results.

![JustPearl Cloud sign-in page](docs/live-signin.png)

```
┌──────────────────────────┐      HTTPS + cookies       ┌───────────────────────────────────┐
│  Website (React + TS)    │ ─────────────────────────▶ │  Backend (Node.js + TS, Express)  │
│  web/  served by backend │                            │  server/                          │
│  Dashboard, Accounts,    │ ◀───────────────────────── │  REST /api/*  •  WebSocket /ws    │
│  Microsoft Auth, Pairing,│      safe JSON only        │  SQLite (WAL) + AES-256-GCM vault │
└──────────────────────────┘                            └───────────────┬───────────────────┘
                                                                        │ HTTPS / WSS (device token)
                                                                        ▼
                                              ┌────────────────────────────────────────────┐
                                              │  JustPearl Cloud Controller (Fabric mod)   │
                                              │  mod/  Minecraft Java Edition 1.21.8       │
                                              └────────────────────────────────────────────┘
                      Backend also talks to Microsoft (device code), Xbox Live, XSTS,
                      Minecraft Java services and the Minecraft Bedrock multiplayer service.
```

## What is included

| Component | Path | Stack |
| --- | --- | --- |
| Website | `web/` | React 19, TypeScript, Vite 8. Sections: Dashboard, Accounts, Microsoft Authentication, Connection Status, Pairing, Settings, Security, Admin Dashboard, Documentation. |
| Backend | `server/` | Node.js 24, TypeScript, Express 5, `ws`, Zod, built-in `node:sqlite` (SQLite, WAL). 25+ REST endpoints and a WebSocket hub. |
| Fabric mod | `mod/` | Java 21, Fabric Loader 0.20.1, Fabric API 0.136.1+1.21.8, Loom 1.20.2. Client-side only. Built jar in `mod/dist/`. |
| Database | `server/migrations/001_init.sql` | 10 tables: `users`, `sessions`, `accounts`, `pairing_codes`, `devices`, `connection_events`, `audit_logs`, `error_logs`, `microsoft_auth_flows`, `meta` (+ `schema_migrations`). |
| Docs | `docs/`, `DEPLOYMENT.md` | Protocol, install, testing, backup, deployment. |

## Features

- **Real Microsoft device-code sign-in** for Java and Bedrock. The browser only receives a user code and a link to Microsoft's official page (`https://www.microsoft.com/link` by default). The backend performs the complete chain and distinguishes the editions:
  - **Java:** Microsoft token → Xbox Live user token → XSTS (`rp://api.minecraftservices.com/`) → `login_with_xbox` → entitlement check (`entitlements/mcstore` must be non-empty) → Java profile UUID/name.
  - **Bedrock:** Microsoft token → Xbox Live user token → XSTS (`https://multiplayer.minecraft.net/`) → `multiplayer.minecraft.net/authentication` with a fresh P-256 public key → profile gamertag, XUID and titleId read from the signed chain.
  - Device-code login alone is **never** treated as a Minecraft login. If entitlement, profile or Xbox checks fail, no account is saved and the real error code and message are shown.
- **Account management:** add Java/Bedrock accounts, multiple accounts per user, remove, re-authenticate, refresh tokens, entitlement and profile display, token expiry status. Each account has its own isolated encrypted session. Re-authenticating with a different Microsoft account is rejected (`ACCOUNT_MISMATCH`).
- **Token security:** refresh tokens, Minecraft access tokens, XSTS tokens and Bedrock chains are encrypted with AES-256-GCM and never returned by the API. Passwords are hashed with scrypt. Session cookies are `HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS, and only token hashes are stored. Logs redact tokens.
- **Secure pairing:** 8-character codes from a 32-symbol alphabet (`XXXX-XXXX`), generated with `crypto.randomInt`, stored as SHA-256 hashes, expire after 5 minutes, single-use (atomic claim), rate limited, and revocable. Redemption issues a per-device random token (stored hashed) with its own 30-day session.
- **WebSocket device hub (`/ws`):** auth-first protocol (`{"type":"auth","deviceToken":"…"}`), welcome, 25 s heartbeats, 90 s timeout, 16 KB message cap, rate limiting, single active socket per device (reconnect replaces the old one), live in-game status, and immediate revocation.
- **Honest status:** every green indicator comes from a verified check: API health check, database query, WebSocket presence with recent heartbeats, unexpired verified account sessions. Expired or revoked states are shown as such.
- **Admin dashboard:** separate admin session (`ADMIN_KEY`, own cookie), totals, online devices, web sessions, uptime, API health, deployment info, storage, resource meters against the Altare Free pool, recent errors, audit log, and a one-click consistent SQLite backup (`VACUUM INTO`).
- **Fabric mod:** commands only (no HUD, no GUIs), auto-reconnect with backoff, terminal handling of revoked/expired sessions, local disconnect, clear error messages. No unattended gameplay, automated pearl actions, AFK bypasses or G-key automation.

## Repository layout

```
package.json               npm workspaces (server, web) + build/start/test scripts
Procfile                   web: npm start  (Altare / process managers)
.env.example               every supported environment variable
server/                    backend source, migrations, tests (Vitest + Supertest + ws)
web/                       React website source, tests (Vitest + Testing Library)
mod/                       Fabric mod source, Gradle build, built jar in mod/dist/
docs/PROTOCOL.md           exact website <-> backend <-> mod contract
docs/INSTALL.md            local development and mod installation
docs/TESTING.md            test matrix mapped to the requirements
docs/BACKUP.md             backup, restore and update procedure
DEPLOYMENT.md              Altare Always Free research, deployment and verification
```

## Quick start (local)

Requirements: Node.js 24 (22.5+ works), npm 11+. Java 21+ is needed only to rebuild the mod.

```bash
npm install                 # installs workspace dependencies
npm run build               # builds the website (web/dist) and the server (server/dist)
ADMIN_KEY=change-me-admin-key TOKEN_ENCRYPTION_KEY=$(openssl rand -base64 32) npm start
# open http://localhost:3000
```

`npm start` runs the backend, which serves the built website, the REST API and the WebSocket endpoint on `$PORT` (default 3000). For development with hot reload: `npm run dev:server` and `npm run dev:web` (Vite on 5173 proxies `/api` and `/ws` to port 3000).

Create an account on the sign-in page, then:

1. **Microsoft Auth** → *Sign in with Microsoft* (Java or Bedrock) → enter the code on Microsoft's page.
2. **Pairing** → *Create pairing code*.
3. In Minecraft 1.21.8 (Fabric): `/justpearl pair ABCD-EFGH`.
4. **Connection Status** shows the device as **Online** only after its WebSocket authenticates and heartbeats arrive.

## Configuration

All variables are optional except `ADMIN_KEY` (needed to use the admin dashboard). See [.env.example](.env.example) for the full list.

| Variable | Default | Purpose |
| --- | --- | --- |
| `ADMIN_KEY` | unset (admin disabled) | Admin dashboard key. Separate from user accounts. |
| `TOKEN_ENCRYPTION_KEY` | key file in `DATA_DIR` | 32-byte key (base64/hex) for AES-256-GCM token encryption. Set it in production to survive redeploys and backups. |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Listen address. Altare sets `PORT` automatically. |
| `DATA_DIR` / `DB_PATH` | `<repo>/data` / `<DATA_DIR>/justpearl.db` | SQLite location and backups. |
| `APP_ORIGIN` | unset (required in production: `https://justpearl-cloud.go.altare.global`) | Public origin for the Origin allowlist on POST requests, the `wsUrl` returned by pairing and the Admin Dashboard deployment info. Behind Altare/Cloudflare the app also trusts `X-Forwarded-Host`/`X-Forwarded-Proto`. |
| `MS_FLOW` | `live` (or `msal` when `MS_CLIENT_ID` is set) | `live` = Microsoft Live device-code flow with the Minecraft title ID (works without an Azure app). `msal` = your own Azure app (v2 device-code endpoint, public client flows enabled). |
| `MS_CLIENT_ID` / `MS_TENANT` / `MS_SCOPE` | see `.env.example` | Override Microsoft sign-in app details. |
| `PAIRING_TTL_MS` | `300000` | Pairing code lifetime (5 min). |
| `DEVICE_SESSION_TTL_MS` | `2592000000` | Device session lifetime (30 days). |
| `HEARTBEAT_INTERVAL_SECONDS` / `HEARTBEAT_TIMEOUT_SECONDS` | `25` / `90` | Mod heartbeat contract. |
| `AUTO_REFRESH_ACCOUNTS` | `true` | Background refresh of expired Minecraft tokens using the saved Microsoft refresh token. |
| `AUTO_BACKUP` / `BACKUP_INTERVAL_HOURS` | `true` / `24` | Daily SQLite snapshot in `DATA_DIR/backups` (newest 5 kept). |

## Tests

```bash
npm test        # builds both workspaces, then runs server (23 tests) and web (3 tests) suites
```

Last run (2026-12-29): **server 23/23 passed, web 3/3 passed, both builds succeeded, mod build succeeded for 1.21.8, mod network check passed 36/36 against the built jar and the live backend** (`mod/tools/ModNetworkCheck.java`: default URL, old-config migration, request format, DNS/TLS/timeout/HTTP error handling, live HTTPS pairing, WebSocket welcome/heartbeat/reconnect/revoke). The server suite uses an in-memory fake of Microsoft, Xbox Live, XSTS, Minecraft Java and Bedrock endpoints. The live deployment was also checked end to end (website, assets, HTTPS headers, registration, sign-in, real Microsoft device-code initiation, pairing, `wss://` WebSocket with heartbeat and live status, revoke, logout, admin dashboard). See [docs/TESTING.md](docs/TESTING.md) for the requirement-to-test matrix and [DEPLOYMENT.md](DEPLOYMENT.md) for the live verification log.

## Security notes

- No passwords for Microsoft are ever requested, stored or forwarded. The only passwords stored are JustPearl Cloud website passwords (scrypt, N=16384, random salt).
- No Microsoft, Xbox or Minecraft token is ever sent to the browser, written to logs or stored in plaintext.
- Input validation with Zod on every body/query; parameterised SQL everywhere; rate limits on register, login, Microsoft sign-in polling/start, pairing create/redeem, account refresh, admin login and backup; Origin checks on state-changing requests; restrictive CSP and security headers.
- Pairing and device tokens are stored only as SHA-256 hashes. Device WebSocket tokens are sent in the first frame (or Authorization header), never in URLs.
- Admin sessions are separate from user sessions and a user cookie can never access `/api/admin/*`.

## Honest limitations

- **Live Microsoft account testing:** automated tests use a fake upstream. A real account with Minecraft ownership is needed to verify the live entitlement/profile responses end to end. Device-code initiation was verified live.
- **Mod runtime:** the mod compiles and remaps for Minecraft **1.21.8** only (`mod/dist/justpearl-cloud-controller-1.0.0.jar`). It was not launched in a real Minecraft client in this environment. Versions above 1.21.8 (including 26.x) were not built or tested and are not claimed as supported. See `mod/COMPATIBILITY.md`.
- **JustPearlLite / G-key:** no JustPearlLite source was present in the workspace, so nothing was overwritten. The mod adds no G-key automation, AFK bypass or unattended actions.
- **Bedrock scope:** sign-in, Xbox Live/XSTS, Bedrock authentication chain and profile identification. Launching the Bedrock game or joining servers is out of scope.
- **Token refresh:** automatic background refresh runs once a minute; if Microsoft requires interaction, the account is marked **Re-authenticate** and is never shown as active.
- **Deployment status:** live on Altare Always Free at **https://justpearl-cloud.go.altare.global** (GitHub `brhdhsh/justpearl-cloud`, auto-deploy on push). Setup, live test results and operating notes are in [DEPLOYMENT.md](DEPLOYMENT.md). Free hosting on Altare needs a one-time phone verification in the Altare mobile app.
- **Reverse proxies:** behind Altare/Cloudflare the container sees an internal Host header. Set `APP_ORIGIN` to the public URL (done in production); the server also trusts `X-Forwarded-Host`/`X-Forwarded-Proto` for the Origin check and the public WebSocket URL.

## Documentation

- [DEPLOYMENT.md](DEPLOYMENT.md) — Altare Always Free findings, deployment steps, verification, backup and troubleshooting.
- [docs/INSTALL.md](docs/INSTALL.md) — local setup, production start, mod installation and commands.
- [docs/PROTOCOL.md](docs/PROTOCOL.md) — REST + WebSocket + mod command contract.
- [docs/TESTING.md](docs/TESTING.md) — test matrix and results.
- [docs/BACKUP.md](docs/BACKUP.md) — backup and restore procedure.
