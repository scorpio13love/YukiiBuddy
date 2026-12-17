// Run the actual Host and Web gateway with a deterministic streaming producer.
import { createWebServer } from '../apps/web/server.mjs';
import { createHostServer } from '../apps/api/src/server.ts';
import { Store } from '../packages/host/src/store.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'buddy-web-'));
const db = join(dir, 'host.sqlite'),
  token = randomBytes(32).toString('hex');
const store = new Store(db),
  host = createHostServer(db, token, { mcpConfig: '' });
let web, child;
try {
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const sid = store.createSession();
  function append(n: number) {
    const text = '问题 ' + n,
      content = '回复 ' + n + '。' + '长对话测试内容。'.repeat(40);
    const id = store.create(randomUUID(), text, sid);
    assert.equal(store.claim()?.id, id);
    store.emit(id, { type: 'message.delta', messageId: 'reply', text: content });
    store.complete(id, [
      { role: 'user', content: text },
      { role: 'assistant', content },
    ]);
  }
  for (let i = 1; i <= 200; i++) append(i);
  web = createWebServer({ hostURL: 'http://127.0.0.1:' + host.address().port, token });
  web.listen(0, '127.0.0.1');
  await once(web, 'listening');
  child = spawn(
    'python3',
    ['scripts/history-browser.py', `http://127.0.0.1:${web.address().port}/?session=${sid}`],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: dir },
      timeout: 45000,
    },
  );
  const exit = once(child, 'exit');
  await Promise.race([
    once(child.stdout, 'data'),
    exit.then(() => {
      throw Error('Browser failed before stream');
    }),
  ]);
  web.closeAllConnections();
  for (let i = 201; i <= 205; i++) append(i);
  child.stdout.pipe(process.stdout);
  assert.equal((await exit)[0], 0);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM runs').get()?.n, 206);
} finally {
  if (child?.exitCode === null) child.kill();
  for (const server of [web, host])
    if (server) {
      server.closeAllConnections();
      server.close();
    }
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
