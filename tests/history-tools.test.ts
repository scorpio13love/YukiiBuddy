import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {historyTools} from '../packages/context/src/history-tools.ts';
import {modeTools} from '../packages/harness/src/modes.ts';
test('history recall is paginated, session scoped and restricted to completed original turns',async()=>{
 const s=new Store(':memory:');try{const sid=s.createSession(),other=s.createSession(),signal=new AbortController().signal;
 const finish=(session,text)=>{const id=s.create(crypto.randomUUID(),text,session);s.claim();s.complete(id,[{role:'user',content:text}]);return id;};
 const foreign=finish(other,'MARK foreign');for(let i=0;i<10;i++)finish(sid,'MARK '+i);
 const long=finish(sid,'LONG '+'x'.repeat(6000));s.saveSummary(sid,8,'lossy summary without the markers');
 const pending=s.create('pending','MARK pending',sid);s.claim();
 const [search,read]=historyTools(s,sid),first:any=await search.execute({query:'MARK'},signal),second:any=await search.execute({query:'MARK',before:first.next},signal);
 assert.equal(first.matches.length,8);assert.equal(second.matches.length,2);assert.equal(second.next,null);assert.equal(new Set([...first.matches,...second.matches].map(m=>m.runId)).size,10);
 await assert.rejects(()=>read.execute({runId:foreign,offset:0},signal),/HISTORY_NOT_FOUND/);await assert.rejects(()=>read.execute({runId:pending,offset:0},signal),/HISTORY_NOT_FOUND/);
 const part:any=await read.execute({runId:long,offset:0},signal);assert.equal(part.text.length,4000);assert.equal(part.nextOffset,4000);const end:any=await read.execute({runId:long,offset:4000},signal);assert.equal(end.nextOffset,null);
 assert.equal(search.validate({query:'',sessionId:other}),false);assert.equal(read.validate({runId:long,offset:-1}),false);assert.equal(modeTools('ask',[search,read]).length,0);assert.equal(modeTools('plan',[search,read]).length,2);
 const stop=new AbortController();stop.abort();await assert.rejects(()=>search.execute({query:'MARK'},stop.signal));
 }finally{s.close();}
});
