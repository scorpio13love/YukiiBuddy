import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {runTurn,ApprovalPending,ToolError,TurnSuspended,type Tool,type TurnCheckpoint} from '../packages/harness/src/index.ts';

test('checkpoint resumes pending call without repeating preceding effects or model request',async()=>{
 let count=0,requests=0,approved=false;const events:any[]=[];
 const first:Tool={name:'first',description:'first',parameters:{},validate:()=>true,execute:async()=>++count};
 const second:Tool={...first,name:'second',authorize:async(_v,_s,c)=>{if(!approved)throw new ApprovalPending('approval');assert.equal(c.approvalId,'approval');}};
 const model=async()=>++requests===1?{role:'assistant' as const,content:null,tool_calls:['first','second'].map(name=>({id:name,type:'function' as const,function:{name,arguments:'{}'}}))}:{role:'assistant' as const,content:'done'};
 const options={input:'test',context:[],tools:[first,second],model,emit:e=>events.push(e)};let checkpoint:TurnCheckpoint;
 await assert.rejects(()=>runTurn(options),e=>{assert.ok(e instanceof TurnSuspended);checkpoint=e.checkpoint;return true;});
 assert.equal(count,1);approved=true;
 const result=await runTurn({...options,resume:checkpoint!});assert.equal(count,2);assert.equal(requests,2);
 assert.equal(result.filter(m=>m.role==='tool').length,2);assert.equal(events.filter(e=>e.type==='tool.start'&&e.callId==='second').length,1);
 count=0;await runTurn({...options,resume:checkpoint!,tools:[first,{...second,description:'changed'}]});assert.equal(count,0);
});

const checkpoint=(approvalId:string):TurnCheckpoint=>({context:[],transcript:[],step:0,callIndex:0,approvalId,schemas:[]});
test('parked approvals release scheduler, serialize same session and survive owner replacement',()=>{
 const s=new Store(':memory:');try{
 s.acquireRuntime('one');const a=s.createSession(),b=s.createSession();const r=s.create('a','a',a);s.claim();
 const approval=s.approvals.request(r,'office','call','Lookup',{});s.park(r,checkpoint(approval));assert.equal(s.approvals.poll(approval),'pending');
 const a2=s.create('a2','a2',a),b1=s.create('b','b',b);assert.equal(s.claim()?.id,b1);s.complete(b1,[]);assert.equal(s.claim(),undefined);
 s.releaseRuntime();s.acquireRuntime('two');assert.equal(s.status(r),'waiting_approval');assert.ok(s.checkpoint(r));
 s.approvals.resolve(a,approval,'approved');assert.equal(s.claim()?.id,r);s.approvals.consume(approval);assert.throws(()=>s.approvals.consume(approval));
 s.complete(r,[]);assert.equal(s.checkpoint(r),undefined);assert.equal(s.claim()?.id,a2);
 }finally{s.close();}
});
for(const decision of ['rejected','expired','cancelled'] as const)test(`parked ${decision} becomes runnable or terminal`,()=>{
 const s=new Store(':memory:');try{const sid=s.createSession(),r=s.create(decision,'test',sid);s.claim();const id=s.approvals.request(r,'office','call','Lookup',{},decision==='expired'?0:10000);s.park(r,checkpoint(id));
 if(decision==='cancelled'){s.cancel(sid,r);assert.equal(s.status(r),'cancelled');assert.equal(s.checkpoint(r),undefined);}
 else{if(decision==='rejected')s.approvals.resolve(sid,id,'rejected');assert.equal(s.claim()?.id,r);assert.equal(s.approvals.poll(id),decision);}
 }finally{s.close();}
});
test('crash after claiming a checkpoint does not replay possibly dispatched effects',()=>{
 const s=new Store(':memory:');try{s.acquireRuntime('one');const sid=s.createSession(),r=s.create('crash','test',sid);s.claim();const id=s.approvals.request(r,'office','call','Lookup',{});s.park(r,checkpoint(id));s.approvals.resolve(sid,id,'approved');s.claim();s.releaseRuntime();s.acquireRuntime('two');assert.equal(s.status(r),'needs_reconciliation');assert.equal(s.claim(),undefined);}finally{s.close();}
});

test('failed approved read near the Goal limit preserves previous effects and the original budget', async () => {
  let effects = 0, attempts = 0, calls = 0;
  const receipts: string[] = [];
  const first: Tool = {
    name: 'save', description: 'save', parameters: {}, validate: () => true,
    execute: async () => ++effects,
  };
  const read: Tool = {
    ...first, name: 'read',
    authorize: async (_, _signal, call) => {
      if (!call.approvalId) throw new ApprovalPending('permit');
      assert.equal(call.approvalId, 'permit');
    },
    execute: async () => {
      attempts++;
      throw new ToolError('TEMPORARILY_UNAVAILABLE');
    },
  };
  const options: Parameters<typeof runTurn>[0] = {
    input: 'test', context: [], maxSteps: 3,
    tools: [first, read, { ...first, name: 'goal_report' }],
    emit: event => { if (event.type === 'tool.result') receipts.push(event.result); },
    model: async messages => {
      calls++;
      if (calls === 2) {
        const error = JSON.parse(messages.at(-1)!.content!);
        assert.equal(error.error.code, 'TEMPORARILY_UNAVAILABLE');
        assert.match(error.turnBudget, /两次/);
      }
      // Ignore the hint deliberately. 模型不交接时也不能因恢复而重置预算。
      const names = calls === 1 ? ['save', 'read'] : ['unknown'];
      return {role:'assistant', content:null, tool_calls:names.map(name => ({
        id:name + calls, type:'function' as const, function:{name,arguments:'{}'},
      }))};
    },
  };
  const pending = await runTurn(options).catch(error => error);
  assert.ok(pending instanceof TurnSuspended);
  assert.equal(pending.checkpoint.callIndex, 1);
  await assert.rejects(runTurn({...options, resume:pending.checkpoint}), /TURN_STEP_LIMIT/);
  assert.deepEqual([effects, attempts, calls], [1, 1, 3]);
  assert.equal(receipts.length, 4);
  assert.doesNotMatch(receipts.join(''), /turnBudget/);
});
