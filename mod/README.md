# JustPearl Cloud Controller (Fabric mod)

Client-side Fabric mod that connects your Minecraft: Java Edition client to **JustPearl Cloud 1.0**.
It pairs this computer with your JustPearl Cloud account, keeps one secure control connection open,
and shows accurate connection status in chat.

The mod is a **controller only**:

- No HUD overlays and no GUIs. All feedback is in chat.
- No gameplay automation, no automated pearl actions, no AFK bypasses, no G-key automation.
- No Microsoft tokens are handled by the mod. Microsoft sign-in for Java and Bedrock accounts happens
  on the JustPearl Cloud website, server-side.
- The only secret the mod stores is its own device token, in `config/justpearl-cloud.json`.

## Requirements

| Component | Version |
| --- | --- |
| Minecraft Java Edition | 1.21.8 (Mojang mappings, Java 21) |
| Fabric Loader | 0.20.1 or newer |
| Fabric API | 0.136.1+1.21.8 (published for 1.21.8) |
| Java (to run the game) | 21 or newer |
| JustPearl Cloud backend | 1.0.0 (see `docs/PROTOCOL.md`) |

The built jar is `dist/justpearl-cloud-controller-1.0.0.jar`. See `COMPATIBILITY.md` for which
Minecraft versions were actually compiled and tested.

## Install

1. Install Fabric Loader for Minecraft 1.21.8 (the official Fabric installer creates a 1.21.8 profile).
2. Put `fabric-api-0.136.1+1.21.8.jar` in your `.minecraft/mods` folder.
3. Put `justpearl-cloud-controller-1.0.0.jar` in the same `mods` folder. If an older copy with the same name is there (from before the pairing connection fix), replace it — do not keep both files.
4. Start Minecraft with the Fabric 1.21.8 profile.

## Server URL

The mod uses the public JustPearl Cloud 1.0 backend by default:
**`https://justpearl-cloud.go.altare.global`** (WebSocket `wss://justpearl-cloud.go.altare.global/ws`).
No setting is needed for the public server. `/justpearl status` shows the Server URL in use.

- Configs saved by the first 1.0.0 build with the old local default (`http://127.0.0.1:3000`) are changed
  to the public URL on startup. A device token paired with that old local URL is cleared, because it
  cannot work with the public server.
- For local development only, start the game with an explicit override:
  `-Djustpearl.serverUrl=http://127.0.0.1:3000`. The override always wins, is never saved to the config
  file, and is the only way the mod uses plain `http://`.
- To use another deployed backend (for example a staging server), set `serverUrl` in
  `config/justpearl-cloud.json` to its `https://` URL. A value without a scheme gets `https://`.

Example `config/justpearl-cloud.json`:

```json
{
  "serverUrl": "https://justpearl-cloud.go.altare.global",
  "deviceToken": "jp_dev_...",
  "deviceId": "....",
  "deviceName": "Player-PC",
  "wsUrl": "wss://justpearl-cloud.go.altare.global/ws",
  "sessionExpiresAt": "2027-01-28T00:00:00.000Z"
}
```

The device token is written only to this file, with owner-only permissions where the file system
supports it. The mod never prints the token to chat or logs.

## Pair and use

1. Sign in on the JustPearl Cloud website and open **Pairing**.
2. Select **Create pairing code**. A single-use code such as `ABCD-EFGH` appears and expires after 5 minutes.
3. In Minecraft (singleplayer or on a server that allows client-side commands) run:

   ```
   /justpearl pair ABCD-EFGH
   ```

4. The mod redeems the code, saves the device token and connects the WebSocket. Chat shows
   `Connected. <device> is now online.` when the server confirms the session.
5. The website shows the device under **Connection Status** with connected time, last heartbeat and session expiry.

While connected, the mod sends a heartbeat every 25 seconds (the interval comes from the server welcome
message). If the connection drops, it reconnects automatically with exponential backoff (2s, 4s, 8s,
16s, 32s, then 60s).

## Commands

| Command | What it does |
| --- | --- |
| `/justpearl pair <code>` | Redeem a pairing code, save the device token and connect. |
| `/justpearl link <code>` | Same as `pair`. |
| `/justpearl status` | Show state (NOT_PAIRED, CONNECTING, CONNECTED, RECONNECTING, ERROR), device, server, session expiry, last heartbeat, last error. |
| `/justpearl reconnect` | Close the current socket and connect again with the stored token. |
| `/justpearl disconnect` | Send `disconnect` to the server, close the socket and delete the stored token on this computer. |
| `/justpearl help` | List the commands. |
| `/jp ...` | Alias for `/justpearl`. |

