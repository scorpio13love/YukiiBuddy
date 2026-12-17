import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ToolError } from '../../harness/src/index.ts';
import type { Store } from '../../host/src/store.ts';

const formats = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
  ['audio/mpeg', 'mp3'],
  ['audio/wav', 'wav'],
  ['audio/ogg', 'ogg'],
  ['application/pdf', 'pdf'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
]);
const limit = 8 * 1024 * 1024;
export function initMedia(db: DatabaseSync) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS connector_media(id TEXT PRIMARY KEY,session TEXT NOT NULL,run TEXT NOT NULL,mime TEXT NOT NULL,bytes BLOB NOT NULL);CREATE INDEX IF NOT EXISTS media_run ON connector_media(run)',
  );
}
export type MediaSink = (
  items: unknown[],
  signal: AbortSignal,
  callId?: string,
) => { id: string; name: string; size: number; mime: string }[];
export function mediaSink(store: Store, session: string, run: string, allowed: () => void): MediaSink {
  initMedia(store.db);
  return (items, signal, callId) => {
    const files: { id: string; name: string; size: number; mime: string; bytes: Buffer }[] = [];
    let total = 0;
    for (const item of items) {
      const c = item as any;
      const source = c?.type === 'resource' ? c.resource : c;
      const data = ['image', 'audio'].includes(c?.type) ? c.data : source?.blob;
      const mime = source?.mimeType,
        ext = formats.get(mime);
      if (!ext || typeof data !== 'string') continue;
      if (data.length > 4 * Math.ceil(limit / 3) || files.length >= 8)
        throw new ToolError('MCP_ATTACHMENT_LIMIT');
      const bytes = Buffer.from(data, 'base64');
      if (!bytes.length || data !== bytes.toString('base64')) throw new ToolError('MCP_INVALID_ATTACHMENT');
      total += bytes.length;
      if (total > limit) throw new ToolError('MCP_ATTACHMENT_LIMIT');
      const id = randomUUID();
      files.push({ id, mime, name: '附件-' + id.slice(0, 8) + '.' + ext, size: bytes.length, bytes });
    }
    if (!files.length) return [];
    signal.throwIfAborted();
    if (!callId) throw new ToolError('MCP_INVALID_ATTACHMENT');
    const refs = files.map(({ bytes, ...ref }) => ref);
    store.transaction(() => {
      allowed();
      if (
        !store.db
          .prepare("SELECT 1 FROM runs WHERE id=? AND session_id=? AND status='running'")
          .get(run, session)
      )
        throw new ToolError('MCP_CONNECTION_REVOKED');
      const row = store.db
        .prepare('SELECT coalesce(sum(length(bytes)),0) AS used FROM connector_media WHERE run=?')
        .get(run);
      if (Number(row?.used) + total > 4 * limit) throw new ToolError('MCP_ATTACHMENT_LIMIT');
      const insert = store.db.prepare('INSERT INTO connector_media VALUES(?,?,?,?,?)');
      for (const file of files) insert.run(file.id, session, run, file.mime, file.bytes);
      store.append(run, { type: 'connector.attachments', callId, files: refs });
    });
    return refs;
  };
}
export function readMedia(db: DatabaseSync, session: string, id: string) {
  const row = db.prepare('SELECT mime,bytes FROM connector_media WHERE session=? AND id=?').get(session, id);
  if (!row || !formats.has(String(row.mime))) return;
  return {
    mime: String(row.mime),
    extension: formats.get(String(row.mime))!,
    bytes: Buffer.from(row.bytes as Uint8Array),
  };
}
