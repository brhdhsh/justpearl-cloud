import { Badge, Card, CardHeader, Icon } from '../ui';
import type { PageProps } from './pageProps';

const API_ROWS: Array<[string, string, string]> = [
  ['GET', '/api/health', 'Public health check: database, WebSocket, Microsoft sign-in and hosting state.'],
  ['POST', '/api/auth/register', 'Create a JustPearl Cloud account (email + password). Sets an HttpOnly session cookie.'],
  ['POST', '/api/auth/login', 'Sign in to the website. Rate limited per IP.'],
  ['POST', '/api/auth/logout', 'Revoke the current website session.'],
  ['GET', '/api/auth/me', 'Current user profile.'],
  ['POST', '/api/auth/device/start', 'Start Microsoft device-code sign-in for Java or Bedrock (add or re-authenticate).'],
  ['GET', '/api/auth/device/status?flowId=', 'Poll a sign-in flow. Completes Xbox Live, XSTS and Minecraft verification server-side.'],
  ['POST', '/api/accounts', 'Alias for device start: adding an account always requires Microsoft sign-in.'],
  ['GET', '/api/accounts', 'List your accounts with safe metadata only (no tokens).'],
  ['POST', '/api/accounts/:id/refresh', 'Refresh tokens through the saved Microsoft refresh token and re-verify.'],
  ['DELETE', '/api/accounts/:id', 'Remove an account and delete its encrypted tokens.'],
  ['POST', '/api/pairing/create', 'Create a one-time pairing code (8 characters, 5 minute expiry).'],
  ['GET', '/api/pairing', 'List your recent pairing codes with status.'],
  ['POST', '/api/pairing/redeem', 'Used by the mod: redeem a code once and receive a device token + WebSocket URL.'],
  ['DELETE', '/api/pairing/:id', 'Revoke a device (device ID) or a pending pairing code (code ID).'],
  ['GET', '/api/connections', 'Live connection state of your paired devices with summary and recent events.'],
  ['GET', '/api/devices', 'Same devices as /api/connections, without the event feed.'],
  ['GET', '/api/auth/sessions', 'List your active website sessions.'],
  ['DELETE', '/api/auth/sessions/:id', 'Revoke one of your website sessions.'],
  ['GET', '/api/auth/events', 'Your recent audit events.'],
  ['POST', '/api/admin/login', 'Admin sign-in with ADMIN_KEY. Separate admin session cookie.'],
  ['GET', '/api/admin/status', 'Admin metrics: totals, uptime, deployment, storage, resources and recent errors.'],
  ['GET', '/api/admin/backup', 'Create and download a consistent SQLite snapshot (VACUUM INTO).'],
  ['WS', '/ws', 'WebSocket for paired mods. First message must be {"type":"auth","deviceToken":"…"}.'],
];

const COMMANDS: Array<[string, string]> = [
  ['/justpearl pair <code>', 'Redeem a pairing code and connect. Aliases: /jp pair <code>, /justpearl link <code>.'],
  ['/justpearl status', 'Show connection state, device name, session expiry and the last error.'],
  ['/justpearl reconnect', 'Reconnect with the stored device token.'],
  ['/justpearl disconnect', 'Tell the server, close the socket, revoke the device session and delete the local token.'],
  ['/justpearl help', 'List the commands in chat.'],
];

