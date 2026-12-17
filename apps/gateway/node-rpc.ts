import {nodeFileLimit} from '../../packages/contracts/src/node-transfer.ts';
import type {ChildProcess} from 'node:child_process';
import {phoneFilePath} from '../../packages/host/src/directory.ts';
import {createHash,randomBytes} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {WebSocket} from 'ws';

type Request={type:'node-call'|'node-cancel'|'node-release';request:string;run:string;call:string;name:string;args:unknown};
type Reply={error:string}|{value:unknown};
type Pending={original?:boolean;record?:(files:unknown)=>void;controlRun?:string;socket:WebSocket;finish:(reply:Reply)=>void;cancel:()=>void};

export function nodeRPC(db:DatabaseSync,origin:string,connected:Map<string,WebSocket>){
  const runScopes=new Map<string,{socket:WebSocket;run:string}>();
  // A desktop lease belongs to one socket generation, even between model requests.
  const controls=new Map<string,{socket:WebSocket;scope:string;deadline:number;timer:NodeJS.Timeout;lost:()=>void}>();
  function release(run:string,interrupted=false){
    const entry=controls.get(run);
    if(!entry)return;
    controls.delete(run);
    clearInterval(entry.timer);
    if(entry.socket.readyState===WebSocket.OPEN)
      entry.socket.send(JSON.stringify({type:'release',scope:entry.scope}));
    if(interrupted)entry.lost();
    for(const call of pending.values())if(call.controlRun===run)call.cancel();
  }
  const pending=new Map<string,Pending>();
  // Claim before dispatch. An interrupted call has an unknown outcome and must not be replayed.
  db.exec('CREATE TABLE IF NOT EXISTS node_calls(id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE)');
  db.exec(`CREATE TABLE IF NOT EXISTS node_deliveries(
    run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,node TEXT NOT NULL,
    path TEXT NOT NULL,proof TEXT NOT NULL,size INTEGER NOT NULL,mtime INTEGER NOT NULL,
    PRIMARY KEY(run,path))`);
  const save=db.prepare('INSERT OR REPLACE INTO node_deliveries VALUES(?,?,?,?,?,?)');
  const claim=db.prepare('INSERT OR IGNORE INTO node_calls VALUES(?,?)');
  const target=db.prepare(`SELECT n.id,s.execution_tools FROM runs r JOIN sessions s ON s.id=r.session_id
    JOIN execution_nodes n ON n.id=s.execution_node
    WHERE r.id=? AND r.status='running' AND n.origin=? AND n.pending=0 AND n.expires>?`);
  const eligible=db.prepare(`SELECT 1 FROM runs WHERE id=? AND mode='default' AND goal_id IS NULL
    AND substr(input,1,9)='/computer' AND trim(substr(input,10,1),char(9,10,13,32))='' AND command_id NOT LIKE 'schedule:%' AND command_id NOT LIKE 'inbox:%'`);
  function dispatch(msg:Request,reply:(value:Reply)=>void,lost=()=>{}){
    const lookup=()=>target.get(msg.run,origin,Date.now());
    const row=lookup();
    const node=row?.id;
    const socket=typeof node==='string'&&connected.get(node);
    if(!socket||socket.readyState!==WebSocket.OPEN)return reply({error:'NODE_OFFLINE'});
    // The child cannot expand a read-only binding even if the node permits more.
    const grants=JSON.parse(String(row?.execution_tools??'[]'));
    const begin=msg.name==='computer_begin';
    const control=begin||msg.name==='computer';
    if(control&&(!eligible.get(msg.run)||(begin?controls.has(msg.run):controls.get(msg.run)?.socket!==socket)))
      return reply({error:'DEVICE_NOT_ARMED'});
    const grant=({office_save_version:'office-save',office_read:'office-read',glob:'search',grep:'search',computer_begin:'computer',computer:'computer',write:'create',office_create_xlsx:'create',bash:'bash',browser:'browser'} as Record<string,string>)[msg.name];
    const office=msg.name==='office_read'||msg.name==='office_save_version';
    if(office&&(!Array.isArray(grants)||!grants.includes('office-read')))return reply({error:'NODE_TOOL_DENIED'});
    if(msg.name!=='read'&&(!grant||!Array.isArray(grants)||!grants.includes(grant)))
      return reply({error:'NODE_TOOL_DENIED'});
    const id=createHash('sha256').update(JSON.stringify(begin?[node,msg.run,'control-begin',1]:[node,msg.run,msg.call])).digest('hex');
    const scope=control||msg.name==='browser'||office?createHash('sha256').update(JSON.stringify([node,msg.run])).digest('hex'):undefined;
    const frame=JSON.stringify({type:'call',id,scope,name:msg.name,args:msg.args});
    if(Buffer.byteLength(frame)>131072)return reply({error:'NODE_INPUT_LIMIT'});
    if(!claim.run(id,msg.run).changes)return reply({error:'NODE_DUPLICATE'});
    function finish(result:Reply){
      if(!pending.delete(id))return;
      clearTimeout(timer);
      if(begin&&'error' in result)release(msg.run);
      reply(lookup()?.id===node?result:{error:'NODE_UNAVAILABLE'});
    }
    function cancel(){
      if(!pending.has(id))return;
      if(socket && socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:'cancel',id}));
      finish({error:'NODE_CANCELLED'});
    }
    const timer=setTimeout(cancel,begin?65000:30000);
    if(begin&&scope){
      const pulse=setInterval(()=>{
        if(performance.now()>=entry.deadline||socket.readyState!==WebSocket.OPEN||lookup()?.id!==node)return release(msg.run,true);
        socket.send(JSON.stringify({type:'pulse',scope}));
      },500);
      const entry={socket,scope,timer:pulse,lost,deadline:performance.now()+2000};
      controls.set(msg.run,entry);
    }
    if(!control&&scope)runScopes.set(scope,{socket,run:msg.run});
    function record(files:unknown){
      if(!['bash','write','office_create_xlsx','office_save_version'].includes(msg.name)||!Array.isArray(files)||lookup()?.id!==node)return;
      for(const file of files.slice(0,32)){
        if(phoneFilePath(file?.path)&&typeof file.proof==='string'&&/^[a-f0-9]{64}$/.test(file.proof)
          &&Number.isSafeInteger(file.size)&&file.size>=0&&file.size<=nodeFileLimit)
          save.run(msg.run,node,file.path,file.proof,file.size,Date.now());
      }
    }
    pending.set(id,{socket,finish,cancel,record,controlRun:control?msg.run:undefined});
    socket.send(frame,error=>{if(error)finish({error:'NODE_OFFLINE'});});
    return cancel;
  }
  return {
    dispatch,release,
    async preview(node:string,path:string,proof:string,part?:{offset:number;version:string}){
      const socket=connected.get(node);
      const valid=()=>socket&&socket===connected.get(node)&&socket.readyState===WebSocket.OPEN&&
        db.prepare('SELECT 1 FROM execution_nodes WHERE id=? AND origin=? AND expires>? AND pending=0').get(node,origin,Date.now());
      if(!socket||!valid())throw Error('PREVIEW_UNAVAILABLE');
      const id=randomBytes(32).toString('hex');
      return new Promise<unknown>((resolve,reject)=>{
        function finish(reply:Reply){
          if(!pending.delete(id))return;
          clearTimeout(timer);
          if('value' in reply&&valid())resolve(reply.value);
          else reject(Error('PREVIEW_UNAVAILABLE'));
        }
        function cancel(){
          if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:'cancel',id}));
          finish({error:'NODE_CANCELLED'});
        }
        const timer=setTimeout(cancel,7000);
        pending.set(id,{socket,finish,cancel,original:!!part});
        socket.send(JSON.stringify({type:part?'original':'preview',id,path,proof,...part}),error=>{if(error)finish({error:'NODE_OFFLINE'});});
      });
    },
    cleanup(){
      for(const [scope,{socket,run}] of runScopes){
        const status=db.prepare('SELECT status FROM runs WHERE id=?').get(run)?.status;
        if(status==='running'||status==='waiting_approval')continue;
        if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify({type:'release',scope}));
        runScopes.delete(scope);
      }
    },
    disconnect(socket:WebSocket){
      for(const [run,entry] of controls)if(entry.socket===socket)release(run,true);
      for(const [scope,entry] of runScopes)if(entry.socket===socket)runScopes.delete(scope);
      for(const p of pending.values())if(p.socket===socket)p.finish({error:'NODE_OFFLINE'});
    },
    receive(socket:WebSocket,data:string){
      try{
        const msg=JSON.parse(data);
        if(msg.type==='device-stop'||msg.type==='pulse-ack'){
          for(const [run,entry] of controls){
            if(entry.socket!==socket||entry.scope!==msg.scope)continue;
            if(msg.type==='device-stop'||performance.now()>=entry.deadline)release(run,true);
            else entry.deadline=performance.now()+2000;
          }
          return;
        }
        if(msg.type!=='result')return socket.close(1008);
        const p=pending.get(msg.id);
        if(!p||p.socket!==socket)return;
        if(typeof msg.error==='string'&&/^[A-Z_]{1,64}$/.test(msg.error))p.finish({error:msg.error});
        else if('value' in msg && JSON.stringify(msg.value).length<=(p.original?524800:32768)){
          p.record?.(msg.files);
          p.finish({value:msg.value});
        }
        else p.finish({error:'NODE_INVALID_RESULT'});
      }catch{socket.close(1008);}
    }
  };
}

export function serveNodeCalls(child:ChildProcess,get:()=>ReturnType<typeof nodeRPC>|undefined){
  const active=new Map<string,()=>void>();
  const leases=new Set<string>();
  child.on('message',(msg:Request)=>{
    if(msg?.type==='node-release'){
      if(leases.delete(msg.run))get()?.release(msg.run);
      return;
    }
    if(msg?.type==='node-cancel')return active.get(msg.request)?.();
    if(msg?.type!=='node-call')return;
    function reply(result:Reply){
      active.delete(msg.request);
      if(child.connected)child.send({type:'node-result',request:msg.request,...result},()=>{});
    }
    const rpc=get();
    if(!rpc)return reply({error:'NODE_OFFLINE'});
    if(msg.name==='computer_begin')leases.add(msg.run);
    const cancel=rpc.dispatch(msg,reply,()=>{
      leases.delete(msg.run);
      if(child.connected)child.send({type:'node-stopped',run:msg.run},()=>{});
    });
    if(cancel)active.set(msg.request,cancel);
  });
  child.once('disconnect',()=>{
    for(const run of leases)get()?.release(run);
    for(const cancel of active.values())cancel();
  });
}
