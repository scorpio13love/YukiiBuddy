import {signature,shortlist} from './ann.ts';
import {sourceRevision,type KnowledgeStore} from './index.ts';

type Hit={source:string;body:string;kind:string;score:number};
export async function recall(k:KnowledgeStore,session:string,query:string,signal:AbortSignal){
 const db=k.db;
 const scopes=[session,'user:local'];
 const name=(scope:string,source:string)=>(scope===session?'session:':'user:')+source;
 const recent=()=>scopes.map(scope=>db.prepare("SELECT source,substr(body,1,500) AS body FROM knowledge WHERE scope=? AND kind='memory' ORDER BY rowid DESC LIMIT 24").all(scope).map(r=>({
  source:name(scope,String(r.source)),body:String(r.body),kind:'memory'
 })));
 const groups=recent();
 if(!groups.some(g=>g.length)||!k.encoder.available)return {groups,hits:[]};
 try{
  const [q]=await k.encoder.encode(['为这个句子生成表示以用于检索相关文章：'+query.slice(0,500)],signal);
  // All knowledge mutations invalidate bge_vectors and its sign via the delete
  // trigger. Only pull text across the SQLite boundary for incomplete entries.
  const page=db.prepare(`SELECT k.rowid AS id,k.scope,k.source,substr(k.body,1,500) AS body,v.revision,v.vector
    FROM knowledge k LEFT JOIN bge_vectors v ON v.scope=k.scope AND v.source=k.source
    LEFT JOIN memory_signs s ON s.scope=k.scope AND s.source=k.source
    WHERE k.rowid>? AND k.rowid<=? AND k.scope IN (?,?) AND k.kind='memory' AND s.code IS NULL ORDER BY k.rowid LIMIT 128`);
  const put=db.prepare(`INSERT OR REPLACE INTO bge_vectors SELECT scope,source,?,? FROM knowledge
    WHERE rowid=? AND scope=? AND source=? AND kind='memory' AND substr(body,1,500)=?`);
  const end=db.prepare('SELECT max(rowid) AS id FROM knowledge').get()!.id;
  let cursor=0;
  const hits:Hit[]=[];
  const saveSign=db.prepare('INSERT OR REPLACE INTO memory_signs SELECT scope,source,? FROM bge_vectors WHERE scope=? AND source=? AND revision=?');
  while(cursor<Number(end)){
   signal.throwIfAborted();
   const rows=page.all(cursor,end,...scopes);
   if(!rows.length)break;
   cursor=Number(rows.at(-1)!.id);
   const records=rows.map(r=>({...r,key:sourceRevision('memory',String(r.body))}));
   const missing=records.filter(r=>r.key!==r.revision);
   for(let i=0;i<missing.length;i+=16){
    const batch=missing.slice(i,i+16);
    const vectors=await k.encoder.encode(batch.map(r=>String(r.body)),signal);
    batch.forEach((r,j)=>{
     r.vector=Buffer.from(Float32Array.from(vectors[j]).buffer);
     put.run(r.key,r.vector,r.id,r.scope,r.source,r.body);
    });
   }
   for(const r of records)if(r.vector){
    const vector=new Float32Array(Uint8Array.from(r.vector as Uint8Array).buffer);
    saveSign.run(signature(vector),r.scope,r.source,r.key);
   }
   await new Promise(resolve=>setImmediate(resolve));
  }
  const {rows,approximate,count}=shortlist(db,session,q);
  for(const r of rows){
   const v=new Float32Array(Uint8Array.from(r.vector as Uint8Array).buffer);
   let score=0;for(let i=0;i<v.length;i++)score+=v[i]*q[i];
   if(score>=0.45)hits.push({source:name(String(r.scope),String(r.source)),body:'',kind:'memory',score});
  }
  hits.sort((a,b)=>b.score-a.score);hits.splice(6);
  const valid=hits.filter(h=>{
   const i=h.source.indexOf(':');
   const r=k.get(h.source.startsWith('session:')?session:'user:local',h.source.slice(i+1));
   if(r?.kind!=='memory')return false;
   h.body=r.body.slice(0,500);return true;
  });
  return {approximate,count,scored:rows.length,groups:recent(),hits:valid.map(({score,...r})=>r)};
 }catch{signal.throwIfAborted();return {groups:recent(),hits:[]};}
}
