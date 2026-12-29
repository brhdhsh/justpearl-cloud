# Deployment — Altare Always Free

| | |
| --- | --- |
| **Live URL** | **https://justpearl-cloud.go.altare.global** |
| **WebSocket URL** | `wss://justpearl-cloud.go.altare.global/ws` |
| **Health check** | `https://justpearl-cloud.go.altare.global/api/health` |
| **Repository** | https://github.com/brhdhsh/justpearl-cloud (branch `main`, deploys on every push) |
| **Altare app** | `justpearl-cloud` · id `ab2ff9e3-d7cd-4817-901f-60a972d5e00b` · console: https://console.altare.gg/server/ab2ff9e3-d7cd-4817-901f-60a972d5e00b |
| **Plan / cost** | Altare Always Free — $0, no paid plan, no purchased bolts |
| **Runtime** | Node.js 24 · `npm ci` → `npm run build` → `npm run start` |
| **Region / size** | Amsterdam, Netherlands · 1 GiB RAM · 100% CPU · 2 GiB disk |
| **Deployed commits verified** | `b6ccdf7` (proxy fix) and `1b0b81c` (docs) — the live app reported Node.js `v24.24.0`. See the Deployments tab for the current live commit. |
| **Last verified** | 2026-12-29, 06:47–07:05 UTC; mod pairing fix verified live at 07:46 UTC (see "Mod pairing connection fix") |

The first production request after the initial deploy exposed a real bug (see "Reverse-proxy origin fix" below). It was fixed in `b6ccdf7`, pushed, and re-verified on the live URL. Everything under "Live verification" was run against the public URL after that fix.

## What Altare Always Free gives (observed in the console)

