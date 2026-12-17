import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,symlinkSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Files,Jobs,builtinTools,workspace} from '../packages/builtin-tools/src/index.ts';
import {runTurn} from '../packages/harness/src/index.ts';
import {createHostServer} from '../apps/api/src/server.ts';
const setup=()=>{const root=mkdtempSync(join(tmpdir(),'buddy-tools-'));const jobs=new Jobs();const tools=builtinTools(root,'one',jobs);const call=async(name:string,args={})=>{const t=tools.find(t=>t.name===name)!;assert.ok(t.validate(args));return t.execute(args,new AbortController().signal) as any;};return {root,jobs,tools,call};};
test('read pagination reconstructs long text and rejects stale or invalid pages',async()=>{
 const {root,jobs,call}=setup();try{
 const content='办公😀\n'.repeat(4000)+'END_MARKER';writeFileSync(join(root,'long.txt'),content);
 const first=await call('read',{path:'long.txt'});assert.equal(first.body.length,16000);assert.equal(first.nextOffset,16000);
 let actual=first.body,next=first.nextOffset;
 while(next!==null){const page=await call('read',{path:'long.txt',offset:next,limit:301,expectedRevision:first.revision});actual+=page.body;next=page.nextOffset;}
 assert.equal(actual,content);
 const end=await call('read',{path:'long.txt',offset:content.length});assert.equal(end.body,'');assert.equal(end.nextOffset,null);
 for(const args of [{offset:-1},{offset:0.5},{limit:0},{limit:16001},{offset:content.length+1}])await assert.rejects(()=>call('read',{path:'long.txt',...args}),/INVALID_READ_RANGE/);
 writeFileSync(join(root,'long.txt'),'changed externally');
 await assert.rejects(()=>call('read',{path:'long.txt',expectedRevision:first.revision}),/FILE_VERSION_CHANGED/);
 await assert.rejects(()=>call('edit',{path:'long.txt',old:'externally',replacement:'silently'}),/FILE_CHANGED/);
 }finally{jobs.close();rmSync(root,{recursive:true,force:true});}
});
test('mandatory filesystem CRUD, search, stale edits and path boundaries',async()=>{
 const {root,jobs,call}=setup();try{
 await call('mkdir',{path:'notes'});await call('write',{path:'notes/a.txt',content:'hello world'});
 await call('read',{path:'notes/a.txt'});await call('edit',{path:'notes/a.txt',old:'world',replacement:'office'});
 assert.equal((await call('grep',{query:'office'}))[0].line,1);
 assert.equal((await call('glob',{pattern:'**/*.txt'}))[0].path,'notes/a.txt');
 writeFileSync(join(root,'notes/a.txt'),'external edit');
 await assert.rejects(()=>call('edit',{path:'notes/a.txt',old:'office',replacement:'x'}),/FILE_CHANGED/);
 await call('read',{path:'notes/a.txt'});await call('move',{path:'notes/a.txt',destination:'notes/b.txt'});
 await call('read',{path:'notes/b.txt'});await call('delete',{path:'notes/b.txt'});await call('delete',{path:'notes'});
 await assert.rejects(()=>call('write',{path:'../escape.txt',content:'no'}),/OUTSIDE/);
 symlinkSync(tmpdir(),join(root,'link'));await assert.rejects(()=>call('write',{path:'link/escape.txt',content:'no'}),/SYMLINK/);
 await assert.rejects(()=>call('delete',{path:'.'}),/ROOT_PROTECTED/);
 assert.deepEqual(new Files(root).list().entries,[]);
 }finally{jobs.close();rmSync(root,{recursive:true,force:true});}
});
test('Bash exit status, sanitized environment, background isolation and stop',{skip:process.platform!=='darwin'&&!(process.platform==='linux'&&process.env.YUKII_TEST_LINUX==='1')},async()=>{
 const {root,jobs,call}=setup();process.env.YUKII_TEST_SECRET='hidden';try{
 const result=await call('bash',{command:'printf "%s" "${YUKII_TEST_SECRET-unset}"; exit 7'});assert.equal(result.exitCode,7);assert.equal(result.output,'unset');
 assert.equal(result.hint,undefined);
 const bg=await call('bash',{command:'sleep 30',background:true});assert.ok(['starting','running'].includes(bg.status));
 assert.equal(bg.hint,undefined);
 assert.throws(()=>jobs.get('other',bg.id),/NOT_FOUND/);
 const end=await call('job_kill',{id:bg.id});assert.equal(end.status,'stopped');
 const c=new AbortController();const j=jobs.start('one',root,'sleep 30',c.signal,()=>{});c.abort();await j.done;assert.equal(j.status,'stopped');
 }finally{delete process.env.YUKII_TEST_SECRET;jobs.close();rmSync(root,{recursive:true,force:true});}
});
test('missing file error returns to model and next tool succeeds',async()=>{
 const {root,jobs,tools}=setup();let step=0;const events:any[]=[];
 try{await runTurn({input:'create',context:[],tools,emit:e=>events.push(e),model:async(messages)=>{
 const calls=[['read',{path:'missing.txt'}],['write',{path:'created.txt',content:'done'}]];
 if(step<2){const [name,args]=calls[step++];return {role:'assistant',content:null,tool_calls:[{id:String(step),type:'function',function:{name:name as string,arguments:JSON.stringify(args)}}]};}
 assert.match(JSON.stringify(messages),/ENOENT/);return {role:'assistant',content:'done'};
 }});assert.equal(readFileSync(join(root,'created.txt'),'utf8'),'done');assert.equal(events.filter(e=>e.type==='tool.result').length,2);
 }finally{jobs.close();rmSync(root,{recursive:true,force:true});}
});
test('Host file list and preview use durable per-session directories and reject traversal',async()=>{
 const root=mkdtempSync(join(tmpdir(),'buddy-files-api-')),db=join(root,'host.sqlite'),token='a'.repeat(32),server=createHostServer(db,token);
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${(server.address() as any).port}`;
 const req=(path:string,method='GET')=>fetch(base+path,{method,headers:{authorization:`Bearer ${token}`}});
 try{const {sessionId}=await (await req('/sessions','POST')).json();const dir=workspace(db,sessionId);writeFileSync(join(dir,'hello.txt'),'hello');
 const listing=await(await req(`/sessions/${sessionId}/files`)).json();assert.equal(listing.root,dir);assert.equal(listing.entries[0].path,'hello.txt');
 assert.equal((await(await req(`/sessions/${sessionId}/files?path=hello.txt`)).json()).body,'hello');
 assert.equal((await req(`/sessions/${sessionId}/files?path=../host.sqlite`)).status,400);
 assert.equal(workspace(db,sessionId),dir);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(root,{recursive:true,force:true});}
});

test('workspace notifications replay through the real shared SSE projection',async()=>{
 const {Store}=await import('../packages/host/src/store.ts');const {createSessionProjection,applySessionEvent,applyHostChange}=await import('../packages/client/src/session-stream.ts');
 const s=new Store(':memory:');try{const sid=s.createSession(),run=s.create('workspace-test','write',sid);s.claim();s.emit(run,{type:'workspace.changed'});s.complete(run);
 const a=createSessionProjection(sid),b=createSessionProjection(sid);for(const e of s.sessionEvents(sid,0)){applySessionEvent(a,e);applySessionEvent(b,e);}assert.deepEqual(a,b);assert.equal(a.runs[0].status,'completed');
 const changes={seq:0};assert.ok(applyHostChange(changes,{seq:1,type:'workspace.changed',sessionId:sid}));
 }finally{s.close();}
});

test('escaped reads and numbered search pages stay inside the wire budget',async()=>{
 const {root,jobs,call}=setup();
 try{
  const body=('\u0001'.repeat(500)+'needle'+'\u0002'.repeat(300)+'\n').repeat(60);
  writeFileSync(join(root,'large.txt'),body);
  let offset=0,actual='';
  while(offset!==null){
   const page=await call('read',{path:'large.txt',offset});
   assert.ok(JSON.stringify(page).length<32768);
   actual+=page.body;offset=page.nextOffset;
  }
  assert.equal(actual,body);
  const lines=[];
  for(let cursor=0;cursor!==undefined;){
   const page=await call('grep',{query:'needle',offset:cursor});
   assert.ok(JSON.stringify(page).length<32768);
   cursor=page.at(-1)?.nextOffset;
   for(const hit of page)if(hit.line){assert.ok(hit.text.includes('needle'));lines.push(hit.line);}
  }
  assert.deepEqual(lines,Array.from({length:60},(_,i)=>i+1));
  await assert.rejects(call('grep',{query:'needle',offset:-1}),/INVALID_READ_RANGE/);
  for(let i=0;i<102;i++)writeFileSync(join(root,i+'.md'),'');
  const first=await call('glob',{pattern:'*.md'});
  assert.equal(first.at(-1).nextOffset,100);
  assert.equal((await call('glob',{pattern:'*.md',offset:100})).length,2);
 }finally{jobs.close();rmSync(root,{recursive:true,force:true});}
});

test('recursive glob includes root files and matches zero intermediate directories', async () => {
  const { root, jobs, call } = setup();
  try {
    await call('mkdir', { path: 'notes/archive' });
    const paths = ['通知.md', 'notes/通知.md', 'notes/archive/通知.md'];
    for (const path of paths) writeFileSync(join(root, path), 'test');
    writeFileSync(join(root, '通知Xmd'), 'ignore');
    const find = async (pattern: string) =>
      (await call('glob', { pattern })).map((entry: {path:string}) => entry.path).sort();
    assert.deepEqual(await find('./**/*.md'), paths.slice().sort());
    assert.deepEqual(await find('notes/**/通知.md'), paths.slice(1).sort());
    assert.deepEqual(await find('*.md'), ['通知.md']);
    assert.deepEqual(await find('notes/??.md'), ['notes/通知.md']);
  } finally {
    jobs.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('workspace script written by the file tool runs inside sandboxed Bash', {
  skip: process.platform !== 'darwin' && !(process.platform === 'linux' && process.env.YUKII_TEST_LINUX === '1'),
}, async () => {
  const { root, jobs, call } = setup();
  try {
    await call('write', {path: 'values.txt', content: '13\n28\n'});
    await call('write', {path: 'sum.sh', content: 'total=0\nwhile read -r n; do ((total+=n)); done < values.txt\necho "$total" > result.txt\n'});
    const job = await call('bash', { command: 'bash sum.sh' });
    await jobs.get('one',job.id).done;
    assert.equal(jobs.get('one',job.id).exitCode,0);
    const receipt = jobs.view(job);
    assert.deepEqual(receipt.artifacts, ['result.txt']);
    assert.deepEqual((await call('job_output',{id:job.id,after:0})).artifacts, ['result.txt']);
    assert.match(receipt.hint ?? '', /无需重复/);
    assert.equal(receipt.outputPolicy, undefined);
    assert.equal((await call('read',{path:'result.txt'})).body.trim(),'41');
    const bg = await call('bash', {
      command: 'mkdir reports; echo changed > result.txt; echo sample > reports/out.csv; ln -s result.txt link.txt; echo old.txt; touch .private.txt',
      background: true,
    });
    await jobs.get('one', bg.id).done;
    const output = await call('job_output', {id:bg.id});
    assert.deepEqual(output.artifacts.sort(), ['reports/out.csv','result.txt']);
    const failed = await call('bash', {command:'echo partial > incomplete.txt; exit 1'});
    await jobs.get('one',failed.id).done;
    assert.equal(jobs.view(failed).artifacts, undefined);
  } finally {
    jobs.close();
    rmSync(root,{recursive:true,force:true});
  }
});
