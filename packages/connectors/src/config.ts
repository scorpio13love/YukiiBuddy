import {isAbsolute} from 'node:path';
import {readFileSync,lstatSync} from 'node:fs';
import {createHash} from 'node:crypto';
export type OAuthConfig={clientId:string;authorizeUrl:string;tokenUrl:string;revokeUrl:string;scope?:string};
export type LocalService={entry:string;digest:string};
export type ConnectorConfig={id:string;title:string;description:string;readOnlyTools?:string[]}&(
 {url:string;tokenEnv?:string;oauth?:OAuthConfig;stdio?:never}|
 {stdio:LocalService;url?:never;tokenEnv?:never;oauth?:never});
export function readBundle(entry:string){
 if(typeof entry!=='string'||!isAbsolute(entry)||!/[.](mjs|cjs)$/.test(entry))throw Error('MCP_ENTRY_INVALID');
 const stat=lstatSync(entry);
 if(!stat.isFile()||!stat.size||stat.size>16*1024*1024)throw Error('MCP_ENTRY_INVALID');
 const bytes=readFileSync(entry);
 return {bytes,digest:createHash('sha256').update(bytes).digest('hex')};
}
/** Administrator-provisioned endpoints only. Browser/API never accepts executable commands or URLs. */
export function loadConnectors(path=process.env.YUKII_MCP_CONFIG):ConnectorConfig[]{
 if(!path)return [];
 try{
  let entries=JSON.parse(readFileSync(path,'utf8'));if(!Array.isArray(entries)||entries.length>16)throw Error();
  // Ignore retired desktop delegation records without disabling unrelated MCP servers.
  entries=entries.filter(c=>c?.freefall!==true);
  const ids=new Set();for(const c of entries){
   if(!c||typeof c.id!=='string'||! /^[a-z][a-z0-9-]{0,23}$/.test(c.id)||c.id==='builtin'||ids.has(c.id)||typeof c.title!=='string'||!c.title||c.title.length>80||typeof c.description!=='string'||c.description.length>500)throw Error();
   if(c.readOnlyTools!==undefined&&(!Array.isArray(c.readOnlyTools)||c.readOnlyTools.some(t=>typeof t!=='string'||!t)))throw Error();
   if(c.stdio!==undefined){
    if(!c.stdio||Object.keys(c.stdio).some(k=>k!=='entry')||['url','tokenEnv','oauth','command','args','env','cwd'].some(k=>k in c))throw Error();
    try{c.stdio.digest=readBundle(c.stdio.entry).digest;}
    catch(error){
     // An uninstalled local bundle must not disable unrelated HTTP services.
     if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
     c.stdio.digest='';
    }
    ids.add(c.id);continue;
   }
   if(typeof c.url!=='string')throw Error();
   const u=new URL(c.url);if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||u.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(u.hostname)))throw Error();
   if(c.oauth!==undefined){
    const a=c.oauth;
    if(!a||c.tokenEnv!==undefined||typeof a.clientId!=='string'||!a.clientId.trim()||
       a.scope!==undefined&&typeof a.scope!=='string'||Object.keys(a).some(k=>!['clientId','authorizeUrl','tokenUrl','revokeUrl','scope'].includes(k)))throw Error();
    for(const endpoint of [a.authorizeUrl,a.tokenUrl,a.revokeUrl]){
     const e=new URL(endpoint);
     if(e.username||e.password||e.hash||e.search||!(e.protocol==='https:'||e.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(e.hostname)))throw Error();
    }
   }
   if(c.tokenEnv!==undefined&&(typeof c.tokenEnv!=='string'||! /^YUKII_MCP_[A-Z0-9_]+_TOKEN$/.test(c.tokenEnv)))throw Error();ids.add(c.id);
  }return entries.map(({id,title,description,url,tokenEnv,readOnlyTools,oauth,stdio})=>({id,title,description,url,tokenEnv,readOnlyTools,oauth,stdio}));
 }catch{throw Error('MCP_CONFIG_INVALID');}
}
export const connectorRevision=(c:ConnectorConfig)=>createHash('sha256').update(JSON.stringify(c)).digest('hex');