- Team resource pool: **4 GiB memory, 125% CPU, 15 GiB disk, 1 app slot**. The plan meters showed these values on a fresh Default team.
- **Free hosting access needs phone verification.** Before the first app can be created, the Apps page asks to "link the Altare app on Android or verify on your iPhone or iPad". The page states the app asks for no contacts, camera or microphone. The other option ("Continue without a phone") requires a completed purchase, so it was not used. This is a one-time step per Altare account.
- **Free locations** in the wizard: Los Angeles, Portland, Dallas, Philadelphia, Amsterdam, Prague, Singapore. London, Singapore, Jaipur, Amsterdam and Dallas also appear as "Plus" (paid) exclusive locations.
- **Runtime:** GitHub deploys are detected as Node.js. Version choices: Node.js 26 (default), 24, 22, 20. This project uses **Node.js 24**, the version the test suite ran on.
- **Build commands:** install `npm ci`, build `npm run build`, start `npm run start`. Web apps must listen on `$PORT` (the app received port `28924` behind Altare's proxy) on `0.0.0.0`.
- **Logs:** kept for 3 days on the free plan. Streaming "Live" view in the console.
- **Domains:** one HTTPS address `<app-name>.go.altare.global` with TLS. Cloudflare fronts it (`server: cloudflare`), WebSockets work over `wss://`.
- **Health checks:** configurable path (set to `/api/health`); uptime checks run every minute.
- **Backups:** the app has a console Backups page ("free with every app") and Altare replaces code on each deploy; the app's data directory `/home/container/data` holds SQLite and the in-app daily backups (see `docs/BACKUP.md`).
- **Running usage after first deploy:** Memory 0.09 GiB of 1.00 GiB, Disk 0.16 GiB of 2.00 GiB, CPU ~0.01%.

## Steps that were executed

1. **GitHub repository.** The workspace code was committed and pushed to the public repository **`brhdhsh/justpearl-cloud`** (branch `main`). Note: the Freebuff GitHub integration is connected to a different account (`gpt841`); the empty placeholder repository `gpt841/justpearl-cloud` only contains a README pointing to the real repository. The active repository is `brhdhsh/justpearl-cloud` and `mod/src/main/resources/fabric.mod.json` points to it.
2. **Altare account.** Signed in to `console.altare.gg` in the cloud browser, linked the Altare mobile app (phone verification), and granted the **Altare** GitHub App access to `brhdhsh/justpearl-cloud`.
3. **Create app wizard** (`Apps → Create app → GitHub`):
   - Step 1 (Software): GitHub → repository `brhdhsh/justpearl-cloud` → auto-detected Node.js, branch `main`, `npm ci` / `npm run build` / `npm run start`. Runtime changed from Node.js 26 to **Node.js 24**. Environment variables added:
     - `ADMIN_KEY` — generated with `openssl rand -hex 24` (prefix `jp_admin_`), 57 characters.
     - `TOKEN_ENCRYPTION_KEY` — generated with `openssl rand -base64 32` (32 bytes, base64), 44 characters.
   - Step 2 (Region): **Los Angeles failed** with "No node here can fit this app right now. Choose another location or reduce its resources." for 4 GiB / 125% / 15 GiB and also for 1 GiB / 100% / 2 GiB. **Amsterdam** accepted 1 GiB / 100% / 2 GiB.
   - Step 3 (Name and size): name `justpearl-cloud`, memory 1024 MiB, CPU 100%, disk 2048 MiB.
   - Step 4 (Review): source, region, Node, name, size, branch, runtime Node.js 24, start command `npm run start`, "On push: Deploy automatically" → **Create app**.
4. **First deploy** (console install log): "Downloading brhdhsh/justpearl-cloud at 59ff7fa" → "Deployed 59ff7fa" → "Starting: npm run start" → "Live: 59ff7fa". Server log line from the app:
   `{"message":"JustPearl Cloud backend started","meta":{"host":"0.0.0.0","port":28924,"env":"production","platform":"altare","dataDir":"/home/container/data","staticDir":"/home/container/web/dist","adminAccess":"configured"}}`
   and a daily SQLite backup was created in `/home/container/data/backups`.
5. **Deployments → Settings** (`/server/<id>/deployments?section=settings`):
   - Build and run → Environment variables → added `APP_ORIGIN=https://justpearl-cloud.go.altare.global` → Save (this redeploys).
   - Health and caching → Health check path `/api/health` → Save.
   - Confirmed after reload: `ADMIN_KEY`, `TOKEN_ENCRYPTION_KEY`, `APP_ORIGIN` present (both values from the wizard matched the generated secrets), health check path `/api/health`.
6. **Fix deploy.** Commit `b6ccdf7` was pushed to `main`; Altare built it beside the live version and switched over ("Deploy latest — Running now"). After the switch `/api/health` reported a fresh process and POSTs with the public `Origin` header returned `201` instead of `403`.

## Production environment variables

Set in the Altare console under **Deployments → Settings** (or via `altr env set justpearl-cloud KEY=value` with the CLI). Secrets are stored in Altare; they are not in the repository.

| Variable | Production value | Why |
| --- | --- | --- |
| `ADMIN_KEY` | secret (57 chars, `jp_admin_…`) | Admin dashboard login. Without it `/api/admin/*` returns 503. |
| `TOKEN_ENCRYPTION_KEY` | secret (32 random bytes, base64) | AES-256-GCM key for Microsoft/Minecraft tokens at rest. **Keep a copy in a password manager** — it is needed to read account tokens from a backup. |
| `APP_ORIGIN` | `https://justpearl-cloud.go.altare.global` | Public origin used for Origin checks, the `wsUrl` returned by pairing, and the Admin Dashboard deployment info. |

Altare sets `PORT` (observed `28924`), `NODE_ENV=production` and `ALTARE=1` (the app reports `platform: "altare"`). `DATA_DIR` was not set; the app used `/home/container/data`. Everything else uses the defaults from `.env.example`.

## Reverse-proxy origin fix (`b6ccdf7`)

Symptom on the first live deploy: `POST /api/auth/register` with `Origin: https://justpearl-cloud.go.altare.global` returned `403 {"error":{"code":"BAD_ORIGIN"}}`. Cause: the container receives the internal allocation host (`nl-ams04.altare.global:28924`, visible in the console Network page) as `Host`, `ALTARE_URL` was not set, and `APP_ORIGIN` was not yet configured. As a result the Origin allowlist did not contain the public origin, and a pairing redeem would also have returned an internal `ws://…:28924/ws` URL (wrong for the mod).

Fix in code (`server/src/app.ts`, `server/src/http.ts`, `server/src/routes/pairing.ts`, `server/src/routes/admin.ts`):

- The Origin allowlist now accepts `APP_ORIGIN`, `ALTARE_URL`, the request's own protocol + Host, **and** the first value of `X-Forwarded-Host` combined with `X-Forwarded-Proto` (and `req.hostname`). Foreign origins are still rejected.
- A new `publicOrigin(req, appOrigin)` helper (APP_ORIGIN → ALTARE_URL → forwarded headers → Host) is used for the `wsUrl` returned by `POST /api/pairing/redeem` and for `deployment.publicUrl` in the Admin Dashboard.
- New test: `server/tests/auth.test.ts` → "works behind a reverse proxy: accepts the public Origin via X-Forwarded headers and returns the public WebSocket URL" (internal `Host: internal-node:28924` + `X-Forwarded-Host: justpearl-cloud.go.altare.global` + `X-Forwarded-Proto: https`; asserts 201, `wss://…/ws`, admin `publicUrl`, and that `https://evil.example` still gets 403).

Both layers are active in production: `APP_ORIGIN` is set **and** the code trusts forwarded headers.

## Live verification (public URL, after `b6ccdf7` + `APP_ORIGIN`)

Checked with curl and Node scripts from the build environment against `https://justpearl-cloud.go.altare.global`.

| Check | Result |
| --- | --- |
| `GET /api/health` | `200`, `status: "ok"`, `database: "ok"`, `microsoftAuth: "configured"`, `adminAccess: "configured"`, `hosting: {platform: "altare", environment: "production", sleeping: false}` |
| `GET /` | `200` HTML (655 bytes), `Content-Security-Policy: default-src 'self' …`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Strict-Transport-Security` present |
| Assets | `/assets/index-Dny47xkX.js` → `200` (333,238 bytes), CSS → `200`, `/favicon.svg` → `200` |
| Website in a real browser | Sign-in page renders (dark theme, baby green/blue accents, feature list, sign-in card). See `docs/live-signin.png`. Console showed no errors from this site (only the expected `401` from `/api/auth/me` before sign-in and `/api/health` `200`). |
| Register (`POST /api/auth/register`, with `Origin`) | `201`, user JSON; `Set-Cookie: jp_session=…; HttpOnly; Secure; SameSite=Lax` |
| `GET /api/auth/me` with cookie | `200` |
| Sign in through the website UI | Dashboard loaded: "Backend online", uptime and v1.0.0, account/device counts, recent activity with the real client IP (`X-Forwarded-For` from Cloudflare) |
| Microsoft Auth in the website UI (Java) | Button called the live backend; page showed a real Microsoft device code (`JK7DC7GM` at test time), `www.microsoft.com/link`, "Code expires in 14m 55s". Flow cancelled afterwards. |
| `POST /api/auth/device/start` (Java) | `201`, 8-character user code, `verificationUri: https://www.microsoft.com/link`, `expiresInSeconds: 900`, `intervalSeconds: 5`; no `device_code` in the response |
| Pairing create (`POST /api/pairing/create`) | `201`, code format `XXXX-XXXX` |
| Pairing redeem | `201`, `deviceToken` (`jp_dev_…`), `wsUrl: wss://justpearl-cloud.go.altare.global/ws`, heartbeat interval 25 |
| Reuse of the same code | `409 CODE_ALREADY_USED` |
| WebSocket over `wss://` (Node `ws` client) | `auth` → `welcome` (device name, heartbeat 25 s); `/api/health` then showed `onlineDevices: 1, sockets: 1`; `heartbeat` → `heartbeat_ack`; clean close 1000; health returned to `0 / 0` |
| Connection status while connected | `GET /api/connections` → `status: "online"`, `online: true`, `live: {inGame: true, player: "ProdSmoke"}`, `modVersion: "1.0.0"`, `minecraftVersion: "1.21.8"`, `loader: "fabric"`, `connectedAt` set; `summary: {total: 1, online: 1}`; `GET /api/devices` agrees |
| Revoke device (`DELETE /api/pairing/<deviceId>`) | `200 {"ok":true,"revoked":"device"}`; the revoked device token was then rejected on WebSocket with close code `4403 REVOKED` |
| Admin login (`POST /api/admin/login` with `ADMIN_KEY`) | `200`, `Set-Cookie: jp_admin=…; HttpOnly; Secure; SameSite=Lax` |
| `GET /api/admin/status` | `200` with real totals (users, devices, sessions, pending flows), storage (database 159,744 bytes, daily backup listed), Altare free limits, deployment `{platform: "altare", environment: "production", publicUrl: "https://justpearl-cloud.go.altare.global", gitBranch: "main", healthCheckPath: "/api/health"}` and Node.js `v24.24.0`; no token-like values in the payload |
| User cookie on `/api/admin/status` | `401` |
| Logout (`POST /api/auth/logout`) | `200`; the old cookie then got `401` on `/api/auth/me` |
| Data persistence across a redeploy | The daily backup created at `06:47:27` by the first deploy was still listed in the Admin storage and present on disk after the `06:58` redeploy, and the `origincheck@example.com` user created at `06:59` stayed readable in Admin totals — `/home/container/data` survives redeploys |

Test data exists in the live database from these checks: 3 registered test users (including `origincheck@example.com` and a `smoke+<timestamp>@example.com` account), 1 paired test device and 4 revoked test devices (live admin totals at 07:47 UTC). The API has no user-delete endpoint, so they were left in place.

## Mod pairing connection fix — verified live

A player on macOS got `[JustPearl] Pairing failed: cannot reach the server (ConnectException)`. The cause was in the mod, not in Altare: the first 1.0.0 build used `http://127.0.0.1:3000` (a local backend) as its default server URL. On the player's Mac nothing listens on that port, so `POST /api/pairing/redeem` never left the computer. That first build also saved the local URL into `config/justpearl-cloud.json`.

Fix (mod only; the deployed backend needed no change):

- The default server URL is now `https://justpearl-cloud.go.altare.global` (WebSocket `wss://justpearl-cloud.go.altare.global/ws`). The jar contains no `localhost` or `127.0.0.1` strings.
- Configs saved with the old local default are migrated to the public URL on startup, and a stale local device token is cleared. `-Djustpearl.serverUrl=...` stays as an explicit development override only.
- `CloudApi.describeNetworkError` separates DNS, TLS, timeout, refused-connection and HTTP/server errors, and includes the URL that was used.
- No certificate validation was weakened: the JDK `HttpClient` uses the system trust store, connect timeout 10 s, request timeout 20 s.

Verified live with `mod/tools/ModNetworkCheck.java` on the built jar (36/36 checks passed; live subset):

- `POST /api/pairing/redeem` from Java `CloudApi` to the deployed backend: invalid code → 400 `INVALID_CODE_FORMAT`; unknown code → 404 `CODE_NOT_FOUND`. This proves HTTPS/TLS, DNS, headers and JSON work from the mod code.
- A real pairing code created through the website API was redeemed by the mod's own `CloudApi.redeem()` → 201, `wsUrl: wss://justpearl-cloud.go.altare.global/ws`, `heartbeatIntervalSeconds: 25`. Second use → 409 `CODE_ALREADY_USED`.
- `wss://justpearl-cloud.go.altare.global/ws` accepted the returned device token → `welcome`; heartbeat → `heartbeat_ack`; a second socket with the same token reconnected → `welcome`; after a website-side revoke the next socket got `error REVOKED` and close code 4403. The test device was revoked afterwards.

Jar: https://raw.githubusercontent.com/brhdhsh/justpearl-cloud/main/mod/dist/justpearl-cloud-controller-1.0.0.jar — 34,963 bytes, SHA-256 `3dec2463301390c6e720768cc22ed437a84d764643db8e8279ffe50e945739bf`. Not verified: loading the jar in a real Minecraft client (the check calls the same `CloudApi` and `ModConfig` classes that the jar contains).

## Not verified live (and why)

- **A complete Microsoft sign-in with a real Minecraft account.** It needs real Microsoft credentials and a Java/Bedrock purchase. Live initiation was verified (real code, link and timings); the chain after approval (Xbox, XSTS, entitlement, profile, token storage, refresh) is covered by the automated tests against the fake upstream only.
- **The Fabric mod inside Minecraft 1.21.8.** The jar was built and remapped with Gradle/Loom. The mod's pairing and WebSocket code (`CloudApi`, `ModConfig` from the built jar) was verified live against Altare with `ModNetworkCheck`; the game client itself was not available in this environment.
- **Bedrock live chain.** Same reason as Java: simulated in tests.
- **Node.js 26 runtime.** Altare's default was 26; the app was pinned to 24 (tested). 26 is untested.

## Operating the deployment

- **Logs:** Altare console → app → Logs (live stream, 3 days retained) and Build log. App log lines are JSON with `ts`, `level`, `message`, `meta`.
- **Update:** push to `main` on `https://github.com/brhdhsh/justpearl-cloud`. Altare builds the new commit next to the live one and switches only if the build succeeds; a failed build leaves the previous version running. After a push, check Deployments and `/api/health`. Do not commit secrets; `.env` files are gitignored.
- **Change variables:** Deployments → Settings → Build and run → Environment variables → edit/add → Save. Saving redeploys the app. `APP_ORIGIN` must stay `https://justpearl-cloud.go.altare.global`; if a custom domain is added, update it.
- **Change size/region:** resources can be changed later in the app settings, but the free pool is shared across nodes — if a node has no room, the console reports "No node here can fit this app right now" (try another free region or smaller size). Do not fill the whole pool (4 GiB / 125% / 15 GiB failed to schedule).
- **Restart:** Power button on the app Overview page.
- **Backups:** in-app daily SQLite snapshot in `/home/container/data/backups` (newest 5, listed in Admin storage), admin download on the Admin Dashboard, and the console's Backups page. Download a copy of the database before risky changes; see `docs/BACKUP.md`.
- **If the app has to be recreated** (for example after deleting it): repeat "Create app → GitHub", pick `brhdhsh/justpearl-cloud`, Node.js 24, install `npm ci`, build `npm run build`, start `npm run start`, add the three variables (`ADMIN_KEY`, `TOKEN_ENCRYPTION_KEY`, `APP_ORIGIN=https://justpearl-cloud.go.altare.global`), set the health check path to `/api/health`, choose a free region with enough room (1 GiB / 100% / 2 GiB), name it `justpearl-cloud`. Restore `DATA_DIR` (`/home/container/data`) from a backup if you have one, using the same `TOKEN_ENCRYPTION_KEY`.

## Notes and limits

- Altare gives one app slot on the free plan; this project uses it for the combined website + API + WebSocket server, so no second host is needed.
- SQLite (with WAL) is used instead of an external database because App Hosting has no managed database in Always Free. `/home/container/data` is on the app's disk.
- The Altare console itself rate-limits some of its own background polling (`429` on `console.altare.gg/api/core/updates/subscribe`); that affects only the console UI, not this app.
- The public URL is fronted by Cloudflare. Real client IPs reached the app through `X-Forwarded-For` (shown in the audit log); rate limits are keyed on the client IP.
