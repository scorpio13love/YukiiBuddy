import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../packages/host/src/store.ts';
import {changesAfter} from '../packages/host/src/changes.ts';
import {saveFeedback,votes} from '../packages/host/src/reply-feedback.ts';

test('reply feedback is scoped, replaceable, retractable and absent from message replay',t=>{
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const sid=store.createSession(),other=store.createSession();
  const run=store.create(crypto.randomUUID(),'question',sid);
  const input={run,vote:'up',reasons:'quality,speed',detail:'   private comment   '};
  assert.throws(()=>saveFeedback(store,sid,input));
  store.claim();
  store.emit(run,{type:'message.delta',messageId:'reply',text:'answer'});
  store.complete(run);
  const before=store.events(run,0);
  assert.throws(()=>saveFeedback(store,other,input));
  for(const invalid of [{vote:'bad'},{reasons:'other,other'},{reasons:'invalid'},
    {detail:'x'.repeat(2001)},{reasons:'',detail:' '}]){
    assert.throws(()=>saveFeedback(store,sid,{...input,...invalid}));
  }
  saveFeedback(store,sid,input);
  assert.deepEqual(votes(store,sid),{[run]:'up'});
  assert.deepEqual(votes(store,other),{});
  assert.equal(store.db.prepare('SELECT detail FROM reply_feedback').get()?.detail,'private comment');
  saveFeedback(store,sid,{run,vote:'down',detail:'private replacement'});
  assert.deepEqual(votes(store,sid),{[run]:'down'});
  saveFeedback(store,sid,{run,vote:'clear'});
  assert.deepEqual(votes(store,sid),{});
  assert.deepEqual(store.events(run,0),before);
  const changes=changesAfter(store.db,0);
  assert.equal(changes.filter(e=>e.type==='feedback.changed').length,3);
  assert(!JSON.stringify(changes).includes('private'));
});
