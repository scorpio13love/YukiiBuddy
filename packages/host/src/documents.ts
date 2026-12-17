import {officePython} from '../../builtin-tools/src/office-python.ts';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export const documentPattern=/\.(pdf|docx|xlsx|pptx)$/i;
export async function extractDocument(name:string,data:Buffer,preview=false):Promise<string>{
 const format=documentPattern.exec(name)?.[1]?.toLowerCase();
 if(!format||!data.length||data.length>(preview?32:8)*1024*1024)throw Error('INVALID_DOCUMENT');
 const script=fileURLToPath(new URL('./extract.py',import.meta.url));
 const output=await new Promise<string>((resolve,reject)=>{
  const child=execFile(officePython ?? 'python3',['-I',script,format,preview?"preview":"input"],{
   timeout:15000,maxBuffer:256*1024,env:{PATH:process.env.PATH},encoding:'utf8'
  },(err,stdout)=>err?reject(Error(err.code==='ENOENT'?'PARSER_MISSING':'INVALID_DOCUMENT')):resolve(stdout));
  child.stdin!.on('error',()=>{}).end(data);
 });
 const {body,error}=JSON.parse(output);
 if(error)throw Error(error);
 if(body.length>16000)throw Error('MATERIAL_TOO_LARGE');
 return body;
}

// Separate from text extraction: page images never enter the model context.
export async function renderPdf(data: Buffer, page: number) {
  if (!Number.isSafeInteger(page) || page < 1 || data.length > 8 << 20) throw Error('INVALID_DOCUMENT');
  const script = fileURLToPath(new URL('./pdf-page.py', import.meta.url));
  const python = officePython ?? 'python3';
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(python, ['-I', script, String(page)], {
      timeout: 15000, maxBuffer: 12 << 20, env: { PATH: process.env.PATH }, encoding: 'utf8',
    }, (error, stdout) => error ? reject(Error('PREVIEW_UNAVAILABLE')) : resolve(stdout));
    child.stdin!.on('error', () => {}).end(data);
  });
  const result = JSON.parse(output);
  if (!result.src) throw Error('PREVIEW_UNAVAILABLE');
  return result;
}
