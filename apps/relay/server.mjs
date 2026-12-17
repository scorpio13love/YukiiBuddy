import {browserScript} from '../../packages/client/src/browser.mjs';
import {createServer} from 'node:https';
import {createServer as createLocalServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {WebSocketServer} from 'ws';
import {pathToFileURL} from 'node:url';

export function createRelay({cert,key,token,origin,behindProxy=false,direct,upgradeNode}){
 if(!origin.startsWith('https://')||new URL(origin).origin!==origin)throw Error('INVALID_CONFIG');
 if(direct ? behindProxy : !token||token.length<32)throw Error('INVALID_CONFIG');
 const server=behindProxy?createLocalServer():createServer({cert,key,minVersion:'TLSv1.2'});
 const ws=new WebSocketServer({noServer:true,maxPayload:2_000_000});
 const files=new Map(['index.html','phone.js','phone.css'].map(name=>[
  name==='index.html'?'/':'/'+name,readFileSync(new URL('../mobile/'+name,import.meta.url))
 ]));
 files.set('/session-stream.js',browserScript());
 files.set('/markdown.js',readFileSync(new URL('./browser/markdown-it.umd.min.js',import.meta.resolve('markdown-it'))));
 const pending=new Map();
 function respond(message){
  const {id,status,data,event,end}=message;
  const item=pending.get(id);if(!item)return;
  const {res,op}=item;
  if(end)return res.end();
  if(event){
   if(res.writableLength>1_000_000)return res.destroy();
   return res.write((event.workspace?'':'id: '+event.seq+'\n')+'data: '+JSON.stringify(event)+'\n\n');
  }
  if(op==='events'&&status===200){
   res.writeHead(200,{'content-type':'text/event-stream','x-accel-buffering':'no'});res.write(': connected\n\n');return;
  }
  if(op==='pair'&&status===200)res.setHeader('Set-Cookie','__Host-buddy='+data.key+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000');
  res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(op==='pair'?{}:data??{}));
 }
 const receive=direct?.(respond);
 function dispatch(message){
  if(receive){
   void receive(message).catch(()=>respond({id:message.id,status:500}));
  }else desktop?.send(JSON.stringify(message));
 }
 let desktop,alive=false;
 server.on('upgrade',(req,socket,head)=>{
  if(direct && upgradeNode && req.url?.startsWith('/node/'))return upgradeNode(req,socket,head);
  if(direct)return socket.destroy();
  const a=Buffer.from(req.headers.authorization??''),b=Buffer.from('Bearer '+token);
  if(req.url!=='/desktop'||a.length!==b.length||!timingSafeEqual(a,b)||desktop)return socket.destroy();
  ws.handleUpgrade(req,socket,head,client=>{
   desktop=client;alive=true;
   client.on('pong',()=>{alive=true;});
   client.on('error',()=>client.terminate());
   client.on('close',()=>{
    desktop=undefined;
    for(const {res} of pending.values())res.headersSent?res.destroy():res.writeHead(503).end();
    pending.clear();
   });
   client.on('message',raw=>{
    try{
     respond(JSON.parse(raw.toString()));
    }catch{client.terminate();}
   });
  });
 });
 const heartbeat=setInterval(()=>{
  if(!direct){
   if(!desktop)return;
   if(!alive)return desktop.terminate();
   alive=false;desktop.ping();
  }
  for(const {res} of pending.values())if(res.headersSent&&!res.writableNeedDrain)res.write(': keepalive\n\n');
 },12000);
 heartbeat.unref();
 server.on('close',()=>clearInterval(heartbeat));
 server.on('request',async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options','nosniff');
  if(!req.url?.startsWith('/'))return res.writeHead(400).end();
  const url=new URL(origin+req.url);
  if(req.headers.host!==new URL(origin).host)return res.writeHead(403).end();
  // Both clients use the same device authorization below. Keep legacy root URLs.
  const path=url.pathname.startsWith('/api/')?url.pathname.slice(4):url.pathname;
  if(req.method==='GET'&&path==='/.well-known/yukiibuddy'&&path!==url.pathname)
   return res.writeHead(200,{'content-type':'text/plain'}).end('YukiiBuddy Device Gateway v1');
  if(req.method==='GET'&&files.has(path)){
   const type=path==='/'?'text/html':url.pathname.endsWith('.js')?'text/javascript':'text/css';
   return res.writeHead(200,{'content-type':type+'; charset=utf-8'}).end(files.get(path));
  }
  const op=path.slice(1),post=['pair','turn','sessions','new','work','push'].includes(op);
  if(post?req.method!=='POST'||req.headers.origin!==origin||req.headers['content-type']!=='application/json':
    req.method!=='GET'||!['session','events'].includes(op))return res.writeHead(403).end();
  const key=req.headers.cookie?.match(/(?:^|; *)__Host-buddy=([a-f0-9]{64})(?:;|$)/)?.[1];
  if(!key&&op!=='pair')return res.writeHead(401).end();
  let body;
  if(post){
   try{
    const parts=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>(op==='work'?300000:20000))return res.writeHead(413).end();parts.push(chunk);}
    body=JSON.parse(Buffer.concat(parts).toString());
    if(!body||typeof body!=='object')throw Error();
    if(size>20000&&body.action!=='upload')return res.writeHead(413).end();
   }catch{return res.writeHead(400).end();}
  }
  if((!direct&&desktop?.readyState!==1)||pending.size>=64)return res.writeHead(503).end();
  if(res.destroyed)return;
  const duration=op==='work'&&body.action==='upload'?33000:12000;
  const id=randomUUID(),expires=Date.now()+duration;
  pending.set(id,{res,op});
  const timeout=setTimeout(()=>{if(!res.headersSent)res.writeHead(504).end();},duration);
  res.on('close',()=>{
   clearTimeout(timeout);
   if(pending.delete(id)&&op==='events')dispatch({id,op:'close'});
  });
  dispatch({id,op,key,body,work:url.searchParams.get('work')==='1',binding:req.headers['x-buddy-binding'],after:Number(url.searchParams.get('after')??0),expires});
 });
 return server;
}

if(import.meta.url===pathToFileURL(process.argv[1]).href){
 await import('../../packages/host/src/private-logs.cjs');
 const {YUKII_RELAY_URL:origin,YUKII_RELAY_TOKEN:token,TLS_CERT,TLS_KEY,PORT,BIND}=process.env;
 if(process.env.YUKII_LOCAL_PROXY==='1'){
  createRelay({origin,token,behindProxy:true}).listen(Number(PORT||18443),'127.0.0.1');
 }else createRelay({origin,token,cert:readFileSync(TLS_CERT),key:readFileSync(TLS_KEY)}).listen(Number(PORT||443),BIND||'127.0.0.1');
}
