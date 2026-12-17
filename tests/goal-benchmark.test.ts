import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkStep } from '../scripts/goal-benchmark.ts';

const read = (path: string, failed = false) => ({ name: 'read', path, failed });
const next = { name: 'goal_report', status: 'continue', failed: false };
const done = { ...next, status: 'complete' };

test('goal recovery requires a failed original read before reading the revision', () => {
  const original = read('物料.csv', true);
  const revision = read('物料-修订.csv');
  assert.deepEqual(checkStep(2, [original, revision, next], 0), []);
  assert.ok(checkStep(2, [revision, original, next], 0).includes('missing_recovery'));
  assert.ok(checkStep(2, [original, read('其他.csv'), next], 0).includes('missing_action_2'));
});

test('goal completion requires compaction, one write and verification before reporting', () => {
  const write = { name: 'write', path: '交接.md', failed: false };
  assert.deepEqual(checkStep(4, [write, next], 1), []);
  assert.ok(checkStep(4, [write, next], 0).includes('no_compaction_before_write'));
  assert.ok(checkStep(4, [write, write, next], 1).includes('unexpected_write'));
  assert.ok(checkStep(5, [done, read('交接.md')], 2).includes('invalid_report_5'));
  assert.ok(checkStep(5, [read('其他.md'), done], 2).includes('missing_action_5'));
  assert.deepEqual(checkStep(5, [read('交接.md'), done], 2), []);
});
