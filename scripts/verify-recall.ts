import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {Store} from '../packages/host/src/store.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {KnowledgeStore} from '../packages/context/src/index.ts';
import {recall} from '../packages/context/src/vector.ts';

const dir=mkdtempSync(join(tmpdir(),'buddy-recall-'));
const db=join(dir,'bench.sqlite'),store=new Store(db),k=new KnowledgeStore(db);
const signal=AbortSignal.timeout(240000);
const sid=store.createSession();
const cases=[
 ['出差乘机只预订靠过道的座位，选座代号为 FL-823。','商务旅行坐飞机时我习惯坐哪里？'],
 ['项目周报开头先列结论，最后再放支持数据。','每周汇报应该按什么顺序写？'],
 ['发票报销时需要同时附上付款截图和电子原件。','提交费用报销要准备什么材料？'],
 ['对外营销邮件落款统一写市场部。','给客户发推广信怎么署名？'],
 ['团队例会安排在周三上午十点。','我们每星期几点开组会？'],
 ['会议纪要必须写清行动项、负责人和截止日期。','会后记录需要哪些信息？'],
 ['客户联系方式不能出现在公开演示文稿里。','对外展示幻灯片时哪些信息应该隐去？'],
 ['每月销售数据按照渠道拆分后再计算环比。','销售月报怎么比较上个月的业绩？']
];
const topics=['采购','设计','运营','法务','技术','公关','产品','财务'];
const items=['预算','合同','方案','质检','培训','反馈','库存','排期'];
const rules=['发给负责人','保存到项目目录','核对版本','标注风险','补充备注','按地区汇总','导出表格','更新进度'];
try{
 assert.ok(k.encoder.available,'Install the local BGE model first');
 const put=k.db.prepare("INSERT INTO knowledge(scope,source,kind,body) VALUES(?,?,'memory',?)");
 k.db.exec('BEGIN');
 for(let i=0;i<4096;i++){
  const body=cases[i]?.[0]??`第${1+(i>>9)}组${topics[i%8]}${items[(i>>3)%8]}记录需要${rules[(i>>6)%8]}。`;
  put.run(i%2?sid:'user:local','m'+i,body);
 }
 put.run('other','private',cases[0][0]);k.db.exec('COMMIT');
 const start=performance.now();
 const cold=await recall(k,sid,cases[0][1],signal);
 assert.equal(cold.count,4096);assert.equal(cold.scored,1024);
 console.log({indexed:cold.count,coldMs:Math.round(performance.now()-start)});
 const vectors=k.db.prepare('SELECT scope,source,vector FROM bge_vectors').all().map(r=>({
  id:(r.scope===sid?'session:':'user:')+r.source,v:new Float32Array(Uint8Array.from(r.vector as Uint8Array).buffer)
 }));
 const times:number[]=[];let overlap=0,total=0,found=0,exactFound=0;
 for(const [i,[,query]] of cases.entries()){
  const [q]=await k.encoder.encode(['为这个句子生成表示以用于检索相关文章：'+query],signal);
  const exact=vectors.map(({id,v})=>({id,score:v.reduce((n,x,j)=>n+x*q[j],0)}))
   .filter(r=>r.score>=0.45).sort((a,b)=>b.score-a.score).slice(0,6);
  for(let trial=0;trial<3;trial++){
   const t=performance.now();
   const result=await recall(k,sid,query,signal);
   times.push(performance.now()-t);
   assert.equal(result.count,4096);
   if(trial)continue;
   const ids=result.hits.map(h=>h.source);
   const expected=(i%2?'session:':'user:')+'m'+i;
   exactFound+=Number(exact.some(e=>e.id===expected));
   found+=Number(ids.includes(expected));
   overlap+=exact.filter(r=>ids.includes(r.id)).length;total+=exact.length;
  }
 }
 times.sort((a,b)=>a-b);
 assert.ok(total>0);
 console.log({found,exactFound,queries:cases.length,overlap,total,recallAt6:overlap/total,samples:times.length,p50:times[11],p95:times[22]});
 assert.ok(found>=5&&overlap/total>=0.8,'recall regression');
 if(process.env.DEEPSEEK_API_KEY){
  store.setPackages(sid,[]);
  const run=store.create('scale',cases[0][1]+' 请仅回答选座代号。',sid);
  const worker=spawn(process.execPath,['apps/agent-runtime/src/deepseek-main.ts'],{
   env:{...process.env,YUKII_DB:db,YUKII_MCP_CONFIG:'',YUKII_PACK_DIR:join(dir,'packs')},stdio:'ignore'
  });
  try{
   while(['queued','running'].includes(store.status(run)!)){
    signal.throwIfAborted();assert.equal(worker.exitCode,null);await delay(100);
   }
   const events=store.events(run,0).map(e=>e.payload);
   console.log({status:store.status(run),tokens:events.reduce((n,e)=>n+(e.type==='model.usage'?e.totalTokens:0),0)});
   assert.equal(store.status(run),'completed');
   assert.ok(events.some(e=>e.type==='context.prepared'&&e.sources.includes('user:m0')));
   assert.match(events.map(e=>e.type==='message.delta'?e.text:'').join(''),/FL-823/);
   console.log('Runtime recalled the old preference and DeepSeek returned its verification code.');
  }finally{
   if(worker.exitCode===null&&worker.signalCode===null){worker.kill('SIGTERM');await once(worker,'exit');}
  }
 }else console.log('Skipped DeepSeek: no key configured.');
}finally{store.close();k.close();rmSync(dir,{recursive:true,force:true});}
