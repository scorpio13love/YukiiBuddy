import { createWebServer } from '../apps/web/server.mjs';
import { createHostServer } from '../apps/api/src/server.ts';
import { Store } from '../packages/host/src/store.ts';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-inbox-')));
const db = join(dir, 'host.sqlite'),
  token = randomBytes(32).toString('hex');
const host = createHostServer(db, token, {
    inbound: (['feishu', 'mail'] as const).map((kind, i) => ({
      kind,
      key: kind,
      async poll() {
        const item = {
          id: 'duplicate',
          text: 'YukiiBuddy：项目代号 ' + (i ? 'MAIL_731' : 'CHAT_864') + '。项目延期两天，请在建议中保留代号。',
        };
        return { items: [item, item], cursor: { offset: 1 } };
      },
    })),
  }),
  store = new Store(db);
let worker, web;
try {
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const base = 'http://127.0.0.1:' + host.address().port;
  const sid = store.createSession();
  store.setPackages(sid, []);
  web = createWebServer({ hostURL: base, token });
  web.listen(0, '127.0.0.1');
  await once(web, 'listening');
  const browser = async () => {
    const proc = spawn(
      'python3',
      ['scripts/inbox-browser.py', `http://127.0.0.1:${web.address().port}/?session=${sid}`],
      {
        stdio: 'inherit',
        env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
      },
    );
    assert.equal((await once(proc, 'exit'))[0], 0);
  };

  worker = spawn(process.execPath, ['apps/agent-runtime/src/deepseek-main.ts'], {
    env: { ...process.env, YUKII_DB: db, YUKII_MCP_CONFIG: '' },
    stdio: 'ignore',
  });
  await browser();
  const runs = store.db.prepare('SELECT id,status,mode FROM runs WHERE session_id=?').all(sid);
  assert.equal(runs.length, 2);
  for (const run of runs) {
    assert.equal(run.status, 'completed');
    assert.equal(run.mode, 'ask');
    const events = store.events(String(run.id), 0).map((e) => e.payload);
    assert.ok(!events.some((p) => p.type === 'tool.start'));
    const tokens = events.filter((p) => p.type === 'model.usage').reduce((n, p) => n + p.totalTokens, 0);
    assert.ok(tokens > 0);
    console.log({ tokens, chunks: events.filter((p) => p.type === 'message.delta').length });
  }
  assert.equal(store.mode(sid).mode, 'default');
} finally {
  if (worker && worker.exitCode === null) {
    worker.kill('SIGTERM');
    await once(worker, 'exit');
  }
  for (const server of [web, host])
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
