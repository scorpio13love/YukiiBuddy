import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeLinks,encodeTransfer,readTransfer,writeTransfer} from '../apps/web/src/composer/reference-transfer.ts';
import {compileDocument} from '../apps/web/src/composer/composer-document.ts';
import {createHostServer} from '../apps/api/src/server.ts';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';

const text=(text:string)=>({type:'text',text});
const doc={type:'reference',ref:{kind:'document',title:'甲 & <乙>',source:'甲 & <乙>',scope:'attachment',revision:'a'.repeat(64)}};
const skill={type:'reference',ref:{id:'briefing',title:'工作简报',version:'1.0.0'}};

test('transfer preserves mixed order, repeated references, literal labels and unicode offsets',()=>{
 const nodes=[text('📎【甲 & <乙>】'),doc,text('\n下一步'),skill,doc];
 const {plain,links,html}=encodeTransfer(nodes);
 assert.ok(html.includes('&amp; &lt;乙&gt;'));
 assert.deepEqual(decodeLinks(plain,links),nodes);
 assert.deepEqual(compileDocument(decodeLinks(plain,links)),compileDocument(nodes));
 const types=new Map();
 const data={setData:(type,value)=>types.set(type,value),getData:type=>types.get(type)??''};
 assert.ok(writeTransfer(data,nodes));
 assert.deepEqual(readTransfer(data,plain),nodes);
 assert.equal(readTransfer({getData:()=>''},plain),null);
});

test('clipboard whitelist excludes snapshot contents, goal state and skill instructions',()=>{
 const nodes=[{type:'goal',goalId:'private-goal'},{
  ...doc,ref:{...doc.ref,body:'private-body',sessionId:'private-session'}
 },{...skill,ref:{...skill.ref,instructions:'private-prompt'}}];
 const transfer=encodeTransfer(nodes);
 assert.doesNotMatch(JSON.stringify(transfer),/private-/);
 assert.deepEqual(decodeLinks(transfer.plain,transfer.links),[text('【目标】'),doc,skill]);
 assert.throws(()=>decodeLinks('altered',transfer.links));
 assert.throws(()=>decodeLinks(transfer.plain,transfer.links.reverse()));
 assert.throws(()=>decodeLinks('【甲】',[{href:'javascript:alert(1)',label:'【甲】'}]));
});

test('transfer validation uses destination scope, exact revisions and available skills without creating a turn',async t=>{
 const secret=randomBytes(24).toString('hex'),server=createHostServer(':memory:',secret);
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
 const post=async(path,body)=>fetch('http://127.0.0.1:'+server.address().port+path,{
  method:'POST',headers:{authorization:'Bearer '+secret,'content-type':'application/json'},body:JSON.stringify(body)
 });
 const create=async()=>'/sessions/'+(await (await post('/sessions',{})).json()).sessionId;
 const a=await create(),b=await create();
 const [m]=await (await post(a+'/sources',{items:[{type:'file',name:'a.txt',body:'only in a'}]})).json();
 const verify=(sid,materials,references=[])=>post(sid+'/references/check',{materials,references});
 const result=await verify(a,[m],[skill.ref]);
 assert.ok(result.ok);assert.deepEqual(await result.json(),{references:[skill.ref]});
 assert.equal((await verify(b,[m])).ok,false);
 assert.equal((await verify(a,[{...m,revision:'b'.repeat(64)}])).ok,false);
 assert.equal((await verify(a,[],[{...skill.ref,version:'9.9.9'}])).ok,false);
});

test('malformed clipboard entries are rejected as invalid references', () => {
  assert.throws(() => decodeLinks('x', [null]), /引用格式无效/);
});