export function DocsPage({ navigate }: PageProps) {
  return (
    <div className="stack docs">
      <Card className="doc-hero" tone="accent">
        <div>
          <span className="eyebrow">Documentation</span>
          <h2>JustPearl Cloud 1.0</h2>
          <p>
            One platform for Minecraft Java and Bedrock account management, secure device pairing and live Fabric mod connection status. This page describes the exact behaviour of the deployed code; every feature listed works through the same REST and WebSocket API.
          </p>
        </div>
        <div className="doc-hero-actions">
          <button type="button" className="btn btn-primary" onClick={() => navigate('#/microsoft')}><Icon name="microsoft" size={16} /> Add an account</button>
          <button type="button" className="btn" onClick={() => navigate('#/pairing')}><Icon name="pairing" size={16} /> Pair a device</button>
        </div>
      </Card>

      <div className="grid cols-4">
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Mod loader</span><span className="stat-icon"><Icon name="pearl" size={17} /></span></div>
          <div className="stat-value small-value">Fabric</div>
          <div className="stat-foot">JustPearl Cloud Controller 1.0.0 · Minecraft 1.21.8 · Fabric Loader 0.20.1 · Fabric API 0.136.1+1.21.8</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Backend</span><span className="stat-icon"><Icon name="connections" size={17} /></span></div>
          <div className="stat-value small-value">Node.js + TS</div>
          <div className="stat-foot">Express REST API, ws WebSocket server, SQLite (WAL) storage, Zod validation</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Frontend</span><span className="stat-icon"><Icon name="dashboard" size={17} /></span></div>
          <div className="stat-value small-value">React + TS</div>
          <div className="stat-foot">Vite build served by the backend as one deployable app</div>
        </Card>
        <Card className="stat-card">
          <div className="stat-top"><span className="stat-label">Hosting target</span><span className="stat-icon green"><Icon name="shield" size={17} /></span></div>
          <div className="stat-value small-value">Altare Free</div>
          <div className="stat-foot">App Hosting: 1 app, 4 GiB RAM, 125% CPU, 15 GiB disk, HTTPS + WebSockets, no idle sleep, $0</div>
        </Card>
      </div>

      <Card>
        <CardHeader title="Quick start" sub="From zero to a connected mod in five steps." />
        <ol className="steps">
          <li><span className="step-n">1</span><div><strong>Create a website account</strong><span>Register with email and password on the sign-in page. Your password is hashed with scrypt; sessions use HttpOnly cookies.</span></div></li>
          <li><span className="step-n">2</span><div><strong>Link Minecraft accounts</strong><span>Open <button type="button" className="link-btn inline" onClick={() => navigate('#/microsoft')}>Microsoft Auth</button>, choose Java or Bedrock and select “Sign in with Microsoft”. Enter the shown code on Microsoft's page.</span></div></li>
          <li><span className="step-n">3</span><div><strong>Install the mod</strong><span>Download <code>justpearl-cloud-controller-1.0.0.jar</code> from the project repository (<code>mod/dist/</code>) and put it in your Fabric 1.21.8 <code>mods</code> folder with Fabric API.</span></div></li>
          <li><span className="step-n">4</span><div><strong>Pair your game</strong><span>Create a pairing code on <button type="button" className="link-btn inline" onClick={() => navigate('#/pairing')}>Pairing</button> and run <code>/justpearl pair ABCD-EFGH</code> in Minecraft.</span></div></li>
          <li><span className="step-n">5</span><div><strong>Check the live status</strong><span>Open <button type="button" className="link-btn inline" onClick={() => navigate('#/connections')}>Connection Status</button>. The device turns Online only after its WebSocket authenticates and heartbeats arrive.</span></div></li>
        </ol>
      </Card>

      <div className="grid cols-2">
        <Card>
          <CardHeader title="Install JustPearl Cloud Controller" sub="Client-side Fabric mod. No HUD, no GUIs, no gameplay automation." />
          <ul className="tick-list">
            <li><Icon name="check" size={15} /> Install Fabric Loader for Minecraft Java Edition <strong>1.21.8</strong> and Java 21.</li>
            <li><Icon name="check" size={15} /> Put <code>fabric-api-0.136.1+1.21.8.jar</code> and <code>justpearl-cloud-controller-1.0.0.jar</code> in <code>.minecraft/mods</code>.</li>
            <li><Icon name="check" size={15} /> Start the Fabric 1.21.8 profile and join a world or server.</li>
            <li><Icon name="check" size={15} /> Run <code>/justpearl pair &lt;code&gt;</code>. The mod stores its device token in <code>config/justpearl-cloud.json</code>.</li>
            <li><Icon name="check" size={15} /> The mod reconnects automatically with exponential backoff (2s up to 60s) and stops on revoked or expired sessions.</li>
          </ul>
          <div className="note-box compact">
            <Icon name="alert" size={15} />
            <span><strong>Compatibility:</strong> the compiled and verified jar targets Minecraft 1.21.8 only. The code is structured for later Fabric versions, but versions above 1.21.8 (including 26.x) were not built or tested and are not claimed as supported. JustPearlLite source code was not present in this workspace, so nothing was overwritten; the mod adds no G-key automation, AFK bypass or unattended actions.</span>
          </div>
        </Card>

        <Card>
          <CardHeader title="Mod commands" sub="All commands are client-side and give feedback in chat." />
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Command</th><th>What it does</th></tr>
              </thead>
              <tbody>
                {COMMANDS.map(([cmd, desc]) => (
                  <tr key={cmd}><td><code>{cmd}</code></td><td>{desc}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="note-box compact">
            <Icon name="shield" size={15} />
            <span>Connection states: <Badge tone="green" dot>Connected</Badge> <Badge tone="blue" dot>Connecting</Badge> <Badge tone="amber" dot>Reconnecting</Badge> <Badge tone="red" dot>Error</Badge> <Badge tone="gray">Not paired</Badge></span>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title="Microsoft authentication: what is verified" sub="Device-code sign-in is not the same as a Minecraft login. Each edition has its own verification chain." />
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Step</th><th>Java Edition</th><th>Bedrock Edition</th></tr>
            </thead>
            <tbody>
              <tr><td><strong>1. Microsoft sign-in</strong></td><td colSpan={2}>Device-code flow on Microsoft's official page (<code>microsoft.com/link</code> by default, or your own Azure app through <code>MS_CLIENT_ID</code> + <code>MS_FLOW=msal</code>). The backend receives the OAuth token; the browser never sees it.</td></tr>
              <tr><td><strong>2. Xbox Live + XSTS</strong></td><td>User token from <code>user.auth.xboxlive.com</code>, XSTS token for <code>rp://api.minecraftservices.com/</code>.</td><td>User token from <code>user.auth.xboxlive.com</code>, XSTS token for <code>https://multiplayer.minecraft.net/</code>.</td></tr>
              <tr><td><strong>3. Minecraft authorization</strong></td><td><code>authentication/login_with_xbox</code> → Minecraft access token (24 h).</td><td><code>multiplayer.minecraft.net/authentication</code> with a fresh P-256 client public key → signed Bedrock token chain.</td></tr>
              <tr><td><strong>4. Entitlement / profile</strong></td><td>Entitlement list from <code>entitlements/mcstore</code> must be non-empty; profile from <code>minecraft/profile</code> gives the UUID and username.</td><td>Profile gamertag, XUID and titleId are read from the signed chain's <code>extraData</code>.</td></tr>
              <tr><td><strong>5. Stored data</strong></td><td colSpan={2}>Refresh token, Minecraft access token / Bedrock chain and XSTS token are encrypted with AES-256-GCM. Only profile metadata is returned by the API. Refresh uses the Microsoft refresh token and repeats steps 2–4; revoked sessions become <em>Re-authenticate</em>.</td></tr>
            </tbody>
          </table>
        </div>
        <div className="note-box compact">
          <Icon name="shield" size={15} />
          <span>JustPearl Cloud never asks for your Microsoft password, never stores passwords, never prints tokens in logs, and never marks an account as authenticated unless Xbox Live and Minecraft verification succeeded. Xbox errors such as “no Xbox profile”, child-account restrictions and region blocks are shown with their real Microsoft error codes.</span>
        </div>
      </Card>

      <Card>
        <CardHeader title="Pairing and WebSocket protocol" sub="The website and the Fabric mod use the same API. The full contract is in docs/PROTOCOL.md." />
        <div className="grid cols-2 tight">
          <div>
            <h3 className="doc-h3">Pairing</h3>
            <ul className="tick-list">
              <li><Icon name="check" size={15} /> Codes: 8 characters from a 32-symbol alphabet (no 0/O/1/I), generated with <code>crypto.randomInt</code>, shown as <code>XXXX-XXXX</code>.</li>
              <li><Icon name="check" size={15} /> Only a SHA-256 hash of each code is stored. Codes expire after 5 minutes and can be redeemed exactly once (atomic database transaction).</li>
              <li><Icon name="check" size={15} /> Redeeming returns a random device token once. Only its hash is stored. Each device gets its own 30-day session.</li>
              <li><Icon name="check" size={15} /> Redeem is rate limited per IP against guessing and replay.</li>
            </ul>
          </div>
          <div>
            <h3 className="doc-h3">WebSocket</h3>
            <ul className="tick-list">
              <li><Icon name="check" size={15} /> Endpoint <code>/ws</code>. First frame: <code>{'{'}"type":"auth","deviceToken":"…"{'}'}</code>. Tokens are never put in URLs.</li>
              <li><Icon name="check" size={15} /> Heartbeat every 25 s; no traffic for 90 s closes the socket and records the device offline.</li>
              <li><Icon name="check" size={15} /> Revoking a device from the website sends <code>{'{'}"type":"disconnect","reason":"revoked"{'}'}</code> and closes the socket immediately.</li>
              <li><Icon name="check" size={15} /> A new connection replaces the old socket for the same device. Message size is capped at 16 KB and rate limited.</li>
            </ul>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="API reference" sub="All /api routes except health, register, login, logout, pairing redeem and admin login require a signed-in session cookie. Errors use { error: { code, message } }." />
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>Method</th><th>Path</th><th>Description</th></tr>
            </thead>
            <tbody>
              {API_ROWS.map(([method, path, desc]) => (
                <tr key={`${method} ${path}`}>
                  <td><Badge tone={method === 'GET' ? 'blue' : method === 'DELETE' ? 'red' : method === 'WS' ? 'violet' : 'green'}>{method}</Badge></td>
                  <td><code>{path}</code></td>
                  <td>{desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid cols-2">
        <Card>
          <CardHeader title="Status signals: what green means" sub="A green indicator is only shown for a condition that was verified." />
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Condition</th><th>Verified by</th></tr></thead>
              <tbody>
                <tr><td><Badge tone="green" dot>Website online</Badge></td><td>This page loaded from the website origin.</td></tr>
                <tr><td><Badge tone="green" dot>Backend online</Badge></td><td><code>GET /api/health</code> returned <code>status: "ok"</code> within the last 30 seconds.</td></tr>
                <tr><td><Badge tone="green" dot>Microsoft authenticated</Badge></td><td>Account has an active, unexpired token after the full Microsoft → Xbox Live → XSTS → Minecraft chain succeeded.</td></tr>
                <tr><td><Badge tone="green" dot>Entitlement verified</Badge></td><td>Java: mcstore entitlement non-empty. Bedrock: authentication chain issued.</td></tr>
                <tr><td><Badge tone="green" dot>Device online</Badge></td><td>An authenticated WebSocket exists for the device and its session is not revoked or expired.</td></tr>
                <tr><td><Badge tone="amber" dot>Token expired</Badge></td><td>Stored token expiry time is in the past and automatic refresh has not succeeded yet.</td></tr>
                <tr><td><Badge tone="red" dot>Re-authenticate</Badge></td><td>Microsoft refresh token expired or was revoked; a new sign-in is required.</td></tr>
                <tr><td><Badge tone="red" dot>Backend unreachable</Badge></td><td>The health check request failed.</td></tr>
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <CardHeader title="Hosting on Altare Always Free" sub="Why this stack fits the free plan, and the limits to know." />
          <ul className="tick-list">
            <li><Icon name="check" size={15} /> <strong>One app, one port:</strong> the backend serves the built website, REST API and WebSocket on the same <code>$PORT</code>, so it needs a single Altare app slot.</li>
            <li><Icon name="check" size={15} /> <strong>Always on:</strong> Altare App Hosting apps do not sleep when idle; HTTPS and WebSockets are supported.</li>
            <li><Icon name="check" size={15} /> <strong>Always Free limits:</strong> 4 GiB RAM, 125% CPU, 15 GiB disk, 1 app — this app uses a small fraction (see Admin Dashboard).</li>
            <li><Icon name="check" size={15} /> <strong>Database:</strong> SQLite in WAL mode inside <code>data/</code>. Use the admin backup download regularly; a redeploy can replace app files, so keep backups elsewhere too.</li>
            <li><Icon name="check" size={15} /> <strong>Required variables:</strong> <code>ADMIN_KEY</code> (admin dashboard), <code>TOKEN_ENCRYPTION_KEY</code> (base64 32 bytes — keeps tokens readable across redeploys/backups) and <code>APP_ORIGIN</code> (the public URL; required behind Altare's proxy for Origin checks and the mod's WebSocket URL). Optional: <code>MS_CLIENT_ID</code>, <code>MS_FLOW</code>. Set them in Altare → app → Deployments → Settings → Build and run → Environment variables.</li>
            <li><Icon name="check" size={15} /> <strong>Deploying:</strong> push the repository to GitHub and create an Altare App Hosting app from it. Build command <code>npm run build</code>, start command <code>npm start</code>, health check path <code>/api/health</code>.</li>
          </ul>
        </Card>
      </div>

      <Card>
        <CardHeader title="Honest limits of this build" sub="Known constraints you should know before relying on it." />
        <ul className="tick-list">
          <li><Icon name="alert" size={15} /> Live Microsoft sign-in requires a real Microsoft account that owns Minecraft; the automated test suite uses a fake Microsoft/Xbox/Minecraft server. Only the device-code initiation call was verified against the live Microsoft endpoint during the build.</li>
          <li><Icon name="alert" size={15} /> Bedrock support covers Microsoft sign-in, Xbox Live, XSTS, the Bedrock authentication chain and profile identification. Launching or joining Bedrock servers is not part of this platform.</li>
          <li><Icon name="alert" size={15} /> The mod was compiled for Minecraft 1.21.8 and was not launched inside a live Minecraft client by the build environment.</li>
          <li><Icon name="alert" size={15} /> Automatic token refresh runs in the background every minute; if Microsoft requires interaction, the account is marked <em>Re-authenticate</em> and no green status is shown.</li>
        </ul>
      </Card>
    </div>
  );
}
