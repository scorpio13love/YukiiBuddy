import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocket} from 'ws';

const dir=mkdtempSync(join(tmpdir(),'buddy-node-'));
const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
const probe=createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const address=probe.address();
assert.ok(address && typeof address!=='string');
const origin='https://127.0.0.1:'+address.port;
probe.close();
await once(probe,'close');
const env={PATH:process.env.PATH,HOME:dir,TMPDIR:dir,PORT:'0',WEB_PORT:'0',CATALOG_PORT:'0',
  YUKII_DB:join(dir,'host.sqlite'),YUKII_CATALOG_DB:join(dir,'catalog.sqlite'),
  YUKII_MOBILE_ORIGIN:origin,YUKII_MOBILE_CERT:cert,YUKII_MOBILE_KEY:key};
const admin=(...args:string[])=>execFileSync(process.execPath,['apps/gateway/nodes.ts',...args],{env,encoding:'utf8'});
const status=()=>JSON.parse(admin('list'))[0];
const children=new Set<ReturnType<typeof spawn>>();
function launch(file:string,args:string[],environment:NodeJS.ProcessEnv) {
  const child=spawn(process.execPath,[file,...args],{env:environment,stdio:['pipe','pipe','inherit']});
  children.add(child);
  child.once('exit',()=>children.delete(child));
  return child;
}
async function until(fn:()=>boolean,limit=15000){
  const end=Date.now()+limit;
  while(!fn()){
    if(Date.now()>=end)throw Error('CHECK_TIMEOUT');
    await delay(250);
  }
}
async function gateway(){
  const child=launch('apps/gateway/main.ts',[],env);
  await once(child.stdout,'data',{signal:AbortSignal.timeout(10000)});
  return child;
}
async function rejected(path:string,token:string,expected:number){
  const ws=new WebSocket(origin.replace('https:','wss:')+path,{ca:readFileSync(cert),headers:{authorization:'Bearer '+token}});
  ws.on('error',()=>{});
  const [,response]=await once(ws,'unexpected-response',{signal:AbortSignal.timeout(5000)});
  response.resume();
  ws.terminate();
  assert.equal(response.statusCode,expected);
}
try{
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,
    '-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-days','1'],{stdio:'ignore'});
  const first=await gateway();
  const invitation=admin('invite','Fixture');
  assert.equal(status().status,'pending');
  const nodeEnv={YUKII_NODE_READ_ROOT:mkdtempSync(join(dir,'share-')),PATH:process.env.PATH,HOME:dir,NODE_EXTRA_CA_CERTS:cert};
  const node=launch('apps/execution-node/main.ts',['--pair'],nodeEnv);
  let log='';
  node.stdout.on('data',chunk=>{log+=chunk;});
  node.stdin.end(invitation);
  await until(()=>log.includes('节点在线'));
  const path=join(dir,'.yukiibuddy','nodes','default.json');
  if(process.platform!=='win32')assert.equal(statSync(path).mode&0o777,0o600);
  const saved=JSON.parse(readFileSync(path,'utf8'));
  assert.equal(status().status,'online');
  assert.equal(status().id,saved.id);
  assert.ok(saved.token!==JSON.parse(invitation).token);
  await rejected('/node/enroll',JSON.parse(invitation).token,401);
  await rejected('/node/connect',saved.token,409);
  await rejected('/node/connect',JSON.parse(invitation).token,401);
  const seen=status().seen;
  await until(()=>status().seen>seen);
  const exit=once(first,'exit');
  first.kill();
  await exit;
  await until(()=>log.includes('节点离线'));
  assert.equal(status().status,'offline');
  await gateway();
  await until(()=>log.split('节点在线').length===3);
  assert.equal(status().status,'online');
  const stopped=once(node,'exit');
  node.kill();
  await stopped;
  await until(()=>status().status==='offline');
  const replaced=launch('apps/execution-node/main.ts',[],{...nodeEnv,YUKII_NODE_READ_ROOT:mkdtempSync(join(dir,'other-'))});
  assert.equal((await once(replaced,'exit',{signal:AbortSignal.timeout(5000)}))[0],1);
  const resumed=launch('apps/execution-node/main.ts',[],nodeEnv);
  await until(()=>status().status==='online');
  const ended=once(resumed,'exit',{signal:AbortSignal.timeout(20000)});
  admin('revoke',saved.id);
  assert.equal((await ended)[0],1);
  assert.ok(!log.includes(saved.token));
  assert.equal(status(),undefined);
  await rejected('/node/connect',saved.token,401);
  console.log('Node enrollment, heartbeat, reconnect, duplicate rejection and revocation passed');
} finally {
  await Promise.all([...children].map(async child=>{
    const exit=once(child,'exit');
    child.kill();
    await exit;
  }));
  rmSync(dir,{recursive:true,force:true});
}
