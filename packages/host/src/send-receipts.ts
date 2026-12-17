import { DatabaseSync } from 'node:sqlite';

// The opaque key doubles as an RFC Message-ID seed. Only the Host uses remote IDs.
export function initReceipts(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS send_receipts(
  key TEXT PRIMARY KEY, run TEXT NOT NULL, call TEXT NOT NULL, target TEXT NOT NULL,
  dispatched INTEGER NOT NULL DEFAULT 0, accepted INTEGER NOT NULL DEFAULT 0, remote TEXT, UNIQUE(run,call));
  CREATE INDEX IF NOT EXISTS sent_target ON send_receipts(target,run)`);
}

export function withReceipts<T>(path: string, fn: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=2000');
    return fn(db);
  } finally {
    db.close();
  }
}

export function latestReceipt(db: DatabaseSync, run: string, target: string) {
  return db
    .prepare(
      `SELECT s.key,s.accepted,s.remote FROM send_receipts s
  JOIN runs original ON original.id=s.run JOIN runs current ON current.session_id=original.session_id
  WHERE current.id=? AND current.status='running' AND s.target=? ORDER BY s.rowid DESC LIMIT 1`,
    )
    .get(run, target) as { key: string; accepted: number; remote: string | null } | undefined;
}
