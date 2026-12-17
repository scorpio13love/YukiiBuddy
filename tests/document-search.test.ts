import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,symlinkSync,utimesSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {KnowledgeStore} from '../packages/context/src/index.ts';
import {directoryPage} from '../packages/host/src/directory.ts';
import {extractDocument} from '../packages/host/src/documents.ts';
import {importFiles} from '../apps/web/src/composer/file-import.ts';

test('knowledge search precedes pagination and never mixes other sessions',t=>{
 const db=new KnowledgeStore(':memory:');t.after(()=>db.close());
 for(let n=0;n<112;n++)db.put('s','标题'+n,'document',n?'内容':'唯一Needle');
 db.put('other','needle','document','private');
 db.put('user:local','needle','document','visible');
 const first=db.page(['s','user:local'],'needle',0,1);
 assert.equal(first.more,true);
 assert.equal(first.items[0].scope,'user');
 const last=db.page(['s','user:local'],'needle',1,1);
 assert.equal(last.more,false);
 assert.equal(last.items[0].source,'标题0');
 assert.equal(db.page(['s'],'',100,30).items.length,12);
 assert.throws(()=>db.page(['s'],'',-1,30),/INVALID_SEARCH/);
});

test('directory searches and ranks beyond 500 before paging and skips linked directories',async t=>{
 const root=mkdtempSync(join(tmpdir(),'buddy-dir-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 for(let i=0;i<501;i++)writeFileSync(join(root,i+'.txt'),'a');
 mkdirSync(join(root,'sub'));
 if(process.platform!=='win32')symlinkSync(root,join(root,'sub','loop'),'dir');
 const path=join(root,'sub','z.pdf');writeFileSync(path,'largest');
 utimesSync(path,new Date('2036-01-01'),new Date('2036-01-01'));
 const page=(q:string)=>directoryPage(root,new URLSearchParams(q));
 for(const sort of ['size','mtime'])assert.equal((await page('limit=1&sort='+sort)).entries[0].path,join('sub','z.pdf'));
 assert.equal((await page('q=Z.PDF&documents=1')).total,1);
 assert.equal((await page('offset=500')).entries.length,2);
 assert.equal((await page('limit=5')).entries[2].path,'2.txt');
});

test('document import routes binary formats to parser and never decodes corrupt files as text',async()=>{
 const [file]=await importFiles([],()=>true);
 assert.equal(file,undefined);
 for(const name of ['bad.docx','bad.pdf','bad.xlsx','bad.pptx']){
  await assert.rejects(importFiles([new File(['abc'],name)]),/解析/);
 }
 await assert.rejects(extractDocument('bad.docx',Buffer.from('abc')),/INVALID_DOCUMENT/);
 await assert.rejects(extractDocument('bad.exe',Buffer.from('abc')),/INVALID_DOCUMENT/);
 await assert.rejects(extractDocument('big.pdf',Buffer.alloc(8*1024*1024+1)),/INVALID_DOCUMENT/);
});

test('phone directory ranks supported files before paging and hides private subtrees',async t=>{
 const root=mkdtempSync(join(tmpdir(),'phone-dir-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 for(const dir of ['.hidden','notes'])mkdirSync(join(root,dir));
 for(const name of ['.hidden/private.pdf','notes/.secret.txt','notes/program.js'])
  writeFileSync(join(root,name),'not for mobile');
 writeFileSync(join(root,'notes','report.xlsx'),'bigger');
 writeFileSync(join(root,'photo.png'),'a');
 const first=await directoryPage(root,new URLSearchParams('phone=1&sort=size&limit=1'));
 assert.equal(first.total,2);
 assert.equal(first.more,true);
 assert.equal(first.entries[0].path,'notes/report.xlsx');
 const last=await directoryPage(root,new URLSearchParams('phone=1&sort=size&limit=1&offset=1'));
 assert.equal(last.entries[0].path,'photo.png');
 assert.equal(last.more,false);
 const filtered=await directoryPage(root,new URLSearchParams('phone=1&q=NOTES/REPORT'));
 assert.equal(filtered.total,1);
});
