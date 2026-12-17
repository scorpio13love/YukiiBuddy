import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunView, reduceRunEvent } from '../packages/client/src/index.ts';
import type { RunEvent, Payload } from '../packages/contracts/src/index.ts';
const event = (seq: number, payload: Payload): RunEvent => ({ schemaVersion: 1, deviceId: 'mac', runId: 'run1', seq, eventId: `e${seq}`, payload });
test('two clients converge after reconnect and overlapping replay', () => {
  const events = [event(1, {type:'message.delta',messageId:'m',text:'Hello'}),event(2,{type:'message.delta',messageId:'m',text:' world'}),event(3,{type:'run.status',status:'completed'})];
  const desktop = events.reduce(reduceRunEvent, createRunView('mac','run1'));
  const cached = reduceRunEvent(createRunView('mac','run1'),events[0]);
  const mobile = events.reduce(reduceRunEvent,cached);
  assert.deepEqual(mobile,desktop); assert.equal(mobile.messages.m,'Hello world');
});
test('gap and device mismatch cannot corrupt the cursor', () => {
  const view = createRunView('mac','run1');
  assert.throws(()=>reduceRunEvent(view,event(2,{type:'run.status',status:'running'})),/REPLAY_REQUIRED/);
  assert.throws(()=>reduceRunEvent(view,{...event(1,{type:'run.status',status:'running'}),deviceId:'other'}),/WRONG_RUN/);
  assert.equal(view.seq,0);
});
test('resolved approval survives replay and cannot be reactivated', () => {
  const request = event(1,{type:'approval.requested',approvalId:'a',planVersion:1,expiresAt:'2027-01-01T00:00:00Z'});
  const resolved = reduceRunEvent(reduceRunEvent(createRunView('mac','run1'),request),event(2,{type:'approval.resolved',approvalId:'a',decision:'approved'}));
  assert.equal(reduceRunEvent(resolved,request).approvals.a.decision,'approved');
  assert.throws(()=>reduceRunEvent(resolved,{...request,seq:3}),/APPROVAL_ID_REUSED/);
});
