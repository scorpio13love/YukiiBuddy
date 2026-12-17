import {MemoryCandidates} from '../packages/context/src/memory-candidates.ts';
// Run the actual Host and Web gateway with a deterministic streaming producer.
import {createWebServer} from '../apps/web/server.mjs';
import {createHostServer} from '../apps/api/src/server.ts';
import {Store} from '../packages/host/src/store.ts';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';

const dir=mkdtempSync(join(tmpdir(),'buddy-web-'));
const db=join(dir,'host.sqlite'),token=randomBytes(32).toString('hex');
const store=new Store(db),host=createHostServer(db,token,{mcpConfig:''});
let web,child;
try{
  host.listen(0,'127.0.0.1'); await once(host,'listening');
  const sid=store.createSession();
  writeFileSync(join(workspace(db,sid),'notes.txt'),'摘录一\n摘录二\n忽略内容'+'x'.repeat(4200));
  const office = process.env.YUKII_TEST_OFFICE === '1';
  const layout = office && process.env.YUKII_TEST_LAYOUT === '1';
  if (office) execFileSync('python3',['-I','scripts/document-fixtures.py',workspace(db,sid),'--preview',...(layout?['--layout']:[])]);
  const article = [
    '# 案例', '第一**份**报告 [v1]', '~~~md\n## 示例代码\n~~~',
    '## **复盘**', '正文\n\n'.repeat(40), '## 复盘', '正文\n\n'.repeat(40), '第二份报告 [v1]',
  ].join('\n\n');
  for (let i=0;i<32;i++) writeFileSync(join(workspace(db,sid),'demo-'+i+'.md'),i===0?article:'示例');
  web=createWebServer({hostURL:'http://127.0.0.1:'+host.address().port,token});
  web.listen(0,'127.0.0.1'); await once(web,'listening');
  child=spawn('python3',['scripts/web-browser.py',`http://127.0.0.1:${web.address().port}/?session=${sid}`],{
    stdio:['ignore','pipe','inherit'],env:{YUKII_TEST_LAYOUT:layout?'1':'0',YUKII_TEST_OFFICE:office?'1':'0',UPDATE_WEB_SNAPSHOTS:process.env.UPDATE_WEB_SNAPSHOTS,PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:dir},timeout:layout?150000:45000
  });
  const exit=once(child,'exit');
  await Promise.race([once(child.stdout,'data'),exit.then(()=>{throw Error('Browser failed before stream')})]);
  const id=store.claim()?.id;
  assert.ok(id);
  store.emit(id,{type:'tool.start',callId:'lookup',name:'read'});
  store.emit(id,{type:'tool.result',callId:'lookup',name:'read',result:'示例文件不存在',isError:true});
  let content='';
  for(let i=0;i<100;i++){
    if (i===6) {
      for (const name of ['bash','edit']) {
        store.emit(id,{type:'tool.start',callId:name,name});
        const result=JSON.stringify({ok:true,value:name==='bash'?{status:'completed',exitCode:0,artifacts:['notes.txt','demo-0.md']}:{path:'notes.txt'}});
        store.emit(id,{type:'tool.result',callId:name,name,result,isError:false});
      }
    }
    const text=i===0?'开始':i===99?'结束':'流'.repeat(60);
    store.emit(id,{type:'message.delta',messageId:'reply',text});
    content+=text;
    await wait(15);
  }
  store.complete(id,[{role:'user',content:'开始测试'},{role:'assistant',content}]);
  assert.equal((await exit)[0],0);
  const queued=store.db.prepare("SELECT input FROM runs WHERE status='queued' AND session_id=?").all(sid);
  const cellQuote = office ? '> summary.xlsx\n> 结果 · B5 [s2:B5]\n> 0.875\n\n' : '';
  const scanQuote = layout ? '> scan.pdf\n> 第 1 页 · 文字识别\n> INVOICE 73591\n\n' : '';
  assert.deepEqual(queued.map(r=>String(r.input).trimEnd()),['未发送的草稿\n\n> YukiiBuddy 回复\n> 开始\n\n'+cellQuote+scanQuote+'> notes.txt\n> 摘录一\n> 摘录二']);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM runs WHERE status='queued' AND mode='ask' AND session_id<>?").get(sid)?.n,1);
  console.log('Dual Web streaming, draft focus, replay and navigation passed');
  const sessionId=store.createSession();
  for(let revision=1;revision<=32;revision++) {
    store.goals.save({sessionId,id:'test',revision:revision-1,epoch:1,text:`<b>目标 ${revision}</b>`,status:'paused',
      reason:'user_paused',maxTurns:3,turns:0,tokens:0,deadline:0,owner:null,updatedAt:0});
  }
  new MemoryCandidates(store.db).stage(sessionId,'fixture',[{source:'格式',body:'请用短句',evidence:'请用短句'}]);
  child=spawn('python3',['scripts/dialog-browser.py',`http://127.0.0.1:${web.address().port}/?session=${sessionId}`],{
    stdio:'inherit',env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:dir},timeout:35000
  });
  assert.equal((await once(child,'exit'))[0],0);
}finally{
  if(child?.exitCode===null)child.kill();
  for(const server of [web,host])if(server){server.closeAllConnections();server.close();}
  store.close();
  rmSync(dir,{recursive:true,force:true});
}
