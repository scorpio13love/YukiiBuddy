import {Store} from '../packages/host/src/store.ts';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {applySessionEvent,createSessionProjection} from '../packages/client/src/session-stream.ts';

const dir=mkdtempSync(join(tmpdir(),'buddy-restart-')),db=join(dir,'host.sqlite');
const s=new Store(db),sid=s.createSession();
s.setPackages(sid,[]);
const start=()=>spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_MCP_CONFIG:''},stdio:'ignore'});
let child=start();
const id=s.create('partial','直接逐行输出从 1 到 200 的整数，每行只有一个阿拉伯数字，不要标题、代码块或工具。',sid);
const read=()=>s.db.prepare('SELECT body FROM events WHERE run_id=? ORDER BY seq').all(id).map(r=>JSON.parse(String(r.body)).payload);
const body=()=>read().filter(p=>p.type==='message.delta').map(p=>p.text).join('');
const until=async(fn:()=>boolean)=>{
 const deadline=Date.now()+80000;
 while(!fn()){
  if(Date.now()>deadline||['failed','needs_reconciliation'].includes(s.status(id)!))throw Error('STOPPED '+s.status(id)+' '+read().find(p=>p.type==='run.error')?.code);
  await delay(5);
 }
};
try{
 await until(()=>body().length>=75);
 const exit=once(child,'exit');child.kill('SIGKILL');await exit;
 const prefix=body();
 assert.equal(s.status(id),'running');assert.ok(prefix.length>0);
 child=start();await until(()=>s.status(id)==='completed');
 const text=body(),lines=text.trim().split('\n');
 console.log({prefixChars:prefix.length,lines:lines.length,tokens:read().filter(p=>p.type==='model.usage').reduce((n,p)=>n+p.totalTokens,0)});
 assert.ok(text.startsWith(prefix)&&text.length>prefix.length);
 assert.ok(lines.length===200&&lines.every((line,i)=>line.trim()===String(i+1)));
 assert.equal(read().filter(p=>p.type==='turn/start').length,1);
 assert.equal(read().filter(p=>p.type==='run.status'&&p.status==='running').length,2);
 assert.ok(s.history(sid)[0].at(-1)!.content===text);
 const view=createSessionProjection(sid);
 for(;;){const page=s.sessionEvents(sid,view.seq);if(!page.length)break;for(const e of page)applySessionEvent(view,e);}
 assert.ok(view.runs[0].blocks.length===1&&view.runs[0].blocks[0].text===text);
}finally{
 if(child.exitCode===null&&!child.signalCode){const exit=once(child,'exit');child.kill('SIGTERM');await exit;}
 s.close();rmSync(dir,{recursive:true,force:true});
}
