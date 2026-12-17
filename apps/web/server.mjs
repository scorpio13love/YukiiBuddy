import {browserScript} from '../../packages/client/src/browser.mjs';
import {createServer,request} from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
// Electron ships a prebuilt browser bundle and no development dependencies.

async function loadComponents(){
 try{return await readFile(new URL('./workspace.bundle.js',import.meta.url));}
 catch(error){if(error.code!=='ENOENT')throw error;}
 return (await import('./build.mjs')).bundle();
}
async function loadAsset(name) {
 if(name==='workspace.bundle.js')return loadComponents();
 if(name==='session-stream.js')return browserScript();
 if(name==='theme.js')return browserScript(new URL('./src/theme-init.ts',import.meta.url));
 return readFile(new URL(name,import.meta.url));
}
const assets={'/theme.js':'theme.js','/session-stream.js':'session-stream.js','/brand.png':'brand.png','/':'index.html','/app.js':'workspace.bundle.js','/style.css':'style.css','/mobile-frame.css':'mobile-frame.css'};
const types={png:'image/png',html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',mjs:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8'};
/** Local, same-origin UI gateway. Host bearer token is never sent to browser JavaScript. */
export function createWebServer({hostURL='http://127.0.0.1:4330',token=''}={}) {
 const upstream=new URL(hostURL);
 if(upstream.protocol!=='http:'||upstream.hostname!=='127.0.0.1'||upstream.username||upstream.password||upstream.pathname!=='/')throw new Error('INVALID_LOCAL_HOST');
 return createServer(async(req,res)=>{
  const port=req.socket.localPort;
  if(![`127.0.0.1:${port}`,`localhost:${port}`].includes(req.headers.host)){res.writeHead(403).end();return;}
  const ownOrigin=`http://${req.headers.host}`;
  const navigation=req.method==='GET'&&new URL(req.url,'http://localhost').pathname==='/'&&req.headers['sec-fetch-mode']==='navigate'&&req.headers['sec-fetch-dest']==='document';
  if(!navigation&&((req.headers.origin&&req.headers.origin!==ownOrigin)||req.headers['sec-fetch-site']==='cross-site')){res.writeHead(403).end();return;}
  const url=new URL(req.url,'http://localhost');
  if(req.method==='GET' && url.pathname==='/.well-known/yukiibuddy'){
   res.writeHead(200,{'content-type':'text/plain','cache-control':'no-store'}).end('YukiiBuddy Gateway v1');
   return;
  }
  if(url.pathname.startsWith('/api/')) {
   if(!token){res.writeHead(503,{'content-type':'application/json'}).end('{"error":"HOST_NOT_CONFIGURED"}');return;}
   // Only our JSON client can initiate writes; blocks form posts from unrelated pages.
   if(!['GET','HEAD'].includes(req.method)&&req.headers['content-type']!=='application/json'){res.writeHead(415).end();return;}
   if(!/^\/api\/(sessions|capabilities|catalog)(\/|$)/.test(url.pathname)){res.writeHead(404).end();return;}
   const headers={authorization:`Bearer ${token}`,'content-type':'application/json'};
   // Node doesn't default to chunked request bodies for DELETE.
   if(req.method==='DELETE'){
     if(req.headers['content-length']!==undefined)headers['content-length']=req.headers['content-length'];
     else if(req.headers['transfer-encoding'])headers['transfer-encoding']='chunked';
   }
   if(req.headers['last-event-id'])headers['last-event-id']=req.headers['last-event-id'];
   const proxy=request({hostname:'127.0.0.1',port:upstream.port||80,path:url.pathname.slice(4)+url.search,method:req.method,headers},reply=>{
    res.writeHead(reply.statusCode,{'content-type':reply.headers['content-type']??'application/json','cache-control':'no-store','x-accel-buffering':'no'});res.flushHeaders();reply.pipe(res);
    reply.on('error',()=>res.destroy());res.on('close',()=>reply.destroy());
   });
   proxy.on('error',()=>{if(!res.headersSent)res.writeHead(502).end();else res.destroy();});
   res.on('close',()=>proxy.destroy());req.pipe(proxy);return;
  }
  const name=url.pathname==='/'&&url.searchParams.get('view')==='mobile'?'mobile.html':assets[url.pathname];
  if(!name){res.writeHead(404).end();return;}
  try{const data=await loadAsset(name);res.writeHead(200,{'content-type':types[name.split('.').at(-1)],'cache-control':'no-cache','content-security-policy':"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'"});res.end(data);}
  catch{res.writeHead(500).end();}
 });
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 await import('../../packages/host/src/private-logs.cjs');
 const port=Number(process.env.WEB_PORT??process.env.PORT??4340);
 const server=createWebServer({hostURL:process.env.YUKII_HOST_URL??'http://127.0.0.1:4330',token:process.env.YUKII_HOST_TOKEN??''});
 server.listen(port,'127.0.0.1',()=>console.log(`YukiiBuddy: http://127.0.0.1:${port}`));
 for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{server.closeAllConnections();server.close();});
}
