import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Manifest } from './loader.ts';

// Stage immutable files as hard links. A single directory rename exposes the group.
// A crashed writer releases the OS-backed SQLite lock; the next writer rolls back.
function sync(dir: string) {
  if (process.platform === 'win32') return;
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function locked(dir: string, work: () => void) {
  const lock = new DatabaseSync(join(dir, '.yukii-publisher.sqlite'));
  try {
    lock.exec('PRAGMA busy_timeout=5000;BEGIN EXCLUSIVE');
    work();
  } finally {
    lock.close();
  }
}
function rollback(dir: string) {
  const pending = join(dir, '.yukii-pending');
  if (existsSync(pending)) {
    if (!lstatSync(pending).isDirectory()) throw Error('INVALID_STAGING');
    for (const name of readdirSync(pending)) {
      if (!name.endsWith('.json')) continue;
      const target = join(dir, name),
        source = lstatSync(join(pending, name), { bigint: true });
      const dest = lstatSync(target, { bigint: true, throwIfNoEntry: false });
      if (dest && source.isFile() && dest.dev === source.dev && dest.ino === source.ino) unlinkSync(target);
    }
    rmSync(pending, { recursive: true });
  }
  for (const n of ['.yukii-preparing', '.yukii-published'])
    rmSync(join(dir, n), { recursive: true, force: true });
}
export function recoverPackages(dir: string) {
  if (
    existsSync(join(dir, '.yukii-publisher.sqlite')) &&
    ['.yukii-pending', '.yukii-preparing', '.yukii-published'].some((n) => existsSync(join(dir, n)))
  )
    locked(dir, () => rollback(dir));
}
export function visiblePackages(dir: string) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const before = lstatSync(dir, { bigint: true }).mtimeNs;
    const names = readdirSync(dir);
    let hidden: string[] = [];
    if (names.includes('.yukii-pending')) {
      try {
        hidden = readdirSync(join(dir, '.yukii-pending'));
      } catch (e) {
        if (e.code === 'ENOENT') continue;
        throw e;
      }
    }
    if (before === lstatSync(dir, { bigint: true }).mtimeNs)
      return names.filter((n) => n.endsWith('.json') && !hidden.includes(n)).sort();
  }
  throw Error('CATALOG_BUSY');
}
export function publishGroup(dir: string, group: Manifest[], afterLink?: () => void) {
  if (!group.length) return;
  for (const m of group)
    if (!/^[a-z][a-z0-9.-]{0,63}$/.test(m.id) || !/^\d+\.\d+\.\d+$/.test(m.version))
      throw Error('INVALID_PACKAGE_REF');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  locked(dir, () => {
    rollback(dir);
    const stage = join(dir, '.yukii-preparing'),
      pending = join(dir, '.yukii-pending'),
      done = join(dir, '.yukii-published');
    if (visiblePackages(dir).length + group.length > 128) throw Error('TOO_MANY_PACKAGES');
    mkdirSync(stage, { mode: 0o700 });
    try {
      for (const m of group)
        writeFileSync(join(stage, m.id + '@' + m.version + '.json'), JSON.stringify(m), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        });
      sync(stage);
      renameSync(stage, pending);
      sync(dir);
      for (const name of readdirSync(pending)) {
        linkSync(join(pending, name), join(dir, name));
        afterLink?.();
      }
      sync(dir);
      renameSync(pending, done);
    } catch (error) {
      rollback(dir);
      throw error;
    }
    // Publication has committed. Cleanup can be retried on startup.
    try {
      sync(dir);
      rmSync(done, { recursive: true });
    } catch {}
  });
}
