import {randomUUID} from 'node:crypto';
import {boundComputer,WindowReading,nativeRequest} from '../../packages/host/src/computer.ts';
import {ToolError,type Tool} from '../../packages/harness/src/index.ts';

type Channel={send:(event:object)=>void;env:NodeJS.ProcessEnv};
type Lease={
  scope:string;command:string;abort:AbortController;timer?:NodeJS.Timeout;
  deadline:number;confirm?:(accepted:boolean)=>void;tool?:Tool;reading:WindowReading;
  notify:(event:object)=>void;busy:boolean;
};

// Only the local Electron parent can approve or renew a native grant.
export function controlBridge(parent:Channel,invoke=nativeRequest){
  let current:Lease|undefined;
  function stop(notify=true){
    const lease=current;
    if(!lease)return;
    current=undefined;
    clearTimeout(lease.timer);
    lease.abort.abort();
    lease.confirm?.(false);
    lease.reading.clear();
    parent.send({type:'device-end',command:lease.command});
    if(notify)lease.notify({type:'device-stop',scope:lease.scope});
  }
  function guard(lease:Lease){
    if(current!==lease)throw new ToolError('DEVICE_STOPPED');
    if(performance.now()>=lease.deadline){
      stop();
      throw new ToolError('DEVICE_STOPPED');
    }
  }
  function pulse(lease:Lease){
    clearTimeout(lease.timer);
    lease.deadline=performance.now()+2000;
    lease.timer=setTimeout(()=>{if(current===lease)stop();},2000);
  }
  return {
    stop,
    local(msg:{command:string;type:string;accepted?:boolean}){
      if(!current||current.command!==msg.command)return;
      if(msg.type==='device-stop')stop();
      if(msg.type==='node-confirm')current.confirm?.(msg.accepted===true);
    },
    event(type:string,scope:string){
      if(!current||scope!==current.scope)return;
      if(type==='release')stop(false);
      else if(type==='pulse'){
        if(performance.now()>=current.deadline)return stop();
        pulse(current);
        current.notify({type:'pulse-ack',scope});
      }
    },
    tool(name:string,scope:string,notify:Lease['notify']):Tool{
      return {name,description:'',parameters:{},validate:()=>true,async execute(args,signal,call){
        if(!call||typeof scope!=='string'||!/^[a-f0-9]{64}$/.test(scope))throw new ToolError('DEVICE_NOT_ARMED');
        if(name==='computer_begin'){
          if(current)throw new ToolError('DEVICE_BUSY');
          const command=randomUUID();
          const lease:Lease={scope,command,abort:new AbortController(),reading:new WindowReading(),
            deadline:0,busy:false,notify};
          current=lease;
          pulse(lease);
          signal.addEventListener('abort',()=>{if(current===lease)stop();},{once:true});
          try{
            const accepted=await new Promise<boolean>(resolve=>{
              lease.confirm=resolve;
              parent.send({type:'node-arm',command});
            });
            guard(lease);
            if(!accepted)throw new ToolError('DEVICE_NOT_ARMED');
            const [tool]=boundComputer(command,command,parent.env,()=>guard(lease),()=>{},invoke,
              lease.reading,event=>parent.send({type:'device-guide',...event}));
            if(!tool)throw new ToolError('DEVICE_NOT_ARMED');
            lease.tool=tool;
            return {description:tool.description,parameters:tool.parameters};
          }catch(error){
            if(current===lease)stop(false);
            throw error;
          }
        }
        const lease=current;
        if(!lease?.tool||scope!==lease.scope)throw new ToolError('DEVICE_NOT_ARMED');
        if(lease.busy)throw new ToolError('DEVICE_BUSY');
        guard(lease);
        const tool=lease.tool;
        if(!tool.validate(args))throw new ToolError('DEVICE_BAD_INPUT');
        lease.busy=true;
        const active=AbortSignal.any([signal,lease.abort.signal]);
        const cancel=()=>{if(current===lease)stop();};
        signal.addEventListener('abort',cancel,{once:true});
        try{
          await tool.authorize!(args,active,call);
          const receipt=await tool.execute(args,active,call);
          guard(lease);
          const messages=[{role:'tool' as const,tool_call_id:call.callId,content:''}];
          await lease.reading.refresh(messages,16000,active);
          guard(lease);
          const lines=lease.reading.takeObservation(call.callId)??[];
          while(lines.length&&JSON.stringify(lines).length>24000)lines.pop();
          return {receipt,lines};
        }finally{
          signal.removeEventListener('abort',cancel);
          lease.busy=false;
        }
      }};
    }
  };
}
