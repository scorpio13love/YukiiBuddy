import { randomUUID } from 'node:crypto';
import type { ModelConfig } from '../../packages/models/src/deepseek.ts';
import type { Store } from '../../packages/host/src/store.ts';

type Grant = { device:string; sid:string; revision:number; config:ModelConfig };

// A desktop user can share individual selections without exporting the keyring.
// Restart, credential changes and explicit revocation invalidate opaque IDs.
export class PhoneModels {
  private grants = new Map<string,Grant>();

  allow(device:string,sid:string,revision:number,config:ModelConfig) {
    const existing=this.list(device,sid,revision);
    const previous=existing.find(m=>m.provider===(config.provider??'deepseek') && m.model===config.model);
    if(previous) {
      const prior=this.grants.get(previous.id)!;
      if(prior.config.visionId===config.visionId && prior.config.apiKey===config.apiKey &&
         prior.config.baseUrl===config.baseUrl)return;
      this.grants.delete(previous.id);
    }
    this.grants.set(randomUUID(),{device,sid,revision,config});
  }

  clear(device?:string,sid?:string) {
    for(const [id,g] of this.grants) {
      if((!device||device===g.device)&&(!sid||sid===g.sid))this.grants.delete(id);
    }
  }

  list(device:string,sid:string,revision:number) {
    return [...this.grants].flatMap(([id,g])=>g.device===device && g.sid===sid && g.revision===revision
      ? [{id,provider:g.config.provider??'deepseek',model:g.config.model}] : []);
  }

  resolve(id:string,device:string,sid:string,revision:number) {
    const g=this.grants.get(id);
    if(!g||g.device!==device||g.sid!==sid||g.revision!==revision)throw Error('MODEL_NOT_AUTHORIZED');
    return g.config;
  }

  forRun(store:Store,run:string) {
    const row=store.db.prepare(`SELECT r.phone_model,r.session_id,w.device,w.revision FROM runs r
      JOIN sessions s ON s.id=r.session_id
      JOIN phone_work w ON w.sid=s.id AND w.revision=s.permission_revision
      JOIN paired_devices d ON d.id=w.device JOIN sessions root ON root.id=d.sid AND root.permission_revision=d.revision
      WHERE r.id=? AND r.status='running' AND d.expires>? AND r.command_id LIKE 'phone:'||w.device||':%'
      AND (d.sid=s.id OR EXISTS(SELECT 1 FROM phone_sessions p WHERE p.device=w.device AND p.sid=s.id AND p.revision=w.revision))`).get(run,Date.now());
    if(!row)throw Error('MODEL_NOT_AUTHORIZED');
    return this.resolve(String(row.phone_model),String(row.device),String(row.session_id),Number(row.revision));
  }
}