All commands are client-side and need no operator permission.

To revoke a device on the server side, use **Disconnect & revoke** on the website (Connection Status
or Pairing page). The mod then receives `disconnect` with reason `revoked`, stops reconnecting and shows
the error until you pair again.

## Connection states and errors

| State | Meaning |
| --- | --- |
| `NOT_PAIRED` | No device token is stored. Pair first. |
| `CONNECTING` | The mod is opening the WebSocket and waiting for the `welcome` message (15 second timeout). |
| `CONNECTED` | The server sent `welcome`; heartbeats are flowing. Only this state is shown as online. |
| `RECONNECTING` | The socket closed or could not be opened. The mod retries with backoff and shows the reason. |
| `ERROR` | A terminal condition stopped the connection: `UNAUTHORIZED`, `REVOKED`, `SESSION_EXPIRED`, the session was replaced by another login, or the server sent an unknown terminal error. Pair again or use `/justpearl reconnect` to take over. |

The mod never shows CONNECTED until the server has accepted the device token and sent `welcome`.

## Build from source

The Gradle wrapper downloads Gradle 9.9.4 and Fabric Loom 1.20.2. Loom 1.20.2 needs a **Java 25** JVM
to run Gradle; the mod itself is compiled with `--release 21`, so players need Java 21 or newer (the
jar targets Java 21 and Minecraft 1.21.8).

```bash
cd mod
export JAVA_HOME=/path/to/jdk-25
./gradlew build --no-daemon
```

On Linux/macOS the jar appears in `build/libs/justpearl-cloud-controller-1.0.0.jar` (the remapped
production jar; a `-sources.jar` is also produced). A copy of the production jar is kept in `dist/`.

Build properties (see `gradle.properties`):

```
minecraft_version=1.21.8
loader_version=0.20.1
loom_version=1.20.2
fabric_api_version=0.136.1+1.21.8
```

### Network self-check

`tools/ModNetworkCheck.java` checks the shipped jar: config defaults, migration of old configs, the
development override, request headers and JSON (against a local test server), 201/4xx/5xx reply
handling, and the DNS, refused-connection, TLS and 20-second timeout messages. With
`JUSTPEARL_CHECK_EMAIL` and `JUSTPEARL_CHECK_PASSWORD` set it also creates a real pairing code on the
website API, pairs with `CloudApi.redeem()`, opens the WebSocket, sends a heartbeat, reconnects and
revokes the test device from the website API. It never prints the device token. It needs `gson` and
`fabric-loader` jars (the same libraries Minecraft provides) on the classpath:

```bash
javac -cp "dist/justpearl-cloud-controller-1.0.0.jar:$GSON:$FABRIC_LOADER" -d /tmp/modcheck tools/ModNetworkCheck.java
java --add-modules jdk.httpserver -cp "/tmp/modcheck:dist/justpearl-cloud-controller-1.0.0.jar:$GSON:$FABRIC_LOADER" ModNetworkCheck
```

## Project layout

```
mod/
  build.gradle, settings.gradle, gradle.properties, gradlew
  src/main/resources/fabric.mod.json
  src/main/java/gg/justpearl/cloud/
    JustPearlCloudClient.java   client entrypoint (commands + tick presence)
    CloudController.java        state machine, WebSocket client, heartbeat, reconnect, chat feedback
    CloudApi.java               POST /api/pairing/redeem
    ModConfig.java              config/justpearl-cloud.json load/save
    command/JustPearlCommand.java  Brigadier commands
  tools/ModNetworkCheck.java    standalone network and config checks against the built jar
  dist/justpearl-cloud-controller-1.0.0.jar
```

## About JustPearlLite and the G-key feature

The existing JustPearlLite project was **not present in this workspace**, so nothing from it was
inspected, copied or overwritten. This mod deliberately contains no G-key handler and no pearl-throw
automation. If JustPearlLite is merged later, keep the G-key module separate and make it follow the
rules of the server you play on. This controller does not send key presses, use items or interact
with the world.

## Security notes

- Pairing codes are short-lived and single-use. The device token is returned once and stored as a
  salted hash (SHA-256) by the server.
- The WebSocket token is sent in the first message after the socket opens, never in the URL.
- The default backend uses `https://` / `wss://`, and Java's certificate validation stays on. Plain `http://` is used only when an explicit `-Djustpearl.serverUrl=...` development override is set.
- `/justpearl disconnect` removes the token from this computer. Revoking on the website also stops
  the token from working on the server.
