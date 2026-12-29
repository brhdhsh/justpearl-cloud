# Testing

## How to run

```bash
npm test                  # build web + server, then run both test suites
npm run test -w server    # Vitest + Supertest + ws (23 tests)
npm run test -w web       # Vitest + Testing Library + jsdom (3 tests)
npm run build             # TypeScript checks and production builds for both workspaces
```

Test locations: `server/tests/*.test.ts` (with `helpers.ts`), `web/src/App.test.tsx` (with `src/test/setup.ts`).

## Results — 2026-12-29

| Suite | Result |
| --- | --- |
| `npm run build -w web` (tsc + Vite 8) | Passed |
| `npm run build -w server` (tsc) | Passed |
| Server tests (`vitest run`, 3 files) | **23 passed / 23** |
| Web tests (`vitest run`, 1 file) | **3 passed / 3** |
| Mod build (`./gradlew build --no-daemon`, 1.21.8) | `BUILD SUCCESSFUL` — jar at `mod/dist/justpearl-cloud-controller-1.0.0.jar` (35,111 bytes, SHA-256 `78ad5322…e8adc0`, direct Loom remapJar output) |
| Mod network check (`mod/tools/ModNetworkCheck.java`, run against the built jar) | **36 passed / 0 failed** — default server URL + old-config migration + development override; request method, headers and JSON against a local test server; 201/4xx/5xx reply parsing; DNS, refused-connection, TLS and 20 s timeout messages; live checks below |
| Mod live pairing (Java `CloudApi.redeem()` against the deployed backend) | **Passed** — invalid code 400 `INVALID_CODE_FORMAT`, unknown code 404 `CODE_NOT_FOUND`, real code redeemed 201 (`wsUrl` = `wss://justpearl-cloud.go.altare.global/ws`, heartbeat 25), reuse 409 `CODE_ALREADY_USED`; `wss://` welcome → heartbeat ack → reconnect welcome → revoke → `REVOKED` + close 4403; test device revoked afterwards |
| Live Microsoft device-code initiation (`POST https://login.live.com/oauth20_connect.srf`) | Returned a real user code, verification URI `https://www.microsoft.com/link`, interval 5, expiry 900 s |
| Live deployment health check | **Passed** against https://justpearl-cloud.go.altare.global — see [DEPLOYMENT.md](../DEPLOYMENT.md) for every live check (website, assets, headers, register, sign-in, Microsoft device code in the UI, pairing, `wss://` WebSocket, heartbeat, live status, revoke, logout, admin, redeploy persistence) |

The mod network check is the only test that needs a real account: set `JUSTPEARL_CHECK_EMAIL` and `JUSTPEARL_CHECK_PASSWORD` for an existing account to run the live pairing part. It never prints the device token. The mod was not loaded inside a Minecraft client; `CloudApi` and `ModConfig` from the built jar are what the check runs.

## How Microsoft / Xbox / Minecraft are simulated

`server/tests/helpers.ts` contains `FakeUpstream`, an in-memory fake of every upstream endpoint used by `server/src/microsoft.ts`:

- Microsoft Live device code + token (device-code grant with pending/declined handling, refresh-token grant with rotation and revocation).
- Xbox Live user authentication (`user.auth.xboxlive.com`), including checking the `t=` RPS ticket prefix used by the Live flow.
- XSTS authorization with configurable errors (`2148916233` no Xbox profile, `2148916238` child account) and relying-party checks.
- Minecraft Java: `login_with_xbox`, `entitlements/mcstore`, `minecraft/profile`.
- Minecraft Bedrock: `multiplayer.minecraft.net/authentication`, returning a two-element fake JWT chain with `identityPublicKey` and `extraData` (displayName, XUID, titleId).

The fake records every request (URL, parsed body, headers) so the tests assert on the real protocol: endpoints hit, order, relying parties, ticket formats, rotated tokens and error mapping. No network access is needed for the suite.

## Requirement-to-test matrix

