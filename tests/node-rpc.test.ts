import {Store} from '../packages/host/src/store.ts';
import {builtinPolicy} from '../packages/host/src/builtin-policy.ts';
import {remoteTool} from '../apps/agent-runtime/src/remote.ts';
import {readTool} from '../packages/builtin-tools/src/index.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {WebSocket} from 'ws';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {nodeRPC} from '../apps/gateway/node-rpc.ts';
import {executor,nodeTools} from '../apps/execution-node/calls.ts';

function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE runs(id TEXT PRIMARY KEY,status,session_id,mode,goal_id,input,command_id);
    CREATE TABLE sessions(id,execution_node,execution_tools);
    CREATE TABLE execution_nodes(id,origin,pending,expires);
    INSERT INTO runs VALUES('r','running','s','default',NULL,'/computer test','manual');
    INSERT INTO sessions VALUES('s','n',NULL);
    INSERT INTO execution_nodes VALUES('n','test',0,9999999999999)`);
  const frames:any[]=[],results:any[]=[];
  const socket={readyState:WebSocket.OPEN,send:(data:string)=>frames.push(JSON.parse(data))} as unknown as WebSocket;
  const connected=new Map([['n',socket]]);
  const rpc=nodeRPC(db,'test',connected);
  const request={type:'node-call' as const,request:'req',run:'r',call:'call',name:'read',args:{path:'file'}};
  const dispatch=()=>rpc.dispatch(request,r=>results.push(r));
  const result=()=>JSON.stringify({type:'result',id:frames[0].id,value:42});
  return {db,frames,results,socket,connected,rpc,request,dispatch,result};
}

test('only the pinned socket can complete a call, claim survives reconnect and RPC restart',()=>{
  const f=fixture();
  f.dispatch();
  f.rpc.receive({} as WebSocket,f.result());
  assert.deepEqual(f.results,[]);
  f.dispatch();
  f.rpc.receive(f.socket,f.result());
  f.rpc.receive(f.socket,f.result());
  nodeRPC(f.db,'test',f.connected).dispatch(f.request,r=>f.results.push(r));
  assert.equal(f.frames.length,1);
  assert.deepEqual(f.results,[{error:'NODE_DUPLICATE'},{value:42},{error:'NODE_DUPLICATE'}]);
  f.db.close();
});

test('disconnect, revoked credentials and unavailable node never reroute',()=>{
  const f=fixture();
  f.connected.set('other',f.socket);
  f.dispatch();
  f.rpc.disconnect(f.socket);
  f.rpc.receive(f.socket,f.result());
  f.connected.delete('n');
  f.dispatch();
  assert.deepEqual(f.results,[{error:'NODE_OFFLINE'},{error:'NODE_OFFLINE'}]);
  f.connected.set('n',f.socket);
  f.request.call='second';
  f.dispatch();
  f.db.exec('DELETE FROM execution_nodes');
  f.rpc.receive(f.socket,JSON.stringify({type:'result',id:f.frames[1].id,value:'late'}));
  f.dispatch();
  assert.deepEqual(f.results.slice(2),[{error:'NODE_UNAVAILABLE'},{error:'NODE_OFFLINE'}]);
  assert.equal(f.frames.length,2);
  f.db.close();
});

test('cancel aborts once, suppresses late output and duplicate execution',async()=>{
  const f=fixture();
  let starts=0,aborts=0;
  const replies:object[]=[];
  const agent=executor([{name:'read',description:'',parameters:{},validate:()=>true,
    execute:async(_,signal)=>{
      starts++;
      await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{aborts++;resolve();}));
      return 42;
    }}]);
  const cancel=f.dispatch()!;
  const send=(data:object)=>replies.push(data);
  const task=agent.receive(f.frames[0],send);
  await agent.receive(f.frames[0],send);
  cancel();cancel();
  assert.equal(f.frames.length,2);
  assert.equal(f.frames[1].type,'cancel');
  await agent.receive(f.frames[1],send);
  await task;
  assert.deepEqual(replies,[]);
  await agent.receive(f.frames[0],send);
  assert.equal(starts,1);
  assert.equal(aborts,1);
  assert.deepEqual(f.results,[{error:'NODE_CANCELLED'}]);
  f.db.close();
});

test('read is opt-in, validates paths on node and never exposes shell',async()=>{
  assert.deepEqual(nodeTools(),[]);
  const dir=mkdtempSync(join(tmpdir(),'node-fixture-'));
  try{
    writeFileSync(join(dir,'test.txt'),'sample');
    symlinkSync('test.txt',join(dir,'link'));
    const tools=nodeTools(dir);
    assert.deepEqual(tools.map(t=>t.name),['read']);
    const [read]=tools;
    for(const path of ['../test.txt','.env','sub/.env',join(dir,'test.txt')])
      assert.equal(read.validate({path}),false);
    await assert.rejects(read.execute({path:'link'},new AbortController().signal),/SYMLINK_NOT_ALLOWED/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('remote read preserves the Harness permission gate before IPC',async()=>{
  const store=new Store(':memory:');
  try{
    const sid=store.createSession();
    store.setPermission(sid,'always',0);
    const run=store.create('test','read',sid);
    store.claim();
    const [tool]=builtinPolicy(store,run,[remoteTool(run,readTool())]);
    await assert.rejects(tool.authorize!({path:'file'},new AbortController().signal,{callId:'read'}),/APPROVAL_PENDING/);
  }finally{store.close();}
});

test('create grant publishes new documents only and keeps existing files intact',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'node-create-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const tools=nodeTools(dir,undefined,['create']);
  const write=tools.find(t=>t.name==='write')!;
  assert.ok(!tools.some(t=>t.name==='bash'));
  for(const path of ['../outside.txt','.secret.md','run.sh','file/child.txt','file\\child.txt'])
    assert.ok(!write.validate({path,content:'sample'}));
  const args={path:'report.md',content:'first'};
  const signal=new AbortController().signal;
  assert.ok(write.validate(args));
  await write.execute(args,signal);
  await assert.rejects(write.execute({...args,content:'second'},signal),/DESTINATION_EXISTS/);
  const {readFileSync}=await import('node:fs');
  assert.equal(readFileSync(join(dir,args.path),'utf8'),'first');
  const sheet=tools.find(t=>t.name==='office_create_xlsx')!;
  const input={path:'report.xlsx',rows:[['count'],[17]]};
  assert.ok(sheet.validate(input));
  await sheet.execute(input,signal);
  assert.equal(readFileSync(join(dir,input.path)).subarray(0,2).toString(),'PK');
});

test('node Bash requires approval, fails closed without Jobs and uses workspace sandbox',async t=>{
  const {Jobs}=await import('../packages/builtin-tools/src/index.ts');
  const dir=mkdtempSync(join(tmpdir(),'node-job-'));
  const jobs=new Jobs(join(dir,'jobs.sqlite'));
  const store=new Store(':memory:');
  t.after(()=>{store.close();jobs.close();rmSync(dir,{recursive:true,force:true});});
  const root=mkdtempSync(join(dir,'root-'));
  const signal=new AbortController().signal,call={callId:'test'};
  const command={command:'printf sample > result.txt'};
  const sid=store.createSession(),run=store.create('remote','test',sid);
  store.claim();
  const shell=nodeTools(root,undefined,['bash']).find(t=>t.name==='bash')!;
  await assert.rejects(builtinPolicy(store,run,[shell])[0].authorize!(command,signal,call),/APPROVAL_PENDING/);
  await assert.rejects(shell.execute(command,signal,call),/SANDBOX_UNAVAILABLE/);
  if(process.platform!=='darwin')return;
  const actual=nodeTools(root,undefined,['bash'],jobs).find(t=>t.name==='bash')!;
  const result=await actual.execute(command,signal,call) as {exitCode:number;artifacts:string[]};
  assert.equal(result.exitCode,0);
  assert.ok(result.artifacts.includes('result.txt'));
  const abort=new AbortController();
  const pending=actual.execute({command:'sleep 30'},abort.signal,{callId:'cancel'});
  abort.abort();
  await assert.rejects(pending);
  assert.deepEqual(jobs.list('cancel'),[]);
  assert.equal(jobs.store.db.prepare('SELECT COUNT(*) AS n FROM shell_output').get()?.n,0);
});

test('Gateway enforces the session grant independently of node flags',()=>{
  const f=fixture();
  try{
    f.request.name='bash';
    f.dispatch();
    f.db.exec(`UPDATE sessions SET execution_tools='["create"]'`);
    f.dispatch();
    assert.deepEqual(f.results,[{error:'NODE_TOOL_DENIED'},{error:'NODE_TOOL_DENIED'}]);
    assert.equal(f.frames.length,0);
    f.request.name='write';
    f.dispatch()!();
    assert.equal(f.frames[0].name,'write');
  }finally{f.db.close();}
});

test('desktop control stays bound to one live socket and cannot resume after takeover or disconnect',()=>{
  for(const reason of ['device-stop','disconnect']){
    const {db,socket,connected,rpc,request,frames,results,result}=fixture();
    const begin={...request,name:'computer_begin'};
    const action={...request,name:'computer'};
    const reply=(r:unknown)=>results.push(r);
    let lost=0;
    rpc.dispatch(begin,reply);
    assert.equal(results.pop().error,'NODE_TOOL_DENIED');
    db.exec(`UPDATE sessions SET execution_tools='["computer"]'`);
    rpc.dispatch(begin,reply,()=>lost++);
    rpc.receive(socket,result());
    const stop=JSON.stringify({type:'device-stop',scope:frames[0].scope});
    rpc.receive({...socket} as WebSocket,stop);
    rpc.dispatch(action,reply);
    assert.equal(frames[1].name,'computer');
    if(reason==='disconnect')rpc.disconnect(socket);
    else rpc.receive(socket,stop);
    assert.equal(lost,1);
    assert.equal(results.at(-1).error,'NODE_CANCELLED');
    connected.set('n',{...socket} as WebSocket);
    rpc.dispatch(action,reply);
    assert.equal(results.pop().error,'DEVICE_NOT_ARMED');
    rpc.dispatch(begin,reply);
    assert.equal(results.pop().error,'NODE_DUPLICATE');
    db.close();
  }
});

test('missing heartbeat revokes pending local selection and late consent cannot revive it',async()=>{
  const {controlBridge}=await import('../apps/execution-node/control.ts');
  const parent:any[]=[],sent:any[]=[];
  const control=controlBridge({env:{},send:m=>parent.push(m)});
  const node=executor([],false,control);
  const scope='c'.repeat(64);
  const call=(name:string,id:string)=>node.receive({type:'call',scope,name,id:id.repeat(64),args:{}},m=>sent.push(m));
  await call('computer_begin','a');
  const command=parent[0].command;
  assert.deepEqual(parent[1],{type:'device-end',command});
  assert.deepEqual(sent[0],{type:'device-stop',scope});
  control.local({type:'node-confirm',command,accepted:true});
  await call('computer','b');
  assert.equal(sent.at(-1).error,'DEVICE_NOT_ARMED');
  node.stop();
});

test('takeover and socket loss abort in-flight native input and invalidate subsequent actions',async t=>{
  const {controlBridge}=await import('../apps/execution-node/control.ts');
  const dir=mkdtempSync(join(tmpdir(),'control-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for(const takeover of [true,false]){
    const file=join(dir,'lease');
    const parent:any[]=[],sent:any[]=[];
    const started=Promise.withResolvers<AbortSignal>();
    const bridge=controlBridge({env:{YUKII_DEVICE_LEASE:file,YUKII_DEVICE_BINARY:'fixture'},send:m=>parent.push(m)},
      async (_,body:any,signal)=>{
        if(body.name==='capabilities')return {accessibility:true,target_pid:42,bundle_id:'test.editor'};
        started.resolve(signal!);
        await new Promise((_,reject)=>signal!.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
      });
    const node=executor([],false,bridge);
    const scope='d'.repeat(64);
    const call=(name:string,id:string)=>node.receive({type:'call',scope,name,id:id.repeat(64),
      args:{action:'click',x:10,y:5}},m=>sent.push(m));
    const begin=call('computer_begin','a');
    const command=parent[0].command;
    writeFileSync(file,JSON.stringify({sid:command,command,pid:42,bundle:'test.editor',observe:true,
      width:100,height:80,expires:Date.now()+60000}));
    bridge.local({type:'node-confirm',command,accepted:true});
    await begin;
    const input=call('computer','b');
    const active=await started.promise;
    if(takeover)bridge.local({type:'device-stop',command});
    else node.stop();
    assert.ok(active.aborted);
    await input;
    assert.deepEqual(parent.at(-1),{type:'device-end',command});
    await call('computer','c');
    assert.equal(sent.at(-1).error,'DEVICE_NOT_ARMED');
  }
});

test('node search needs both grants and skips hidden paths, links and binary contents',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'node-search-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,'.private'));
  mkdirSync(join(dir,'nested'));
  writeFileSync(join(dir,'.private','secret.txt'),'needle');
  writeFileSync(join(dir,'nested','.env'),'needle');
  writeFileSync(join(dir,'nested','a.txt'),'needle\n'.repeat(51));
  writeFileSync(join(dir,'b.txt'),'needle\0');
  symlinkSync('.private',join(dir,'linked'));
  const [read,glob,grep]=nodeTools(dir,undefined,['search']);
  const signal=new AbortController().signal;
  const paths=await glob.execute({pattern:'**/*.txt'},signal) as any[];
  assert.deepEqual(paths.map(p=>p.path).sort(),['b.txt',join('nested','a.txt')]);
  assert.ok(paths.every(p=>read.validate({path:p.path})));
  const page=await grep.execute({query:'needle'},signal) as any[];
  assert.deepEqual(page.at(-1),{nextOffset:50});
  const last=await grep.execute({query:'needle',offset:50},signal) as any[];
  assert.equal(last.length,1);
  assert.equal(last[0].line,51);
  const f=fixture();
  t.after(()=>f.db.close());
  for(const tool of [glob,grep]){
    const req={...f.request,name:tool.name,call:tool.name,args:tool===glob?{pattern:'*'}:{query:'needle'}};
    f.rpc.dispatch(req,r=>f.results.push(r));
    assert.equal(f.results.pop().error,'NODE_TOOL_DENIED');
    f.db.exec(`UPDATE sessions SET execution_tools='["search"]'`);
    const cancel=f.rpc.dispatch(req,r=>f.results.push(r));
    await executor(nodeTools(dir)).receive(f.frames.at(-1),r=>f.rpc.receive(f.socket,JSON.stringify(r)));
    assert.equal(f.results.pop().error,'NODE_TOOL_DENIED');
    cancel?.();
    f.db.exec('UPDATE sessions SET execution_tools=NULL');
  }
});

test('preview is private to the node, requires the exact delivered bytes and rejects replaced paths',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'node-preview-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const tools=nodeTools(dir,undefined,['create'],undefined,()=> 'fixture-key');
  const node=executor(tools);
  const replies:any[]=[];
  const send=(m:object)=>replies.push(m);
  const path='receipt.md';
  await node.receive({type:'call',name:'write',args:{path,content:'original'},id:'a'.repeat(64)},send);
  const receipt=replies.pop();
  const [file]=receipt.files;
  assert.ok(!JSON.stringify(receipt.value).includes(file.proof));
  assert.ok(!tools.some(tool=>tool.name==='preview'));
  const frame={type:'preview',path,proof:file.proof};
  await node.receive({...frame,id:'b'.repeat(64)},send);
  assert.equal(replies.pop().value.body,'original');
  writeFileSync(join(dir,'other.md'),'original');
  await node.receive({...frame,id:'c'.repeat(64),path:'other.md'},send);
  assert.ok(replies.pop().error);
  writeFileSync(join(dir,path),'private replacement');
  await node.receive({...frame,id:'d'.repeat(64)},send);
  assert.ok(replies.pop().error);
  rmSync(join(dir,path));
  symlinkSync('other.md',join(dir,path));
  await node.receive({...frame,id:'e'.repeat(64)},send);
  assert.ok(replies.pop().error);
  assert.equal(nodeTools(dir,undefined,[],undefined,()=> 'fixture-key').preview,undefined);
});

test('preview RPC rejects late replies after a disconnect and ignores an unrelated socket',async()=>{
  const f=fixture();
  const request=f.rpc.preview('n','out.md','proof');
  f.rpc.receive({...f.socket} as WebSocket,f.result());
  f.rpc.disconnect(f.socket);
  await assert.rejects(request,/PREVIEW_UNAVAILABLE/);
  f.rpc.receive(f.socket,f.result());
  f.db.close();
});

test('delivery index isolates sessions and rechecks the permission revision after rendering',async t=>{
  const {nodeFiles}=await import('../apps/api/src/node-files.ts');
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const db=store.db, sid=store.createSession(), other=store.createSession();
  db.exec("UPDATE sessions SET execution_node='node'");
  const run=store.create('request','test',sid);
  db.exec('CREATE TABLE node_deliveries(run,node,path,proof,size)');
  db.prepare('INSERT INTO node_deliveries VALUES(?,?,?,?,?)').run(run,'node','one.md','proof',10);
  const list=(id:string)=>nodeFiles(store,id,'node',0,new URLSearchParams());
  assert.deepEqual((await list(other) as any).entries,[]);
  assert.deepEqual((await list(sid) as any).entries,[{path:'one.md',size:10}]);
  const params=new URLSearchParams('preview=1&revision=0&path=one.md');
  const part={offset:0,version:''};
  const render=async()=>({body:'content'});
  await assert.rejects(nodeFiles(store,other,'node',0,params,render,part),/PREVIEW_UNAVAILABLE/);
  await assert.rejects(nodeFiles(store,sid,'node',0,params,render,part),/PREVIEW_UNAVAILABLE/);
  await assert.rejects(nodeFiles(store,sid,'node',0,params,async()=>{
    store.setPermission(sid,'always',0);
    return {version:'a'.repeat(64),size:1,chunk:'YQ=='};
  },part),/PERMISSION_CONFLICT/);
  const revision=store.permission(sid).revision;
  params.set('revision',String(revision));
  await assert.rejects(nodeFiles(store,other,'node',revision,params,render),/PREVIEW_UNAVAILABLE/);
  await assert.rejects(nodeFiles(store,sid,'node',revision,params,async()=>{
    store.setPermission(sid,'auto',revision);
    return render();
  }),/PERMISSION_CONFLICT/);
});

test('node images are reduced to bounded JPEG thumbnails without original metadata',{
  skip:process.env.YUKII_TEST_OFFICE!=='1'
},async t=>{
  const {execFileSync}=await import('node:child_process');
  const {officePython}=await import('../packages/builtin-tools/src/office-python.ts');
  const dir=mkdtempSync(join(tmpdir(),'node-image-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path='test.png';
  execFileSync(officePython||'python3',['-I','-c',`from PIL import Image,PngImagePlugin
