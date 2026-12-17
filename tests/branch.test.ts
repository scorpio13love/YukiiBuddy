import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../packages/host/src/store.ts';
import { branchSession } from '../packages/host/src/branch.ts';
test('branch at completed reply copies only visible text, never later turns, raw context or grants', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession();
  store.db.prepare("UPDATE sessions SET permission='allow',project_root='/private' WHERE id=?").run(sid);
  const ids = ['one', 'two', 'later'].map((text) => {
    const id = store.create(randomUUID(), text, sid);
    store.claim();
    store.emit(id, { type: 'message.delta', messageId: 'answer', text: 'reply ' + text });
    store.complete(id, [
      { role: 'user', content: 'hidden instructions' },
      { role: 'assistant', content: 'not shown' },
    ]);
    return id;
  });
  const request = { runId: ids[1], commandId: randomUUID(), retry: false };
  const { sessionId } = branchSession(store, sid, request);
  assert.deepEqual(branchSession(store, sid, request), { sessionId });
  assert.equal(store.historyCount(sid), 3);
  assert.deepEqual(
    store
      .history(sessionId)
      .flat()
      .map((m) => m.content),
    ['one', 'reply one', 'two', 'reply two'],
  );
  assert.equal(store.permission(sessionId).permission, 'always');
  assert.deepEqual(store.packages(sessionId), []);
  assert.equal(
    store.db.prepare('SELECT project_root FROM sessions WHERE id=?').get(sessionId)?.project_root,
    null,
  );
  assert.equal(store.claim(), undefined);
  assert.throws(() => branchSession(store, sessionId, request), /SESSION_CONFLICT/);
  const retry = { ...request, retry: true, commandId: randomUUID() };
  const answer = branchSession(store, sid, retry);
  assert.deepEqual(branchSession(store, sid, retry), answer);
  assert.equal(store.historyCount(answer.sessionId), 1);
  const job = store.claim()!;
  assert.equal(job.input, 'two');
  assert.equal(job.mode, 'ask');
  assert.equal(job.sessionId, answer.sessionId);
  assert.equal(store.claim(), undefined);
});

test('branch and retry retain even an offline node without inheriting permission',t=>{
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const sid=store.createSession();
  store.db.prepare("UPDATE sessions SET execution_node='offline',permission='allow' WHERE id=?").run(sid);
  const runId=store.create(randomUUID(),'sample',sid);
  store.claim();
  store.complete(runId,[]);
  for(const retry of [false,true]){
    const {sessionId}=branchSession(store,sid,{runId,commandId:randomUUID(),retry});
    assert.equal(store.db.prepare('SELECT execution_node FROM sessions WHERE id=?').get(sessionId)?.execution_node,'offline');
    assert.equal(store.permission(sessionId).permission,'always');
  }
});
