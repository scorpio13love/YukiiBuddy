import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareAttachments} from '../packages/context/src/attachments.ts';
import {modeTools} from '../packages/harness/src/modes.ts';
test('long attachments use bounded indexes and frozen range/search tools',async()=>{
 const original=[{source:'Synthetic',kind:'document',body:'a'.repeat(5000)+'HIDDEN_MARKER'}],a=prepareAttachments(original);original[0].body='mutated';
 assert.ok(!a.references[0].body.includes('HIDDEN_MARKER'));assert.ok(a.references[0].body.length<600);
 const [read,search]=a.tools,signal=new AbortController().signal;
 const found:any=await search.execute({id:'attachment-1',query:'HIDDEN_MARKER'},signal);assert.equal(found.matches[0].offset,5000);
 const result:any=await read.execute({id:'attachment-1',offset:5000},signal);assert.equal(result.text,'HIDDEN_MARKER');assert.equal(result.nextOffset,null);
 assert.equal(read.validate({id:'attachment-1',offset:-1}),false);assert.equal(read.validate({id:'attachment-1',offset:0,limit:5000}),false);
 await assert.rejects(()=>read.execute({id:'attachment-2',offset:0},signal),/ATTACHMENT_NOT_FOUND/);
 await assert.rejects(()=>read.execute({id:'attachment-1',offset:99999},signal),/ATTACHMENT_RANGE/);
 assert.equal(modeTools('plan',a.tools).length,2);assert.equal(modeTools('ask',a.tools).length,0);
 const aborted=new AbortController();aborted.abort();await assert.rejects(()=>read.execute({id:'attachment-1',offset:0},aborted.signal));
});
test('short references and Ask retain complete material without hidden inaccessible content',()=>{
 const small=[{source:'short',kind:'document',body:'complete'}];assert.deepEqual(prepareAttachments(small),{references:small,tools:[]});
 const long=[{source:'long',kind:'document',body:'x'.repeat(9000)}];assert.deepEqual(prepareAttachments(long,false),{references:long,tools:[]});
});
