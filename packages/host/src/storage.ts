import { DatabaseSync, backup } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { createReadStream, createWriteStream, constants } from 'node:fs';
import { mkdir, mkdtemp, rm, open, readdir, lstat, link, writeFile, appendFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { compactChanges } from './changes.ts';
import { Store } from './store.ts';

const magic = Buffer.from('YUKII01\n');
const derive = promisify(scrypt);
function has(db: DatabaseSync, table: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}
function ensureIdle(db: DatabaseSync) {
  if (
    db
      .prepare("SELECT 1 FROM runs WHERE status IN ('running','waiting_approval','queued','cancelling')")
      .get() ||
    (has(db, 'shell_jobs') &&
      db.prepare("SELECT 1 FROM shell_jobs WHERE status IN ('starting','running','stopping')").get())
  )
    throw Error('STORAGE_BUSY');
}
function watermark(db: DatabaseSync) {
  return JSON.stringify(
    db.prepare('SELECT max(rowid) AS turn,(SELECT max(seq) FROM host_changes) AS settings FROM runs').get(),
  );
}
export async function backupUsage(path: string) {
  const base = join(dirname(path), 'backups');
  const stat = await lstat(base).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
  let backups = 0,
    backupBytes = 0;
  if (stat?.isDirectory())
    for (const entry of await readdir(base)) {
      if (!/^[a-f0-9-]{36}\.yukii$/.test(entry)) continue;
      const info = await lstat(join(base, entry));
      if (info.isFile()) {
        backups++;
        backupBytes += info.size;
      }
    }
  return { backups, backupBytes };
}
export function usage(db: DatabaseSync) {
  const scalar = (query: string) => Number(Object.values(db.prepare(query).get()!)[0]);
  const bytes = scalar('PRAGMA page_size');
  return {
    database: bytes * scalar('PRAGMA page_count'),
    reusable: bytes * scalar('PRAGMA freelist_count'),
    changes: scalar('SELECT count(*) FROM host_changes'),
    imports: scalar('SELECT count(*) FROM session_imports'),
    importBytes: scalar('SELECT coalesce(sum(length(cast(body as blob))),0) FROM session_imports'),
    media: scalar('SELECT count(*) FROM connector_media'),
    mediaBytes: scalar('SELECT coalesce(sum(length(bytes)),0) FROM connector_media'),
  };
}
const excluded =
  /^(?:\.git|\.ssh|\.aws|\.gnupg|\.env(?:\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|.*\.(?:pem|key|p12|pfx))$/i;
async function capture(db: DatabaseSync, root: string) {
  db.exec('CREATE TABLE backup_files(path TEXT,part INTEGER,data BLOB,PRIMARY KEY(path,part))');
  const put = db.prepare('INSERT INTO backup_files VALUES(?,?,?)');
  let files = 0,
    skipped = 0;
  async function visit(path: string) {
    const full = join(root, path);
    const stat = await lstat(full);
    if (excluded.test(path.split('/').at(-1)!) || stat.isSymbolicLink()) {
      skipped++;
      return;
    }
    if (stat.isDirectory()) {
      put.run(path, -1, null);
      for (const child of await readdir(full)) await visit(path + '/' + child);
      if ((await lstat(full)).ctimeMs !== stat.ctimeMs) throw Error('STORAGE_BUSY');
    } else if (stat.isFile() && stat.nlink === 1) {
      const handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const check = await handle.stat();
        if (check.ino !== stat.ino || check.dev !== stat.dev || check.nlink !== 1)
          throw Error('STORAGE_BUSY');
        let part = 0;
        for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 }))
          put.run(path, part++, chunk);
        if (!part) put.run(path, 0, Buffer.alloc(0));
        if ((await handle.stat()).ctimeMs !== stat.ctimeMs) throw Error('STORAGE_BUSY');
        files++;
      } finally {
        await handle.close();
      }
    } else skipped++;
  }
  const base = await lstat(root).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
  if (base && !base.isDirectory()) throw Error('UNSAFE_ROOT');
  if (base)
    for (const row of db.prepare('SELECT id FROM sessions').all()) {
      const sid = String(row.id);
      if (!/^[a-f0-9-]{36}$/.test(sid)) throw Error('INVALID_SESSION');
      const exists = await lstat(join(root, sid)).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (exists) await visit(sid);
    }
  return { files, skipped };
}

