import type {DatabaseSync} from 'node:sqlite';

// Binary quantization: shortlist by sign distance, then rerank with the original floats.
const bits=Uint8Array.from({length:256},(_,i)=>i.toString(2).replaceAll('0','').length);
export function signature(vector:ArrayLike<number>){
 const bytes=Buffer.alloc(64);
 for(let i=0;i<512;i++)if(vector[i]>0)bytes[i>>3]|=1<<(i&7);
 return bytes;
}
export function initAnn(db:DatabaseSync){
 db.exec(`CREATE TABLE IF NOT EXISTS memory_signs(scope TEXT,source TEXT,code BLOB,PRIMARY KEY(scope,source));
 CREATE TRIGGER IF NOT EXISTS clear_sign AFTER DELETE ON bge_vectors BEGIN
 DELETE FROM memory_signs WHERE scope=old.scope AND source=old.source; END;
 CREATE TRIGGER IF NOT EXISTS reset_sign AFTER INSERT ON bge_vectors BEGIN
 DELETE FROM memory_signs WHERE scope=new.scope AND source=new.source; END;`);
 db.function('sign_distance',{deterministic:true},(a:Uint8Array,b:Uint8Array)=>{
  if(!a)return 0;
  let distance=0;
  for(let i=0;i<64;i++)distance+=bits[a[i]^b[i]];
  return distance;
 });
}
export function shortlist(db:DatabaseSync,session:string,q:number[]){
 const count=Number(db.prepare("SELECT count(*) AS n FROM bge_vectors WHERE scope IN (?,'user:local')").get(session)!.n);
 const approximate=count>256;
 const candidates=Math.min(1024,Math.max(96,Math.ceil(count/4)));
 const rows=db.prepare(`SELECT v.scope,v.source,v.vector FROM bge_vectors v WHERE v.rowid IN (
  SELECT b.rowid FROM bge_vectors b LEFT JOIN memory_signs s ON s.scope=b.scope AND s.source=b.source
  WHERE b.scope IN (?,'user:local')
  ${approximate?'ORDER BY sign_distance(s.code,?) LIMIT ?':''})`).all(session,...(approximate?[signature(q),candidates]:[]));
 return {rows,approximate,count};
}
