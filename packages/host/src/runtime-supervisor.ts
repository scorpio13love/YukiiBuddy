import {connectPreview} from './browser-preview.ts';
import {outbound,serveOutbound} from './outbound.ts';
import {spawn,type ChildProcess} from 'node:child_process';
/** Restart only the Runtime process; never replay a turn here. Store owns recovery/fencing. */
export function superviseRuntime(options:{entry:string;env:NodeJS.ProcessEnv;onLaunch?:(child:ChildProcess)=>void;onRestart?:(attempt:number)=>void;onExhausted?:()=>void;delayMs?:number}){
 let child:ChildProcess,stopped=false,timer:ReturnType<typeof setTimeout>|undefined,attempt=0;
 function launch(){
  const env=Object.fromEntries(Object.entries(options.env).filter(([key])=>!/^(YUKII_CATALOG_|FEISHU_|YUKII_MAIL_)/.test(key)))
  const host=outbound(options.env);env.YUKII_SEND_TARGETS=JSON.stringify(host.targets);
  const started=Date.now();child=spawn(process.execPath,[options.entry],{env,stdio:host.targets.length||env.YUKII_DB?['ignore','ignore','ignore','ipc']:'ignore'});
  if(env.YUKII_DB)connectPreview(env.YUKII_DB,child);
  if(host.targets.length)serveOutbound(child,host,env.YUKII_DB);
  let exited=false;const restart=()=>{if(exited)return;exited=true;if(stopped)return;if(Date.now()-started>30000)attempt=0;if(++attempt>5){options.onExhausted?.();return;}options.onRestart?.(attempt);timer=setTimeout(launch,Math.min(5000,(options.delayMs??500)*attempt));};
  child.on('error',restart);child.on('exit',restart);options.onLaunch?.(child);
 }
 launch();
 return {get child(){return child;},stop(){stopped=true;clearTimeout(timer);const target=child;if(target.exitCode===null&&target.signalCode===null){target.kill('SIGTERM');const force=setTimeout(()=>{if(target.exitCode===null&&target.signalCode===null)target.kill('SIGKILL');},3000);force.unref();}}};
}
