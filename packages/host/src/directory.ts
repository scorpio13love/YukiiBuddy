import {opendir,stat} from 'node:fs/promises';
import {join} from 'node:path';

export const phoneFilePath=(path:string)=>typeof path==='string' && path.length<=512 && !/[\\:\x00-\x1f]/.test(path) &&
  path.split('/').every(part=>part&&!part.startsWith('.')) &&
  /\.(md|markdown|txt|csv|tsv|json|pdf|docx|pptx|xlsx|png|jpe?g|gif|webp)$/i.test(path);

// Walk asynchronously so a large project cannot stall the Host's event streams.
export async function directoryPage(root:string,params:URLSearchParams){
 const phone=params.has('phone');
 const query=(params.get('q')??'').toLowerCase(),sort=params.get('sort');
 const offset=Math.max(0,Number(params.get('offset'))||0);
 const limit=Math.min(500,Math.max(1,Number(params.get('limit'))||500));
 const matches:{path:string;size:number;mtime:number}[]=[];
 const queue=[''];let visited=0,limited=false;
 for(const dir of queue){
  try{
   for await(const item of await opendir(join(root,dir))){
    if(++visited>50000){limited=true;break;}
    const path=phone && dir ? dir+'/'+item.name : join(dir,item.name);
    if(item.isDirectory()){
     if(phone&&item.name.startsWith('.'))continue;
     if(['.git','node_modules'].includes(item.name))continue;
     if(path.split('/').length<32)queue.push(path);else limited=true;
    }else if(item.isFile()&&path.toLowerCase().includes(query)){
     if(phone&&!phoneFilePath(path))continue;
     if(params.has('documents')&&(!/\.(txt|md|markdown|mdown|csv|tsv|json|pdf|docx|xlsx|pptx)$/i.test(path)||path.split('/').some(p=>p.startsWith('.'))))continue;
     matches.push({path,size:0,mtime:0});
    }
   }
  }catch(e){if(!dir)throw e;limited=true;}
  if(visited>50000)break;
 }
 async function metadata(rows:typeof matches){
  for(let i=0;i<rows.length;i+=32)await Promise.all(rows.slice(i,i+32).map(async row=>{
   try{const info=await stat(join(root,row.path));row.size=info.size;row.mtime=info.mtimeMs;}catch{limited=true;}
  }));
 }
 const ranked=sort==='size'||sort==='mtime';
 if(ranked)await metadata(matches);
 const order=new Intl.Collator('zh',{numeric:true});
 matches.sort((a,b)=>(ranked?b[sort]-a[sort]:0)||order.compare(a.path,b.path)||a.path.localeCompare(b.path));
 const entries=matches.slice(offset,offset+limit);
 if(!ranked)await metadata(entries);
 return {root,entries,total:matches.length,limited,more:offset+limit<matches.length};
}
