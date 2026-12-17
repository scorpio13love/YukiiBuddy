import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {historyTools} from '../packages/context/src/history-tools.ts';
import {buildContext} from '../packages/context/src/compact.ts';

test('10k indexed transcripts keep session boundaries, short queries, pagination and bounded summary fallback',async()=>{
 const s=new Store(':memory:');
 try{
  const sid=s.createSession(),other=s.createSession();
  const run=s.db.prepare("INSERT INTO runs(id,command_id,input,status,session_id) VALUES(?,?,'','completed',?)");
  const put=s.db.prepare('INSERT INTO transcripts VALUES(?,?)');
  s.transaction(()=>{
   for(let i=0;i<=10000;i++){
    run.run(String(i),String(i),i===10000?other:sid);
    put.run(String(i),JSON.stringify([{role:'user',content:(i%1000===0?'星桥项目':'普通')+'记录'+i}]));
   }
  });
  const tools=historyTools(s,sid);
  const search=async(query:string,before?:number)=>await tools[0].execute({query,before},new AbortController().signal) as any;
  const first=await search('星桥项目'),second=await search('星桥项目',first.next);
  assert.equal(first.matches.length,8);assert.equal(first.matches[0].runId,'9000');
  assert.deepEqual(second.matches.map(m=>m.runId),['1000','0']);
  assert.deepEqual(await search('星桥'),first);
  s.db.prepare("DELETE FROM transcripts WHERE run_id='9000'").run();
  assert.equal((await search('星桥项目')).matches[0].runId,'8000');
  s.history=()=>{throw Error('unbounded read');};
  const context=await buildContext({store:s,sessionId:sid,sources:[],instructions:'',threshold:2000,emit:()=>{},summarize:async()=>{throw Error('offline');}});
  assert.ok(context.omittedTurns>9000);assert.match(context.messages.at(-1)!.content!,/9999/);
  assert.equal(context.omittedTurns+context.messages.length-1,9999);
 }finally{s.close();}
});
