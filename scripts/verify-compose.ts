import {sseData} from '../packages/models/src/deepseek.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';

// Isolate both the Compose project and its secrets from a running personal workspace.
const project = 'buddy-check-' + randomUUID();
const probe = createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const address = probe.address();
assert.ok(address && typeof address !== 'string');
const origin = 'http://127.0.0.1:' + address.port;
probe.close();
await once(probe,'close');
function compose(args:string[], input?:Buffer) {
  return execFileSync('docker',['compose','--env-file','/dev/null','-p',project,...args],{
    env:{...process.env,WEB_PORT:String(address.port),DEEPSEEK_API_KEY:''},
    input,stdio:['pipe','pipe','inherit'],maxBuffer:32*1024*1024
  });
}
const up = () => compose(['up','-d','--wait','--wait-timeout','60','--force-recreate']);
const exec = (...args:string[]) => compose(['exec','-T','gateway',...args]).toString();
const archive = ['run','--rm','-T','--no-deps','gateway','tar','-C','/app/.local'];
const sessions = origin+'/api/sessions';
// Each recreation replaces the TCP listener. Never reuse a previous container's pool.
const headers = {connection:'close'};
try {
  compose(['build']);
  up();
  assert.equal(exec('id','-u').trim(),'1000');
  exec('python3','-I','-c','import openpyxl, pptx, pypdf, pypdfium2');
  assert.equal((await fetch(origin+'/app.js',{headers})).status,200);
  assert.equal((await fetch(sessions,{headers:{...headers,origin:'https://other.example'}})).status,403);
  const response = await fetch(sessions,{method:'POST',headers:{...headers,origin,'content-type':'application/json'},body:'{}'});
  assert.ok(response.ok);
  const {sessionId} = await response.json();
  assert.match(sessionId,/^[a-f0-9-]{36}$/);
  const dir = '.local/workspaces/'+sessionId;
  exec('mkdir','-p',dir);
  exec('node','-e',"require('fs').writeFileSync(process.argv[1],'fixture')",dir+'/report.txt');
  async function verify() {
    assert.ok((await (await fetch(sessions,{headers})).text()).includes(sessionId));
    assert.equal(exec('cat',dir+'/report.txt'),'fixture');
  }
  up();
  await verify();
  compose(['stop']);
  const backup = compose([...archive,'-czf','-','.']);
  compose(['down','-v']);
  compose([...archive,'-xzf','-'],backup);
  up();
  await verify();
  // A live Host alone cannot consume runs. Verify the Runtime without sending any data.
  const turn = await fetch(sessions+'/'+sessionId+'/turns',{
    method:'POST',headers:{...headers,origin,'content-type':'application/json'},
    body:JSON.stringify({commandId:randomUUID(),text:'fixture'})
  });
  assert.ok(turn.ok);
  const stream = await fetch(sessions+'/'+sessionId+'/events',{headers,signal:AbortSignal.timeout(15000)});
  assert.ok(stream.ok && stream.body);
  let missing = false;
  for await (const data of sseData(stream.body)) {
    const {event} = JSON.parse(data);
    if(event.payload.code==='MODEL_CONFIG_MISSING') missing = true;
    if(event.payload.type==='run.status' && event.payload.status==='failed') break;
  }
  assert.ok(missing,'Runtime must report missing model configuration');
  console.log('Compose startup, recreation, clean-volume restore and workspace checks passed');
} finally {
  compose(['down','-v','--rmi','local']);
}
