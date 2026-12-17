/** Strict file patch dialect. Validate the whole patch before any filesystem write. */
export type Patch={action:'add'|'update'|'delete';path:string;lines:string[]};
export function parsePatch(text:string):Patch{
 const sections=parseBatch(text);
 if(sections.length!==1)throw Error('INVALID_PATCH');
 return sections[0];
}
function parseSection(lines:string[]):Patch{
 const header=lines.shift()?.match(/^\*\*\* (Add|Update|Delete) File: (.+)$/);
 if(!header||lines.some(l=>l.startsWith('*** ')))throw Error('INVALID_PATCH');
 const action={Add:'add',Update:'update',Delete:'delete'}[header[1]] as Patch['action'];
 if(action==='delete'&&lines.length||action==='add'&&lines.some(l=>!l.startsWith('+')))throw Error('INVALID_PATCH');
 if(action==='update'&&(!lines.length||lines[0]!=='@@'))throw Error('INVALID_PATCH');
 return {action,path:header[2],lines};
}
export function patchBody(p:Patch,original=''){
 if(p.action==='add')return p.lines.map(l=>l.slice(1)).join('\n')+(p.lines.length?'\n':'');
 if(p.action==='delete')return '';
 const crlf=original.includes('\r\n');if(crlf&&original.replace(/\r\n/g,'').includes('\n'))throw Error('PATCH_MIXED_NEWLINES');
 const normalized=original.replace(/\r\n/g,'\n'),trailing=normalized.endsWith('\n');
 const source=normalized.split('\n');if(trailing)source.pop();if(original==='')source.length=0;
 const output:string[]=[];let cursor=0,index=0;
 while(index<p.lines.length){
  if(p.lines[index++]!=='@@')throw Error('INVALID_PATCH');
  const before:string[]=[],after:string[]=[];let changed=false;
  while(index<p.lines.length&&p.lines[index]!=='@@'){
   const line=p.lines[index++],prefix=line[0];if(![' ','+','-'].includes(prefix))throw Error('INVALID_PATCH');
   if(prefix!=='+')before.push(line.slice(1));if(prefix!=='-')after.push(line.slice(1));if(prefix!==' ')changed=true;
  }
  if(!before.length||!changed)throw Error('INVALID_PATCH');
  const positions:number[]=[];
  for(let i=cursor;i<=source.length-before.length;i++)if(before.every((line,j)=>line===source[i+j]))positions.push(i);
  if(positions.length!==1)throw Error('PATCH_CONTEXT_NOT_UNIQUE');
  const at=positions[0];output.push(...source.slice(cursor,at),...after);cursor=at+before.length;
 }
 output.push(...source.slice(cursor));return (output.join('\n')+(trailing&&output.length?'\n':'')).replace(/\n/g,crlf?'\r\n':'\n');
}

/** One permission decision covers every section in the envelope. */
export function parseBatch(text:string):Patch[]{
 if(typeof text!=='string'||text.includes('\0')||Buffer.byteLength(text)>128*1024)throw Error('INVALID_PATCH');
 const lines=text.replace(/\r\n/g,'\n').split('\n');
 if(lines.at(-1)==='')lines.pop();
 if(lines.shift()!=='*** Begin Patch'||lines.pop()!=='*** End Patch')throw Error('INVALID_PATCH');
 const sections:string[][]=[];
 for(const line of lines){
  if(line.startsWith('*** '))sections.push([]);
  if(!sections.length||sections.length>32)throw Error('INVALID_PATCH');
  sections.at(-1)!.push(line);
 }
 if(!sections.length)throw Error('INVALID_PATCH');
 return sections.map(parseSection);
}
