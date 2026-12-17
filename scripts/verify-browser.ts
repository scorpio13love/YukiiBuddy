import { superviseRuntime } from '../packages/host/src/runtime-supervisor.ts';
import { createServer } from 'node:http';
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

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-browser-')));
const db = join(dir, 'host.sqlite'),
  token = randomBytes(32).toString('hex');
const host = createHostServer(db, token, { inbound: [], mcpConfig: '' }),
  store = new Store(db);
const fixture = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' });
  res.end(`<!DOCTYPE html><title>库存查询</title><body style="padding:60px"><h1>库存查询</h1>
 <input placeholder="产品编号"><button onclick="document.querySelector('p').textContent=document.querySelector('input').value==='A42'?'库存编码 YK7319':'无匹配'">查询</button><p></p><div style="height:40px;width:40px;animation:pulse 1s infinite alternate"></div><style>@keyframes pulse{from{background:black}to{background:white}}</style></body>`);
});
let worker, web;
try {
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const origin = 'http://127.0.0.1:' + fixture.address().port;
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
      ['scripts/browser-steps.py', `http://127.0.0.1:${web.address().port}/?session=${sid}`, origin],
      {
        stdio: 'inherit',
        env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
      },
    );
    assert.equal((await once(proc, 'exit'))[0], 0);
  };

  worker = superviseRuntime({
    entry: 'apps/agent-runtime/src/deepseek-main.ts',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: dir,
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      YUKII_BROWSER_FIXTURE: origin,
      YUKII_DB: db,
      YUKII_MCP_CONFIG: '',
    },
  });

  await browser();
  const runs = store.db.prepare('SELECT id,status,mode FROM runs WHERE session_id=?').all(sid);
  assert.deepEqual(runs.map((r) => r.status).sort(), ['cancelled', 'completed']);
  for (const run of runs) {
    const response = await fetch(base + '/sessions/' + sid + '/browser/' + run.id + '/frame', {
      headers: { authorization: 'Bearer ' + token },
    });
    assert.equal(response.status, 404);
    const done = run.status === 'completed';
    assert.equal(run.mode, 'default');
    const events = store.events(String(run.id), 0).map((e) => e.payload);
    assert.ok(events.filter((p) => p.type === 'connector.attachments').length >= (done ? 3 : 1));
    assert.equal(events.filter((p) => p.type === 'tool.approval.requested').length, done ? 2 : 1);
    assert.ok(events.filter((p) => p.type === 'tool.start').every((p) => p.name === 'browser'));
    const tokens = events.filter((p) => p.type === 'model.usage').reduce((n, p) => n + p.totalTokens, 0);
    assert.ok(tokens > 0);
    console.log({ tokens, chunks: events.filter((p) => p.type === 'message.delta').length });
  }
  assert.equal(store.mode(sid).mode, 'default');
} finally {
  if (worker && worker.child.exitCode === null) {
    const exit = once(worker.child, 'exit');
    worker.stop();
    await exit;
  }
  for (const server of [web, host, fixture])
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
