# Backup, restore and update

Everything JustPearl Cloud stores lives in one SQLite database: `DATA_DIR/justpearl.db` (plus `-wal`/`-shm` while running). Microsoft/Minecraft tokens in the database are encrypted with `TOKEN_ENCRYPTION_KEY` (or `DATA_DIR/.encryption-key` when no variable is set).

On the live Altare deployment `DATA_DIR` is `/home/container/data` (Altare sets no `DATA_DIR`, so the app uses its default path under the app folder). In-app backups therefore go to `/home/container/data/backups/`. The app also has a **Backups** page in the Altare console ("free with every app") for whole-folder snapshots, and the Admin Dashboard shows the database size, WAL size, backup list and last backup time.

## Automatic backups

The backend creates a consistent snapshot every 24 hours (`AUTO_BACKUP=true`, `BACKUP_INTERVAL_HOURS`) using SQLite `VACUUM INTO`. Files are written to `DATA_DIR/backups/justpearl-<timestamp>.db`; only the newest 5 are kept. The time of the last backup is shown in the Admin Dashboard.

## Manual backup (admin dashboard)

1. Sign in to **Admin Dashboard** with `ADMIN_KEY`.
2. Choose **Backup database**. The server runs `VACUUM INTO` and streams the snapshot as `justpearl-<timestamp>.db`.
3. Keep the downloaded file somewhere outside the hosting platform (for example your own computer or a private cloud drive).

`GET /api/admin/backup` returns the same file (admin session required, rate limited to 10 per hour) and writes a copy into `DATA_DIR/backups/` so it can also be downloaded again from Altare's file tools while the disk is intact.

> **Important:** Altare App Hosting keeps an app's disk between restarts, but a new deployment can replace files that are not in a persistent data folder. Do not rely on the server's own disk as your only backup. Download a backup before and after each deployment, and keep `TOKEN_ENCRYPTION_KEY` in a password manager.

## Restore

1. Stop the app (or use a fresh `DATA_DIR` to test first).
2. Put the backup file in `DATA_DIR` as `justpearl.db`. Remove any stale `justpearl.db-wal` and `justpearl.db-shm` files.
3. Start the app with the **same** `TOKEN_ENCRYPTION_KEY` (or the same `DATA_DIR/.encryption-key`) that was used when the backup was created. Without the key, website logins and device tokens still work, but saved Microsoft/Minecraft tokens cannot be decrypted and accounts must be re-authenticated.
4. Verify: `GET /api/health` returns `ok`, sign in, check Accounts and Connection Status. Devices reconnect with their stored tokens if the server URL did not change.

The backup is a complete SQLite database: users (password hashes), sessions, accounts (encrypted tokens), devices (token hashes), pairing codes (hashes), events, audit and error logs. Treat it as sensitive.

## Updating the deployment

1. Download a backup from the Admin Dashboard.
2. Push the new code to the GitHub repository (for Altare App Hosting, every push to the configured branch deploys).
3. Watch the deploy log. A failed build leaves the previous version running.
4. After the deploy: check `/api/health`, sign in, confirm accounts and devices, and run a quick pairing test if the protocol changed.
5. If variables or the data directory path change, confirm `TOKEN_ENCRYPTION_KEY` is set in the new environment before users sign in again.
