import { superviseRuntime } from '../packages/host/src/runtime-supervisor.ts';
import { writeFileSync, readFileSync } from 'node:fs';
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

const ax = process.argv.includes('--ax');
const fusion = process.argv.includes('--fusion');
const liveVision = fusion || process.argv.includes('--deepseek-vision');
const vision = liveVision || process.argv.includes('--vision');
if (liveVision) assert.ok(process.env.DEEPSEEK_API_KEY);
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'buddy-computer-')));
const db = join(dir, 'host.sqlite'),
  token = randomBytes(32).toString('hex');
const host = createHostServer(db, token, { inbound: [], mcpConfig: '' }),
  store = new Store(db);
const file = join(dir, 'lease'),
  binary = join(dir, 'device');
writeFileSync(
  binary,
  `#!/usr/bin/env python3
import json,sys,pathlib
body=json.load(sys.stdin)
if body['name']=='capabilities':
 print(json.dumps(dict(ok=True,value=dict(accessibility=True,target_pid=42,bundle_id='test.editor'))))
else:
 if body['name']=='computer_click':
  x,y=body['args']['x'],body['args']['y']
  if ${fusion?'True':'False'} and not pathlib.Path(__file__.removesuffix('-input')+'.calls').exists():
   assert (x,y)==(187,143)
  else:
   assert ((x-387)**2+(y-93)**2<=32**2) if ${liveVision?'True':'False'} else (x,y)==(287,143)
 assert pathlib.Path(body['fence_file']).read_text()==body['generation']
 with open(__file__.removesuffix('-input')+'.calls','a') as f: print(body['name'],file=f)
 print(json.dumps(dict(ok=True,value=dict(executed=True))))
`,
  { mode: 0o700 },
);
writeFileSync(binary + '-input', readFileSync(binary), { mode: 0o700 });
writeFileSync(binary + '-observe', `#!/usr/bin/env python3
import json, pathlib, sys
body=json.load(sys.stdin)
if ${fusion?'True':'False'}:
 calls=pathlib.Path(__file__.replace('-observe','.calls'))
 step=len(calls.read_text().splitlines()) if calls.exists() else 0
 value=dict(window=12,bounds=[87,43,401,201],launch=42,lines=[],controls=[
  dict(name='启用预览',role='AXCheckBox',bounds=[167,123,40,40],focused=False,selected=step>0)])
 if body.get('visual'):
  if body.get('check'):
   value=True
  else:
   assert body.get('includeControls')
   image=['option.jpg','before.jpg','after.jpg'][step]
   value.update(thumbnail='A'*32768,jpeg=pathlib.Path(__file__).with_name(image).read_text())
 print(json.dumps(dict(ok=True,value=value)))
 sys.exit()
if body.get('visual'):
 assert ${vision?'True':'False'}
 done=pathlib.Path(__file__.replace('-observe','.calls')).exists()
 value=True if body.get('check') else dict(thumbnail="A"*32768,window=12,bounds=[87,43,401,201],jpeg='/9j/fixture'+('3' if done else '1'))
 if ${liveVision?'True':'False'} and not body.get('check'):
  value['jpeg']=pathlib.Path(__file__).with_name('after.jpg' if done else 'before.jpg').read_text()
 print(json.dumps(dict(ok=True,value=value)))
 sys.exit()
done = pathlib.Path(__file__.replace('-observe','.calls')).exists() and 'computer_type' in pathlib.Path(__file__.replace('-observe','.calls')).read_text()
if ${ax?'True':'False'}:
 clicked=pathlib.Path(__file__.replace('-observe','.calls')).exists()
 # Move once between observation and preflight. Only the new center may be clicked.
 marker=pathlib.Path(__file__+'.seen')
 left=237 if marker.exists() else 137
 marker.touch()
 controls=[dict(role='AXTextField',name='标题输入框',bounds=[left,128,100,30],focused=clicked)]
 print(json.dumps(dict(ok=True,value=dict(window=7,launch=22,bounds=[10,10,500,300],controls=controls,lines=[dict(text='状态码 85491')] if done and body.get('includeText') else []))))
 sys.exit()
print(json.dumps(dict(ok=True,value=[dict(text='状态码 85491' if done else '标题输入框', x=287, y=143)])))
`, {mode:0o700});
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
      ['scripts/computer-steps.py', `http://127.0.0.1:${web.address().port}/?session=${sid}`, file, fusion?'fusion':liveVision?'live':vision?'vision':ax?'ax':'ocr'],
      {
        stdio: 'inherit',
        env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
      },
    );
    assert.equal((await once(proc, 'exit'))[0], 0);
  };

  worker = superviseRuntime({
    entry: vision && !liveVision?'scripts/vision-fixture.ts':'apps/agent-runtime/src/deepseek-main.ts',
    onLaunch(child) {
      if (liveVision) child.send({type:'model-config',config:{provider:'deepseek',model:'deepseek-flash',
        apiKey:process.env.DEEPSEEK_API_KEY,baseUrl:'https://api.deepseek.com',visionId:'visual-test'}});
      else if (vision) child.send({type:'model-config',config:{provider:'openai',model:'gpt-fixture',
        apiKey:'fixture',baseUrl:'https://api.openai.com/v1',visionId:'visual-test'}});
    },
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: dir,
      YUKII_DESKTOP_MODELS: vision?'1':'0',
      DEEPSEEK_API_KEY: vision?undefined:process.env.DEEPSEEK_API_KEY,
      YUKII_DEVICE_LEASE: file,
      YUKII_DEVICE_BINARY: binary,
      YUKII_DB: db,
      YUKII_MCP_CONFIG: '',
    },
  });

  await browser();
  const runs = store.db.prepare('SELECT id,status,mode FROM runs WHERE session_id=?').all(sid);
  assert.deepEqual(
    runs.map((r) => r.status),
    ['completed'],
  );
  assert.equal(readFileSync(binary + '.calls', 'utf8').trim(), fusion?'computer_click\ncomputer_click':vision?'computer_click':'computer_click\ncomputer_type');
  for (const run of runs) {
    const events = store.events(String(run.id), 0).map((e) => e.payload);
    assert.equal(events.filter((p) => p.type === 'tool.approval.requested').length, 0);
    assert.ok(!events.some((p) => p.type === 'connector.attachments'));
    assert.ok(events.filter((p) => p.type === 'tool.start').every((p) => p.name === 'computer'));
    assert.doesNotMatch(JSON.stringify(events), /fixture[13]|thumbnail|A{512}|data:image|visual-test|\/9j\//);
    const tokens = events.filter((p) => p.type === 'model.usage').reduce((n, p) => n + p.totalTokens, 0);
    if (fusion) {
      assert.ok(events.some(e=>e.type==='tool.result' && e.result.includes('已选中')));
      assert.doesNotMatch(JSON.stringify(events), /AXCheckBox/);
    }
    if (ax) {
      assert.ok(events.some(e=>e.type==='tool.result' && e.result.includes('已聚焦')));
      assert.equal(events.filter(e=>e.type==='tool.result' && e.result.includes('DEVICE_REINSPECT_REQUIRED')).length,1);
      assert.doesNotMatch(JSON.stringify(events),/AXTextField/);
    }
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
  for (const server of [web, host])
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
