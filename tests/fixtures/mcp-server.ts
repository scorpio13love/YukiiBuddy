import {createServer} from 'node:http';
import {once} from 'node:events';
/** Real HTTP JSON-RPC peer, exclusively synthetic content. No external service credentials. */
export async function mcpFixture(mode:'dynamic'|'tools'|'content'|'all'|'loop'='tools',accepts?:(value?:string)=>boolean){
 const calls:any[]=[],methods:string[]=[];
 const server=createServer(async(req,res)=>{
  if(accepts&&!accepts(req.headers.authorization)){res.writeHead(401).end();return;}
  if(req.method==='GET'){res.writeHead(405).end();return;}
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const msg=JSON.parse(Buffer.concat(chunks).toString());methods.push(msg.method);
  if(msg.id===undefined){res.writeHead(202).end();return;}
  let result:any;
  if(msg.method==='initialize')result={protocolVersion:msg.params.protocolVersion,capabilities:{...(mode==='dynamic'?{tools:{listChanged:true}}:['tools','all'].includes(mode)?{tools:{}}:{}),...(mode!=='tools'?{resources:{},prompts:{}}:{})},serverInfo:{name:'synthetic-office',version:'1.0.0'}};
  else if(msg.method==='resources/list')result=msg.params?.cursor&&mode!=='loop'?
   {resources:[{uri:'office://reports/latest',name:'weekly-report'}]}:
   {resources:[{uri:'office://files/image',name:'image'}],nextCursor:'second'};
  else if(msg.method==='resources/templates/list')result=msg.params?.cursor&&mode!=='loop'?
   {resourceTemplates:[{uriTemplate:'office://reports/{team}{?month}',name:'monthly-report'}]}:
   {resourceTemplates:[],nextCursor:'more'};
  else if(msg.method==='resources/read'){
   calls.push(msg.params);
   result={contents:[{uri:msg.params.uri,...(msg.params.uri.endsWith('image')?{blob:'YWJj'}:{text:msg.params.uri==='office://reports/Orion?month=2026-11'?'Monthly code TMPL_4602':'Report code RES_7924'})}]};
  }
  else if(msg.method==='prompts/list')result={prompts:[{name:'weekly_summary',arguments:[{name:'team',required:true}]}]};
  else if(msg.method==='prompts/get'){
   calls.push(msg.params);
   result={messages:[{role:'user',content:{type:'text',text:'Summary for '+msg.params.arguments.team+' template code PRM_3518'}}]};
  }
  else if(msg.method==='tools/list')result={tools:[{name:'office_lookup',description:'Look up a synthetic office reference. Use query=report to get its verification code. query=fail simulates a tool error.',inputSchema:{type:'object',properties:{query:{type:'string'}},required:['query'],additionalProperties:false}}]};
  else if(msg.method==='tools/call'){calls.push(msg.params);result=msg.params.arguments.query==='fail'?{isError:true,content:[{type:'text',text:'Synthetic failure'}]}:{content:[{type:'text',text:'Synthetic verification code: MCP_OFFICE_8246'}]};}
  else{res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'Unknown method'}}));return;}
  if(mode==='dynamic'&&msg.method==='tools/list'&&calls.length)result.tools[0].name='office_new'
  if(mode==='dynamic'&&msg.method==='tools/call'){
   result.content.push({type:'image',mimeType:'image/png',data:sampleImage})
   res.writeHead(200,{'content-type':'text/event-stream'})
   res.write('event: message\ndata: '+JSON.stringify({jsonrpc:'2.0',method:'notifications/tools/list_changed'})+'\n\n')
   res.end('event: message\ndata: '+JSON.stringify({jsonrpc:'2.0',id:msg.id,result})+'\n\n')
   return
  }
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:msg.id,result}));
 });server.listen(0,'127.0.0.1');await once(server,'listening');
 return {calls,methods,url:`http://127.0.0.1:${(server.address() as any).port}/mcp`,close:async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}};
}

export const sampleImage='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
