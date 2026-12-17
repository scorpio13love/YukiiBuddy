export type Extensions={
 commands?:{name:string;title:string;prompt:string}[];
 context?:string;
 panel?:string;
 block?:{title:string;field:string};
};

const text=(v:unknown,max:number)=>typeof v==='string'&&!!v.trim()&&v.length<=max;
const record=(v:any,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
export function validateExtensions(x:any,scripted:boolean){
 if(!record(x,['commands','context','panel','block']))throw Error('INVALID_EXTENSIONS');
 const {commands,context,panel,block}=x;
 if(commands!==undefined){
  const names=new Set(['ask','plan','goal']);
  if(!Array.isArray(commands)||!commands.length||commands.length>6)throw Error('INVALID_COMMANDS');
  for(const c of commands){
   if(!record(c,['name','title','prompt'])||!text(c.name,32)||!/^[a-z][a-z0-9-]*$/.test(c.name)||names.has(c.name)||!text(c.title,40)||!text(c.prompt,500))throw Error('INVALID_COMMAND');
   names.add(c.name);
  }
 }
 if(context!==undefined&&!text(context,1200))throw Error('INVALID_CONTEXT');
 if(panel!==undefined&&(!text(panel,60)||!commands))throw Error('INVALID_PANEL');
 if(block!==undefined&&(!scripted||!record(block,['title','field'])||!text(block.title,60)||!text(block.field,48)))throw Error('INVALID_BLOCK');
 if(!scripted&&!commands&&!context)throw Error('EMPTY_PLUGIN');
}

// Persist plain text alongside the original result so replays need no plugin code.
export function resultBlock(spec:NonNullable<Extensions['block']>,value:unknown){
 if(!value||typeof value!=='object'||!Object.hasOwn(value,spec.field))return;
 const field=value[spec.field];
 const rows=Array.isArray(field)?field:[field];
 if(!rows.length||rows.length>100||!rows.every(v=>['string','number','boolean'].includes(typeof v)))return;
 const lines=rows.map(String);
 if(lines.join('\n').length<=4000)return {title:spec.title,lines};
}
