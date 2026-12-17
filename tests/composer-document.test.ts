import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileDocument,categories,capabilityEntry} from '../apps/web/src/composer/composer-document.ts';
import {Store} from '../packages/host/src/store.ts';
test('ordered composer compiles repeated nodes into unique references without losing positions',()=>{
 const ref={id:'briefing',version:'1.0.0',title:'简报'};
 const c=compileDocument([{type:'text',text:'请用'},{type:'reference',ref},{type:'text',text:'整理，然后用'},{type:'reference',ref}]);
 assert.equal(c.text,'请用整理，然后用');assert.equal(c.references.length,1);
 assert.deepEqual(c.layout,[{type:'text',text:'请用'},{type:'skill',index:0},{type:'text',text:'整理，然后用'},{type:'skill',index:0}]);
 const store=new Store(':memory:');try{
 const sid=store.createSession();const refs=[ref];
 const id=store.create('ordered',c.text,sid,refs,undefined,[],undefined,c.layout);
 assert.deepEqual(JSON.parse(store.claim()!.messageLayout),c.layout);
 assert.throws(()=>store.create('ordered',c.text,sid,refs,undefined,[],undefined,[]),/COMMAND_CONFLICT/);
 assert.deepEqual(store.sessionEvents(sid,0)[0].event.payload.layout,c.layout);
 }finally{store.close();}
});
test('unsupported capabilities cannot produce selectable entries',()=>{
 assert.ok(!categories.find(c=>c.id==='modes')!.unavailable);
 assert.ok(categories.find(c=>c.id==='screen')!.unavailable);
 const plugin={id:'p',kind:'plugin',availability:'ready',scripted:true};
 assert.equal(capabilityEntry(plugin).disabled,false);
 assert.ok(capabilityEntry({...plugin,scriptUnavailable:true}).disabled);
 assert.ok(capabilityEntry({id:'p',kind:'plugin',availability:'ready'}).disabled);
 assert.ok(capabilityEntry({id:'s',kind:'skill',availability:'not_installed'}).disabled);
 assert.equal(capabilityEntry({id:'s',kind:'skill',availability:'ready'}).disabled,false);
 assert.throws(()=>compileDocument([{type:'text',text:'x'.repeat(4097)}]),/限制/);
});
test('batch material references retain order and enforce the unique eight-document budget',()=>{
 const material=(i:number,scope='session')=>({type:'reference',ref:{kind:'document',scope,source:`资料${i}`,revision:`r${i}`,title:`资料${i}`}});
 const nodes=[{type:'text',text:'比较'},...Array.from({length:8},(_,i)=>material(i)),{type:'text',text:'并总结'}];
 const compiled=compileDocument(nodes);
 assert.equal(compiled.materials.length,8);
 assert.equal(compiled.text,'比较并总结');
 assert.deepEqual(compiled.layout.slice(1,9),Array.from({length:8},(_,index)=>({type:'material',index})));
 assert.equal(compileDocument([...nodes,material(0)]).materials.length,8);
 assert.throws(()=>compileDocument([...nodes,material(8)]),/限制/);
 assert.throws(()=>compileDocument([...nodes,material(0,'user')]),/限制/);
 assert.equal(nodes.length,10,'failed compilation must not mutate the draft');
});

test('goal is structured intent, not prompt text or a resource reference',()=>{
 const result=compileDocument([{type:'goal',goalId:'existing',expectedRevision:7},{type:'text',text:'整理本周摘要'}]);
 assert.equal(result.text,'整理本周摘要');assert.deepEqual(result.goal,{goalId:'existing',expectedRevision:7});assert.deepEqual(result.references,[]);assert.deepEqual(result.materials,[]);assert.deepEqual(result.layout,[{type:'text',text:'整理本周摘要'}]);
 assert.throws(()=>compileDocument([{type:'goal'},{type:'goal'}]),/只能选择一个/);
});

import {sentDocument} from '../apps/web/src/sent-document.ts';
test('editing a sent message round-trips repeated references without importing model content',()=>{
 const skill={id:'review',title:'校对',version:'1.0.0'};
 const material={scope:'session' as const,source:'备忘',revision:'a'.repeat(64),chars:10};
 const layout=[{type:'skill',index:0},{type:'text',text:'检查'},{type:'material',index:0},{type:'skill',index:0}] as const;
 const nodes=sentDocument({input:'hidden',references:[skill],materials:[material],layout:[...layout]});
 const doc=compileDocument(nodes);
 assert.equal(doc.text,'检查');
 assert.deepEqual(doc.layout,layout);
 assert.equal(doc.references.length,1);
 assert.equal(doc.materials.length,1);
 assert.throws(()=>sentDocument({input:'test',layout:[...layout]}),/引用不完整/);
});
test('old messages without a layout edit as visible references followed by original text',()=>{
 const nodes=sentDocument({input:'old',references:[{id:'test',title:'测试',version:'1'}]});
 assert.deepEqual(nodes.map(n=>n.type),['reference','text']);
 assert.equal(compileDocument(nodes).text,'old');
});
