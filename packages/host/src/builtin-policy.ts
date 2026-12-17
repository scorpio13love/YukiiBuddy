import {authorize} from './permissions.ts';
import {ToolError,type Tool} from '../../harness/src/index.ts';
import {parseBatch} from '../../builtin-tools/src/patch.ts';
import type {Store} from './store.ts';

const local=new Set(['skill_unpack','office_create_xlsx','office_read','office_save_version','read','glob','grep','job_list','job_output','write','edit','mkdir','move']);
const confirm=new Set(['bash','delete','job_kill']);
export function builtinPolicy(store:Store,run:string,tools:Tool[]):Tool[]{
 return tools.map(tool=>({...tool,authorize:async(args,signal,context)=>{
  signal.throwIfAborted();
  const name=tool.name;
  let risky=confirm.has(name);
  if(name==='apply_patch'){
   try{risky=parseBatch(args.patch).some(p=>p.action==='delete');}
   catch{throw new ToolError('INVALID_PATCH');}
  }else if(!risky&&!local.has(name))throw new ToolError('BUILTIN_DENIED');
  if(name==='bash'&&['pwd','ls','ls -la'].includes(args.command)&&args.background!==true)risky=false;
  authorize(store,run,context,'builtin',name,args,risky);
 }}));
}
