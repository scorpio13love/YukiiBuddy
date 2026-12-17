import {currentModel,setModel} from '../../packages/models/src/selection.ts';
import { ensureLocalDirectory } from '../../packages/host/src/private-directory.ts';
import '../../packages/host/src/private-logs.cjs';
import {connectRelay} from './pairing.ts';
import {randomUUID} from 'node:crypto';
import {startGateway} from '../gateway/server.ts';
import {Store} from '../../packages/host/src/store.ts';

import {nativeTarget,watchRuns} from './native.ts';

ensureLocalDirectory();
const db='.local/host.sqlite';
const store=new Store(db);
const requests = new Map<string, (ok: boolean) => void>();
function requestControl(sid:string, device:string, command:string, trusted:boolean) {
 const id=randomUUID();
 return new Promise<boolean>(resolve=>{
  const timer=setTimeout(()=>{requests.delete(id);resolve(false);},3000);
  requests.set(id,ok=>{clearTimeout(timer);requests.delete(id);resolve(ok);});
  process.send?.({type:'device-remote',id,sid,device,command,trusted});
 });
}
let relay;
let local=false, starting=false;
import {startLan,rememberedLan,forgetLan} from './lan.ts';
let modelReady=false;
const relayToken=process.env.YUKII_RELAY_TOKEN;
delete process.env.YUKII_RELAY_TOKEN;
const gateway=await startGateway({
 onLaunch:child=>{
  child.on('message', (event:any) => {
   if(event?.type==='phone-model' && child.connected) {
    let config;
    try { config=relay?.model(event.run); } catch { /* revoked or expired */ }
    child.send({type:'phone-model-result',id:event.id,config});
   }
   if(event?.type==='phone-images' && child.connected) {
    let images;
    try { images=relay?.images(event.run); } catch { /* expired or revoked */ }
    child.send({type:'phone-images-result',id:event.id,images});
   }
   if(event?.type === 'device-guide' && process.connected && child.connected) {
    const {type,command,action,x,y}=event;
    process.send?.({type,command,action,x,y});
   }
  });
  if(modelReady)child.send({type:'model-config',config:currentModel()});},
 onExhausted:()=>process.send?.({type:'unavailable'})});
const {runtime,url}=gateway;
try{relay=connectRelay(store,process.env.YUKII_RELAY_URL??'',relayToken??'',undefined,requestControl,url);}
catch{console.warn('Invalid relay configuration; pairing disabled');}
if(!relay && !process.env.YUKII_RELAY_URL && rememberedLan()){
 try{relay=await startLan(store,url,undefined,requestControl);local=true;}
 catch{console.warn('LAN restore unavailable');}
}

for(const name of Object.keys(process.env))if(name.startsWith('YUKII_APNS_'))delete process.env[name];
const timer=setInterval(watchRuns(store,(status,sid)=>process.send?.({type:'notify',status,sid})),1000);
let watch='',seen='',until=0;
const check=setInterval(()=>{
 if(!watch)return;
 const row=store.db.prepare('SELECT id,status FROM runs WHERE command_id=?').get(watch);
 if(!row&&Date.now()<until)return;
 if(row&&['queued','running','waiting_approval'].includes(String(row.status))){
  if(seen!==row.id){seen=String(row.id);process.send?.({type:'device-active',command:watch,run:seen});}
  return;
 }
 process.send?.({type:'device-end',command:watch,completed:row?.status==='completed'});watch=seen='';
},120);
process.on('message',async ({id,sid,revision,path,action,device,command,accepted,config,resetShared})=>{
 if(action==='model'){
  if(resetShared)relay?.clearModels();
  if(config?.visionId!==currentModel()?.visionId)relay?.clearImages();
  setModel(config);
  modelReady=true;
  if(runtime.child.connected)runtime.child.send({type:'model-config',config});
  return;
 }
 if(action==='device-reply'){requests.get(id)?.(accepted===true);return;}
 if(action==='revoke'||action==='workspaceOff')process.send?.({type:'device-revoke',device});
 if(action==='device-watch'){watch=command;until=Date.now()+10000;return}
 if(action==='device-stop'){
  const row=store.db.prepare('SELECT id,session_id FROM runs WHERE command_id=?').get(command);
  if(row)store.cancel(String(row.session_id),String(row.id));
  return;
 }
 if(action){
  try{
   if(action==='lan' && !relay && !starting){
    starting=true;
    try{relay=await startLan(store,url,undefined,requestControl);local=true;}finally{starting=false;}
    action='myPhone';
   }
   if(action==='lanStop' && local){relay.stop(true);relay=undefined;local=false;}
   if(!relay && rememberedLan()){
    if(action==='lanStop')forgetLan(store);
    else if(action==='list'){
     process.send?.({type:'devices',id,result:{local:true,offline:true,devices:[],online:false}});
     return;
    }
   }
   process.send?.({type:'devices',id,result:await relay?.manage(action,sid,device)??null});
  }
  catch{process.send?.({type:'devices',id,result:null});}
  return;
 }
 try{process.send?.({type:'target',id,target:nativeTarget(store,db,sid,revision,path)});}
 catch{process.send?.({type:'target',id});}
});
function stop(){
 clearInterval(check);clearInterval(timer);relay?.stop();gateway.stop();
 store.close();if(process.connected)process.disconnect();
}
process.once('disconnect',stop);
process.send?.({type:'ready',url});
