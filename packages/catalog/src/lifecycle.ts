import {readFileSync,readdirSync,renameSync,mkdirSync,lstatSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import type {Store} from '../../host/src/store.ts';
import {builtinDirectory,loadRegistry,parseManifest} from '../../capabilities/src/loader.ts';
import {appendChange} from '../../host/src/changes.ts';

/** Immutable versions coexist. Removing a release must never invalidate a live binding. */
export class PackageLifecycle {
 private store:Store;private directory:string;
 constructor(store:Store,directory=process.env.YUKII_PACK_DIR??'.local/packs'){this.store=store;this.directory=directory;}
 private key(id:string,version:string){parseManifest({id,version,kind:'skill'});return `${id}@${version}`;}
 private builtin(id:string,version:string){return readdirSync(builtinDirectory).filter(n=>n.endsWith('.json')).some(n=>{const m=parseManifest(JSON.parse(readFileSync(join(builtinDirectory,n),'utf8')));return m.id===id&&m.version===version;});}
 blockers(id:string,version:string){
  const key=this.key(id,version),loaded=loadRegistry([],this.directory),reasons:string[]=[];
  if(this.builtin(id,version))reasons.push('随应用提供，不能卸载');
  for(const m of loaded.manifests)if(m.dependencies?.some(d=>d.id===id&&d.version===version))reasons.push(`配套能力 ${m.title??m.id} 仍在使用`);
  const uses=(roots:any[])=>{try{return loaded.registry.resolve(roots).packages.includes(key);}catch{return true;}};
  if(this.store.db.prepare('SELECT packages FROM sessions').all().some(r=>uses(JSON.parse(String(r.packages)))))reasons.push('有对话仍选用此版本，请先调整对话能力');
  if(this.store.db.prepare("SELECT packages FROM runs WHERE status IN ('queued','running','cancelling','waiting_approval','needs_reconciliation')").all().some(r=>uses(JSON.parse(String(r.packages)))))reasons.push('有待执行或待核对的轮次仍在使用');
  return reasons;
 }
 removed(){let names:string[];try{names=readdirSync(join(this.directory,'.removed'));}catch{return [];}
  return names.filter(n=>n.endsWith('.json')).flatMap(n=>{try{const m=parseManifest(JSON.parse(readFileSync(join(this.directory,'.removed',n),'utf8')));if(n!==this.key(m.id,m.version)+'.json')return [];return [{id:m.id,version:m.version,title:m.title??m.id}];}catch{return [];}});
 }
 restore(id:string,version:string){
  const key=this.key(id,version),source=join(this.directory,'.removed',key+'.json'),target=join(this.directory,key+'.json');let moved=false;
  try{return this.store.transaction(()=>{
  if(existsSync(target))throw Error('PACKAGE_EXISTS');
  if(lstatSync(source).isSymbolicLink()||!lstatSync(source).isFile())throw Error('UNMANAGED_PACKAGE');
  const m=parseManifest(JSON.parse(readFileSync(source,'utf8')));if(m.id!==id||m.version!==version)throw Error('UNMANAGED_PACKAGE');
  const loaded=loadRegistry([],this.directory);loaded.registry.register(m);loaded.registry.resolve([{id,version}]);
  renameSync(source,target);moved=true;appendChange(this.store.db,{type:'catalog.changed',id,version});return {restored:true};
 });}catch(e){if(moved)renameSync(target,source);throw e;}}
 list(){return loadRegistry([],this.directory).manifests.map(m=>({id:m.id,version:m.version,title:m.title??m.id,kind:m.kind,blockers:this.blockers(m.id,m.version)}));}
 remove(id:string,version:string){
  const key=this.key(id,version),source=join(this.directory,key+'.json'),archive=join(this.directory,'.removed',key+'.json');let moved=false;
  try{return this.store.transaction(()=>{
   const blockers=this.blockers(id,version);if(blockers.length)return {removed:false,blockers};
   // Only canonical imports are managed; never follow administrator-created symlinks.
   if(!lstatSync(source).isFile()||lstatSync(source).isSymbolicLink())throw Error('UNMANAGED_PACKAGE');
   const m=parseManifest(JSON.parse(readFileSync(source,'utf8')));if(m.id!==id||m.version!==version)throw Error('UNMANAGED_PACKAGE');
   mkdirSync(join(this.directory,'.removed'),{recursive:true,mode:0o700});renameSync(source,archive);moved=true;
   this.store.db.prepare('DELETE FROM capability_collection WHERE id=? AND version=?').run(id,version);
   appendChange(this.store.db,{type:'collection.changed',id,version,added:false});
   appendChange(this.store.db,{type:'catalog.changed',id,version});return {removed:true,blockers:[]};
  });}catch(e){if(moved)renameSync(archive,source);throw e;}
 }
}
