import {chmodSync,linkSync,lstatSync,mkdtempSync,renameSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import type {Files} from './index.ts';
import {parseBatch,patchBody} from './patch.ts';

// Synchronous within the Runtime. Keep originals until all replacements succeed.
// This provides rollback on errors, not crash atomicity or external writer isolation.
export function applyBatch(fs:Files,text:string,revision:(path:string)=>{body:string;revision:string},signal:AbortSignal){
 const seen=new Set<string>();
 const entries=parseBatch(text).map(p=>{
  const target=fs.path(p.path);
  if(target===fs.root)throw Error('ROOT_PROTECTED');
  const key=target.normalize('NFC').toLowerCase();
  if(seen.has(key))throw Error('DUPLICATE_PATCH_PATH');
  seen.add(key);
  const previous=p.action==='add'?undefined:revision(p.path);
  if(!previous&&lstatSync(target,{throwIfNoEntry:false}))throw Error('DESTINATION_EXISTS');
  const body=patchBody(p,previous?.body);
  if(Buffer.byteLength(body)>1024*1024)throw Error('FILE_TOO_LARGE');
  return {path:p.path,action:p.action,target,body,previous:previous?.revision};
 });
 const undo:Array<()=>void>=[];
 const dirs:string[]=[];
 let retain=false;
 try{
  for(const entry of entries){
   signal.throwIfAborted();
   const {path,target,body,previous,action}=entry;
   fs.path(path);
   const dir=mkdtempSync(join(dirname(target),'.buddy-patch-'));
   dirs.push(dir);
   const next=join(dir,'next'),backup=join(dir,'original');
   if(action!=='delete')writeFileSync(next,body,{flag:'wx'});
   if(!previous){
    linkSync(next,target);
    undo.push(()=>unlinkSync(target));
   }else{
    if(revision(path).revision!==previous)throw Error('FILE_VERSION_CHANGED');
    linkSync(target,backup);
    if(action==='delete'){
     unlinkSync(target);
     undo.push(()=>linkSync(backup,target));
    }else{
     chmodSync(next,lstatSync(target).mode&0o777);
     renameSync(next,target);
     undo.push(()=>renameSync(backup,target));
    }
   }
  }
  return entries;
 }catch(error){
  for(const restore of undo.reverse()){
   try{restore();}catch{retain=true;}
  }
  if(retain)throw Error('PATCH_ROLLBACK_INCOMPLETE');
  throw error;
 }finally{
  if(!retain)for(const dir of dirs)try{rmSync(dir,{recursive:true,force:true});}catch{/* Do not report a committed patch as failed. */}
 }
}
