// Manual integration test: requires a private en0 address and the desktop LAN port.
import { mkdtempSync, mkdirSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { startLan, rememberedLan } from '../apps/desktop/lan.ts';
import { Store } from '../packages/host/src/store.ts';

const cwd = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'buddy-restart-'));
process.chdir(dir);
mkdirSync('.local', {mode:0o700});
const db = '.local/host.sqlite';
let store = new Store(db);
let lan: Awaited<ReturnType<typeof startLan>> | undefined;
const sid = store.createSession();
async function start() {
  lan = await startLan(store, '');
  for (let i=0;i<50;i++) {
    const state = await lan.manage('list',sid,'');
    if (state.online) return state;
    await wait(100);
  }
  throw Error('LAN_NOT_READY');
}
function session(origin:string, ca:string, code?:string, cookie='') {
  return new Promise<{status?:number,cookie?:string}>((resolve,reject)=>{
    const req = request(origin+(code ? '/pair' : '/session'), {
      ca, agent:false, method:code?'POST':'GET', headers:{origin,cookie,'content-type':'application/json'}
    },res=>{
      res.resume();
      resolve({status:res.statusCode,cookie:res.headers['set-cookie']?.[0].split(';')[0]});
    });
    req.on('error',reject);
    req.setTimeout(5000,()=>req.destroy(Error('TIMEOUT')));
    req.end(code?JSON.stringify({code,name:'fixture'}):undefined);
  });
}
try {
  const {origin} = await start();
  await lan!.manage('lanRemember',sid,'');
  const file = '.local/lan-identity.json';
  assert.equal(statSync(file).mode & 0o777,0o600);
  const ca=JSON.parse(readFileSync(file,'utf8')).cert;
  const {code}=await lan!.manage('invite',sid,'');
  const result=await session(origin,ca,code);
  assert.equal(result.status,200);
  assert.ok(result.cookie);
  const device=(await lan!.manage('list',sid,'')).devices[0];
  await lan!.manage('syncOn',sid,String(device.id));
  lan!.stop();
  lan=undefined;
  store.close();
  store=new Store(db);
  const restored=await start();
  assert.ok(restored.persistent && restored.devices[0].syncNew && !restored.code);
  assert.equal((await session(origin,ca,undefined,result.cookie)).status,200);
  assert.equal((await session(origin,ca,code)).status,403);
  lan!.stop(true);
  lan=undefined;
  assert.ok(!rememberedLan());
  assert.equal(store.db.prepare('SELECT count(*) n FROM paired_devices').get()?.n,0);
  console.log('LAN restart, pinned TLS, device retention and stop passed');
} finally {
  lan?.stop(true);
  store.close();
  process.chdir(cwd);
  rmSync(dir,{recursive:true,force:true});
}
