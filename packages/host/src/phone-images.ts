import {randomBytes, randomUUID} from 'node:crypto';
import {currentModel} from '../../models/src/selection.ts';
import {imageModel, ModelError} from '../../models/src/deepseek.ts';
import type {Store} from './store.ts';

type Frame = {
  sid:string; device:string; permission:number; source:string; probe:string; jpeg:string;
  expiry:NodeJS.Timeout;
};

// Only opaque revisions and text labels go into conversation history. Pixels stay
// in desktop memory and are requested again for each authorized model call.
export class PhoneImages {
  private frames = new Map<string,Frame>();
  forget(device?:string) {
    for (const [key,frame] of this.frames) if (!device || device===frame.device) {
      clearTimeout(frame.expiry);
      this.frames.delete(key);
    }
  }

  add(sid:string,device:string,permission:number,name:string,jpeg:string,probe:string) {
    if (!probe || !jpeg || this.frames.size>=32) throw Error('IMAGE_UNAVAILABLE');
    const revision=randomBytes(32).toString('hex'),source='文件 · '+name;
    const expiry=setTimeout(()=>this.frames.delete(revision),30*60*1000).unref();
    this.frames.set(revision,{sid,device,permission,source,probe,jpeg,expiry});
    return {scope:'attachment',source,revision,visual:true};
  }

  match(sid:string,device:string,permission:number,source:string,revision:string) {
    const frame=this.frames.get(revision);
    if (!frame || frame.sid!==sid || frame.device!==device || frame.permission!==permission ||
        frame.source!==source || frame.probe!==currentModel()?.visionId || !imageModel(currentModel()))
      throw new ModelError('MODEL_IMAGE_NOT_AUTHORIZED');
    return frame;
  }

  forRun(store:Store,id:string) {
    const row=store.db.prepare("SELECT session_id,input_materials FROM runs WHERE id=? AND status='running'").get(id);
    if (!row) throw Error('INVALID_RUN');
    const sid=String(row.session_id),permission=store.permission(sid).revision;
    const refs=JSON.parse(String(row.input_materials)).filter(m=>m.kind==='phone-image');
    return refs.map(ref=>{
      const device=this.frames.get(ref.revision)?.device;
      if (!device || !store.db.prepare(`SELECT 1 FROM phone_work w JOIN paired_devices d ON d.id=w.device
        JOIN sessions s ON s.id=d.sid AND s.permission_revision=d.revision
        WHERE w.device=? AND w.sid=? AND w.revision=? AND d.expires>?
        AND (d.sid=w.sid OR EXISTS (SELECT 1 FROM phone_sessions g WHERE g.device=d.id AND g.sid=w.sid AND g.revision=w.revision))`)
        .get(device,sid,permission,Date.now())) throw Error('DEVICE_REVOKED');
      const frame=this.match(sid,device,permission,ref.source,ref.revision);
      return {name:frame.source,jpeg:frame.jpeg};
    });
  }
}

export async function requestPhoneImages(run:string,count:number,signal:AbortSignal) {
  if (!count) return undefined;
  return requestDesktop<{name:string;jpeg:string}[]>('phone-images',run,signal,'MODEL_IMAGE_NOT_AUTHORIZED',
    reply=>Array.isArray(reply.images)&&reply.images.length===count ? reply.images : undefined);
}

export function requestPhoneModel(run:string,signal:AbortSignal) {
  return requestDesktop<import('../../models/src/deepseek.ts').ModelConfig>('phone-model',run,signal,
    'MODEL_NOT_AUTHORIZED',reply=>reply.config);
}

function requestDesktop<T>(type:string,run:string,signal:AbortSignal,code:string,read:(reply:any)=>T|undefined) {
  signal.throwIfAborted();
  if (!process.send || !process.connected) throw new ModelError(code);
  const id=randomUUID();
  return new Promise<T>((resolve,reject)=>{
    const stop=()=>{clearTimeout(timer);process.off('message',receive);signal.removeEventListener('abort',fail);};
    const fail=()=>{stop();reject(new ModelError(code));};
    const receive=(reply:any)=>{
      if(reply?.type!==type+'-result'||reply.id!==id)return;
      const value=read(reply);
      if(!value)return fail();
      stop();resolve(value);
    };
    const timer=setTimeout(fail,10000);
    signal.addEventListener('abort',fail,{once:true});
    process.on('message',receive);
    process.send!({type,id,run},error=>{if(error)fail();});
  });
}
