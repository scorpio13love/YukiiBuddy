import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {existsSync} from 'node:fs';

const root=fileURLToPath(new URL('../../../.local/bge-small-zh/',import.meta.url));
function start(){
 const child=spawn('python3',[fileURLToPath(new URL('./embed.py',import.meta.url)),root],{
  stdio:['pipe','pipe','ignore'],env:{PATH:process.env.PATH,HOME:process.env.HOME}
 });
 child.on('error',()=>child.stdout.destroy());
 child.stdin.on('error',()=>child.kill());
 return {child,lines:createInterface({input:child.stdout})[Symbol.asyncIterator]()};
}

/** A single outstanding line per process prevents cancelled responses crossing requests. */
export class Encoder {
 private worker?:ReturnType<typeof start>;
 private queue=Promise.resolve();
 private closed=false;
 get available(){return existsSync(root+'model_quantized.onnx');}
 get pid(){return this.worker?.child.pid;}
 close(){this.closed=true;this.worker?.child.kill();}
 encode(texts:string[],signal:AbortSignal){
  const pending=this.queue.then(async()=>{
   signal.throwIfAborted();
   if(this.closed||!texts.length||texts.length>16)throw Error('INVALID_BATCH');
   if(this.worker?.child.exitCode!=null||this.worker?.child.signalCode)this.worker=undefined;
   const worker=this.worker??=start();
   const stop=()=>worker.child.kill('SIGKILL');
   const timer=setTimeout(stop,15000);
   signal.addEventListener('abort',stop,{once:true});
   try{
    worker.child.stdin.write(JSON.stringify(texts)+'\n');
    const {value,done}=await worker.lines.next();
    if(done)throw Error('ENCODER_EXITED');
    const vectors:number[][]=JSON.parse(value);
    if(vectors.length!==texts.length||!vectors.every(v=>v.length===512&&v.every(Number.isFinite)))throw Error('INVALID_VECTOR');
    signal.throwIfAborted();
    return vectors;
   }catch(e){stop();this.worker=undefined;throw e;}
   finally{signal.removeEventListener('abort',stop);clearTimeout(timer);}
  });
  this.queue=pending.then(()=>{},()=>{});
  return pending;
 }
}
