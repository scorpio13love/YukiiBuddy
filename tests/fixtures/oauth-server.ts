import {createServer} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';

export async function oauthFixture(){
 const codes=new Map<string,URLSearchParams>(),revoked:string[]=[],accesses:string[]=[];
 let refused=false,refreshes=0,access='',refresh='';
 const server=createServer(async(req,res)=>{
  const url=new URL(req.url!,'http://localhost');
  const fail=()=>res.writeHead(400).end();
  if(url.pathname==='/authorize'){
   const p=url.searchParams;
   if(p.get('client_id')!=='desktop'||p.get('response_type')!=='code'||p.get('code_challenge_method')!=='S256'||!p.get('code_challenge')||!p.get('state'))return fail();
   const next=new URL(p.get('redirect_uri')!);
   if(next.hostname!=='127.0.0.1')return fail();
   const code=randomUUID();codes.set(code,p);
   next.searchParams.set('code',code);next.searchParams.set('state',p.get('state')!);
   res.writeHead(302,{location:next.href}).end();return;
  }
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const p=new URLSearchParams(Buffer.concat(chunks).toString());
  if(p.get('client_id')!=='desktop')return fail();
  if(url.pathname==='/revoke'){
   revoked.push(p.get('token')!);res.writeHead(200).end();return;
  }
  if(url.pathname!=='/token')return fail();
  const rotate=p.get('grant_type')==='refresh_token';
  if(rotate){
   if(refused){res.writeHead(400,{'content-type':'application/json'}).end(JSON.stringify({error:'invalid_grant'}));return;}
   if(!refresh||p.get('refresh_token')!==refresh)return fail();
   refreshes++;
  }else{
   const code=p.get('code')!,start=codes.get(code);codes.delete(code);
   if(!start||p.get('grant_type')!=='authorization_code'||start.get('resource')!==p.get('resource')||
    start.get('redirect_uri')!==p.get('redirect_uri')||
    start.get('code_challenge')!==createHash('sha256').update(p.get('code_verifier')??'').digest('base64url'))return fail();
  }
  access='synthetic-access-'+randomUUID();refresh='synthetic-refresh-'+randomUUID();
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
   access_token:access,refresh_token:refresh,token_type:'Bearer',expires_in:rotate?3600:5
  }));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const base='http://127.0.0.1:'+(server.address() as any).port;
 return {
  config:{clientId:'desktop',authorizeUrl:base+'/authorize',tokenUrl:base+'/token',revokeUrl:base+'/revoke',scope:'office.read'},
  accepts:(value?:string)=>{
   if(!access||value!=='Bearer '+access||revoked.includes(access))return false;
   accesses.push(access);return true;
  },
  refuseRefresh(){refused=true;},
  get refreshes(){return refreshes;},get requests(){return accesses.length;},
  get disconnected(){return !!access&&revoked.includes(access)&&revoked.includes(refresh);},
  close:async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));}
 };
}
