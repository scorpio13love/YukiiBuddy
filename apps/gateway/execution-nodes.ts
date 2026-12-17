import {nodeRPC} from './node-rpc.ts';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {IncomingMessage} from 'node:http';
import type {Duplex} from 'node:stream';
import {WebSocket,WebSocketServer} from 'ws';

const digest = (value:string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('hex');
const heartbeat = 10_000;

export function nodeRegistry(db:DatabaseSync,origin:string) {
  db.exec(`CREATE TABLE IF NOT EXISTS execution_nodes(
    id TEXT PRIMARY KEY, origin TEXT NOT NULL, name TEXT NOT NULL, digest TEXT UNIQUE NOT NULL,
    pending INTEGER NOT NULL, expires INTEGER NOT NULL, seen INTEGER
  )`);
  if(!db.prepare('PRAGMA table_info(execution_nodes)').all().some(c=>c.name==='workspace'))
    db.exec('ALTER TABLE execution_nodes ADD COLUMN workspace TEXT');
  return {
    invite(name:string) {
      if (!name.trim() || name.length>64 || /[\x00-\x1f]/.test(name)) throw Error('INVALID_NODE_NAME');
      const token=secret();
      db.prepare('DELETE FROM execution_nodes WHERE expires<=?').run(Date.now());
      db.prepare('INSERT INTO execution_nodes VALUES(?,?,?,?,1,?,NULL,NULL)')
        .run(randomUUID(),origin,name.trim(),digest(token),Date.now()+300000);
      return {origin,token};
    },
    list() {
      return db.prepare(`SELECT id,name,expires,seen,CASE WHEN pending=1 THEN 'pending'
        WHEN seen>? THEN 'online' ELSE 'offline' END AS status
        FROM execution_nodes WHERE origin=? AND expires>? ORDER BY rowid`)
        .all(Date.now()-heartbeat*2,origin,Date.now());
    },
    revoke(id:string) {
      return db.prepare('DELETE FROM execution_nodes WHERE origin=? AND id=?').run(origin,id).changes===1;
    }
  };
}

// Separate credentials and protocol from phones.
export function nodeListener(db:DatabaseSync,origin:string) {
  nodeRegistry(db,origin);
  const server=new WebSocketServer({noServer:true,maxPayload:525312});
  const connected=new Map<string,WebSocket>();
  db.prepare('UPDATE execution_nodes SET seen=NULL WHERE origin=?').run(origin);
  const rpc=nodeRPC(db,origin,connected);
  const touch=db.prepare('UPDATE execution_nodes SET seen=? WHERE id=? AND origin=? AND expires>? AND pending=0');
  const timer=setInterval(()=>{
    rpc.cleanup();
    for(const [id,client] of connected) {
      const row=db.prepare('SELECT seen,expires FROM execution_nodes WHERE id=?').get(id);
      if(!row || Number(row.expires)<=Date.now() || Number(row.seen)<=Date.now()-2*heartbeat) {
        client.terminate();
      } else client.ping();
    }
  },heartbeat);
  function upgrade(req:IncomingMessage,socket:Duplex,head:Buffer) {
    const token=req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const reject=(status:string)=>socket.end('HTTP/1.1 '+status+'\r\nConnection: close\r\n\r\n');
    if(!token || req.headers.origin || req.headers.host!==new URL(origin).host ||
       !['/node/enroll','/node/connect'].includes(req.url??'')) return reject('403 Forbidden');
    const enrolling=req.url==='/node/enroll';
    const workspace=req.headers['x-node-workspace']??null;
    if(workspace!==null&&(typeof workspace!=='string'||!/^[a-f0-9]{64}$/.test(workspace)))
      return reject('400 Bad Request');
    const row=db.prepare('SELECT id,workspace FROM execution_nodes WHERE origin=? AND digest=? AND pending=? AND expires>?')
      .get(origin,digest(token),Number(enrolling),Date.now());
    if(!row)return reject('401 Unauthorized');
    const id=String(row.id);
    if(connected.has(id))return reject('409 Conflict');
    if(row.workspace&&row.workspace!==workspace)return reject('412 Precondition Failed');
    server.handleUpgrade(req,socket,head,client=>{
      client.on('error',()=>client.terminate());
      // Consume the invitation only after a valid upgrade. Never persist the bearer itself.
      const credential=enrolling?secret():token;
      const now=Date.now();
      const changed=db.prepare(`UPDATE execution_nodes SET pending=0,digest=?,seen=?,workspace=COALESCE(workspace,?),
        expires=CASE WHEN pending=1 THEN ? ELSE expires END
        WHERE id=? AND digest=? AND expires>?`)
        .run(digest(credential),now,workspace,now+30*86400000,id,digest(token),now);
      if(!changed.changes)return client.terminate();
      connected.set(id,client);
      client.once('close',()=>{
        if(connected.get(id)!==client)return;
        rpc.disconnect(client);
        connected.delete(id);
        db.prepare('UPDATE execution_nodes SET seen=NULL WHERE id=?').run(id);
      });
      client.on('pong',()=>{
        if(connected.get(id)!==client || !touch.run(Date.now(),id,origin,Date.now()).changes)client.terminate();
      });
      client.on('message',raw=>rpc.receive(client,raw.toString()));
      client.send(JSON.stringify({type:'ready',id,...(enrolling?{token:credential}:{})}));
    });
  }
  return {upgrade,rpc,stop(){
    clearInterval(timer);
    for(const client of connected.values()){rpc.disconnect(client);client.terminate();}
    connected.clear();
    db.prepare('UPDATE execution_nodes SET seen=NULL WHERE origin=?').run(origin);
    server.close();
  }};
}
