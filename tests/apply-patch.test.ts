import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,mkdtempSync,rmSync,readFileSync,writeFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {builtinTools,Jobs} from '../packages/builtin-tools/src/index.ts';
import {parsePatch,patchBody} from '../packages/builtin-tools/src/patch.ts';
const patch=(body:string)=>`*** Begin Patch\n${body}\n*** End Patch`;
test('strict patch hunks preserve CRLF, apply in order, and reject ambiguous or unsupported edits',()=>{
 const p=parsePatch(patch('*** Update File: a.txt\n@@\n a\n-b\n+B\n@@\n c\n-d\n+D'));
 assert.equal(patchBody(p,'a\r\nb\r\nc\r\nd\r\n'),'a\r\nB\r\nc\r\nD\r\n');
 assert.throws(()=>patchBody(parsePatch(patch('*** Update File: a\n@@\n-x\n+y')),'x\nx\n'),/PATCH_CONTEXT_NOT_UNIQUE/);
 assert.throws(()=>parsePatch(patch('*** Add File: a\n+new\n*** Delete File: b')),/INVALID_PATCH/);
 assert.throws(()=>patchBody(parsePatch(patch('*** Update File: a\n@@\n-a\n+A\n@@\n-missing\n+new')),'a\nb'),/PATCH_CONTEXT_NOT_UNIQUE/);
 assert.equal(patchBody(parsePatch(patch('*** Update File: a\n@@\n-old\n+新内容')),'old'),'新内容');
});
test('builtin apply_patch requires reads, protects stale content and paths, and reports workspace changes',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'buddy-patch-')),jobs=new Jobs();let changes=0;
 const tools=builtinTools(dir,'patch-test',jobs,()=>changes++),signal=new AbortController().signal;
 const call=(name:string,v:any)=>tools.find(t=>t.name===name)!.execute(v,signal);
 try{
  await call('apply_patch',{patch:patch('*** Add File: a.txt\n+alpha\n+beta')});assert.equal(changes,1);
  assert.equal(readFileSync(join(dir,'a.txt'),'utf8'),'alpha\nbeta\n');
  await assert.rejects(call('apply_patch',{patch:patch('*** Add File: a.txt\n+overwrite')}));
  await call('apply_patch',{patch:patch('*** Update File: a.txt\n@@\n-alpha\n+ALPHA\n beta')});
  writeFileSync(join(dir,'a.txt'),'external\n');
  await assert.rejects(call('apply_patch',{patch:patch('*** Delete File: a.txt')}),/READ_REQUIRED_OR_FILE_CHANGED/);
  await call('read',{path:'a.txt'});
  await assert.rejects(call('apply_patch',{patch:patch('*** Update File: a.txt\n@@\n-external\n+new\n@@\n-missing\n+oops')}),/PATCH_CONTEXT_NOT_UNIQUE/);
  assert.equal(readFileSync(join(dir,'a.txt'),'utf8'),'external\n');
  await assert.rejects(call('apply_patch',{patch:patch('*** Add File: ../escape\n+oops')}),/PATH_OUTSIDE_WORKSPACE/);
  symlinkSync(join(dir,'a.txt'),join(dir,'alias.txt'));
  await assert.rejects(call('apply_patch',{patch:patch('*** Add File: alias.txt\n+oops')}),/SYMLINK_NOT_ALLOWED/);
  await call('apply_patch',{patch:patch('*** Delete File: a.txt')});assert.equal(changes,3);
 }finally{jobs.close();rmSync(dir,{recursive:true,force:true});}
});

test('batch validates all versions, rolls back a late failure and publishes one change',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'buddy-batch-')),jobs=new Jobs();let changes=0;
 const tools=builtinTools(dir,'batch',jobs,()=>changes++);
 const call=(name:string,args:any)=>tools.find(t=>t.name===name)!.execute(args,new AbortController().signal);
 const apply=(body:string)=>call('apply_patch',{patch:patch(body)});
 const body='*** Update File: a\n@@\n-old\n+new\n*** Add File: b\n+added\n*** Delete File: c';
 try{
  for(const path of ['a','c']){
   writeFileSync(join(dir,path),'old\r\n');
   await call('read',{path});
  }
  writeFileSync(join(dir,'c'),'changed');
  await assert.rejects(apply(body),/READ_REQUIRED_OR_FILE_CHANGED/);
  assert.equal(readFileSync(join(dir,'a'),'utf8'),'old\r\n');
  await call('read',{path:'c'});
  await assert.rejects(apply(body+'\n*** Add File: ./b\n+alias'),/DUPLICATE_PATCH_PATH/);
  await assert.rejects(apply(body+'\n*** Add File: missing/d\n+oops'),/ENOENT/);
  assert.equal(readFileSync(join(dir,'a'),'utf8'),'old\r\n');
  assert.equal(readFileSync(join(dir,'c'),'utf8'),'changed');
  assert.deepEqual(readdirSync(dir).sort(),['a','c']);
  assert.equal(changes,0);
  await apply(body);
  assert.equal(changes,1);
  assert.equal(readFileSync(join(dir,'a'),'utf8'),'new\r\n');
  assert.equal(readFileSync(join(dir,'b'),'utf8'),'added\n');
  assert.deepEqual(readdirSync(dir).sort(),['a','b']);
 }finally{jobs.close();rmSync(dir,{recursive:true,force:true});}
});
