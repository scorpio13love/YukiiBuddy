import assert from 'node:assert/strict';
import test from 'node:test';
import { session } from '../apps/web/src/session-store.ts';

const permission = { permission: 'auto', revision: 1 };
const mode = { mode: 'default', revision: 1 } as const;
const goal = { id: 'target', text: '整理资料', status: 'paused' as const, revision: 1 };

test('late API responses cannot rewind live mode, workspace permission or cleared goal', () => {
  session.activate('first', permission, mode, goal);
  session.setAccess('first', { permission: 'always', revision: 2, projectName: '示例' });
  session.setMode('first', { mode: 'plan', revision: 2 });
  session.setGoal('first', { ...goal, status: 'cleared', revision: 2 });
  const updated = session.current;
  session.setAccess('first', permission);
  session.setMode('first', mode);
  session.setGoal('first', goal);
  assert.equal(session.current, updated);
  assert.equal(updated.goal?.status, 'cleared');
  assert.equal(updated.mode, 'plan');
  assert.equal(updated.projectName, '示例');
});

test('switching conversations isolates send status and late updates', () => {
  session.activate('first', permission, mode, goal);
  session.setSending('first', true);
  session.activate('second', permission, mode, null);
  assert.equal(session.current.sending, false);
  session.setSending('second', true);
  const active = session.current;
  session.setSending('first', false);
  session.setMode('first', { mode: 'ask', revision: 9 });
  session.setAccess('first', { permission: 'allow', revision: 9 });
  session.setGoal('first', goal);
  assert.equal(session.current, active);
  assert.equal(active.goal, null);
  assert.equal(active.sending, true);
});

test('permission-only events preserve the project until an explicit unbind', () => {
  session.activate('project', { ...permission, projectName: '示例' }, mode, null);
  session.setAccess('project', { permission: 'always', revision: 2 });
  assert.equal(session.current.projectName, '示例');
  session.setAccess('project', { permission: 'always', revision: 3, projectName: null });
  assert.equal(session.current.projectName, null);
});
