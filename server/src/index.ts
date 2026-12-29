import http from 'node:http';
import { createBackup } from './backup.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { all, get, run } from './db.js';
import { refreshAccountTokens } from './flows.js';
import type { AccountRow } from './types.js';

const config = loadConfig();
const bundle = createApp({ config });
const { app, ctx } = bundle;
const { db, logger, hub } = ctx;

const server = http.createServer(app);
hub.attach(server);

server.on('error', (err: NodeJS.ErrnoException) => {
  logger.error('server', `Server error: ${err.code ?? ''} ${err.message}`);
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  logger.info('JustPearl Cloud backend started', {
    host: config.host,
    port: config.port,
    env: config.env,
    platform: config.altare ? 'altare' : 'local',
    dataDir: config.dataDir,
    staticDir: config.staticDir,
    adminAccess: config.adminKeyHash ? 'configured' : 'disabled',
  });
});

let maintenanceRunning = false;

async function runMaintenance(): Promise<void> {
  if (maintenanceRunning) return;
  maintenanceRunning = true;
  try {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // 1. Expire pending Microsoft sign-in flows whose code expired.
    run(db, "UPDATE microsoft_auth_flows SET status = 'expired', error_code = 'EXPIRED', error_message = 'The sign-in code expired. Start a new sign-in.', completed_at = ?, device_code_enc = NULL WHERE status = 'pending' AND expires_at <= ?", nowIso, nowIso);

    // 2. Refresh accounts whose short-lived Minecraft token expired, using the encrypted Microsoft refresh token.
    if (config.autoRefreshExpiredAccounts) {
      const expired = all<AccountRow>(
        db,
        "SELECT * FROM accounts WHERE auth_status = 'active' AND token_expires_at IS NOT NULL AND token_expires_at <= ? AND refresh_token_enc IS NOT NULL ORDER BY token_expires_at ASC LIMIT 5",
        nowIso,
      );
      for (const row of expired) {
        const result = await refreshAccountTokens(ctx, row, null);
        logger.info('Account auto-refresh finished', { accountId: row.id, refreshed: result.refreshed, code: result.error?.code ?? null });
      }
    }

    // 3. Prune old rows.
    run(db, "DELETE FROM microsoft_auth_flows WHERE status != 'pending' AND completed_at IS NOT NULL AND completed_at < ?", new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString());
    run(db, "DELETE FROM pairing_codes WHERE expires_at < ? AND revoked_at IS NULL AND redeemed_at IS NULL", new Date(nowMs - 24 * 60 * 60 * 1000).toISOString());
    run(db, 'DELETE FROM connection_events WHERE created_at < ?', new Date(nowMs - 30 * 24 * 60 * 60 * 1000).toISOString());

    // 4. Daily database backup (keeps the newest 5 files in <dataDir>/backups).
    if (process.env.AUTO_BACKUP !== 'false') {
      const last = get<{ value: string }>(db, "SELECT value FROM meta WHERE key = 'last_backup_at'");
      const intervalMs = Number(process.env.BACKUP_INTERVAL_HOURS ?? 24) * 60 * 60 * 1000;
      if (!last || nowMs - Date.parse(last.value) >= intervalMs) {
        const backup = createBackup(ctx);
        logger.info('Database backup created', { fileName: backup.fileName, sizeBytes: backup.sizeBytes });
      }
    }
  } catch (err) {
    logger.error('maintenance', err instanceof Error ? err.message : 'Maintenance task failed');
  } finally {
    maintenanceRunning = false;
  }
}

const maintenanceTimer = setInterval(() => {
  void runMaintenance();
}, 60_000);
maintenanceTimer.unref?.();
setTimeout(() => {
  void runMaintenance();
}, 5_000).unref?.();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('Shutting down', { signal });
  clearInterval(maintenanceTimer);
  const finish = () => {
    void bundle.close().finally(() => process.exit(0));
  };
  // Close once in-flight requests finish, or after 4 seconds if a keep-alive/WebSocket client holds the server open.
  const force = setTimeout(finish, 4000);
  force.unref?.();
  server.close(finish);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  logger.error('process', `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`);
});
process.on('uncaughtException', (err) => {
  logger.error('process', `Uncaught exception: ${err.message}`);
});
