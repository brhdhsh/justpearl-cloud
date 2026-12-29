# Install and run

## 1. Local development

Requirements: Node.js 24 (22.5+ works because the backend uses the built-in `node:sqlite` module), npm 11+.

```bash
npm install
npm run build          # web (tsc + vite) then server (tsc)
npm test               # builds again, runs server + web tests
ADMIN_KEY=change-me-admin-key TOKEN_ENCRYPTION_KEY=$(openssl rand -base64 32) npm start
```

Open `http://localhost:3000`. The backend serves the built website from `web/dist`, the API under `/api` and WebSockets at `/ws` on the same port.

Development with hot reload (two terminals):

```bash
npm run dev:server     # backend on :3000
npm run dev:web        # Vite on :5173, proxies /api, /health and /ws to :3000
```

Useful environment variables for local runs: `ADMIN_KEY`, `TOKEN_ENCRYPTION_KEY`, `PORT`, `DATA_DIR`, `COOKIE_SECURE=false` (only if you serve production mode over plain HTTP). Without `TOKEN_ENCRYPTION_KEY`, the server creates `data/.encryption-key`; keep that file to read saved accounts later.

### What you need for Microsoft sign-in

- By default (`MS_FLOW=live`) the backend uses Microsoft's Live device-code flow with the Minecraft title ID (`00000000402b5328`). No Azure registration is needed. Users approve the code at `https://www.microsoft.com/link`.
- To use your own Azure app instead: register an app in Microsoft Entra ID, enable **Allow public client flows**, then set `MS_FLOW=msal`, `MS_CLIENT_ID=<client id>` (and optionally `MS_SCOPE=XboxLive.signin offline_access`, `MS_TENANT=consumers`). Setting `MS_CLIENT_ID` without `MS_FLOW` selects `msal` automatically.
- Real Minecraft access requires a Microsoft account that owns the edition and has an Xbox profile.

## 2. Production start

```bash
NODE_ENV=production PORT=3000 \
ADMIN_KEY='<long random admin key>' \
TOKEN_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
APP_ORIGIN='https://justpearl-cloud.go.altare.global' \
npm start
```

- Listens on `0.0.0.0:$PORT`.
- Serves the website, API and WebSocket on one port.
- Health check: `GET /api/health` (also `/health`).
- Data lives in `DATA_DIR` (default `./data`): SQLite database, WAL files, daily backups in `data/backups/`, and `.encryption-key` when no key env var is set.
- Background maintenance runs every minute: expires old sign-in flows, refreshes expired account tokens, prunes old rows, creates a daily backup. Graceful shutdown on `SIGTERM`/`SIGINT`.

## 3. Install the Fabric mod

Requirements: Minecraft **Java Edition 1.21.8**, Fabric Loader 0.20.1+, Fabric API 0.136.1+1.21.8, Java 21.

1. Install the Fabric Loader for 1.21.8 and start the game once to create the `mods` folder.
2. Download `fabric-api-0.136.1+1.21.8.jar` from Modrinth/CurseForge (or the Fabric maven) and put it in `.minecraft/mods`.
3. Copy `mod/dist/justpearl-cloud-controller-1.0.0.jar` into `.minecraft/mods` (replace any older copy with the same name).
4. Start the Fabric 1.21.8 profile and join a world.
5. On the website, open **Pairing**, create a code, then run `/justpearl pair ABCD-EFGH` in chat.

The mod uses the live JustPearl Cloud 1.0 backend **`https://justpearl-cloud.go.altare.global`** by default; no setting is needed. Configs written by the first 1.0.0 build with the old local default (`http://127.0.0.1:3000`) are migrated to the public URL on startup. `-Djustpearl.serverUrl=...` remains an explicit development override only. See `mod/README.md`.

The device token is stored in `config/justpearl-cloud.json` inside the Minecraft game directory; the mod sets owner-only permissions where the filesystem supports it and never logs the token.

### In-game commands

| Command | Action |
| --- | --- |
| `/justpearl pair <code>` (`/jp pair <code>`, `/justpearl link <code>`) | Redeem a pairing code and connect. |
| `/justpearl status` | Show state (NOT PAIRED / CONNECTING / CONNECTED / RECONNECTING / ERROR), device name, session expiry, last error. |
| `/justpearl reconnect` | Reconnect with the stored token. |
| `/justpearl disconnect` | Send disconnect to the server, close the socket, clear the stored token locally. The server revokes that device session. |
| `/justpearl help` | List commands. |

### Rebuilding the mod

```bash
cd mod
./gradlew build --no-daemon       # requires a Java 25 JVM for Loom 1.20.2 (bytecode targets Java 21)
# jar: build/libs/justpearl-cloud-controller-1.0.0.jar (copy to dist/ to update the shipped jar)
```

See `mod/README.md` and `mod/COMPATIBILITY.md` for details and the compatibility table.

## 4. First-run checklist

1. `GET /api/health` returns `{"status":"ok", ...}`.
2. Sign-in page loads and you can register and sign in.
3. **Microsoft Auth** shows a real code and the Microsoft link; after approval the account shows as **Active** with entitlement verified.
4. **Pairing** creates a code; `/justpearl pair <code>` in Minecraft connects; **Connection Status** shows **Online** with heartbeats.
5. **Admin Dashboard** (sidebar or the link on the sign-in page) accepts `ADMIN_KEY` and shows totals, resources and recent errors.
