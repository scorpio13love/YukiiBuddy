import '../packages/host/src/private-logs.cjs';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {createWebServer} from '../apps/web/server.mjs';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {mkdtempSync,readdirSync,readFileSync,realpathSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const agent=process.argv.includes('--agent');
const dir=realpathSync(mkdtempSync(join(tmpdir(),'buddy-plan-')));
const db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex');
const host=createHostServer(db,token),store=new Store(db);
let worker,web;
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');
 const base='http://127.0.0.1:'+host.address().port;
 const sid=store.createSession();store.setPackages(sid,[]);
 web=createWebServer({hostURL:base,token});
 web.listen(0,'127.0.0.1');await once(web,'listening');
 const root=workspace(db,sid);
 writeFileSync(join(root,'brief.txt'),'PLAN_7924');
 const browser=async()=>{
  const proc=spawn('python3',['scripts/plan-browser.py',`http://127.0.0.1:${web.address().port}/?session=${sid}`,...(agent?[root]:[])],{stdio:'inherit',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}});
  assert.equal((await once(proc,'exit'))[0],0);
 };

 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_MCP_CONFIG:''},stdio:'ignore'});
 await browser();
 const runs=store.db.prepare('SELECT id,mode,status,goal_id FROM runs WHERE session_id=? ORDER BY rowid').all(sid);
 if(agent){
  assert.deepEqual(runs.slice(0,3).map(r=>r.mode),['plan','plan','plan']);
  assert.ok(runs.length>3&&runs.slice(3).every(r=>r.goal_id));
  assert.equal(store.goal(sid)?.status,'complete');
 }else assert.deepEqual(runs.map(r=>r.mode),['plan','plan','default']);
 const executionTools:string[]=[];
 for(const run of runs){
  const events=store.db.prepare('SELECT body FROM events WHERE run_id=? ORDER BY seq').all(run.id)
    .map(row=>JSON.parse(String(row.body)).payload);
  const tools=events.filter(e=>e.type==='tool.start').map(e=>e.name);
  const tokens=events.filter(e=>e.type==='model.usage').reduce((sum,e)=>sum+e.totalTokens,0);
  console.log({mode:run.mode,toolCount:tools.length,tokens});
  assert.equal(run.status,'completed');
  if(run.mode==='plan')assert.ok(tools.every(t=>['enter_plan_mode','read','grep','glob','conversation_read','conversation_search','submit_plan','request_user_input'].includes(t)));
  else executionTools.push(...tools);
 }
 assert.ok(executionTools.includes('write')&&executionTools.lastIndexOf('read')>executionTools.indexOf('write'));
 const file=agent?'delivery.txt':'final.txt';
 assert.equal(readFileSync(join(root,file),'utf8').trim(),'PLAN_7924');
 assert.deepEqual(readdirSync(root).sort(),['brief.txt',file]);
}finally{
 if(worker&&worker.exitCode===null){worker.kill('SIGTERM');await once(worker,'exit');}
 for(const server of [web,host])if(server){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
 store.close();rmSync(dir,{recursive:true,force:true});
}
