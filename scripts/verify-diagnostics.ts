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

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-diagnostics-')));
const db = join(dir, 'host.sqlite'),
  token = randomBytes(32).toString('hex');
const host = createHostServer(db, token),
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
      ['scripts/diagnostic-browser.py', `http://127.0.0.1:${web.address().port}/?session=${sid}`],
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
  const runs = store.db.prepare('SELECT id,mode,status FROM runs WHERE session_id=? ORDER BY rowid').all(sid);
  assert.equal(runs.length, 1);
  const events = store.events(String(runs[0].id), 0).map((e) => e.payload);
  const tools = events.filter((e) => e.type === 'tool.result');
  assert.ok(tools.some((e) => e.name === 'read' && e.isError));
  assert.ok(events.filter((e) => e.type === 'model.usage').length >= 2);
  const tokens = events.filter((e) => e.type === 'model.usage').reduce((sum, e) => sum + e.totalTokens, 0);
  const chunks = events.filter((e) => e.type === 'message.delta');
  console.log({
    calls: events.filter((e) => e.type === 'model.usage').length,
    tokens,
    chunks: chunks.length,
    status: runs[0].status,
  });
  assert.equal(runs[0].status, 'completed');
  assert.ok(tokens > 0 && chunks.length > 0);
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
