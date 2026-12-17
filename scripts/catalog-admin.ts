import '../packages/host/src/private-logs.cjs';
import {readFileSync,mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {Repository} from '../packages/catalog/src/repository.ts';
const path=process.env.YUKII_CATALOG_DB??'.local/catalog.sqlite';mkdirSync(dirname(path),{recursive:true,mode:0o700});
const repo=new Repository(path,process.env.YUKII_CATALOG_SIGNING_KEY);
try{
 const [command,a,b]=process.argv.slice(2);
 if(command==='publish'&&a&&b){const item=repo.publish(JSON.parse(readFileSync(a,'utf8')),JSON.parse(readFileSync(b,'utf8')));console.log("Release published");}
 else if(command==='withdraw'&&a&&b){repo.withdraw(a,b);console.log('Release withdrawn from discovery and download');}
 else throw new Error('Usage: catalog-admin.ts publish MANIFEST PRESENTATION | withdraw ID VERSION');
}finally{repo.close();}
