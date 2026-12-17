import {randomUUID} from 'node:crypto';
import {ToolError,type Tool} from '../../../packages/harness/src/index.ts';

export function remoteTool(run:string,tool:Tool):Tool{
  return {...tool,execute:dispatchTool(run,tool.name)};
}

export function dispatchTool(run:string,name:string):Tool['execute']{
  return (args,signal,context)=>{
    if(!process.connected||!context)throw new ToolError('NODE_OFFLINE');
    signal.throwIfAborted();
    const request=randomUUID();
    return new Promise((resolve,reject)=>{
      function finish(error?:string,value?:unknown){
        process.off('message',receive);
        process.off('disconnect',offline);
        signal.removeEventListener('abort',cancel);
        if(error)reject(new ToolError(error));
        else if(value && typeof value==='object' && ['write','office_create_xlsx','office_save_version','bash'].includes(name))
          resolve({...value,location:'node'});
        else resolve(value);
      }
      function receive(msg:any){
        if(msg?.type==='node-result'&&msg.request===request)finish(msg.error,msg.value);
      }
      function offline(){finish('NODE_OFFLINE');}
      function cancel(){
        finish('NODE_CANCELLED');
        if(process.connected)process.send?.({type:'node-cancel',request},()=>{});
      }
      process.on('message',receive);
      process.once('disconnect',offline);
      signal.addEventListener('abort',cancel,{once:true});
      process.send?.({type:'node-call',request,run,call:context.callId,name,args},
        (error:Error|null)=>{if(error)offline();});
    });
  };
}

// Only the action receipt enters the Harness. AX text is attached at the next model boundary.
export async function remoteComputer(run:string,signal:AbortSignal,
  reading:import('../../../packages/host/src/computer.ts').WindowReading,
  guard:()=>void,record:(id:string)=>void):Promise<Tool>{
  const schema=await dispatchTool(run,'computer_begin')({},signal,{callId:'begin'}) as Pick<Tool,'description'|'parameters'>;
  guard();
  if(typeof schema?.description!=='string'||schema.parameters?.type!=='object')throw new ToolError('DEVICE_NOT_ARMED');
  const dispatch=dispatchTool(run,'computer');
  return {
    name:'computer',description:schema.description,parameters:schema.parameters,
    defaultTimeoutMs:()=>28000,
    validate:v=>!!v&&typeof v==='object'&&'action' in v&&typeof v.action==='string',
    async authorize(_,active,call){
      active.throwIfAborted();
      guard();
      record(call.callId);
    },
    async execute(args,active,call){
      if(!call)throw new ToolError('DEVICE_NOT_AUTHORIZED');
      const result=await dispatch(args,active,call) as {receipt:unknown;lines:unknown[]};
      guard();
      if(!Array.isArray(result?.lines))throw new ToolError('NODE_INVALID_RESULT');
      if(result.lines.length)reading.set(call.callId,result.lines,guard);
      return result.receipt;
    }
  };
}
