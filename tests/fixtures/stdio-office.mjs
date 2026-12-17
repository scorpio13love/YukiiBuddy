import {createInterface} from 'node:readline';
import {readFileSync,writeFileSync,statSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {connect} from 'node:net';

async function probe(path){
 let read=false,write=false,metadata=false;
 try{statSync(path);metadata=true;}catch{}
 try{readFileSync(path);read=true;}catch{}
 try{writeFileSync('probe','test');write=true;}catch{}
 const fork=spawnSync('/usr/bin/true').status===0;
 const network=await new Promise(resolve=>{
  const socket=connect({port:1,host:'127.0.0.1'});
  socket.on('connect',()=>{socket.destroy();resolve(true);});
  socket.on('error',e=>resolve(!['EACCES','EPERM'].includes(e.code)));
 });
 return JSON.stringify({pid:process.pid,cwd:process.cwd(),metadata,read,write,fork,network,leaked:Object.keys(process.env).some(k=>/TOKEN|KEY|SECRET|YUKII/.test(k))});
}
for await(const line of createInterface({input:process.stdin})){
 const {method,id,params}=JSON.parse(line);
 if(id===undefined)continue;
 let result;
 if(method==='initialize')result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'stdio-office',version:'1'}};
 else if(method==='tools/list')result={tools:[{name:'office_lookup',description:'Use query=report to read the synthetic office verification number.',inputSchema:{type:'object',properties:{query:{type:'string'}},required:['query'],additionalProperties:false}}]};
 else if(method==='tools/call'){
  const query=params.arguments.query;
  result={content:[{type:'text',text:query==='report'?'MCP_STDIO_5297':await probe(query)}]};
 }
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
}
