import {createHash,randomBytes} from 'node:crypto';
import {connectorRevision,type ConnectorConfig} from './config.ts';
import type {Store} from '../../host/src/store.ts';

type Grant={access:string;refresh?:string;expires:number;hash:string;pending?:Promise<void>};
type Login={sid:string;id:string;revision:number;hash:string;verifier:string;redirect:string;expires:number};
const nonce=()=>randomBytes(32).toString('base64url');
const key=(sid:string,id:string)=>sid+':'+id;
async function post(url:string,params:Record<string,string>){
 return fetch(url,{method:'POST',redirect:'error',body:new URLSearchParams(params),signal:AbortSignal.timeout(10000)});
}
async function exchange(c:ConnectorConfig,params:Record<string,string>):Promise<Grant>{
 const a=c.oauth!;
 const r=await post(a.tokenUrl,{client_id:a.clientId,resource:c.url,...params});
 if(!r.ok){
  const problem=await r.json().catch(()=>null);
  throw Error(problem?.error==='invalid_grant'?'OAUTH_INVALID_GRANT':'OAUTH_EXCHANGE_FAILED');
 }
 const data=await r.json();
 if(typeof data.access_token!=='string'||!data.access_token||data.token_type?.toLowerCase()!=='bearer'||
    data.refresh_token!==undefined&&typeof data.refresh_token!=='string'||
    data.expires_in!==undefined&&(!Number.isFinite(data.expires_in)||data.expires_in<=0))throw Error('OAUTH_INVALID_RESPONSE');
 return {hash:connectorRevision(c),access:data.access_token,refresh:data.refresh_token,
  expires:data.expires_in===undefined?Infinity:Date.now()+data.expires_in*1000};
}

// Owned by the loopback Host, never serialized to the session DB or event log.
export class OAuthSessions{
 private grants=new Map<string,Grant>();
 private logins=new Map<string,Login>();
 private store:Store;
 constructor(store:Store){this.store=store;}
 ready(sid:string,c:ConnectorConfig){
  const g=this.grants.get(key(sid,c.id));
  return !!g&&g.hash===connectorRevision(c)&&(g.expires>Date.now()||!!g.refresh);
 }
 start(sid:string,c:ConnectorConfig,revision:number,redirect:string){
  const a=c.oauth!;
  if(this.ready(sid,c))throw Error('CONNECTOR_CONFLICT');
  for(const [state,l] of this.logins)if(l.expires<=Date.now()||l.sid===sid&&l.id===c.id)this.logins.delete(state);
  const state=nonce(),verifier=nonce();
  this.logins.set(state,{sid,id:c.id,revision,hash:connectorRevision(c),redirect,verifier,expires:Date.now()+300000});
  const url=new URL(a.authorizeUrl);
  url.search=new URLSearchParams({response_type:'code',client_id:a.clientId,redirect_uri:redirect,state,resource:c.url,
   code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url'),
   ...(a.scope?{scope:a.scope}:{})}).toString();
  return url.href;
 }
 async finish(params:URLSearchParams,configs:()=>ConnectorConfig[]){
  const state=params.get('state')??'',l=this.logins.get(state);
  this.logins.delete(state);
  const code=params.get('code');
  if(!l||l.expires<=Date.now()||!code||params.has('error')||params.getAll('code').length!==1||params.getAll('state').length!==1)throw Error('OAUTH_INVALID_CALLBACK');
  const current=()=>configs().find(c=>c.id===l.id&&connectorRevision(c)===l.hash);
  const c=current();if(!c)throw Error('CONNECTOR_CONFLICT');
  const grant=await exchange(c,{grant_type:'authorization_code',code,code_verifier:l.verifier,redirect_uri:l.redirect});
  if(!current())throw Error('CONNECTOR_CONFLICT');
  this.store.setConnector(l.sid,l.id,true,l.hash,l.revision);
  this.grants.set(key(l.sid,l.id),grant);
 }
 async access(sid:string,c:ConnectorConfig,revision:number){
  const k=key(sid,c.id),g=this.grants.get(k);
  const valid=()=>{
   const b=this.store.connectors(sid).find(b=>b.id===c.id);
   return b?.enabled&&b.revision===revision&&b.configHash===connectorRevision(c)&&this.grants.get(k)===g;
  };
  if(!g||!valid()||g.hash!==connectorRevision(c))throw Error('OAUTH_UNAVAILABLE');
  if(g.expires<=Date.now()+15000&&g.refresh){
   g.pending??=exchange(c,{grant_type:'refresh_token',refresh_token:g.refresh}).then(next=>{
    Object.assign(g,{...next,refresh:next.refresh??g.refresh});
   }).catch(e=>{
    if(this.grants.get(k)===g&&e.message==='OAUTH_INVALID_GRANT'){
     this.grants.delete(k);
     const binding=this.store.connectors(sid).find(b=>b.id===c.id);
     if(binding?.configHash===g.hash)this.store.setConnector(sid,c.id,false,g.hash,binding.revision);
    }
    throw e;
   }).finally(()=>{delete g.pending;});
   await g.pending;
  }
  if(!valid()||g.expires<=Date.now())throw Error('OAUTH_UNAVAILABLE');
  return g.access;
 }
 async disconnect(sid:string,c:ConnectorConfig,revision:number){
  const k=key(sid,c.id),g=this.grants.get(k);
  this.store.setConnector(sid,c.id,false,connectorRevision(c),revision);
  this.grants.delete(k);
  for(const [state,l] of this.logins)if(l.sid===sid&&l.id===c.id)this.logins.delete(state);
  if(!g||g.hash!==connectorRevision(c))return false;
  await g.pending?.catch(()=>{});
  const a=c.oauth!;
  const results=await Promise.all([g.refresh,g.access].filter(Boolean).map(async token=>{
   try{
    const r=await post(a.revokeUrl,{token:token!,client_id:a.clientId,token_type_hint:token===g.refresh?'refresh_token':'access_token'});
    await r.body?.cancel();return r.ok;
   }catch{return false;}
  }));
  return results.every(Boolean);
 }
}
