import {controlBridge} from './control.ts';
import '../../packages/host/src/private-logs.cjs';
import {WebSocket} from 'ws';
import {realpathSync,rmSync,existsSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,relative,isAbsolute,sep,dirname} from 'node:path';
import {Jobs} from '../../packages/builtin-tools/src/index.ts';

import {executor,nodeTools} from './calls.ts';
let workspace='';

const root=join(homedir(),'.yukiibuddy','nodes');
const profile=process.env.YUKII_NODE_PROFILE??'default';
if(!/^[a-zA-Z0-9_-]{1,48}$/.test(profile))throw Error('INVALID_PROFILE');
const path=join(root,profile+'.json');
let enrolling=process.argv.includes('--pair');
if(enrolling && existsSync(path)){
  console.error('此配置已配对。请使用其他 YUKII_NODE_PROFILE。');
  process.exit(1);
}
if(!enrolling && (!existsSync(path) || (process.platform!=='win32' && (statSync(path).mode&0o077)))){
  console.error('请先配对节点，凭据文件仅允许当前用户读写。');
  process.exit(1);
}
const config=JSON.parse(readFileSync(enrolling?0:path,'utf8'));
const {origin}=config;
if(new URL(origin).origin!==origin || !origin.startsWith('https://') || !/^[a-f0-9]{64}$/.test(config.token))
  throw Error('INVALID_NODE_CONFIG');

const grants=['search','office-read','office-save','create','bash','browser'].filter(name=>process.argv.includes('--'+name));
const directory=process.env.YUKII_NODE_READ_ROOT;
if(grants.length){
  if(!directory)throw Error('NODE_DIRECTORY_REQUIRED');
  const dir=realpathSync(directory);
  const inside=(a:string,b:string)=>{
    const rel=relative(a,b);
    return !isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep);
  };
  const privateDir=join(realpathSync(homedir()),'.yukiibuddy');
  if(dirname(dir)===dir||inside(dir,privateDir)||inside(privateDir,dir)||inside(dir,realpathSync(process.cwd())))
    throw Error('DEDICATED_WORKSPACE_REQUIRED');
}
const jobs=grants.includes('bash')?new Jobs():undefined;
// Jobs() creates a private temporary directory. Never remove a caller-supplied path.
if(jobs)process.once('beforeExit',()=>{
  jobs.close();
  rmSync(dirname(jobs.path),{recursive:true,force:true});
});
const control=process.connected&&process.argv.includes('--computer')
  ? controlBridge({env:process.env,send:event=>{if(process.connected)process.send?.(event,()=>{});}}):undefined;
if(control){
  process.on('message',msg=>control.local(msg as Parameters<typeof control.local>[0]));
  process.once('disconnect',()=>{control.stop(false);stop();});
}
const calls=executor(nodeTools(directory,id=>{workspace=id;},grants,jobs,()=>config.token),grants.includes('browser'),control);
let stopped=false,attempt=0;
let retry:NodeJS.Timeout|undefined;
let current:WebSocket|undefined;
function stop() {
  stopped=true;
  clearTimeout(retry);
  calls.stop();
  current?.terminate();
  if(process.connected)process.disconnect();
}
function connect(){
  const url=origin.replace(/^https:/,'wss:')+(enrolling?'/node/enroll':'/node/connect');
  const socket=new WebSocket(url,{
    headers:{authorization:'Bearer '+config.token,...(workspace?{'x-node-workspace':workspace}:{})},handshakeTimeout:8000,maxPayload:131072
  });
  current=socket;
  let expiry:NodeJS.Timeout;
  const refresh=()=>{
    clearTimeout(expiry);
    expiry=setTimeout(()=>socket.terminate(),30000);
  };
  socket.on('open',refresh);
  socket.on('ping',refresh);
  socket.on('error',()=>{calls.stop();socket.terminate();});
  socket.on('unexpected-response',(_,response)=>{
    response.resume();
    if(response.statusCode===412){
      console.error('工作目录已变更，请恢复原目录或重新配对新节点。');
      stopped=true;
      process.exitCode=1;
    }
    if([401,403].includes(response.statusCode??0)){
      console.error('节点授权无效、过期或已撤销。');
      process.exitCode=1;
      stopped=true;
    }
    socket.terminate();
  });
  socket.once('message',raw=>{
    try {
      const message=JSON.parse(raw.toString());
      if(message.type!=='ready'||typeof message.id!=='string')throw Error('INVALID_REPLY');
      if(enrolling){
        if(!/^[a-f0-9]{64}$/.test(message.token))throw Error('INVALID_TOKEN');
        config.token=message.token;
        config.id=message.id;
        mkdirSync(root,{recursive:true,mode:0o700});
        writeFileSync(path,JSON.stringify({origin,id:config.id,token:config.token}),{flag:'wx',mode:0o600});
        enrolling=false;
      } else if(message.id!==config.id)throw Error('NODE_CHANGED');
      socket.on('message',data=>{
        try{
          void calls.receive(JSON.parse(data.toString()),reply=>{
            if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify(reply));
          }).catch(()=>socket.terminate());
        }catch{socket.terminate();}
      });
      attempt=0;
      console.log('节点在线');
    }catch{
      console.error('节点注册或凭据保存失败，请检查本地配置。');
      process.exitCode=1;
      stop();
    }
  });
  socket.once('close',()=>{
    calls.stop();
    clearTimeout(expiry);
    if(stopped){if(process.connected)process.disconnect();return;}
    if(!attempt)console.log('节点离线，正在重连');
    retry=setTimeout(connect,Math.min(30000,1000*2**attempt++));
  });
}
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,stop);
connect();