| # | Required test | Where it runs | What it proves |
| --- | --- | --- | --- |
| 1 | Website loads | `server/tests/auth.test.ts` "serves the built website…"; `web/src/App.test.tsx` "shows the sign-in page…"; live check in DEPLOYMENT.md (`docs/live-signin.png`) | `GET /` returns the built SPA with CSP/security headers, SPA fallback works, `/api/health` is ok, the real UI renders the sign-in screen — in jsdom and in a real browser on the live URL. |
| 2 | Registration and authentication | `auth.test.ts` "registers a user, keeps a secure cookie session…"; `App.test.tsx` "registers a new user and shows the dashboard sections" | Validation, duplicate email 409, scrypt hash at rest, HttpOnly/SameSite cookie, login/logout, bad credentials 401, real UI flow. |
| 3 | Microsoft authentication initiation | `microsoft.test.ts` "starts a sign-in with a user code…" | Device-code request to Microsoft, user code + link returned, device code stays server-side (encrypted), session required, invalid edition 400, other users cannot poll the flow. |
| 4 | Authentication error handling | `microsoft.test.ts` "handles declined sign-in, expired codes, Xbox profile errors, missing entitlement and missing Java profile" | `DECLINED`, `XBOX_NO_PROFILE`, `XBOX_CHILD_ACCOUNT`, `NO_JAVA_ENTITLEMENT`, `NO_JAVA_PROFILE`, `EXPIRED`; nothing saved; audit + admin error log without tokens. |
| 5 | Java account identification | `microsoft.test.ts` "reports pending, then verifies Java entitlement and profile…" | Pending → complete, entitlement list + UUID/username, XSTS relying party, token encryption/decryption, no token leakage in API. |
| 6 | Bedrock account identification | `microsoft.test.ts` "identifies Bedrock accounts from the authentication chain…" | Relying party `https://multiplayer.minecraft.net/`, `identityPublicKey`, gamertag/XUID/titleId from the chain, `NO_BEDROCK_ACCESS` rejection. |
| 7 | Multiple account isolation | `microsoft.test.ts` "keeps multiple accounts, editions and users isolated…" | 3 accounts (Java+Java+Bedrock) for one user, separate rows/tokens, re-link updates in place, other users get separate rows and 404 on access, `ACCOUNT_MISMATCH` on wrong re-auth. |
| 8 | Pairing code generation | `device.test.ts` "creates random, single-use pairing codes…" | Format/alphabet, 5-minute TTL, SHA-256 hash only at rest, hint without secret, 5 active codes max, listing without codes or hashes. |
| 9 | Pairing expiration | `device.test.ts` "expires codes, rejects revoked codes…" | Expired code → 410 `CODE_EXPIRED`; revoked code → 410 `CODE_REVOKED`. |
| 10 | Pairing reuse prevention | same test | First redeem 201; second redeem (same or normalised code) 409 `CODE_ALREADY_USED`; single device row; code marked redeemed. |
| 11 | Device communication | `device.test.ts` "authenticates a device, sends welcome, records heartbeats and live status…" | WS auth message, welcome payload, online status from live socket, heartbeat ack + last-seen + live game state, ping/pong, unknown message error, offline on close, events. |
| 12 | WebSocket reconnection | `device.test.ts` "handles reconnection: a newer socket replaces the old one…" | Replacement close 4001, invalid token 4401, non-auth first message 4401, malformed JSON 4400, header auth, offline → reconnect → events. |
| 13 | API authorization | `auth.test.ts` "rejects unauthenticated API access and keeps admin sessions separate…" | 401 on all protected endpoints, admin vs user cookie separation, invalid admin key 401, cross-origin POST 403. |
| 14 | Database persistence | `device.test.ts` "keeps users, sessions, encrypted accounts and device tokens across a full server restart" | Data files on disk; second app instance sees users, sessions, accounts, hashes, redeemed codes. |
| 15 | Server restart recovery | same test | Copied session cookie still valid, account tokens still decrypt (refresh succeeds), device token opens a WebSocket, duplicate email still rejected. |
| 16 | Dashboard status accuracy | `auth.test.ts` admin status test; `device.test.ts` WS tests; `App.test.tsx` | Counts match real rows, online devices reflect live sockets, health `onlineDevices` changes 0 → 1 → 0, expired/revoked/offline states are accurate, UI shows backend online only after health OK. |
| 17 | Unauthorized access prevention | `auth.test.ts`, `microsoft.test.ts`, `device.test.ts` | Other users' accounts/flows/codes/devices return 404 and are untouched; revoked/expired/bad device tokens are rejected over WS; admin endpoints reject users. |
| 18 | Secure logout | `auth.test.ts` "secure logout revokes the session token…" | A copied cookie stops working after logout; DB session marked revoked; `logout-all` revokes every session; password change revokes other sessions. |
| 19 | Build compatibility | `npm run build`; mod `./gradlew build` | TypeScript strict builds for server and web, Vite production build, Fabric Loom build/remap for 1.21.8. |
| 20 | Deployment health | live checks in [DEPLOYMENT.md](../DEPLOYMENT.md); `/api/health` assertions in tests | Public URL serves the website and assets over HTTPS with HSTS/CSP, health endpoint returns ok (`platform: altare`), registration and sign-in work from a real browser, real Microsoft device code shown in the UI, pairing + `wss://` WebSocket + heartbeat + live status work, revoked token refused (4403), data survives a redeploy. |

Additional tests in the suite: admin dashboard disabled without `ADMIN_KEY` (503), admin backup download is a valid SQLite file and is listed in storage, audit log content and no-secret assertions, admin status contains no tokens, account removal, silent-device heartbeat timeout (4002), session expiry mid-connection (4403), mod `disconnect` revokes the device, and the reverse-proxy test (`auth.test.ts` "works behind a reverse proxy…": internal Host header + `X-Forwarded-Host`/`X-Forwarded-Proto` → public Origin accepted, foreign Origin still 403, redeem returns `wss://<public host>/ws`, admin reports the public URL).

The reverse-proxy test was added after the first live deploy showed `403 BAD_ORIGIN` behind Altare's proxy (see DEPLOYMENT.md). Server count before that fix was 21.

## Not covered automatically (verified manually or not at all)

- A real Microsoft account approving the device code and owning Minecraft (needs real credentials and a purchase). The automated chain uses the fake upstream; the initiation request was verified against the live Microsoft endpoint.
- Running the Fabric mod inside a Minecraft 1.21.8 client (no game client in the build environment). The mod was compiled and remapped by Gradle/Loom.
- Visual review in multiple browsers and screen sizes. One rendered check of the live sign-in page and dashboard was done in the cloud browser (`docs/live-signin.png`); the Microsoft Auth page was checked in the same browser session.
