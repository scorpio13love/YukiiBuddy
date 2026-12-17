import { createWebServer } from '../apps/web/server.mjs';
import { createHostServer } from '../apps/api/src/server.ts';
import { Store } from '../packages/host/src/store.ts';
import { restoreBackup } from '../packages/host/src/storage.ts';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const root = await mkdtemp(join(tmpdir(), 'buddy-storage-')),
  password = randomUUID(),
  token = randomUUID();
let sid = '';
try {
  for (const phase of ['backup', 'restore']) {
    const db = join(root, phase === 'backup' ? '' : 'new', 'host.sqlite');
    if (phase === 'restore') {
      const files = await readdir(join(root, 'backups'));
      assert.equal(files.length, 1);
      await restoreBackup(join(root, 'backups', files[0]), join(root, 'new'), password);
    }
    const host = createHostServer(db, token),
      store = new Store(db);
    host.listen(0, '127.0.0.1');
    await once(host, 'listening');
    const web = createWebServer({ hostURL: 'http://127.0.0.1:' + host.address().port, token });
    web.listen(0, '127.0.0.1');
    await once(web, 'listening');
    try {
      if (phase === 'backup') {
        sid = store.createSession();
        const id = store.create('fixture', '同步验收', sid);
        store.claim();
        store.emit(id, { type: 'message.delta', messageId: 'fixture', text: 'RESTORE_OK' });
        store.complete(id);
        store.db
          .prepare('INSERT INTO connector_media VALUES(?,?,?,?,?)')
          .run(randomUUID(), sid, id, 'image/png', Buffer.from('fixture'));
        store.setMode(sid, 'ask', 0);
        store.setMode(sid, 'plan', 1);
        store.setMode(sid, 'default', 2);
      }
      const child = spawn(
        'python3',
        ['scripts/storage-browser.py', 'http://127.0.0.1:' + web.address().port + '/?session=' + sid, phase],
        {
          stdio: ['pipe', 'inherit', 'inherit'],
          env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
        },
      );
      child.stdin.end(password + '\n');
      assert.equal((await once(child, 'exit'))[0], 0);
    } finally {
      for (const server of [web, host]) {
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
      }
      store.close();
    }
  }
} finally {
  await rm(root, { recursive: true, force: true });
}