import sys
info=PngImagePlugin.PngInfo()
info.add_text('comment','private-comment')
Image.new('RGB',(1200,800),'blue').save(sys.argv[1],pnginfo=info)`,join(dir,path)]);
  const preview=nodeTools(dir,undefined,['bash'],undefined,()=> 'key').preview!;
  const [receipt]=preview.receipts('bash',{status:'completed',exitCode:0,artifacts:[path]});
  const result=await preview.render(path,receipt.proof,new AbortController().signal);
  assert.ok(result.image?.startsWith('data:image/jpeg;base64,'));
  assert.ok(result.image!.length<32768);
  assert.ok(!Buffer.from(result.image!.split(',')[1],'base64').includes('private-comment'));
});

test('node originals pin each chunk to the delivered bytes and the initial digest',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'node-original-')),f=fixture();
  t.after(()=>{f.db.close();rmSync(dir,{recursive:true,force:true});});
  const tools=nodeTools(dir,undefined,['create'],undefined,()=> 'fixture-key');
  const node=executor(tools),path='report.md',data=Buffer.alloc(400000,97);
  writeFileSync(join(dir,path),data);
  const [{proof}]=tools.preview!.receipts('write',{path});
  const get=async(offset:number,version:string)=>{
    const response=f.rpc.preview('n',path,proof,{offset,version});
    await node.receive(f.frames.at(-1),msg=>f.rpc.receive(f.socket,JSON.stringify(msg)));
    return await response as {chunk:string;size:number;version:string};
  };
  const first=await get(0,'');
  const bytes=Buffer.from(first.chunk,'base64');
  assert.equal(bytes.length,384*1024);
  assert.equal(first.size,data.length);
  const last=await get(bytes.length,first.version);
  assert.deepEqual(Buffer.concat([bytes,Buffer.from(last.chunk,'base64')]),data);
  await assert.rejects(get(bytes.length,'0'.repeat(64)));
  writeFileSync(join(dir,path),Buffer.alloc(data.length,98));
  await assert.rejects(get(bytes.length,first.version));
  await assert.rejects(get(0,''));
});

test('large delivery previews stay bounded and a cold node validates late chunks',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'node-large-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const open=()=>nodeTools(dir,undefined,['create'],undefined,()=> 'key').preview!;
  const path='orders.csv',file=join(dir,path),node=open();
  const data=Buffer.alloc(9*1024*1024+1,97);
  writeFileSync(file,data);
  const [receipt]=node.receipts('write',{path});
  assert.equal(receipt.size,data.length);
  const preview=await node.render(path,receipt.proof,new AbortController().signal);
  assert.equal(preview.body,'a'.repeat(16000));
  assert.ok(preview.truncated);
  const {version}=node.original(path,receipt.proof,0,'');
  const offset=data.length-1;
  assert.equal(open().original(path,receipt.proof,offset,version).chunk,'YQ==');
  assert.throws(()=>node.original(path,receipt.proof,offset-1,version),/INVALID_OFFSET/);
  data[offset]=98;
  writeFileSync(file,data);
  assert.throws(()=>node.original(path,receipt.proof,offset,version),/FILE_CHANGED/);
  const {truncateSync}=await import('node:fs');
  truncateSync(file,32*1024*1024+1);
  assert.deepEqual(node.receipts('write',{path}),[]);
});

test('large Office preview extracts text on the node without sending embedded media',{
  skip:process.env.YUKII_TEST_OFFICE!=='1'
},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'large-office-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path='report.docx';
  const {execFileSync}=await import('node:child_process');
  execFileSync('python3',['-I','-c',`import zipfile,sys