export async function createBackup(path: string, password: string) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256)
    throw Error('BAD_PASSWORD');
  const base = join(dirname(path), 'backups');
  await mkdir(base, { recursive: true, mode: 0o700 });
  if (!(await lstat(base)).isDirectory()) throw Error('UNSAFE_ROOT');
  const temp = await mkdtemp(join(base, '.stage-'));
  const file = join(temp, 'snapshot.sqlite'),
    sealed = join(temp, 'encrypted');
  try {
    const source = new DatabaseSync(path, { readOnly: true });
    try {
      ensureIdle(source);
      await backup(source, file);
    } finally {
      source.close();
    }
    const copy = new DatabaseSync(file);
    let info;
    try {
      ensureIdle(copy);
      const before = watermark(copy);
      copy.exec('PRAGMA journal_mode=DELETE;PRAGMA secure_delete=ON;BEGIN');
      copy.exec(
        "DROP TABLE IF EXISTS send_receipts; DROP TABLE IF EXISTS inbox_sources; DROP TABLE IF EXISTS phone_work; DROP TABLE IF EXISTS phone_sessions; DROP TABLE IF EXISTS phone_push; DROP TABLE IF EXISTS paired_devices; DROP TABLE IF EXISTS execution_nodes; DELETE FROM runtime_lease; DELETE FROM connector_bindings; UPDATE sessions SET project_root=NULL,project_identity=NULL,permission='always',permission_revision=permission_revision+1,ready_plan=NULL",
      );
      if (has(copy, 'schedules'))
        copy.exec("UPDATE schedules SET status='paused',revision=revision+1 WHERE status='active'");
      copy.exec(
        "UPDATE goals SET body=json_set(body,'$.status','paused','$.owner',NULL,'$.reason','migration','$.revision',json_extract(body,'$.revision')+1) WHERE json_extract(body,'$.status')='active'",
      );
      copy.exec(`DELETE FROM host_changes WHERE json_extract(body,'$.type')='session.permission.changed';
       INSERT INTO host_changes(body) SELECT json_object('type','session.permission.changed','sessionId',id,'revision',permission_revision,'permission',permission,'projectName',null) FROM sessions;`);
      compactChanges(copy);
      info = await capture(copy, join(dirname(path), 'workspaces'));
      const current = new DatabaseSync(path, { readOnly: true });
      try {
        ensureIdle(current);
        if (watermark(current) !== before) throw Error('STORAGE_BUSY');
      } finally {
        current.close();
      }
      copy.exec('COMMIT;VACUUM');
    } finally {
      copy.close();
    }
    const salt = randomBytes(16),
      iv = randomBytes(12);
    const key = (await derive(password, salt, 32)) as Buffer;
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    await writeFile(sealed, Buffer.concat([magic, salt, iv]), { mode: 0o600 });
    await pipeline(createReadStream(file), cipher, createWriteStream(sealed, { flags: 'a' }));
    await appendFile(sealed, cipher.getAuthTag());
    const name = randomUUID() + '.yukii';
    await link(sealed, join(base, name));
    return { ...info, name };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// Restore to a fresh private profile only. Never replace a live database.
export async function restoreBackup(archive: string, destination: string, password: string) {
  const root = resolve(destination);
  await mkdir(root, { mode: 0o700 });
  const file = join(root, 'snapshot.tmp');
  try {
    const fd = await open(archive, 'r');
    try {
      const size = (await fd.stat()).size;
      const header = Buffer.alloc(36),
        tag = Buffer.alloc(16);
      if (
        size <= 52 ||
        (await fd.read(header, 0, 36, 0)).bytesRead !== 36 ||
        !header.subarray(0, 8).equals(magic)
      )
        throw Error('BAD_FORMAT');
      await fd.read(tag, 0, 16, size - 16);
      const key = (await derive(password, header.subarray(8, 24), 32)) as Buffer;
      const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(24));
      decipher.setAuthTag(tag);
      await pipeline(
        fd.createReadStream({ start: 36, end: size - 17, autoClose: false }),
        decipher,
        createWriteStream(file, { mode: 0o600, flags: 'wx' }),
      );
    } finally {
      await fd.close();
    }
    const db = new DatabaseSync(file);
    try {
      if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw Error('BAD_DATABASE');
      const workspace = join(root, 'workspaces');
      await mkdir(workspace, { mode: 0o700 });
      for (const row of db.prepare('SELECT * FROM backup_files ORDER BY path,part').iterate()) {
        const path = String(row.path),
          parts = path.split('/');
        if (
          !/^[a-f0-9-]{36}$/.test(parts[0]) ||
          parts.some((p) => !p || p === '.' || p === '..' || p.includes('\\') || excluded.test(p))
        )
          throw Error('INVALID_PATH');
        const target = resolve(workspace, path);
        if (!target.startsWith(workspace + sep)) throw Error('INVALID_PATH');
        if (row.part === -1) await mkdir(target, { mode: 0o700 });
        else
          await writeFile(target, row.data as Uint8Array, { mode: 0o600, flag: row.part === 0 ? 'wx' : 'a' });
      }
      db.exec('DROP TABLE backup_files; VACUUM');
    } finally {
      db.close();
    }
    const migrated = new Store(file);
    migrated.close();
    await link(file, join(root, 'host.sqlite'));
    await rm(file);
  } catch (e) {
    await rm(root, { recursive: true, force: true });
    throw e;
  }
}
