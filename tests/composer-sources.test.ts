import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {ComposerSources} from '../packages/host/src/composer-sources.ts';
import {compileDocument} from '../apps/web/src/composer/composer-document.ts';
import {importFiles} from '../apps/web/src/composer/file-import.ts';

test('history keeps recent complete turns and works expose just the final reply',t=>{
 const store=new Store(':memory:');t.after(()=>store.db.close());
 const sources=new ComposerSources(store),origin=store.createSession(),sid=store.createSession();
 let id='';
 for(let i=0;i<21;i++){
  id=store.create('request-'+i,'question-'+i,origin);
  store.claim();store.complete(id,[{role:'user',content:'internal prompt'},{role:'assistant',content:'answer-'+i}]);
 }
 assert.equal(sources.list(origin,'history','').length,0);
 assert.equal(sources.list(sid,'artifacts','answer-20').length,1);
 const [history,work]=sources.save(sid,[{type:'history',id:origin},{type:'artifacts',id}]);
 const body=sources.get(sid,history.source,history.revision)!.body;
 assert.doesNotMatch(body,/internal|question-0/);
 assert.match(body,/省略.*\n+用户：question-1\n/);
 assert.ok(body.endsWith('answer-20'));
 assert.equal(sources.get(sid,work.source,work.revision)?.body,'answer-20');
 assert.equal(sources.get(origin,work.source,work.revision),undefined);
});

test('attachment batches roll back on error and retain immutable revisions',t=>{
 const store=new Store(':memory:');t.after(()=>store.db.close());
 const sources=new ComposerSources(store),sid=store.createSession();
 const file={type:'file',name:'memo.md',body:'first'};
 assert.throws(()=>sources.save(sid,[file,{...file,name:'large.txt',body:'a'.repeat(16001)}]),/TOO_LARGE/);
 assert.equal(sources.list(sid,'imports','').length,0);
 const [a]=sources.save(sid,[file]),[b]=sources.save(sid,[{...file,body:'second'}]);
 assert.equal(sources.get(sid,a.source,a.revision)?.body,'first');
 const nodes=[a,b].map(ref=>({type:'reference',ref:{kind:'document',...ref}}));
 assert.throws(()=>compileDocument(nodes),/版本/);
 assert.equal(compileDocument(nodes.slice(1)).materials[0].revision,b.revision);
 assert.deepEqual(compileDocument([]).materials,[]);
});

test('folder import preserves paths, skips hidden and credential files and respects cancellation',async()=>{
 const files=['sub/a.md','b.csv','.git/test.txt','secret.json','a.png'].map(path=>
  Object.defineProperty(new File(['data'],path.split('/').at(-1)!), 'webkitRelativePath',{value:'folder/'+path}));
 assert.deepEqual(await importFiles(files,()=>false),[]);
 const [folder]=await importFiles(files,msg=>{assert.match(msg,/跳过 3/);return true;});
 assert.equal(folder.body,'【folder/b.csv】\ndata\n\n【folder/sub/a.md】\ndata');
 await assert.rejects(importFiles([new File([new Uint8Array([255])],'bad.txt')]),/UTF-8/);
});

test('folder budget includes filenames and separators', async () => {
  const files = ['a.md', 'b.md'].map(name =>
    Object.defineProperty(new File(['x'.repeat(16000)], name), 'webkitRelativePath', {value: 'docs/' + name})
  );
  await assert.rejects(importFiles(files, () => true), /文件名/);
});
