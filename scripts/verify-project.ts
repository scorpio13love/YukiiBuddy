import {createWebServer} from '../apps/web/server.mjs';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {mkdtempSync,mkdirSync,readFileSync,realpathSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const dir=realpathSync(mkdtempSync(join(tmpdir(),'buddy-project-')));
const project=join(dir,'Demo Project'),db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex');
mkdirSync(project);writeFileSync(join(project,'source.txt'),'BUDDY_509');
const host=createHostServer(db,token,{chooseProject:async()=>project}),store=new Store(db);
const signal=AbortSignal.timeout(180000);
let worker,web;
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');
 const base='http://127.0.0.1:'+host.address().port;
 const sid=store.createSession();store.setPackages(sid,[]);
 web=createWebServer({hostURL:base,token});
 web.listen(0,'127.0.0.1');await once(web,'listening');
 const browser=async action=>{
  const proc=spawn('python3',['scripts/project-browser.py',`http://127.0.0.1:${web.address().port}/?session=${sid}`,action],{stdio:'inherit',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}});
  assert.equal((await once(proc,'exit'))[0],0);
 };
 await browser('choose');
 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_MCP_CONFIG:''},stdio:'ignore'});
 const response=await fetch(base+'/sessions/'+sid+'/turns',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({text:'请先使用 read 读取 source.txt，再用 bash 执行精确命令 pwd（前台），用 write 将原文写入 report.txt，最后用 read 回读。不要执行其他命令。',commandId:randomUUID(),expectedPermissionRevision:1}),signal});
 assert.ok(response.ok);
 const {runId}=await response.json();
 while(['queued','running'].includes(store.status(runId))){signal.throwIfAborted();await new Promise(r=>setTimeout(r,100));}
 assert.equal(store.status(runId),'completed');
 const events=store.events(runId,0).map(e=>e.payload);
 assert.ok(events.some(e=>e.type==='tool.result'&&e.result.includes(project)),'pwd did not return project');
 assert.equal(readFileSync(join(project,'report.txt'),'utf8').trim(),'BUDDY_509');
 console.log({tokens:events.filter(e=>e.type==='model.usage').reduce((n,e)=>n+e.totalTokens,0)});
 await browser('reset');
 assert.equal(readFileSync(join(project,'report.txt'),'utf8').trim(),'BUDDY_509');
 console.log('Two browser contexts, preview, project read/write, pwd and reset passed');
}finally{
 if(worker&&worker.exitCode===null){worker.kill('SIGTERM');await once(worker,'exit');}
 for(const server of [web,host])if(server){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
 store.close();rmSync(dir,{recursive:true,force:true});
}
