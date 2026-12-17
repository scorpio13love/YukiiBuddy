import {randomBytes,X509Certificate} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,unlinkSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {networkInterfaces,tmpdir} from 'node:os';
import {once} from 'node:events';
import QRCode from 'qrcode';
import type {Store} from '../../packages/host/src/store.ts';
import {connectRelay} from './pairing.ts';
import {createRelay} from '../relay/server.mjs';

function certificate(ip:string){
 const dir=mkdtempSync(join(tmpdir(),'buddy-lan-'));
 const key=join(dir,'private.key'),cert=join(dir,'cert.pem'),config=join(dir,'openssl.cnf');
 try{
  writeFileSync(config,'[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:'+ip+'\n');
  execFileSync('/usr/bin/openssl',['req','-config',config,'-x509','-newkey','rsa:2048','-nodes',
   '-keyout',key,'-out',cert,'-subj','/CN='+ip,'-days','31'],{stdio:'ignore',timeout:4000});
  return {cert:readFileSync(cert),key:readFileSync(key)};
 }finally{rmSync(dir,{force:true,recursive:true});}
}

// Keep TLS material outside the database and backups. A new invite is never persisted.
const identity = '.local/lan-identity.json';
export function rememberedLan() { return existsSync(identity); }
export function forgetLan(store:Store) {
 if(!rememberedLan()) return;
 const {origin}=JSON.parse(readFileSync(identity,'utf8'));
 if(/^https:\/\/[0-9.]+:4345$/.test(origin))
  store.db.prepare('DELETE FROM paired_devices WHERE origin=?').run(origin);
 unlinkSync(identity);
}

export async function startLan(store:Store,web:string,iface='en0',requestControl?:Parameters<typeof connectRelay>[4]){
 const ip=networkInterfaces()[iface]?.find(n=>n.family==='IPv4'&&!n.internal)?.address;
 if(!ip||! /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip))throw Error('NO_PRIVATE_NETWORK');
 const origin='https://'+ip+':4345',token=randomBytes(32).toString('hex');
 const saved=rememberedLan()?JSON.parse(readFileSync(identity,'utf8')):null;
 if(saved && (saved.origin!==origin || Date.parse(new X509Certificate(saved.cert).validTo)<=Date.now()))
  throw Error('LAN_IDENTITY_CHANGED');
 const tls=saved?{cert:Buffer.from(saved.cert),key:Buffer.from(saved.key)}:certificate(ip);
 let persistent=!!saved;
 const pin=new X509Certificate(tls.cert).fingerprint256.replaceAll(':','').toLowerCase();
 const server=createRelay({...tls,token,origin});
 const clear=()=>store.db.prepare('DELETE FROM paired_devices WHERE origin=?').run(origin);
 try{
  server.listen(4345,ip);
  await once(server,'listening');
  const connection=connectRelay(store,origin,token,tls.cert,requestControl,web)!;
  if(!persistent)clear();
  return {...connection,
   async manage(action:string,sid:string,id:string){
    if(action==='lanRemember' && !persistent){
     writeFileSync(identity,JSON.stringify({origin,cert:tls.cert.toString(),key:tls.key.toString()}),{mode:0o600,flag:'wx'});
     persistent=true;
    }
    if(action==='lanTemporary' && persistent){
     unlinkSync(identity);
     persistent=false;
    }
    const result=connection.manage(action,sid,id);
    const qr=result.code?await QRCode.toDataURL(origin+'/#'+result.code+'.'+pin,{width:240,margin:2}):undefined;
    return {...result,local:true,persistent,qr};
   },
   stop(revoke=false){
    connection.stop();server.close();server.closeAllConnections();
    if(revoke && persistent)forgetLan(store);
    else if(!persistent)clear();
   }
  };
 }catch(error){server.close();throw error;}
}
