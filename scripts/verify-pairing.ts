import {officeRoot} from '../packages/builtin-tools/src/office-python.ts';
import {workspace} from '../packages/builtin-tools/src/index.ts';
import {mkdirSync,writeFileSync} from 'node:fs';
import {schedules} from '../packages/host/src/schedules.ts';
import {Store} from '../packages/host/src/store.ts';
import assert from 'node:assert/strict';
import {readSessionEvents} from '../packages/client/src/session-stream.ts';
import {fork,spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash,randomUUID,randomBytes,X509Certificate} from 'node:crypto';
import {once} from 'node:events';
import {createRelay} from '../apps/relay/server.mjs';
import {createServer} from 'node:net';

const dir=mkdtempSync(join(tmpdir(),'buddy-tls-'));
try{
 const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-days','1'],{stdio:'ignore'});
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
 const port=probe.address().port;probe.close();await once(probe,'close');
 const origin='https://127.0.0.1:'+port,token=randomBytes(32).toString('hex');
 const server=createRelay({origin,token,cert:readFileSync(cert),key:readFileSync(key)});
 const direct=process.argv.includes('--direct');
 const gatewayToken=randomBytes(32).toString('hex');
 if(!direct){server.listen(port,'127.0.0.1');await once(server,'listening');}
 try{
  if(direct||process.argv.includes('--gateway')){
   const {request}=await import('node:https');
   const {createInterface}=await import('node:readline');
   const {statSync,existsSync}=await import('node:fs');
   const ready=direct?undefined:once(server,'upgrade',{signal:AbortSignal.timeout(10000)});
   const child=spawn(process.execPath,['apps/gateway/main.ts','--pair-workspace'],{env:{
    PATH:process.env.PATH,HOME:dir,TMPDIR:dir,PORT:'0',WEB_PORT:'0',CATALOG_PORT:'0',
    YUKII_DB:join(dir,'host.sqlite'),YUKII_CATALOG_DB:join(dir,'catalog.sqlite'),
    ...(direct?{YUKII_GATEWAY_TOKEN_SHA256:createHash('sha256').update(gatewayToken).digest('hex'),YUKII_MOBILE_ORIGIN:origin,YUKII_MOBILE_CERT:cert,YUKII_MOBILE_KEY:key,
      DEEPSEEK_API_KEY:process.argv.includes('--live')?process.env.DEEPSEEK_API_KEY:''}
     :{YUKII_RELAY_URL:origin,YUKII_RELAY_TOKEN:token,YUKII_RELAY_CA:cert}),
   },stdio:['ignore','pipe','inherit']});
   let file='',web='';
   let node:ReturnType<typeof spawn>|undefined;
   try {
    for await(const line of createInterface({input:child.stdout})){
     if(line.startsWith('YukiiBuddy: '))web=line.split(' ')[1];
     if(line.startsWith('Pairing file')){file=line.split(': ')[1];break;}
    }
    assert.ok(file);
    assert.equal(statSync(file).mode & 0o777,0o600);
    const link=new URL(readFileSync(file,'utf8'));
    assert.equal(link.origin,origin);
    await ready;
    let cookie='',binding='';
    const signal=AbortSignal.timeout(60000);
    async function mobile(path:string,body?:object,expected=200){
     const req=request(origin+'/api'+path,{method:body?'POST':'GET',ca:readFileSync(cert),signal,
      headers:{'X-Buddy-Client':process.argv.includes('--pc')?'pc':'ios',origin,cookie,'x-buddy-binding':binding,'content-type':'application/json'}});
     const response=once(req,'response',{signal});
     req.end(JSON.stringify(body));
     const [res]=await response;
     assert.equal(res.statusCode,expected);
     if(path.startsWith('/events')&&expected===200)return res;
     const chunks=[];
     for await(const chunk of res)chunks.push(chunk);
     if(path==='/pair'&&expected===200)cookie=res.headers['set-cookie'][0].split(';')[0];
     const text=Buffer.concat(chunks).toString();
     return text?JSON.parse(text):null;
    }
    await mobile('/session',undefined,401);
    await mobile('/sessions',undefined,403);
     let text='只回答 17 乘以 23 的数字结果，不要使用工具。';
     const marker=randomBytes(8).toString('hex');
     const offline=process.argv.includes('--offline-node');
     const bigBook=process.argv.includes('--node-large-book');
     const batch=bigBook||process.argv.includes('--node-batch');
     const edit=batch||process.argv.includes('--node-edit');
     const report=edit||process.argv.includes('--node-report');
     const create=report||process.argv.includes('--node-create');
     const large=process.argv.includes('--node-large');
     const recovery=process.argv.includes('--node-sandbox');
     if(recovery&&!officeRoot)throw Error('NODE_SANDBOX_TEST_REQUIRES_MAC_OFFICE_RUNTIME');
     const officeNode=recovery||large||process.argv.includes('--node-office');
     const computer=process.argv.includes('--node-computer');
     const search=process.argv.includes('--node-search');
     const flags=edit?['--office-read','--office-save']:report?['--search','--office-read','--create']:search?['--search']:computer?['--computer']:officeNode?['--bash']:create?['--create']:[];
     const remote=search||computer||officeNode||create||offline||process.argv.includes('--node');
     const decoy=randomBytes(8).toString('hex');
     let remoteSid='',root='',sourceHash='';
     const orders=edit?'orders.xlsx':join('订单',randomBytes(6).toString('hex')+'.xlsx');
     if(remote){
      const store=new Store(join(dir,'host.sqlite'));
      try{
        remoteSid=store.createDesktopSession();
        if(create)store.setPackages(remoteSid,[{id:'office-xlsx',version:'1.0.0'}]);
      }finally{store.close();}
      const env={PATH:process.env.PATH,HOME:dir,YUKII_DB:join(dir,'host.sqlite'),YUKII_MOBILE_ORIGIN:origin};
      const admin=(...args:string[])=>execFileSync(process.execPath,['apps/gateway/nodes.ts',...args],{env,encoding:'utf8'});
      root=mkdtempSync(join(dir,'node-'));
      if(report){
        const folder=join(root,'订单');
        mkdirSync(folder);
        execFileSync('python3',['-I','-c',`from openpyxl import Workbook
import sys
book=Workbook()
sheet=book.active
sheet.append(['批次','地区','金额'])
for region,value in [('东区',130),('西区',270),('东区',46)]:
    sheet.append([sys.argv[2],region,value])
book.save(sys.argv[1])
if sys.argv[3]=='large':
    import os, zipfile
    with zipfile.ZipFile(sys.argv[1],'a') as archive:
        archive.writestr('xl/embeddings/sample.bin',os.urandom(9<<20))`,join(root,orders),marker,bigBook?'large':'small']);
        sourceHash=createHash('sha256').update(readFileSync(join(root,orders))).digest('hex');
        if(edit)writeFileSync(join(root,'orders-v2.xlsx'),decoy);
      }else if(search){
        const nested=join(root,'资料');
        mkdirSync(nested);
        writeFileSync(join(nested,randomBytes(6).toString('hex')+'.md'),'交付编号 '+marker);
        writeFileSync(join(root,'.private'),'交付编号 '+decoy);
        writeFileSync(join(root,'notice.txt'),'项目启动记录');
      }else writeFileSync(join(root,'notice.txt'),marker);
      if(recovery){
        // A legacy exporter assumes the system temporary directory is writable.
        writeFileSync(join(root,'export.py'),`import sys, tempfile
from pathlib import Path
from docx import Document
from pptx import Presentation
print('Exporter:',Path.cwd(),sys.executable,flush=True)
with tempfile.TemporaryFile(dir=sys.argv[1] if len(sys.argv)>1 else '/tmp') as scratch:
    scratch.write(b'probe')
batch=Path('notice.txt').read_text()
doc=Document()
doc.add_paragraph(batch)
doc.save('report.docx')
slides=Presentation()
slides.slides.add_slide(slides.slide_layouts[0]).shapes.title.text=batch
slides.save('report.pptx')
print(batch)`);
        sourceHash=createHash('sha256').update(readFileSync(join(root,'export.py'))).digest('hex');
      }
      // Synthetic native boundary only. The node, WSS, Gateway, model and SSE are real.
      const binary=join(dir,'fixture'),lease=join(dir,'lease');
      if(computer){
        const helper=`#!${process.execPath}
const fs=require('node:fs'),p=require('node:path'),req=JSON.parse(fs.readFileSync(0,'utf8'));
const data=p.join(__dirname,'typed');
let value;
if(req.name==='capabilities')value={accessibility:true,target_pid:42,bundle_id:'test.editor'};
else if(req.name==='computer_type'||['type','set_value'].includes(req.edit)){
  fs.appendFileSync(data,req.text??req.args.text);
  value={executed:true};
}else if(req.pid===42){
  value={window:5,launch:1,bounds:[0,0,800,600],lines:[],controls:[
    {role:'AXStaticText',name:'工单编号 ${marker}',bounds:[10,10,300,30]},
    {role:'AXTextArea',name:'编辑区',bounds:[10,60,300,120],focused:true},
    {role:'AXStaticText',name:'fixture-only-canary',bounds:[10,210,250,30]}]};
}else process.exit(1);
console.log(JSON.stringify({ok:true,value}));`;
        for(const suffix of ['','-input','-observe'])writeFileSync(binary+suffix,helper,{mode:0o700});
      }
      node=spawn(process.execPath,['apps/execution-node/main.ts','--pair',...flags],{
        env:{PATH:process.env.PATH,HOME:dir,NODE_EXTRA_CA_CERTS:cert,YUKII_NODE_READ_ROOT:root,
          ...(computer?{YUKII_DEVICE_BINARY:binary,YUKII_DEVICE_LEASE:lease}:{})},
        stdio:computer?['pipe','pipe','inherit','ipc']:['pipe','pipe','inherit']});
      if(computer)node.on('message',(msg:any)=>{
        if(msg.type==='node-arm'){
          writeFileSync(lease,JSON.stringify({sid:msg.command,command:msg.command,observe:true,
            pid:42,bundle:'test.editor',width:800,height:600,expires:Date.now()+60000}),{flag:'wx'});
          node!.send({type:'node-confirm',command:msg.command,accepted:true});
        }
        if(msg.type==='device-end')rmSync(lease,{force:true});
      });
      node.stdin!.end(admin('invite','test'));
      await once(node.stdout!,'data',{signal});
      if(process.argv.includes('--composer-node')){
        const endpoint=web+'/api/sessions/execution-targets';
        const targets=await (await fetch(endpoint)).json();
        assert.deepEqual(Object.keys(targets.nodes[0]).sort(),['id','name']);
        const response=await fetch(endpoint,{method:'POST',headers:{origin:web,'content-type':'application/json'},
          body:JSON.stringify({id:targets.nodes[0].id})});
        assert.equal(response.status,201);
        remoteSid=(await response.json()).sessionId;
        assert.equal((await (await fetch(web+'/api/sessions/'+remoteSid+'/permission')).json()).node,'test');
      }else admin('bind',JSON.parse(admin('list'))[0].id,remoteSid,...flags);
      if(officeNode){
        // Only the disposable fixture receives this grant, before pairing the test client.
        const fixture=new Store(env.YUKII_DB);
        try{fixture.setPermission(remoteSid,'allow',fixture.permission(remoteSid).revision);}
        finally{fixture.close();}
      }
      writeFileSync(join(workspace(env.YUKII_DB,remoteSid),'notice.txt'),search?'交付编号 '+decoy:decoy);
      if(offline){
        const closed=once(node,'exit',{signal});
        node.kill();
        await closed;
        const deadline=Date.now()+5000;
        while(JSON.parse(admin('list'))[0].status!=='offline'){
          assert.ok(Date.now()<deadline);
          await new Promise(resolve=>setTimeout(resolve,50));
        }
      }
      text=recovery?'请运行项目原有的 python3 export.py 交付 report.docx 和 report.pptx。若遇到兼容性问题请自行解决，不改脚本，回复批次编号。':batch?'请把 orders.xlsx 中金额为270的订单地区改为北区、金额改为300，再将金额为46的订单地区改为南区。保留其他数据，只交付一份修订版，回复批次编号。':edit?'请把 orders.xlsx 中金额为270的订单地区更正为北区，保留其他数据，另存一份，回复批次编号。':report?'请根据项目中的订单表按地区汇总金额，交付 report.xlsx 和 report.md，两份都要包括批次编号、各区金额及总金额。回复中附批次编号。':search?'请在项目材料中找出交付编号，只回复编号。':computer?'/computer 请把当前窗口显示的工单编号输入已聚焦的编辑区。只输入编号一次，并回复编号。':large?'请生成 report.csv，第一行放 notice.txt 里的编号，后续提供约 10 MiB 的模拟订单明细，文件须在 9 至 15 MiB 之间。回复编号。':officeNode?'请新建 report.docx 和 report.pptx 两份办公文件，都包含 notice.txt 里的编号，回复时附上编号。':create?'请把 notice.txt 里的编号整理成 report.xlsx 和 report.md 两个文件，回复时也附上编号。':'请告诉我 notice.txt 里的编号，只回复编号。';
     }
    if(direct){
     await mobile('/pair',{code:token},403);
     await mobile('/pair',{code:gatewayToken,name:'token A'});
     const first=cookie;
     binding=(await mobile('/session')).binding;
     assert.ok((await mobile('/sessions',{search:''})).canCreate);
     await mobile('/pair',{code:gatewayToken,name:'token B'});
     assert.notEqual(cookie,first);
     const second=(await mobile('/session')).binding;
     admin('revoke',binding);
     assert.equal((await mobile('/session')).binding,second);
     admin('revoke',second);
     await mobile('/session',undefined,401);
     cookie=binding='';
    }
    const invite={code:link.hash.slice(1),name:'fixture'};
    await mobile('/pair',invite);
    assert.ok(cookie);
    await mobile('/pair',invite,403);
    const session=await mobile('/session');
    await mobile('/sessions',{search:''},401);
    binding=session.binding;
    assert.ok((await mobile('/sessions',{search:''})).canCreate);
    if(direct){
     await mobile('/work',{action:'choices'});
     const sid=remoteSid||session.sid;
     if(remote){
      const directory=await mobile('/sessions',{search:''});
      assert.equal(directory.items.find((item:any)=>item.id===sid)?.node,'test');
      binding+=':'+sid;
      const files=web+'/api/sessions/'+sid+'/files';
      assert.equal((await (await fetch(files)).json()).remote,true);
      assert.ok(!(await fetch(files+'?path=notice.txt')).ok);
     }
     await mobile('/turn',{commandId:randomUUID(),text},202);
     const phone=await mobile('/events');
     const desktop=await fetch(web+'/api/sessions/'+sid+'/events',{signal});
     const {Readable}=await import('node:stream');
     async function collect(body:ReadableStream<Uint8Array>){
      const events=[];
      for await(const item of readSessionEvents(body)){
       events.push(item);
       const payload=item.event.payload;
       if(payload.type==='run.status'&&['completed','failed'].includes(payload.status)){
        const failure=events.find(e=>e.event?.payload?.type==='run.error')?.event.payload.code;
        const reason=/^[A-Z_]{1,64}$/.test(failure)?failure:'Unexpected run status';
        assert.equal(payload.status,process.argv.includes('--live')?'completed':'failed',reason);
        return events;
       }
      }
      throw Error('Early stream close');
     }
     const [a,b]=await Promise.all([collect(Readable.toWeb(phone)),collect(desktop.body!)]);
     assert.ok(JSON.stringify(a)===JSON.stringify(b));
     if(remote)assert.ok(!JSON.stringify(a).includes(decoy));
     if(offline){
      assert.ok(a.some(e=>e.event.payload.type==='tool.result'&&e.event.payload.result.includes('NODE_OFFLINE')));
     }else if(remote){
      const payloads=a.map(e=>e.event.payload);
      if(report){
        assert.ok(payloads.some(p=>p.type==='tool.result'&&p.name==='office_read'&&!p.isError));
        assert.ok(!payloads.some(p=>p.type==='tool.start'&&p.name==='bash'));
      }else if(search){
        assert.ok(payloads.some(p=>p.type==='tool.result'&&['glob','grep'].includes(p.name)&&!p.isError));
        assert.ok(!JSON.stringify(a).includes('.private'));
      }else if(computer){
        assert.ok(payloads.some(p=>p.type==='tool.result'&&p.name==='computer'&&!p.isError));
        assert.ok(!JSON.stringify(a).includes('fixture-only-canary'));
        assert.equal(readFileSync(join(dir,'typed'),'utf8'),marker);
        for(let i=0;i<50&&existsSync(join(dir,'lease'));i++)await new Promise(r=>setTimeout(r,20));
        assert.ok(!existsSync(join(dir,'lease')));
      }else if(large){
        const size=readFileSync(join(root,'report.csv')).length;
        console.log('Generated CSV bytes',size);
        assert.ok(size>8*1024*1024);
      }else if(officeNode){
        if(recovery){
          const receipts=payloads.filter(p=>p.type==='tool.result'&&p.name==='bash'&&!p.isError)
            .map(p=>JSON.parse(p.result).value);
          assert.equal(createHash('sha256').update(readFileSync(join(root,'export.py'))).digest('hex'),sourceHash);
          assert.ok(!JSON.stringify(a).includes(root));
          if(officeRoot)assert.ok(!JSON.stringify(a).includes(officeRoot));
          assert.ok(receipts.some(r=>r.output.includes('Exporter: . <office-runtime>')));
          // The model may inspect the exporter and choose a writable directory immediately.
          const denied=receipts.filter(r=>r.exitCode!==0&&/Operation not permitted|Permission denied/i.test(r.output));
          for(const r of denied)assert.ok(r.hint?.includes('TMPDIR'));
          assert.ok(receipts.some(r=>r.exitCode===0&&r.artifacts?.length===2));
          console.log('Exporter unchanged, private prefixes absent from SSE, denied commands:',denied.length);
        }
        console.log("Expected documents present",["report.docx","report.pptx"].map(name=>existsSync(join(root,name))));
        for(const event of payloads.filter(e=>e.type==='tool.result'&&e.name==='bash')){
          const {value,error}=JSON.parse(event.result);
          console.log('Sandbox receipt',value?.status,value?.exitCode,error?.code??value?.error,
            value?.artifacts?.length,String(value?.output).match(/(ModuleNotFoundError|PermissionError|SyntaxError|not found|Operation not permitted|No such file|Traceback)/)?.[0]);
        }
        const {inspectOffice}=await import('../packages/host/src/office.ts');
        for(const name of ['report.docx','report.pptx']){
          assert.ok(!existsSync(join(workspace(join(dir,'host.sqlite'),sid),name)));
          assert.ok(payloads.some(p=>p.type==='tool.result'&&p.name==='bash'&&!p.isError&&
            JSON.parse(p.result).value.artifacts?.includes(name)));
          const preview=await inspectOffice(name,readFileSync(join(root,name)));
          assert.ok(preview.rows.some(row=>row.text.includes(marker)));
        }
      }else assert.ok(payloads.some(p=>p.type==='tool.result'&&p.name==='read'&&!p.isError&&p.result.includes(marker)));
      if(edit){
        assert.ok(payloads.some(p=>p.type==='tool.result'&&p.name==='office_save_version'&&!p.isError&&JSON.parse(p.result).value.location==='node'));
        assert.equal(readFileSync(join(root,'orders-v2.xlsx'),'utf8'),decoy);
        execFileSync('python3',['-I','-c',`from openpyxl import load_workbook
import sys
if sys.argv[5]=='large':
    from zipfile import ZipFile
    with ZipFile(sys.argv[1]) as src, ZipFile(sys.argv[2]) as dst:
        part='xl/embeddings/sample.bin'
        assert src.read(part)==dst.read(part) and dst.getinfo(part).file_size==9<<20
rows=list(load_workbook(sys.argv[1]).active.values)
rows[2]=(sys.argv[3],'北区',300 if sys.argv[4]=='batch' else 270)
if sys.argv[4]=='batch':
    rows[3]=(sys.argv[3],'南区',46)
assert list(load_workbook(sys.argv[2]).active.values)==rows`,join(root,orders),join(root,'orders-v3.xlsx'),marker,batch?'batch':'single',bigBook?'large':'small']);
        const {readdirSync}=await import('node:fs');
        assert.deepEqual(readdirSync(root).filter(name=>name.endsWith('.xlsx')).sort(),
          ['orders-v2.xlsx','orders-v3.xlsx','orders.xlsx']);
        if(batch)console.log('Verified three replacements in one new workbook');
      }else if(create){
        for(const name of ['report.md','report.xlsx']){
          assert.ok(!existsSync(join(workspace(join(dir,'host.sqlite'),sid),name)));
          assert.ok(payloads.some(p=>p.type==='tool.result'&&!p.isError&&p.result.includes(name)&&JSON.parse(p.result).value.location==='node'));
        }
        assert.ok(readFileSync(join(root,'report.md'),'utf8').includes(marker));
        execFileSync('python3',['-I','-c',`import zipfile,sys
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    assert any(sys.argv[2].encode() in z.read(n) for n in z.namelist() if n.startswith('xl/'))`,join(root,'report.xlsx'),marker]);
      }
      if(create||officeNode){
        const names=edit?['orders-v3.xlsx']:large?['report.csv']:create?['report.xlsx','report.md']:['report.docx','report.pptx'];
        const endpoint=web+'/api/sessions/'+sid+'/files';
        const listing=await (await fetch(endpoint)).json();
        const grant=(action:string)=>admin(action,session.binding,sid);
        grant('previewOff');
        const read=(path:string,status=200)=>mobile('/work',{action:'preview',path},status);
        await read(names[0],409);
        grant('previewOn');
        const original=(path:string,offset=0,version='',status=200)=>
          mobile('/work',{action:'original',path,offset:String(offset),version},status);
        const desktopPart=(path:string,offset=0,version='')=>fetch(endpoint+'/original',{
          method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({revision:listing.revision,path,offset,version})
        });
        await original(names[0],0,'',409);
        grant('transferOn');
        const phoneList=await mobile('/work',{action:'files'});
        if(report){
          assert.equal(createHash('sha256').update(readFileSync(join(root,orders))).digest('hex'),sourceHash);
          assert.ok(!phoneList.files.includes(orders));
          assert.ok(!(await desktopPart(orders)).ok);
          await original(orders,0,'',409);
          console.log('Source unchanged and excluded from both delivery endpoints');
        }
        for(const path of names){
          assert.ok(phoneList.files.includes(path),path);
          const url=endpoint+'?preview=1&revision='+listing.revision+'&path='+path;
          const preview=await (await fetch(url)).json();
          assert.equal(preview.remote,true);
          if(large)assert.ok(preview.truncated&&preview.body.length<=16000);
          assert.ok(preview.body.includes(marker));
          if(report&&!edit){
            for(const token of ['东区','西区','176','270','446'])assert.ok(preview.body.includes(token),token);
          }
          assert.equal((await read(path)).body,preview.body);
          assert.ok(!JSON.stringify(preview).includes('proof'));
          const source=readFileSync(join(root,path));
          const digest=createHash('sha256').update(source).digest('hex');
          let offset=0;
          do{
            const version=offset?digest:'';
            const part=await original(path,offset,version);
            assert.deepEqual(await (await desktopPart(path,offset,version)).json(),part);
            assert.equal(part.version,digest);
            assert.equal(part.size,source.length);
            const bytes=Buffer.from(part.chunk,'base64');
            assert.ok(bytes.length>0&&bytes.equals(source.subarray(offset,offset+bytes.length)));
            if(large&&!offset){
              grant('previewOn');
              await original(path,bytes.length,digest,409);
              grant('transferOn');
            }
            offset+=bytes.length;
          }while(offset<source.length);
          assert.ok(!existsSync(join(workspace(join(dir,'host.sqlite'),sid),path)));
        }
        grant('previewOn');
        await original(names[0],0,'',409);
        assert.ok((await read(names[0])).body.includes(marker));
        grant('previewOff');
        await read(names[0],409);
        const changed=names.at(-1)!;
        writeFileSync(join(root,changed),decoy);
        assert.ok(!(await desktopPart(changed)).ok);
        console.log('Originals matched on both clients, preview-only downgrade blocked export');
        assert.ok(!(await fetch(endpoint+'?preview=1&revision='+listing.revision+'&path='+changed)).ok);
        console.log('Desktop and phone previews, revocation and version fence passed:',names.length);
      }
      assert.ok(payloads.map(p=>p.type==='message.delta'?p.text:'').join('').includes(marker));
     }
     binding=session.binding;
     console.log('Direct mobile and desktop SSE matched:',a.length);
    }
    const check=new Store(join(dir,'host.sqlite'));
    try {
     const access=check.db.prepare('SELECT sync_new FROM paired_devices').get();
     assert.equal(access?.sync_new,2);
     const next=check.createDesktopSession();
     assert.ok(check.db.prepare('SELECT 1 FROM phone_sessions WHERE sid=?').get(next));
    } finally { check.close(); }
    function admin(...args:string[]) {
     return execFileSync(process.execPath,['apps/gateway/devices.ts',...args],{
      env:{YUKII_DB:join(dir,'host.sqlite'),YUKII_MOBILE_ORIGIN:origin},encoding:'utf8'
     });
    }
    const list=JSON.parse(admin('list'));
    assert.equal(list.length,1);
    assert.equal(list[0].id,binding);
    admin('revoke',binding);
    assert.equal(JSON.parse(admin('list')).length,0);
    await mobile('/session',undefined,401);
   } finally {
    node?.kill();
    if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited;}
   }
   assert.ok(!existsSync(file));
   console.log('Gateway TLS pairing, single-use and cleanup passed');
  }else if(process.argv.includes('--swift')){
   const mockVision=process.argv.includes('--mock-vision');
   const mockModels=process.argv.includes('--mock-models');
   const runtimeEnv=mockVision||mockModels?{
    PATH:process.env.PATH,HOME:dir,TMPDIR:dir,YUKII_DESKTOP_MODELS:'1',
    NODE_OPTIONS:'--import='+new URL(mockModels?'./mobile-model-fixture.mjs':'./mobile-vision-fixture.mjs',import.meta.url).href,
   }:process.env;
   const host=fork(resolve('apps/desktop/service.ts'),[],{cwd:dir,execArgv:[],env:{...runtimeEnv,YUKII_RELAY_URL:origin,YUKII_RELAY_TOKEN:token,YUKII_RELAY_CA:cert}});
   try{
    const [ready]=await once(host,'message',{signal:AbortSignal.timeout(15000)});
    const {sessionId:sid}=await (await fetch(ready.url+'/api/sessions',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).json();
    if(mockModels)host.send({action:'model',config:{provider:'openai',model:'mobile-only',
     baseUrl:'https://api.openai.com/v1',apiKey:'mobile-only-key'}});
    if(mockVision)host.send({action:'model',config:{provider:'openai',model:'fixture-vision',
     baseUrl:'https://api.openai.com/v1',apiKey:'fixture',visionId:'fixture-probe'}});
    const approvals=process.argv.includes('--approvals');
    if(approvals){
     const db=join(dir,'.local','host.sqlite'),store=new Store(db);
     store.setPermission(sid,'always',store.permission(sid).revision);
     store.db.close();
     writeFileSync(join(workspace(db,sid),'first.txt'),'ALLOWED_572');
     writeFileSync(join(workspace(db,sid),'second.txt'),'DENIED_836');
    }
    const uploads=mockVision||process.argv.includes('--uploads');
    const codes=uploads?execFileSync('python3',['-I','scripts/document-fixtures.py',dir,'--uploads'],{encoding:'utf8'}).trim():'';
    const office=!uploads&&process.argv.includes('--office');
    if(office){
     const store=new Store(join(dir,'.local','host.sqlite'));
     store.setPermission(sid,'allow',store.permission(sid).revision);
     store.setPackages(sid,['pptx','docx','xlsx'].map(ext=>({id:'office-'+ext,version:'1.0.0'})));
     store.db.close();
    }
    const trusted=process.argv.includes('--trusted');
    host.send({action:trusted?'myPhone':'multi',sid,id:'native'});
    const [{result}]=await once(host,'message',{signal:AbortSignal.timeout(5000)});
    const pin=new X509Certificate(readFileSync(cert)).fingerprint256.replaceAll(':','');
    const references=process.argv.includes('--references');
    const branches=process.argv.includes('--branches');
    const manage=!office&&!uploads&&(references||branches||mockModels||process.argv.includes("--manage"));
    const child=spawn('apps/ios/.build/debug/Probe',approvals?['--approvals']:mockVision?['--mock-vision']:uploads?['--uploads']:office?['--office']:references?['--manage','--references']:branches?['--manage','--branches']:manage?['--manage']:[],{stdio:['pipe','pipe','inherit'],timeout:office?300000:90000,env:{HOME:dir,TMPDIR:dir}});
    child.stdin.write(origin+'/#'+result.code+'.'+pin+'\n');
    if(office||uploads||manage||approvals){
     assert.equal(String((await once(child.stdout,'data',{signal:AbortSignal.timeout(15000)}))[0]).trim(),'paired');
     let device;
     for(const action of trusted?['list']:approvals?['list','workOn','approvalOn']:manage?['list','workOn','previewOn','organizeOn','scheduleFullOn','modelAdd']:uploads?['list','workOn']:['list','workOn','transferOn']){
      host.send({action,sid,device,id:'grant'});
      const [reply]=await once(host,'message',{signal:AbortSignal.timeout(5000)});
      device=reply.result.devices[0].id;
      if(trusted){
       const d=reply.result.devices[0];
       assert.ok(d.workDefault&&d.work&&d.preview&&d.originals&&d.approvals);
       console.log('Trusted QR verified without per-session grants');
      }
     }
     if(mockModels)host.send({action:'model',config:{provider:'deepseek',model:'desktop-only',
      baseUrl:'https://api.deepseek.com',apiKey:'desktop-only-key'}});
     if(manage){
      const root=workspace(join(dir,'.local','host.sqlite'),sid);
      for(let i=0;i<105;i++)writeFileSync(join(root,'page-'+i+'.txt'),'fixture-'+i);
      writeFileSync(join(root,'.page-hidden.txt'),'hidden');
      writeFileSync(join(root,'page-script.js'),'unsupported');
     }
     child.stdin.write('ready\n');
    }
    if(manage){
     assert.equal(String((await once(child.stdout,'data',{signal:AbortSignal.timeout(15000)}))[0]).trim(),'updated');
     const response=await fetch(ready.url+'/api/sessions/'+sid+'/events?settings=1',{signal:AbortSignal.timeout(4000)});
     let changes=0;
     for await(const frame of readSessionEvents(response.body)){
      if('change' in frame && frame.change.type==='session.list.changed' && frame.change.sessionId===sid && ++changes===5)break;
     }
     assert.equal(changes,5);
     const db=new Store(join(dir,'.local','host.sqlite'));
     try { schedules(db).add(sid,crypto.randomUUID(),'每隔30分钟整理'); }
     finally { db.close(); }
     const patch=await fetch(ready.url+'/api/sessions/'+sid,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({title:'Desktop',expectedRevision:5})});
     assert.equal(patch.status,200);
     console.log('Five mobile changes reached desktop SSE; desktop renamed the shared session');
    }
    child.stdin.end();
    let log='';
    child.stdout.on('data',chunk=>{log+=chunk});
    assert.equal((await once(child,'close'))[0],0);
    if(manage){
     const stream=await fetch(ready.url+'/api/sessions/'+sid+'/events?settings=1',{signal:AbortSignal.timeout(5000)});
     let scheduled=0;
     for await(const frame of readSessionEvents(stream.body)){
      if('change' in frame && frame.change.type==='schedule.changed' && frame.change.sessionId===sid && ++scheduled===6)break;
     }
     assert.equal(scheduled,6);
     console.log('Desktop SSE received six changes including mobile creation and cancellation');
    }
    const expected=JSON.parse(log.split('\n')[0]);
    assert.equal(Object.keys(expected).length,references?3:branches?4:office||uploads||approvals?1:2);
    if(manage&&!references){
     const url=ready.url+'/api/sessions/'+sid;
     const ratings=await (await fetch(url+'/feedback')).json();
     assert.deepEqual(Object.values(ratings),['up']);
     const stream=await fetch(url+'/events?settings=1',{signal:AbortSignal.timeout(5000)});
     let notified=false;
     for await(const frame of readSessionEvents(stream.body)){
      assert(!JSON.stringify(frame).includes('feedback-probe-only'));
      if('change' in frame && frame.change.type==='feedback.changed' && frame.change.sessionId===sid){notified=true;break}
     }
     assert(notified);
     console.log('Swift vote reached desktop SSE without exposing feedback details');
    }
    if(mockVision){
     assert.equal(log.trim().split('\n')[1],'JPEG_OK');
     console.log('Mock vision transport received a JPEG from the paired Swift upload');
    }else if(uploads){
     assert.equal(log.trim().split('\n').slice(1).join(' ').trim().replace(/\s+/g,' '),codes);
     console.log('Five random values matched without tools or original download permission');
    }
    if(office)for(const ext of ['pptx','docx','xlsx']){
     const path=join(dir,'verified.'+ext);
     execFileSync('unzip',['-t',path],{stdio:'ignore'});
     execFileSync('python3',['-c',`import sys, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(sys.argv[1]) as doc:
    text = ''.join(''.join(ET.fromstring(doc.read(name)).itertext()) for name in doc.namelist() if name.endswith('.xml'))
    if sys.argv[1].endswith('.xlsx'):
        assert any(name.startswith('xl/worksheets/sheet') for name in doc.namelist())
        assert '预算' in text and any(ch.isdigit() for ch in text)
    else:
        assert '春季读书会' in text`,path]);
     console.log(ext,'verified',readFileSync(path).length);
    }
    for(const [session,ids] of Object.entries(expected)){
     const response=await fetch(ready.url+'/api/sessions/'+session+'/events',{signal:AbortSignal.timeout(10000)});
     const actual=[],decisions=[],results=[];
     let completed=0;
     for await(const e of readSessionEvents(response.body)){
      if(!e.event)continue;
      assert.equal(e.sessionId,session);
      if(mockModels)assert.doesNotMatch(JSON.stringify(e),/mobile-only-key|desktop-only-key/);
      if(mockVision)assert.doesNotMatch(JSON.stringify(e),/base64,|\/9j\/|fixture-probe/);
      actual.push(e.event.eventId);
      const p=e.event.payload;
      if(p.type==='tool.approval.resolved')decisions.push(p.state);
      if(p.type==='tool.result')results.push(p.result);
      if(p.type==='run.status'&&p.status==='completed'&&++completed===(approvals?2:1))break;
     }
     if(approvals){
      assert.deepEqual(decisions,['approved','consumed','rejected']);
      assert.equal(results.length,2);
      assert.match(results[0],/ALLOWED_572/);
      assert.doesNotMatch(results.join(''),/DENIED_836/);
      console.log('Approval restored from cursor twice; one read consumed, second rejected');
     }
     assert.ok(actual.length>0);
     assert.deepEqual(actual,ids);
     console.log('Swift / desktop SSE events matched:',actual.length);
    }
   }finally{if(host.connected){host.disconnect();await once(host,'exit');}}
  }else{
  const tunnels=new Set();
  server.on('upgrade',(_,socket)=>{tunnels.add(socket);socket.once('close',()=>tunnels.delete(socket));});
  const child=spawn('python3',['scripts/verify-desktop.py','--pair'],{stdio:['inherit','inherit','inherit','pipe'],env:{...process.env,YUKII_RELAY_URL:origin,YUKII_RELAY_TOKEN:token,YUKII_RELAY_CA:cert}});
  child.stdio[3].on('data',()=>{for(const socket of tunnels)socket.destroy();});
  process.exitCode=(await once(child,'exit'))[0]??1;
  }
 }finally{server.closeAllConnections();server.close();}
}finally{rmSync(dir,{force:true,recursive:true});}
