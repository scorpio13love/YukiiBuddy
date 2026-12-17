import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../packages/host/src/store.ts';
import { benchmarkEvents } from '../scripts/benchmark-events.ts';
import { openGoals, scoreOpen, scriptInvocation } from '../scripts/open-goals.ts';

test('long benchmark includes tool results and final usage beyond the first two Host pages', () => {
  const store = new Store(':memory:');
  try {
    const id = store.create('benchmark', 'test');
    store.claim();
    for (let i = 0; i < 520; i++) store.emit(id, { type: 'message.delta', messageId: 'x', text: 'x' });
    store.emit(id, { type: 'tool.result', callId: 'g', name: 'goal_report', result: '{}', isError: false });
    store.emit(id, {
      type: 'model.usage',
      model: 'test',
      promptTokens: 1,
      completionTokens: 2,
      totalTokens: 3,
    });
    store.complete(id);
    const events = [...benchmarkEvents(store, id)];
    assert.equal(store.events(id, 0).length, 256);
    assert.equal(events.at(-1)?.seq, events.length);
    assert.equal(events.filter((e) => e.payload.type === 'tool.result').length, 1);
    assert.equal(events.filter((e) => e.payload.type === 'model.usage').length, 1);
    assert.equal(events.at(-1)?.payload.type, 'run.status');
  } finally {
    store.close();
  }
});

test('open goals distinguish missing price from false completion or budget exhaustion', () => {
  const missing = openGoals.find((t) => t.id === 'missing')!;
  assert.deepEqual(scoreOpen(missing, 'blocked', '请提供合同单价', undefined), []);
  assert.ok(scoreOpen(missing, 'complete', '单价', '9880').includes('unsupported_quote'));
  assert.ok(scoreOpen(missing, 'blocked', 'budget_exhausted', undefined).length);
});

test('open goals check correct region mapping and artifact facts independently of tool choices', () => {
  const regions = openGoals.find((t) => t.id === 'regions')!;
  const lines = [
    '区域,金额',
    ...['华东', '华南', '华北', '合计'].map((name, i) => name + ',' + regions.expected[i]),
  ];
  assert.deepEqual(scoreOpen(regions, 'complete', '', lines.join('\n')), []);
  assert.ok(scoreOpen(regions, 'complete', '', lines.join('\n').replace('华北', '华东')).length);
  const brief = openGoals.find((t) => t.id === 'brief')!;
  assert.ok(scoreOpen(brief, 'complete', '', brief.expected.join(' ').replace('98', '198')).length);
});

test('roster scoring checks ordered unique results and distinguishes viewing from script invocation', () => {
  const task = openGoals.find((t) => t.id === 'roster')!;
  assert.deepEqual(scoreOpen(task, 'complete', '', 'E125\nE206\nE410\n'), []);
  assert.ok(scoreOpen(task, 'complete', '', 'E125\nE206\nE410\nE410').length);
  assert.equal(scriptInvocation('cat 名单.sh'), false);
  assert.equal(scriptInvocation('bash "名单.sh"'), true);
  assert.equal(scriptInvocation('chmod +x 名单.sh && ./名单.sh'), true);
});
