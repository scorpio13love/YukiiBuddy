import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measureProgress, reviewChanges, type Observation } from '../scripts/progress-metrics.ts';

const initial: Observation = {
  seq: 1,
  tool: 'update_plan',
  error: false,
  plan: [
    { step: '调查', status: 'in_progress' },
    { step: '交付', status: 'pending' },
  ],
};
test('successful work or a failed request alone is not a checklist', () => {
  assert.deepEqual(
    measureProgress([
      { ...initial, error: true },
      { seq: 2, tool: 'write', error: false },
    ]),
    { snapshots: 0, decomposed: false, changedSteps: false, changedStates: false, closed: false },
  );
});
test('progress, checklist edits and final status are independent', () => {
  const done: Observation = {
    ...initial,
    seq: 2,
    plan: initial.plan!.map((s) => ({ ...s, status: 'completed' })),
  };
  assert.deepEqual(measureProgress([initial, done]), {
    snapshots: 2,
    decomposed: true,
    changedSteps: false,
    changedStates: true,
    closed: true,
  });
  const revised: Observation = {
    ...initial,
    seq: 3,
    plan: [...initial.plan!, { step: '检查', status: 'pending' }],
  };
  assert.deepEqual(measureProgress([initial, revised]), {
    snapshots: 2,
    decomposed: true,
    changedSteps: true,
    changedStates: false,
    closed: false,
  });
});

test('review candidates require a changed checklist after new source evidence', () => {
  const read = { seq: 2, tool: 'read', error: false, source: 'archive/revision.md' };
  const status: Observation = {
    ...initial,
    seq: 3,
    plan: initial.plan!.map((s) => ({ ...s, status: 'completed' })),
  };
  const revised: Observation = { ...status, seq: 4, plan: [{ step: '重算', status: 'in_progress' }] };
  assert.deepEqual(reviewChanges([read, initial, revised]), []);
  assert.deepEqual(reviewChanges([initial, { ...read, error: true }, revised]), []);
  assert.deepEqual(reviewChanges([initial, read, status]), []);
  assert.deepEqual(reviewChanges([initial, read, status, revised]), [
    { seq: 4, sources: [read.source] },
  ]);
});

test('a delivery read can precede a revision without new input files', () => {
  const read = { seq: 2, tool: 'read', error: false, source: 'output.md' };
  const fix: Observation = { ...initial, seq: 3, plan: [{ step: '修订输出', status: 'in_progress' }] };
  assert.deepEqual(reviewChanges([initial, read, fix]), []);
  assert.deepEqual(reviewChanges([initial, read, fix], [read.source]), [
    { seq: 3, sources: [read.source] },
  ]);
});
