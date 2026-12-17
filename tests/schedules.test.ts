import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../packages/host/src/store.ts';
import { parseSchedule, schedules } from '../packages/host/src/schedules.ts';

const now = new Date(2026, 11, 11, 14).getTime();
test('local dates, weekdays, weekly repeats and invalid instructions', () => {
  for (const [text, day, h, m] of [
    ['每个工作日9点整理', 14, 9, 0],
    ['明天下午3点半整理', 12, 15, 30],
    ['每周五14:00整理', 18, 14, 0],
    ['每天18:00整理', 11, 18, 0],
    ['每周五下午三点整理', 11, 15, 0],
  ] as const) {
    const result = parseSchedule(text, now);
    assert.equal(result.nextAt, new Date(2026, 11, day, h, m).getTime());
    assert.equal(result.prompt, '整理');
  }
  assert.equal(parseSchedule('十五分钟后整理', now).nextAt, now + 900000);
  for (const text of [
    '今天上午9点整理',
    '每隔0分钟整理',
    '明天25:00整理',
    '每周一9点',
    '每天8点 /plan xxx',
    '明天提醒我',
  ])
    assert.throws(() => parseSchedule(text, now));
});
test('atomic queue, duplicate requests, catch-up and stale edits', () => {
  const store = new Store(':memory:');
  try {
    const a = schedules(store),
      b = schedules(store),
      sid = store.createSession(),
      id = randomUUID();
    const text = '每隔5分钟整理';
    const first = a.add(sid, id, text, now);
    assert.deepEqual(b.add(sid, id, text, now + 100), first);
    b.change(id, 1, 'paused', now);
    assert.throws(() => a.change(id, 1, 'cancelled', now));
    a.tick(now + 600000);
    assert.equal(store.db.prepare('select * from runs').get(), undefined);
    const task = b.change(id, 2, 'active', now + 600000);
    assert.equal(task.nextAt, now + 900000);
    store.db.exec(
      "CREATE TRIGGER rollback_test BEFORE UPDATE ON schedules BEGIN SELECT RAISE(ABORT,'fail'); END;",
    );
    a.tick(now + 1200000);
    assert.equal(store.db.prepare('select * from runs').get(), undefined);
    store.db.exec('DROP TRIGGER rollback_test');
    a.tick(now + 1200000);
    b.tick(now + 1200000);
    assert.equal(a.list()[0].nextAt, now + 1500000);
    b.change(id, 4, 'cancelled', now);
    assert.equal(a.list().length, 0);
    assert.equal(store.db.prepare('select * from runs').all().length, 1);
  } finally {
    store.close();
  }
});
test('one-shot overdue after pause is queued only once', () => {
  const s = new Store(':memory:');
  try {
    const api = schedules(s),
      id = randomUUID();
    api.add(s.createSession(), id, '1分钟后整理', now);
    api.change(id, 1, 'paused', now);
    api.change(id, 2, 'active', now + 120000);
    api.tick(now + 120000);
    api.tick(now + 200000);
    assert.equal(api.list()[0].status, 'done');
    assert.equal(s.db.prepare('select * from runs').all().length, 1);
  } finally {
    s.close();
  }
});
