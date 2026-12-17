import {previews} from './previews.ts';
import {nodeBrowser,closeBrowser,cleanBrowsers} from '../../packages/host/src/browser.ts';
import {createHash} from 'node:crypto';
import {nodeOfficeTools} from '../../packages/host/src/office.ts';
import {workspaceTools} from '../../packages/host/src/node-tools.ts';
import {Files,type Jobs} from '../../packages/builtin-tools/src/index.ts';
import {ToolError,type Tool} from '../../packages/harness/src/index.ts';
import {realpathSync,lstatSync} from 'node:fs';

type NodeTools=Tool[] & {preview?:ReturnType<typeof previews>;office?:(check:()=>void)=>Tool[]};

export function nodeTools(root?:string,pin?:(identity:string)=>void,grants:string[]=[],jobs?:Jobs,secret?:()=>string):NodeTools{
  if(!root)return [];
  const files=new Files(realpathSync(root));
  const original=lstatSync(files.root,{bigint:true});
  if(!original.isDirectory())throw Error('INVALID_READ_ROOT');
  // Keep absolute paths local. A replaced directory must never inherit the old grant.
  pin?.(createHash('sha256').update(JSON.stringify([files.root,String(original.dev),
    String(original.ino),String(original.birthtimeNs)])).digest('hex'));
  function guard(){
    const current=lstatSync(files.root,{bigint:true});
    if(!current.isDirectory()||current.dev!==original.dev||current.ino!==original.ino||current.birthtimeNs!==original.birthtimeNs||realpathSync(files.root)!==files.root)
      throw Error('INVALID_PATH');
  }
  const tools=workspaceTools(grants,{files,jobs,guard});
  // Editable selections belong to one run, never to the whole node.
  const editable=grants.includes('office-read')&&grants.includes('office-save');
  if(editable)Object.assign(tools,{office:(check:()=>void)=>nodeOfficeTools(files,[],()=>{guard();check();},true)});
  if(!secret||(!editable&&!grants.some(g=>g==='create'||g==='bash')))return tools;
  return Object.assign(tools,{preview:previews(files,guard,secret)});
}

export function executor(tools:NodeTools,browser=false,control?:ReturnType<typeof import('./control.ts').controlBridge>){
  const officeRuns=new Map<string,Tool[]>();
  const active=new Map<string,AbortController>();
  const seen=new Set<string>();
  function cancel(id:string){
    const controller=active.get(id);
    active.delete(id);
    controller?.abort();
  }
  return {
    stop(){officeRuns.clear();control?.stop(false);for(const id of active.keys())cancel(id);if(browser)cleanBrowsers();},
    async receive(frame:any,send:(reply:object)=>void){
      const {id,type,scope}=frame;
      if(type==='release'||type==='pulse')control?.event(type,scope);
      if(type==='release')officeRuns.delete(scope);
      if(browser&&type==='release'&&typeof scope==='string')return closeBrowser(scope);
      if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id))return;
      if(type==='cancel')return cancel(id);
      const preview=type==='preview'||type==='original'?tools.preview:undefined;
      if((!preview&&type!=='call')||active.has(id))return;
      const fail=(error:string)=>send({type:'result',id,error});
      if(seen.has(id))return fail('NODE_DUPLICATE');
      if(active.size>=8)return fail('NODE_BUSY');
      const desktop=frame.name==='computer'||frame.name==='computer_begin';
      let available=tools;
      if(!preview&&tools.office&&['office_read','office_save_version'].includes(frame.name)){
        if(typeof scope!=='string'||!/^[a-f0-9]{64}$/.test(scope))return fail('NODE_TOOL_DENIED');
        if(!officeRuns.has(scope)){
          if(officeRuns.size>=64)return fail('NODE_BUSY');
          const scoped=tools.office(()=>{
            if(officeRuns.get(scope)!==scoped)throw new ToolError('NODE_CANCELLED');
          });
          officeRuns.set(scope,scoped);
        }
        available=officeRuns.get(scope)!;
      }
      const tool=desktop?control?.tool(frame.name,scope,send):browser&&frame.name==='browser'&&typeof scope==='string'?nodeBrowser(scope):available.find(t=>t.name===frame.name);
      if(!preview&&(!tool||!tool.validate(frame.args)))return fail('NODE_TOOL_DENIED');
      if(seen.size>=1024)seen.delete(seen.values().next().value!);
      seen.add(id);
      const controller=new AbortController();
      active.set(id,controller);
      const timer=setTimeout(()=>controller.abort(),frame.name==='computer_begin'?62000:26000);
      controller.signal.addEventListener('abort',()=>{
        if(active.has(id))fail('TOOL_TIMEOUT');
      },{once:true});
      try{
        if(preview&&type==='original'){
          const value=preview.original(frame.path,frame.proof,frame.offset,frame.version);
          send({type:'result',id,value});
          return;
        }
        const value=preview?await preview.render(frame.path,frame.proof,controller.signal):
          await tool!.execute(frame.args,controller.signal,{callId:id})??null;
        if(controller.signal.aborted)return;
        if(JSON.stringify(value).length>32768)return fail('TOOL_OUTPUT_LIMIT');
        const files=preview?undefined:tools.preview?.receipts(frame.name,value);
        const reply={type:'result',id,value,files:files?.length?files:undefined};
        send(Buffer.byteLength(JSON.stringify(reply))<=131072?reply:{type:'result',id,value});
      }catch(error){
        if(!controller.signal.aborted)fail(error instanceof ToolError?error.code:'NODE_TOOL_FAILED');
      }finally{clearTimeout(timer);active.delete(id);}
    }
  };
}
