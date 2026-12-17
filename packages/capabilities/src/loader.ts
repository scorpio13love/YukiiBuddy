import {validateSkillFiles,type SkillFile} from './skill-files.ts';
import {visiblePackages} from "./publication.ts"
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { CapabilityRegistry, type Capability } from './index.ts';
import type { Tool } from '../../harness/src/index.ts';
import {validateExtensions,type Extensions} from './extensions.ts';
export type Manifest = Omit<Capability,'tools'> & {files?:SkillFile[];title?:string;description?:string;toolRefs?:string[];extensions?:Extensions;script?:{description:string;source:string}};
export function parseManifest(value:unknown):Manifest {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('INVALID_MANIFEST');
  const m=value as any;
  const allowed=['id','version','kind','title','description','instructions','dependencies','toolRefs','script','extensions','files'];
  if(typeof m.id!=='string'||typeof m.version!=='string'||Object.keys(m).some(k=>!allowed.includes(k))||!/^([a-z][a-z0-9.-]{0,63})$/.test(m.id??'')||!/^\d+\.\d+\.\d+$/.test(m.version??'')||!['skill','bundle','workbench','plugin'].includes(m.kind))throw new Error('INVALID_MANIFEST');
  if(m.files!==undefined){
    if(m.kind!=='skill')throw Error('INVALID_SKILL_FILES');
    validateSkillFiles(m.files);
  }
  if(m.script!==undefined){
    const s=m.script;
    if(!['skill','plugin'].includes(m.kind)||!s||Object.keys(s).sort().join(',')!=='description,source'||
      typeof s.description!=='string'||!s.description.trim()||s.description.length>500||
      typeof s.source!=='string'||!s.source.trim()||Buffer.byteLength(s.source)>8192)throw Error('INVALID_SCRIPT');
  }
  if(m.extensions!==undefined){
    if(m.kind!=='plugin')throw Error('INVALID_EXTENSIONS');
    validateExtensions(m.extensions,!!m.script);
  }
  if(m.instructions!==undefined&&(typeof m.instructions!=='string'||m.instructions.length>(m.files?64000:8000)))throw new Error('INVALID_INSTRUCTIONS');
  if(m.description!==undefined&&(typeof m.description!=='string'||m.description.length>300))throw new Error('INVALID_DESCRIPTION');
  if(m.title!==undefined&&(typeof m.title!=='string'||m.title.length>80))throw new Error('INVALID_TITLE');
  for(const key of ['dependencies','toolRefs'])if(m[key]!==undefined&&(!Array.isArray(m[key])||m[key].length>16))throw new Error('INVALID_DEPENDENCIES');
  for(const dep of m.dependencies??[])if(!dep||typeof dep!=='object'||typeof dep.id!=='string'||typeof dep.version!=='string'||Object.keys(dep).sort().join(',')!=='id,version'||!/^([a-z][a-z0-9.-]{0,63})$/.test(dep.id??'')||!/^\d+\.\d+\.\d+$/.test(dep.version??''))throw new Error('INVALID_DEPENDENCIES');
  if((m.toolRefs??[]).some(t=>t!=='knowledge_search'))throw new Error('UNSUPPORTED_TOOL_REF');
  return structuredClone(m);
}
export const builtinDirectory=resolve(import.meta.dirname,'../../../capability-packs');
export function loadRegistry(tools:Tool[]=[],directory=process.env.YUKII_PACK_DIR??'.local/packs') {
  const registry=new CapabilityRegistry();const manifests:Manifest[]=[];const errors:{file:string;code:string}[]=[];
  for(const dir of [builtinDirectory,directory]) {
    let names:string[];try{names=visiblePackages(dir);}catch(e){if((e as any).code==='ENOENT')continue;throw e;}
    if(names.length>128)throw new Error('TOO_MANY_PACKAGES');
    for(const name of names)try {
      const raw=readFileSync(join(dir,name),'utf8');if(raw.length>6*1024*1024)throw new Error('PACKAGE_TOO_LARGE');
      const m=parseManifest(JSON.parse(raw));
      if(!m.files&&raw.length>16384)throw Error('PACKAGE_TOO_LARGE');
      registry.register({...m,tools:(m.toolRefs??[]).map(ref=>tools.find(t=>t.name===ref)).filter((t):t is Tool=>!!t)});manifests.push(m);
    }catch {errors.push({file:name,code:'PACKAGE_LOAD_FAILED'});}
  }
  return {registry,manifests,errors};
}
export function importManifest(value:unknown,directory=process.env.YUKII_PACK_DIR??'.local/packs') {
  const m=parseManifest(value);const loaded=loadRegistry([],directory);
  // Validate before immutable install. Account/OS access cannot be granted by a package.
  loaded.registry.register(m);loaded.registry.resolve([{id:m.id,version:m.version}]);
  mkdirSync(directory,{recursive:true,mode:0o700});
  const body=JSON.stringify(m,null,2)+'\n';
  if(body.length>(m.files?6*1024*1024:16384))throw Error('PACKAGE_TOO_LARGE');
  writeFileSync(join(directory,`${m.id}@${m.version}.json`),body,{flag:'wx',mode:0o600});
  return m;
}

export function registryFromManifests(values:Manifest[],tools:Tool[]=[]){
 const registry=new CapabilityRegistry(),manifests=values.map(parseManifest);
 for(const m of manifests)registry.register({...m,tools:(m.toolRefs??[]).map(ref=>tools.find(t=>t.name===ref)).filter((t):t is Tool=>!!t)});
 return {registry,manifests};
}
