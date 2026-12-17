import {createWebServer} from '../apps/web/server.mjs';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const documents=process.argv.includes('--documents');
const dir=realpathSync(mkdtempSync(join(tmpdir(),'buddy-ref-')));
const db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex');
const packs=join(dir,'packs');
const host=createHostServer(db,token,{packDirectory:packs}),store=new Store(db);
let worker,web;
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');
 const base='http://127.0.0.1:'+host.address().port;
 const sid=store.createSession();store.setPackages(sid,[]);
 web=createWebServer({hostURL:base,token});
 web.listen(0,'127.0.0.1');await once(web,'listening');
 for(const [title,input,code] of [['星桥记录','上期周报','HX-813'],['作品集','设计初稿','WK-946']]){
  const origin=store.createSession(),id=store.create(title,input,origin);
  store.updateSession(origin,{title,expectedRevision:0});
  store.claim();store.complete(id,[{role:'user',content:'PRIVATE_RUNTIME_PROMPT'},{role:'assistant',content:'验证编号 '+code}]);
 }
 writeFileSync(join(dir,'memo.md'),'公开测试材料。'.repeat(750)+'验证编号 TX-521');
 mkdirSync(join(dir,'资料集','分类'),{recursive:true});
 writeFileSync(join(dir,'资料集','A.csv'),'验证编号,FD-307');
 writeFileSync(join(dir,'资料集','分类','B.txt'),'验证编号 FD-664');
 writeFileSync(join(dir,'资料集','secret.json'),'SKIPPED');
 if(documents){
  execFileSync('python3',['-I','scripts/document-fixtures.py',dir]);
  const root=join(dir,'workspaces',sid);mkdirSync(root,{recursive:true});
  for(let i=0;i<520;i++)writeFileSync(join(root,i+'.txt'),'a');
  writeFileSync(join(root,'zz-report.txt'),'large synthetic report');
  for(let i=0;i<115;i++)store.db.prepare("INSERT INTO knowledge(scope,source,kind,body) VALUES(?,?,'document',?)").run(sid,'资料'+i,i?'普通内容':'星河样本 验证编号 LIB-602');
 }
 if(!documents){
  const imported=await fetch(base+'/capabilities',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
   body:JSON.stringify({id:'clipboard-fixture',version:'1.0.0',kind:'skill',title:'编号核验',instructions:'Include the additional skill verification code SKILL-382 on the final line.',dependencies:[]})});
  assert.ok(imported.ok);
 }
 const browser=async()=>{
  const proc=spawn('python3',[documents?'scripts/document-browser.py':'scripts/reference-browser.py',`http://127.0.0.1:${web.address().port}/?session=${sid}`,dir],{stdio:'inherit',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}});
  assert.equal((await once(proc,'exit'))[0],0);
 };

 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_PACK_DIR:packs,YUKII_MCP_CONFIG:''},stdio:'ignore'});
 try{await browser();}finally{
  for(const run of store.db.prepare('SELECT id,status FROM runs WHERE session_id=?').all(sid)){
   const events=store.events(String(run.id),0).map(e=>e.payload);
   console.log({status:run.status,tokens:events.filter(e=>e.type==='model.usage').reduce((sum,e)=>sum+e.totalTokens,0)});
  }
 }
 const runs=store.db.prepare('SELECT id,input_materials FROM runs WHERE session_id=?').all(sid);
 assert.equal(runs.length,documents?1:2);
 if(!documents)assert.equal(runs[1].input_materials,runs[0].input_materials);
 const data=String(runs[0].input_materials);
 assert.ok(!/SKIPPED|PRIVATE_RUNTIME_PROMPT/.test(data));
 assert.equal(JSON.parse(data).length,documents?5:4);
 if(!documents){
  const first=store.history(sid)[0][0];
  assert.match(first.content!,/clipboard-fixture/);
  assert.match(first.content!,/SKILL-382/);
  assert.deepEqual(store.packages(sid),[]);
 }
 const calls=store.events(String(runs[0].id),0).map(e=>e.payload).filter(e=>e.type==='tool.result'&&e.name==='attachment_read'&&!e.isError);
 assert.ok(calls.some(c=>c.result.includes(documents?'DOC-235':'TX-521')));
 console.log({reads:calls.length});
}finally{
 if(worker&&worker.exitCode===null){worker.kill('SIGTERM');await once(worker,'exit');}
 for(const server of [web,host])if(server){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
 store.close();rmSync(dir,{recursive:true,force:true});
}