with zipfile.ZipFile(sys.argv[1],'w') as z:
    z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>sample</w:t></w:r></w:p></w:body></w:document>')
    z.writestr('word/media/sample.bin',bytes(9<<20))`,join(dir,path)]);
  const node=nodeTools(dir,undefined,['create'],undefined,()=> 'key').preview!;
  const [receipt]=node.receipts('write',{path});
  const result=await node.render(path,receipt.proof,new AbortController().signal);
  assert.equal(result.office?.[0].text,'sample');
  assert.ok(JSON.stringify(result).length<1024);
});

test('node Office reading requires a session grant, node grant and selected format',async t=>{
  const {workspaceTools}=await import('../packages/host/src/node-tools.ts');
  const dir=mkdtempSync(join(tmpdir(),'node-office-')),f=fixture();
  t.after(()=>{f.db.close();rmSync(dir,{recursive:true,force:true});});
  const grants=['office-read'];
  assert.deepEqual(workspaceTools(grants).map(tool=>tool.name),['read']);
  const reader=workspaceTools(grants,undefined,['office-xlsx@1.0.0']).find(tool=>tool.name==='office_read')!;
  assert.ok(reader.validate({path:'订单/a.xlsx'}));
  for(const path of ['a.docx','a.pptx','../a.xlsx','/a.xlsx','.private/a.xlsx','C:/a.xlsx'])
    assert.ok(!reader.validate({path}));
  assert.deepEqual(nodeTools(dir,undefined,grants).map(tool=>tool.name),['read','office_read']);
  const req={...f.request,name:'office_read',args:{path:'a.xlsx'}};
  f.rpc.dispatch(req,r=>f.results.push(r));
  assert.equal(f.results.pop().error,'NODE_TOOL_DENIED');
  f.db.exec(`UPDATE sessions SET execution_tools='["office-read"]'`);
  f.rpc.dispatch(req,r=>f.results.push(r));
  await executor(nodeTools(dir)).receive(f.frames.at(-1),r=>f.rpc.receive(f.socket,JSON.stringify(r)));
  assert.equal(f.results.pop().error,'NODE_TOOL_DENIED');
});

test('node Office pages reject changed sources and linked files',{skip:process.env.YUKII_TEST_OFFICE!=='1'},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'node-office-page-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const tools=nodeTools(dir,undefined,['office-read','create']);
  const sheet=tools.find(tool=>tool.name==='office_create_xlsx')!;
  const reader=tools.find(tool=>tool.name==='office_read')!;
  const path='orders.xlsx',signal=new AbortController().signal;
  await sheet.execute({path,rows:[['order'],...Array.from({length:400},(_,i)=>[i])]},signal);
  const page=await reader.execute({path},signal) as any;
  assert.ok(page.nextOffset>0);
  const next={path,expectedRevision:page.revision,offset:page.nextOffset};
  assert.ok(!reader.validate({path,offset:page.nextOffset}));
  assert.ok((await reader.execute(next,signal) as any).rows.length);
  symlinkSync(path,join(dir,'link.xlsx'));
  await assert.rejects(reader.execute({path:'link.xlsx'},signal));
  writeFileSync(join(dir,path),'changed');
  await assert.rejects(reader.execute(next,signal),/FILE_VERSION_CHANGED/);
});

test('Office save requires both grants independently on Gateway and node',async t=>{
  const f=fixture(),dir=mkdtempSync(join(tmpdir(),'office-grants-'));
  t.after(()=>{f.db.close();rmSync(dir,{recursive:true,force:true});});
  const request={...f.request,name:'office_save_version',args:{path:'a.xlsx',text:'ok',key:'s1:A1',revision:'old'}};
  const {workspaceTools}=await import('../packages/host/src/node-tools.ts');
  for(const grants of [['office-read','create'],['office-save']]){
    f.db.prepare('UPDATE sessions SET execution_tools=?').run(JSON.stringify(grants));
    f.rpc.dispatch(request,r=>f.results.push(r));
    assert.equal(f.results.pop().error,'NODE_TOOL_DENIED');
    assert.ok(!workspaceTools(grants,undefined,['office-xlsx@1.0.0']).some(t=>t.name===request.name));
    f.db.exec(`UPDATE sessions SET execution_tools='["office-read","office-save"]'`);
    f.rpc.dispatch({...request,call:grants[0]},r=>f.results.push(r));
    await executor(nodeTools(dir,undefined,grants)).receive(f.frames.at(-1),r=>f.rpc.receive(f.socket,JSON.stringify(r)));
    assert.equal(f.results.pop().error,'NODE_TOOL_DENIED');
  }
});

test('node Office copies require observed keys and current bytes in the same live run',{
  skip:process.env.YUKII_TEST_OFFICE!=='1'
},async t=>{
  const {execFileSync}=await import('node:child_process');
  const {readFileSync,linkSync}=await import('node:fs');
  const dir=mkdtempSync(join(tmpdir(),'office-save-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  execFileSync('python3',['-I','scripts/document-fixtures.py',dir]);
  const node=executor(nodeTools(dir,undefined,['office-read','office-save'],undefined,()=> 'fixture'));
  const scope='a'.repeat(64);
  let seq=0;
  async function call(name:string,args:object,run=scope){
    let result:any;
    await node.receive({type:'call',name,args,scope:run,id:String(++seq).padStart(64,'0')},r=>{result=r;});
    return result;
  }
  for(const [path,key] of [['notes.docx','p1'],['summary.xlsx','s2:B4'],['slides.pptx','slide1:p1']]){
    const original=readFileSync(join(dir,path));
    const {revision}=(await call('office_read',{path})).value;
    const args={path,key,revision,text:'Updated'};
    const save=(run=scope)=>call('office_save_version',args,run);
    assert.equal((await save('b'.repeat(64))).error,'FILE_VERSION_CHANGED');
    assert.equal((await call('office_save_version',{...args,key:'unknown'})).error,'OFFICE_READ_ONLY');
    const reserved=path.replace('.','-v2.');
    writeFileSync(join(dir,reserved),'occupied');
    const copy=await save();
    assert.equal(copy.value.path,path.replace('.','-v3.'));
    assert.equal(copy.files[0].path,copy.value.path);
    const page=(await call('office_read',{path:copy.value.path})).value;
    assert.equal(page.rows.find((r:any)=>r.key===key).text,args.text);
    assert.deepEqual(readFileSync(join(dir,path)),original);
    assert.equal(readFileSync(join(dir,reserved),'utf8'),'occupied');
    await node.receive({type:'release',scope},()=>{});
    assert.equal((await save()).error,'FILE_VERSION_CHANGED');
    await call('office_read',{path});
    node.stop();
    assert.equal((await save()).error,'FILE_VERSION_CHANGED');
    await call('office_read',{path});
    writeFileSync(join(dir,path),'new content');
    assert.equal((await save()).error,'FILE_VERSION_CHANGED');
    linkSync(join(dir,path),join(dir,'linked-'+path));
    assert.equal((await save()).error,'INVALID_DOCUMENT');
  }
});

test('Office batch saves one complete copy across paragraphs, sheets or slides, or none',{
  skip:process.env.YUKII_TEST_OFFICE!=='1'
},async t=>{
  const {execFileSync}=await import('node:child_process');
  const {readFileSync,readdirSync}=await import('node:fs');
  const dir=mkdtempSync(join(tmpdir(),'office-batch-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  execFileSync('python3',['-I','-c',`from openpyxl import Workbook
