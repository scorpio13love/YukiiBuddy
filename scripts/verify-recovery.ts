import {Store} from '../packages/host/src/store.ts';
import {KnowledgeStore} from '../packages/context/src/index.ts';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtempSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
const dir=mkdtempSync(join(tmpdir(),'buddy-safe-')),db=join(dir,'host.sqlite');
const s=new Store(db),k=new KnowledgeStore(db),sid=s.createSession();
s.setPackages(sid,[]);
const file=join(workspace(db,sid),'sample.txt');
writeFileSync(file,'synthetic');
let child;
async function stop(){
 if(!child||child.exitCode!==null||child.signalCode)return;
 const exit=once(child,'exit');child.kill('SIGTERM');await exit;
}
async function wait(id,status){
 const deadline=Date.now()+60000;
 while(s.status(id)!==status){
  if(Date.now()>deadline||['failed','needs_reconciliation','completed'].includes(s.status(id)))throw Error('Unexpected '+s.status(id)+' '+s.events(id,0).find(e=>e.payload.type==='run.error')?.payload.code);
  await delay(25);
 }
}
try{
 s.acquireRuntime('fixture');
 const recovery=s.create('restart','只回复 RESUMED_OK',sid);s.claim();
 s.saveModel(recovery,{beforeModel:true,context:[],transcript:[{role:'user',content:'只回复 RESUMED_OK'}],step:0,callIndex:0,approvalId:'',schemas:[]},[]);
 s.releaseRuntime();
 child=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{env:{...process.env,YUKII_DB:db},stdio:'ignore'});
 await wait(recovery,'completed');
 assert.ok(s.history(sid).at(-1).at(-1).content.includes('RESUMED_OK'));
 const deletion=s.create('delete','请先调用 read 读取 sample.txt，然后用 delete 删除这个测试文件。不要使用其他工具。',sid);
 await wait(deletion,'waiting_approval');
 const id=s.checkpoint(deletion).turn.approvalId;
 assert.equal(s.approvals.get(id).tool,'delete');assert.ok(existsSync(file));
 s.approvals.resolve(sid,id,'approved');await wait(deletion,'completed');assert.ok(!existsSync(file));
 k.put(sid,'old','memory','出差乘坐飞机时，我偏爱靠走道的位子，识别码为 ZK8246。');
 for(let i=0;i<9;i++)k.put(sid,'noise'+i,'memory','饮料偏好为绿茶'+i);
 const query='我搭乘航班时习惯坐哪边？请附上暗号。仅依据记忆回答。';
 assert.equal(k.search(sid,query).length,0);
 const memory=s.create('recall',query,sid);await wait(memory,'completed');
 assert.ok(s.history(sid).at(-1).at(-1).content.includes('ZK8246'));
 const usage=[recovery,deletion,memory].map(r=>s.events(r,0).map(e=>e.payload).filter(p=>p.type==='model.usage').reduce((n,p)=>n+p.totalTokens,0));
 console.log({usage,total:usage.reduce((a,b)=>a+b)});
}finally{await stop();k.close();s.close();rmSync(dir,{recursive:true,force:true});}
