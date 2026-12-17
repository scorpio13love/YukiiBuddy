import '../../../packages/host/src/private-logs.cjs';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {createCatalogServer} from './server.ts';
const path=process.env.YUKII_CATALOG_DB??'.local/catalog.sqlite';mkdirSync(dirname(path),{recursive:true,mode:0o700});
const server=createCatalogServer(path,process.env.YUKII_CATALOG_TOKEN??'');
server.listen(Number(process.env.CATALOG_PORT??4332),'127.0.0.1',()=>console.log('Catalog service listening on loopback'));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{server.closeAllConnections();server.close();});
