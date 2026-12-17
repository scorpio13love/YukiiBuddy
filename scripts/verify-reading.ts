import {importSkill} from '../packages/capabilities/src/skill-import.ts';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {createWebServer} from '../apps/web/server.mjs';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {inspectOffice} from '../packages/host/src/office.ts';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';

const dir=realpathSync(mkdtempSync(join(tmpdir(),'buddy-reader-')));
const db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex');
const skill=process.argv.includes('--skill');
const packs=join(dir,'packs');
const host=createHostServer(db,token,{packDirectory:packs}),store=new Store(db);
let worker,web;
try{
 host.listen(0,'127.0.0.1');await once(host,'listening');
 const base='http://127.0.0.1:'+host.address().port;
 const sid=store.createSession();store.setPackages(sid,[]);
 web=createWebServer({hostURL:base,token});
 web.listen(0,'127.0.0.1');await once(web,'listening');
 const root=workspace(db,sid);
 writeFileSync(join(root,'sample.csv'),'地点,数量\n"上海,浦东",42');
 writeFileSync(join(root,'safety.md'),'<script>alert(1)</script>\n![test](https://example.org/hidden) [bad](javascript:alert(1))');
 writeFileSync(join(root,'pixel.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
 const create=skill||process.argv.includes('--create');
 if(skill){
  const source=join(dir,'skill');
  for(const folder of ['scripts','assets'])mkdirSync(join(source,folder),{recursive:true});
  writeFileSync(join(source,'SKILL.md'),`---
name: notice-kit
description: 用指定模板制作读书会通知
---
模板的生成器是 scripts/notice.py。它接受一个参数（输出 docx 文件的相对路径），活动地点和编号来自包内资源。`);
  writeFileSync(join(source,'assets/notice.txt'),'春季读书会 · 银杏厅 · GH-7391');
  writeFileSync(join(source,'scripts/notice.py'),`import sys
from pathlib import Path
from docx import Document
doc = Document()
doc.add_heading((Path(__file__).parent.parent/'assets/notice.txt').read_text(), 0)
doc.save(sys.argv[1])
`);
  importSkill(source,packs);
 }
 if(create){
  if(!process.env.DEEPSEEK_API_KEY)throw Error('DEEPSEEK_API_KEY required');
  store.setPermission(sid,'allow',store.permission(sid).revision);
  store.setPackages(sid,skill?[{id:'notice-kit',version:'1.0.0'}]:['pptx','docx','xlsx'].map(ext=>({id:'office-'+ext,version:'1.0.0'})));
 }
 const office=process.argv.includes('--office');
 if(office){
  execFileSync('python3',['-I','scripts/document-fixtures.py',root,'--long']);
  store.setPackages(sid,[{id:'office-xlsx',version:'1.0.0'}]);
 }
 const browser=async()=>{
  const proc=spawn('python3',[create?'scripts/office-create-browser.py':office?'scripts/office-browser.py':'scripts/reading-browser.py',`http://127.0.0.1:${web.address().port}/?session=${sid}`,...(skill?['--skill']:[])],{stdio:'inherit',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR}});
  assert.equal((await once(proc,'exit'))[0],0);
 };

 worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db,YUKII_PACK_DIR:packs,YUKII_MCP_CONFIG:''},stdio:'ignore'});
 try{await browser();}finally{
  for(const run of store.db.prepare('SELECT id,status FROM runs WHERE session_id=?').all(sid)){
   const events=store.events(String(run.id),0).map(e=>e.payload);
   console.log({status:run.status,tokens:events.filter(e=>e.type==='model.usage').reduce((sum,e)=>sum+e.totalTokens,0)});
  }
 }
 if(create){
  const runs=store.db.prepare('SELECT id,status FROM runs WHERE session_id=?').all(sid);
  assert.equal(runs.length,skill?1:3);
  if(skill)assert.ok(store.events(String(runs[0].id),0).some(e=>e.payload.type==='tool.result'&&e.payload.name==='skill_unpack'&&!e.payload.isError));
  for(const run of runs){
   assert.equal(run.status,'completed');
   assert.ok(store.events(String(run.id),0).some(e=>e.payload.type==='model.usage' && e.payload.model.includes('deepseek')));
  }
 }else if(office){
  const cell=async(file:string)=>(await inspectOffice(file,readFileSync(join(root,file)))).rows.find(r=>r.key==='s2:B4')?.text;
  assert.equal(await cell('summary.xlsx'),'XLS-369');
  assert.equal(await cell('summary-v2.xlsx'),'XLS-731');
  const events=store.db.prepare('SELECT id FROM runs WHERE session_id=?').all(sid).flatMap(r=>store.events(String(r.id),0).map(e=>e.payload));
  assert.ok(events.filter(e=>e.type==='tool.result'&&e.name==='office_read'&&!e.isError).length>=2);
  for(const name of ['office_read','office_save_version','office_create_xlsx'])assert.ok(events.some(e=>e.type==='tool.result'&&e.name===name&&!e.isError));
 }else{
 const code=readFileSync(join(root,'weekly.md'),'utf8').match(/ZQ[A-Za-z0-9]{4}/)?.[0];
 assert.ok(code);
 assert.equal(store.listSessions(code).length,1);
 }
}finally{
 if(worker&&worker.exitCode===null){worker.kill('SIGTERM');await once(worker,'exit');}
 for(const server of [web,host])if(server){server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
 store.close();rmSync(dir,{recursive:true,force:true});
}
