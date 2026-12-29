import fs from 'node:fs';
import path from 'node:path';
import { run } from './db.js';
import type { AppContext } from './flows.js';

const MAX_BACKUPS = 5;

/** Create a consistent SQLite snapshot in <dataDir>/backups using VACUUM INTO. Keeps the newest 5 files. */
export function createBackup(ctx: AppContext): { filePath: string; fileName: string; sizeBytes: number } {
  const dir = path.join(ctx.config.dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `justpearl-${stamp}.db`;
  const filePath = path.join(dir, fileName);
  ctx.db.exec(`VACUUM INTO '${filePath.replace(/'/g, "''")}'`);
  try {
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('justpearl-') && f.endsWith('.db')).sort();
    while (files.length > MAX_BACKUPS) {
      const old = files.shift()!;
      try {
        fs.unlinkSync(path.join(dir, old));
      } catch {
        /* ignore pruning failures */
      }
    }
  } catch {
    /* ignore pruning failures */
  }
  run(ctx.db, "INSERT INTO meta (key, value) VALUES ('last_backup_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", new Date().toISOString());
  return { filePath, fileName, sizeBytes: fs.statSync(filePath).size };
}

export function listBackups(ctx: AppContext): Array<{ fileName: string; sizeBytes: number; createdAt: string }> {
  const dir = path.join(ctx.config.dataDir, 'backups');
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.startsWith('justpearl-') && f.endsWith('.db'))
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { fileName: f, sizeBytes: st.size, createdAt: st.mtime.toISOString() };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}
