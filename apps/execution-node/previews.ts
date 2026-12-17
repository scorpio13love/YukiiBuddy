import {nodeFileLimit,nodeChunkSize} from '../../packages/contracts/src/node-transfer.ts';
import {execFile} from 'node:child_process';
import {officePython} from '../../packages/builtin-tools/src/office-python.ts';
import {createHash,createHmac} from 'node:crypto';
import {openSync,closeSync,readSync,fstatSync,constants} from 'node:fs';
import type {Files} from '../../packages/builtin-tools/src/index.ts';
import {phoneFilePath} from '../../packages/host/src/directory.ts';
import {inspectOffice} from '../../packages/host/src/office.ts';
import {extractDocument} from '../../packages/host/src/documents.ts';

// Only bytes previously delivered by this node can be previewed or exported.
// 文件名和内容共同绑定，替换文件或更换节点后旧凭据失效。
export function previews(files:Files,guard:()=>void,secret:()=>string){
  // Keep only hashes. A cache miss after a restart revalidates the complete delivery.
  const cache=new Map<string,{stamp:string;digest:string;blocks:string[]}>();
  const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
  function stamp(fd:number){
    const info=fstatSync(fd,{bigint:true});
    if(!info.isFile()||info.nlink!==1n||info.size>BigInt(nodeFileLimit))throw Error('INVALID_FILE');
    return {size:Number(info.size),id:[info.dev,info.ino,info.size,info.ctimeNs,info.mtimeNs].join(':')};
  }
  function snapshot(path:string,expected?:string,offset?:number){
    guard();
    if(!phoneFilePath(path))throw Error('INVALID_PATH');
    const fd=openSync(files.path(path),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const {size,id}=stamp(fd);
      const read=(pos:number)=>{
        const buf=Buffer.allocUnsafe(Math.min(nodeChunkSize,size-pos));
        if(readSync(fd,buf,0,buf.length,pos)!==buf.length)throw Error('FILE_CHANGED');
        return buf;
      };
      const key=secret();
      const mac=createHmac('sha256',key).update('preview\0'+path+'\0');
      const cacheKey=(proof:string)=>createHmac('sha256',key).update(JSON.stringify([path,proof])).digest('hex');
      let proof=expected;
      let entry=proof?cache.get(cacheKey(proof)):undefined;
      const parts:Buffer[]=[];
      const render=expected!==undefined&&offset===undefined;
      const prefixOnly=render&&!/\.(pdf|docx|xlsx|pptx|png|jpe?g|gif|webp)$/i.test(path);
      if((render&&!prefixOnly)||!entry||entry.stamp!==id){
        const digest=createHash('sha256'),blocks:string[]=[];
        for(let pos=0;pos<size;pos+=nodeChunkSize){
          const bytes=read(pos);
          mac.update(bytes);
          digest.update(bytes);
          blocks.push(hash(bytes));
          if(render&&!prefixOnly)parts.push(bytes);
        }
        proof=mac.digest('hex');
        if(expected!==undefined&&proof!==expected)throw Error('FILE_CHANGED');
        entry={stamp:id,digest:digest.digest('hex'),blocks};
        if(cache.size>=32)cache.delete(cache.keys().next().value!);
        cache.set(cacheKey(proof),entry);
      }
      if(prefixOnly&&size)offset=0;
      if(offset!==undefined){
        if(offset>=size)throw Error('INVALID_OFFSET');
        const bytes=read(offset);
        if(hash(bytes)!==entry.blocks[offset/nodeChunkSize])throw Error('FILE_CHANGED');
        parts.push(bytes);
      }
      if(stamp(fd).id!==id)throw Error('FILE_CHANGED');
      return {proof:proof!,size,digest:entry.digest,bytes:parts.length===1?parts[0]:Buffer.concat(parts)};
    }finally{closeSync(fd);}
  }
  return {
    receipts(name:string,value:any){
      const paths=name==='bash'&&value?.status==='completed'&&value.exitCode===0?value.artifacts:
        ['write','office_create_xlsx','office_save_version'].includes(name)?[value?.path]:[];
      if(!Array.isArray(paths))return [];
      return paths.slice(0,32).flatMap(path=>{
        try{
          const {size,proof}=snapshot(path);
          return [{path,proof,size}];
        }catch{return [];}
      });
    },
    // Reuse the delivery fence for every chunk, including after a reconnect.
    original(path:string,proof:string,offset:number,version:string){
      if(!Number.isSafeInteger(offset)||offset<0||offset>=nodeFileLimit)throw Error('INVALID_OFFSET');
      if(offset%nodeChunkSize||!proof)throw Error('INVALID_OFFSET');
      const {digest,size,bytes}=snapshot(path,proof,offset);
      if((offset||version)&&version!==digest)throw Error('FILE_CHANGED');
      return {version:digest,size,chunk:bytes.toString('base64')};
    },
    async render(path:string,proof:string,signal:AbortSignal){
      if(!proof)throw Error('PREVIEW_UNAVAILABLE');
      const {bytes,size}=snapshot(path,proof);
      if(/\.(docx|xlsx|pptx)$/i.test(path)){
        const {rows,truncated}=await inspectOffice(path,bytes,signal);
        const office=[];
        let remaining=22000;
        for(const {key,label,text} of rows){
          const row={key,label,text};
          remaining-=JSON.stringify(row).length;
          if(remaining<0)break;
          office.push(row);
        }
        if(!office.length&&rows.length)throw Error('PREVIEW_UNAVAILABLE');
        guard();
        return {office,truncated:truncated||office.length<rows.length};
      }
      if(/\.(png|jpe?g|gif|webp)$/i.test(path)){
        // Re-encode on the node. Keep originals and embedded metadata out of the preview.
        const image=await new Promise<string>((resolve,reject)=>{
          const child=execFile(officePython||'python3',['-I','-c',thumbnail],{
            timeout:5000,signal,maxBuffer:24000,encoding:'buffer',env:{PATH:process.env.PATH}
          },(error,out)=>error?reject(error):resolve(out.toString('base64')));
          child.stdin?.on('error',()=>{}).end(bytes);
        });
        guard();
        return {image:'data:image/jpeg;base64,'+image,truncated:true};
      }
      const text=/\.pdf$/i.test(path)?await extractDocument(path,bytes,true):bytes.toString('utf8');
      guard();
      if(text.includes('\0'))throw Error('INVALID_FILE');
      let body=text.slice(0,16000);
      while(JSON.stringify(body).length>30000)body=body.slice(0,body.length/2);
      return {body,truncated:size>bytes.length||body.length<text.length||(/\.pdf$/i.test(path)&&text.endsWith('…'))};
    }
  };
}

const thumbnail=`import io,sys
from PIL import Image,ImageOps
im=Image.open(sys.stdin.buffer, formats=['PNG','JPEG','GIF','WEBP'])
if im.width*im.height>25000000: raise ValueError()
im=ImageOps.exif_transpose(im).convert('RGB')
im.info.clear()
for edge in (800,512,320,160):
    im.thumbnail((edge,edge))
    buf=io.BytesIO()
    im.save(buf,'JPEG',quality=75)
    if buf.tell()<=24000:
        sys.stdout.buffer.write(buf.getvalue())
        break
else: raise ValueError()`;
