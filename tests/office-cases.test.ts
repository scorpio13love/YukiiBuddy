import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cases, checkAnswer, pathCases, pathMetrics } from '../scripts/office-cases.ts';

test('office scoring rejects swapped totals, stale details and mixed sources', () => {
  const score = (id: string, text: string) =>
    checkAnswer(
      cases.find((c) => c.id === id)!,
      text,
    );
  assert.deepEqual(score('sales', '南 426\n北 877\n合计 1,303'), []);
  assert.ok(score('sales', '南 877 北 426 合计 1303').includes('amount'));
  assert.ok(score('meeting', '周澈周五，陈岚下周一').includes('assignment'));
  assert.ok(score('search', 'MK73 木棉厅 公告.txt AT10').includes('mixed_sources'));
  assert.ok(score('revision', 'ZN58 林间读书会 丁香厅 14：30 16：20').includes('stale_time'));
  assert.ok(score('recovery', '银杏楼 307').includes('missing_fact'));
});

test('path metrics distinguish upfront searches from recovery and discovery', () => {
  const metrics = (id: string, trace: string[]) =>
    pathMetrics(
      pathCases.find((c) => c.id === id)!,
      trace,
    );
  assert.deepEqual(metrics('spaces', ['glob', 'grep', 'read']), {
    group: 'known',
    prechecks: 2,
    directRead: false,
  });
  assert.deepEqual(metrics('relocated', ['read', 'glob', 'read']), {
    group: 'recovery',
    prechecks: 0,
    directRead: true,
  });
  assert.equal(metrics('search', ['glob', 'read']).group, 'discovery');
  assert.equal(metrics('nested', ['glob']).directRead, false);
});
