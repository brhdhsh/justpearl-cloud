# JustPearl Cloud protocol (website <-> backend <-> Fabric mod)

Base URL (production): `https://justpearl-cloud.go.altare.global` (Altare App Hosting, HTTPS + WSS), WebSocket `wss://justpearl-cloud.go.altare.global/ws`. Any other Altare app uses `https://<app>.go.altare.global`.
All request and response bodies are JSON unless stated otherwise.

## 1. Pairing

1. A signed-in website user calls `POST /api/pairing/create` (cookie session).
   Response: `{ "id": "<pairingCodeId>", "code": "ABCD-EFGH", "expiresAt": "...", "expiresInSeconds": 300 }`.
   The code has 8 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, is single-use and expires after 5 minutes.
2. In Minecraft the player runs `/justpearl pair ABCD-EFGH` (alias `/jp pair ...`).
3. The mod calls `POST /api/pairing/redeem` with:
   ```json
   { "code": "ABCD-EFGH", "deviceName": "Player-PC", "modVersion": "1.0.0", "minecraftVersion": "1.21.8", "loader": "fabric" }
   ```
   Success `201`:
   ```json
   {
     "deviceId": "<uuid>",
     "deviceToken": "jp_dev_<random>",
     "sessionExpiresAt": "2027-01-28T00:00:00.000Z",
     "wsUrl": "wss://host/ws",
     "heartbeatIntervalSeconds": 25,
     "account": { "displayName": "..." }
   }
   ```
   Errors: `400 INVALID_CODE_FORMAT`, `404 CODE_NOT_FOUND`, `410 CODE_EXPIRED`, `410 CODE_REVOKED`, `409 CODE_ALREADY_USED`, `429 RATE_LIMITED`.
   The device token is returned once. The mod stores it in `config/justpearl-cloud.json` in the game directory.
4. Errors use the shape `{ "error": { "code": "CODE", "message": "human readable" } }`.

## 2. WebSocket

- URL: `wss://host/ws` (or `ws://127.0.0.1:3000/ws` locally).
- The mod sends the token in the **first message** (do not put tokens in URLs):
  `{ "type": "auth", "deviceToken": "jp_dev_...", "modVersion": "1.0.0", "minecraftVersion": "1.21.8", "loader": "fabric" }`
  (An `Authorization: Bearer <token>` header is also accepted.)
- On success the server sends:
  `{ "type": "welcome", "deviceId": "...", "sessionExpiresAt": "...", "heartbeatIntervalSeconds": 25, "serverTime": "..." }`
- On failure the server sends `{ "type": "error", "code": "UNAUTHORIZED" | "SESSION_EXPIRED" | "REVOKED", "message": "..." }` and closes the socket (4401 unauthorized, 4403 expired or revoked; malformed or binary messages close with 4400, flooding with 4008).
- Heartbeat: every 25 seconds the mod sends `{ "type": "heartbeat", "status": { "inGame": true, "player": "Name" } }`.
  The server replies `{ "type": "heartbeat_ack", "serverTime": "...", "sessionExpiresAt": "..." }`.
  If no message arrives for 90 seconds the server closes the socket and records the device as offline.
- The server sends `{ "type": "disconnect", "reason": "revoked" | "session_expired" | "replaced" | "heartbeat_timeout" }` before closing when the device is revoked, its session expires, or a newer connection replaces it.
- The mod sends `{ "type": "disconnect", "reason": "user_disconnect" }` before a local disconnect. The server then revokes that device session (`revoked_at` is set), sends `{ "type": "disconnect", "reason": "user_disconnect" }` back and closes with 4000. The website shows the device as **Revoked**; pairing again needs a new code.
- Close codes: 4000 normal/disconnect, 4001 replaced, 4002 heartbeat timeout, 4008 rate limited (too many messages), 4400 malformed JSON or binary message, 4401 unauthorized, 4403 revoked or expired.
- The first message must arrive within 10 seconds after the WebSocket opens. Maximum message size is 16 KB.

## 3. Connection status (website)

- `GET /api/connections` (cookie session) returns the user's paired devices:
  ```json
  {
    "connections": [
      {
        "id": "<deviceId>", "name": "Player-PC", "status": "online",
        "online": true, "lastSeenAt": "...", "connectedAt": "...",
        "pairedAt": "...", "sessionExpiresAt": "...", "revokedAt": null,
        "modVersion": "1.0.0", "minecraftVersion": "1.21.8", "loader": "fabric",
        "sessionExpired": false, "disconnectReason": null
      }
    ],
    "summary": { "total": 1, "online": 1, "offline": 0, "revoked": 0, "expired": 0 },
    "events": [ { "id": 1, "deviceId": "...", "type": "connected", "detail": null, "createdAt": "..." } ]
  }
  ```
- `DELETE /api/pairing/:id` (cookie session, `id` = device ID or pairing-code ID) revokes the pairing/device and closes its WebSocket with `{ "type": "disconnect", "reason": "revoked" }`.

## 4. Mod commands (Fabric)

All commands require permission level 0 (any player) and work client-side only. They never automate gameplay.

- `/justpearl pair <code>` - redeem a pairing code and connect. Aliases: `/jp pair <code>`, `/justpearl link <code>`.
- `/justpearl status` - show connection state (NOT PAIRED / CONNECTING / CONNECTED / RECONNECTING / ERROR), last error, device name, session expiry.
- `/justpearl reconnect` - reconnect using the stored device token.
- `/justpearl disconnect` - send `{ "type": "disconnect", "reason": "user_disconnect" }`, close the socket and delete the stored device token locally. The server revokes the device session, so the website shows **Revoked** and the old token can no longer connect.
- `/justpearl help` - list commands.

The mod reconnects automatically with exponential backoff (2s, 4s, 8s, ... max 60s) while a token is stored and the error is not a terminal auth error (UNAUTHORIZED / REVOKED / SESSION_EXPIRED). Terminal errors clear the socket, keep the token for `/justpearl status` diagnostics until the user pairs again, and stop auto-reconnect.

## 5. Microsoft authentication (website <-> backend, server-side only)

Microsoft, Xbox Live and Minecraft tokens never reach the browser. The backend stores them encrypted with AES-256-GCM.

- `POST /api/auth/device/start` `{ "edition": "java" | "bedrock", "purpose"?: "add" | "reauth", "accountId"?: "<id>" }`
  -> `201 { "flowId", "edition", "userCode", "verificationUri", "expiresInSeconds", "intervalSeconds", "message" }`
- `GET /api/auth/device/status?flowId=<id>` -> `{ "status": "pending" | "complete" | "error" | "expired", "errorCode"?, "errorMessage"?, "account"?: {...} }`
- `POST /api/accounts` `{ "edition": "java" | "bedrock" }` is an alias for device start (adding an account always goes through Microsoft).
- `POST /api/accounts/:id/refresh` refreshes tokens with the stored Microsoft refresh token.
- `DELETE /api/accounts/:id` deletes the account and its encrypted tokens.