from pptx import Presentation
from zipfile import ZipFile
book=Workbook()
book.active.append(['original',10,'=B1+1'])
book.create_sheet().append(['second'])
book.save('data.xlsx')
slides=Presentation()
for title in ['first','second']:
    slides.slides.add_slide(slides.slide_layouts[0]).shapes.title.text=title
slides.save('data.pptx')
with ZipFile('data.docx','w') as doc:
    doc.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+''.join('<w:p><w:r><w:t>'+s+'</w:t></w:r></w:p>' for s in ['first','second'])+'</w:body></w:document>')`],{cwd:dir});
  const node=executor(nodeTools(dir,undefined,['office-read','office-save'],undefined,()=> 'key'));
  let seq=0;
  async function call(name:string,args:object){
    let result:any;
    await node.receive({type:'call',name,args,scope:'a'.repeat(64),id:String(++seq).padStart(64,'0')},r=>{result=r;});
    return result;
  }
  for(const ext of ['xlsx','pptx','docx']){
    const path='data.'+ext,copy='data-v2.'+ext;
    const before=readFileSync(join(dir,path));
    const {revision,rows}=(await call('office_read',{path})).value;
    const keys=rows.filter((row:any)=>row.editable).map((row:any)=>row.key);
    assert.ok(keys.length>=2);
    const edits=[{key:keys[0],text:'updated'},{key:keys.at(-1),text:'changed'}];
    const save=(items:object[],rev=revision)=>call('office_save_version',{path,revision:rev,edits:items});
    assert.equal((await save([])).error,'NODE_TOOL_DENIED');
    assert.equal((await save([edits[0],edits[0]])).error,'NODE_TOOL_DENIED');
    assert.equal((await save(edits,'old')).error,'FILE_VERSION_CHANGED');
    assert.equal((await save([...edits,{key:'unknown',text:'x'}])).error,'OFFICE_READ_ONLY');
    if(ext==='xlsx'){
      assert.equal((await save([...edits,{key:'s1:C1',text:'x'}])).error,'OFFICE_READ_ONLY');
      // The worker has already changed A1 in memory when B1 rejects non-numeric text.
      assert.ok((await save([...edits,{key:'s1:B1',text:'invalid'}])).error);
      edits.push({key:'s1:B1',text:'25'});
    }
    const result=await save(edits);
    assert.deepEqual(result.value,{path:copy,count:edits.length});
    assert.deepEqual(result.files.map((file:any)=>file.path),[copy]);
    const updated=(await call('office_read',{path:copy})).value.rows;
    for(const {key,text} of edits)assert.equal(updated.find((row:any)=>row.key===key).text,text);
    assert.deepEqual(readFileSync(join(dir,path)),before);
    assert.deepEqual(readdirSync(dir).filter(f=>f.endsWith('.'+ext)).sort(),[copy,path]);
  }
});

test('node Bash masks local prefixes and reports a denied external temporary file without relaxing the sandbox',{
  skip:process.platform!=='darwin'
},async t=>{
  const {Jobs}=await import('../packages/builtin-tools/src/index.ts');
  const {officeRoot}=await import('../packages/builtin-tools/src/office-python.ts');
  const {realpathSync,readdirSync}=await import('node:fs');
  const dir=mkdtempSync(join(tmpdir(),'node-private-'));
  const jobs=new Jobs(join(dir,'jobs.sqlite'));
  t.after(()=>{jobs.close();rmSync(dir,{recursive:true,force:true});});
  const root=realpathSync(mkdtempSync(join(dir,'project with spaces-')));
  const shell=nodeTools(root,undefined,['bash'],jobs).find(tool=>tool.name==='bash')!;
  const run=(command:string,callId:string)=>shell.execute({command},new AbortController().signal,{callId}) as Promise<any>;
  const denied=await run('pwd; command -v python3; mktemp "../blocked.XXXXXX"','denied');
  assert.notEqual(denied.exitCode,0);
  assert.match(denied.hint,/TMPDIR/);
  assert.ok(!denied.output.includes(root));
  assert.ok(!readdirSync(dir).some(name=>name.startsWith('blocked.')));
  if(officeRoot){
    assert.ok(!denied.output.includes(officeRoot));
    assert.match(denied.output,/<office-runtime>\/bin\/python3/);
  }
  const success=await run('mktemp "$TMPDIR/result.XXXXXX"','retry');
  assert.equal(success.exitCode,0);
  assert.match(success.output,/^\.\/result\./);
  assert.ok(!success.output.includes(root));
  assert.ok(!success.hint?.includes('Access denied'));
});

test('large Office inputs stay node-only and retain expanded archive limits', {
  skip: process.env.YUKII_TEST_OFFICE !== '1'
}, async t => {
  const { execFileSync } = await import('node:child_process');
  const { truncateSync } = await import('node:fs');
  const { officeTools } = await import('../packages/host/src/office.ts');
  const dir = mkdtempSync(join(tmpdir(), 'node-office-limit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('python3', ['-I', 'scripts/document-fixtures.py', dir]);
  const path = 'summary.xlsx', file = join(dir, path);
  const signal = new AbortController().signal;
  const reader = nodeTools(dir, undefined, ['office-read']).find(tool => tool.name === 'office_read')!;
  const [local] = officeTools(dir, ['office-xlsx@1.0.0'], () => {}, () => {});
  function append(name: string, size: number, compressed: boolean) {
    execFileSync('python3', ['-I', '-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'a') as book:
    book.writestr(sys.argv[2], bytes(int(sys.argv[3])), compress_type=int(sys.argv[4]))
`, file, name, String(size), compressed ? '8' : '0']);
  }
  append('media.bin', 9 << 20, false);
  await assert.rejects(local.execute({ path }, signal), /INVALID_DOCUMENT/);
  await reader.execute({ path }, signal);
  append('compressed.bin', 24 << 20, true);
  await assert.rejects(reader.execute({ path }, signal), /INVALID_DOCUMENT/);
  truncateSync(file, (32 << 20) + 1);
  await assert.rejects(reader.execute({ path }, signal), /INVALID_DOCUMENT/);
});
