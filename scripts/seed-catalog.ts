import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {Repository} from '../packages/catalog/src/repository.ts';
import {loadRegistry} from '../packages/capabilities/src/loader.ts';
import {editorial} from '../packages/catalog/src/index.ts';
export function seedCatalog(path:string){
 mkdirSync(dirname(path),{recursive:true,mode:0o700});const repo=new Repository(path);
 try{for(const m of loadRegistry([],'.local/no-seed-imports').manifests){const copy=editorial[m.id];if(!copy||repo.db.prepare('SELECT 1 FROM releases WHERE id=? AND version=?').get(m.id,m.version))continue;
  repo.publish(m,{...copy,description:m.description,publisher:'YukiiBuddy 内置'});
 }}finally{repo.close();}
}
