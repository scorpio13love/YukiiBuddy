import type { DatabaseSync } from 'node:sqlite';
import type { HostChange, HostChangeBody } from '../../contracts/src/index.ts';
export type Change = HostChange;

export function initChanges(db: DatabaseSync) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS host_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)',
  );
}
/** Call in the same write transaction as the state mutation. */
export function appendChange(db: DatabaseSync, change: HostChangeBody) {
  db.prepare('INSERT INTO host_changes(body) VALUES(?)').run(JSON.stringify(change));
}
// Retained rows are the latest invalidation per setting. A checkpoint only
// skips discarded sequence numbers, never a surviving event or goal record.
export function changesAfter(db: DatabaseSync, after: number): Change[] {
  const events: Change[] = [];
  for (const row of db
    .prepare('SELECT seq,body FROM host_changes WHERE seq>? ORDER BY seq LIMIT 256')
    .all(after)) {
    const seq = Number(row.seq);
    if (seq > after + 1) events.push({ type: 'settings.checkpoint', seq: seq - 1 });
    events.push({ ...JSON.parse(String(row.body)), seq });
    after = seq;
  }
  return events;
}

export function compactChanges(db: DatabaseSync) {
  // A single statement provides a consistent snapshot even with a live Runtime.
  return Number(
    db
      .prepare(
        `DELETE FROM host_changes WHERE seq IN (
    SELECT seq FROM (
      SELECT seq,row_number() OVER (
        PARTITION BY json_extract(body,'$.type'),json_extract(body,'$.sessionId'),
          json_extract(body,'$.scope'),json_extract(body,'$.id'),json_extract(body,'$.version')
        ORDER BY seq DESC
      ) AS position FROM host_changes
      WHERE json_extract(body,'$.type') IN (
        'feedback.changed', 'schedule.changed','session.list.changed','session.connectors.changed',
        'memory.candidates.changed','knowledge.changed','session.config.changed',
        'session.mode.changed','session.permission.changed','workspace.changed',
        'catalog.changed','catalog.progress','collection.changed')
    ) WHERE position>1
  )`,
      )
      .run().changes,
  );
}
