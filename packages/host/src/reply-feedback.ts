import type {Store} from './store.ts';
import {appendChange} from './changes.ts';

// Only the vote crosses back to clients. Comments are not transcript or model input.
export function votes(store:Store,sid:string){
  return Object.fromEntries(store.db.prepare('SELECT run,vote FROM reply_feedback WHERE session=?')
    .all(sid).map(row=>[row.run,row.vote]));
}

export function saveFeedback(store:Store,sid:string,data:Record<string,string>){
  const {run,vote,reasons='',detail=''}=data;
  if(typeof run!=='string'||!['up','down','clear'].includes(vote)||
     typeof detail!=='string'||detail.length>2000||typeof reasons!=='string'||reasons.length>120)
    throw Error('INVALID_FEEDBACK');
  const tags=reasons?reasons.split(','):[];
  if(new Set(tags).size!==tags.length||tags.some(tag=>!['solved','instructions','quality','speed','initiative','other'].includes(tag))||
    (vote!=='clear'&&!tags.length&&!detail.trim()))throw Error('INVALID_FEEDBACK');
  return store.transaction(()=>{
    if(!store.db.prepare("SELECT 1 FROM runs WHERE session_id=? AND id=? AND status='completed'").get(sid,run))
      throw Error('INVALID_FEEDBACK');
    if(vote==='clear')store.db.prepare('DELETE FROM reply_feedback WHERE session=? AND run=?').run(sid,run);
    else store.db.prepare('INSERT OR REPLACE INTO reply_feedback(session,run,vote,reasons,detail) VALUES(?,?,?,?,?)')
      .run(sid,run,vote,reasons,detail.trim());
    appendChange(store.db,{type:'feedback.changed',sessionId:sid});
    return {ok:true};
  });
}
