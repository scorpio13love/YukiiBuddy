import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtemp, rm, readFile, writeFile, mkdir, readdir, symlink } from 'node:fs/promises';
import { Store } from '../packages/host/src/store.ts';
import { ComposerSources } from '../packages/host/src/composer-sources.ts';
import { schedules } from '../packages/host/src/schedules.ts';
import { initMedia, readMedia } from '../packages/connectors/src/attachments.ts';
import { appendChange, changesAfter, compactChanges } from '../packages/host/src/changes.ts';
import { createBackup, restoreBackup, usage } from '../packages/host/src/storage.ts';
import { applyHostChange } from '../packages/client/src/session-stream.ts';

test('encrypted profile roundtrip preserves binary files and imports, not device authorizations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'buddy-backup-')),
    path = join(dir, 'host.sqlite'),
    dest = join(dir, 'restored');
  const s = new Store(path),
    password = randomUUID();
  try {
    const sid = s.createSession(),
      run = s.create('fixture', 'PRIVATE_FIXTURE', sid);
    await assert.rejects(createBackup(path, password), /STORAGE_BUSY/);
    s.db.exec('CREATE TABLE execution_nodes(id TEXT)');
    s.claim();
    s.complete(run);
    s.db.prepare('INSERT INTO send_receipts(key,run,call,target,remote) VALUES(?,?,?,?,?)').run(randomUUID(),run,'one','test','om_private');
    new ComposerSources(s);
    initMedia(s.db);
    const bytes = randomBytes(1100000),
      media = randomUUID();
    s.db.prepare('INSERT INTO connector_media VALUES(?,?,?,?,?)').run(media, sid, run, 'image/png', bytes);
    s.db
      .prepare('INSERT INTO session_imports VALUES(?,?,?,?)')
      .run(sid, 'private', 'revision', 'PRIVATE_FIXTURE');
    s.db.exec(
      "CREATE TABLE phone_push(token TEXT);INSERT INTO phone_push VALUES('PRIVATE_FIXTURE');CREATE TABLE paired_devices(hash TEXT);INSERT INTO paired_devices VALUES('PRIVATE_FIXTURE');UPDATE sessions SET permission='allow',project_root='private'",
    );
    schedules(s).add(sid, randomUUID(), '每隔1小时整理');
    const root = join(dir, 'workspaces', sid);
    await mkdir(join(root, '空目录'), { recursive: true });
    await writeFile(join(root, 'binary'), bytes);
    await writeFile(join(root, '.env'), 'PRIVATE_FIXTURE');
    await symlink(join(root, '.env'), join(root, 'linked'));
    const info = await createBackup(path, password);
    assert.equal(info.skipped, 2);
    const file = join(dir, 'backups', info.name),
      encrypted = await readFile(file);
    assert.ok(!encrypted.includes('PRIVATE_FIXTURE'));
    await assert.rejects(restoreBackup(file, dest, randomUUID()));
    await restoreBackup(file, dest, password);
    await assert.rejects(restoreBackup(file, dest, password), /EEXIST/);
    encrypted[70] ^= 1;
    await writeFile(file, encrypted);
    await assert.rejects(restoreBackup(file, join(dir, 'corrupt'), password));
    assert.ok(!(await readdir(dir)).includes('corrupt'));
    const restored = new Store(join(dest, 'host.sqlite'));
    try {
      assert.deepEqual(restored.sessionEvents(sid, 0), s.sessionEvents(sid, 0));
      assert.equal(restored.db.prepare('SELECT count(*) AS n FROM send_receipts').get()?.n,0);
      assert.equal(usage(restored.db).imports, 1);
      assert.equal(restored.db.prepare('SELECT body FROM session_imports').get()?.body, 'PRIVATE_FIXTURE');
      assert.deepEqual(Buffer.from(readMedia(restored.db, sid, media)!.bytes), bytes);
      assert.equal(restored.permission(sid).permission, 'always');
      assert.equal(restored.db.prepare('SELECT project_root FROM sessions').get()?.project_root, null);
      assert.equal(schedules(restored).list()[0].status, 'paused');
      assert.equal(schedules(s).list()[0].status, 'active');
      assert.throws(() => restored.db.prepare('SELECT * FROM execution_nodes'));
      assert.throws(() => restored.db.prepare('SELECT * FROM paired_devices'));
      assert.throws(() => restored.db.prepare('SELECT * FROM phone_push'));
      const files = join(dest, 'workspaces', sid);
      assert.deepEqual((await readdir(files)).sort(), ['binary', '空目录']);
      assert.deepEqual(await readFile(join(files, 'binary')), bytes);
    } finally {
      restored.close();
    }
  } finally {
    s.close();
    await rm(dir, { recursive: true, force: true });
  }
});
test('compacted settings converge from old and intermediate cursors without losing goal history', () => {
  const s = new Store(':memory:');
  try {
    const sid = s.createSession();
    s.setMode(sid, 'ask', 0);
    appendChange(s.db, { type: 'session.goal.changed', sessionId: sid, goal: { revision: 1 } });
    s.setMode(sid, 'plan', 1);
    appendChange(s.db, { type: 'session.goal.changed', sessionId: sid, goal: { revision: 2 } });
    s.setMode(sid, 'default', 2);
    assert.equal(compactChanges(s.db), 2);
    assert.equal(compactChanges(s.db), 0);
    assert.equal(s.goalHistory(sid).items.length, 2);
    for (const seq of [0, 1, 2, 3, 4]) {
      const v = { seq };
      for (const e of changesAfter(s.db, seq)) assert.ok(applyHostChange(v, e));
      assert.equal(v.seq, 5);
    }
  } finally {
    s.close();
  }
});
