import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { AXEvidence, AXDiff, AXWatch, waitForAXChange, type AXFrame } from '../packages/host/src/ax-observation.ts';
import { WindowControls } from '../packages/host/src/window-controls.ts';

const frame: AXFrame = {
  window: 2,
  launch: 3,
  bounds: [0, 0, 800, 600],
  lines: [],
  controls: Array.from({ length: 20 }, (_, i) => ({
    role: 'AXButton',
    name: '按钮' + i,
    focused: false,
    bounds: [i * 25, 0, 20, 20],
  })),
};

test('AX deltas compact unchanged controls, expire old references and restore full state across windows', () => {
  const diff = new AXDiff(),
    controls = new WindowControls();
  const read = (f: AXFrame) => diff.update(f, controls.inspect(f, true)) as any[];
  const full = read(frame);
  const same = read(frame);
  assert.ok(JSON.stringify(same).length < JSON.stringify(full).length);
  assert.ok(same.every((c) => c.same));
  assert.notEqual(same[0].element, full[0].element);
  assert.throws(() => controls.consume(full[0].element), /REINSPECT/);
  const next = structuredClone(frame);
  next.controls[0].focused = true;
  next.controls[1].name = '新增';
  const delta = read(next);
  assert.equal(delta[0].change, '~');
  assert.equal(delta[1].change, '+');
  assert.deepEqual(delta[2].removed, [same[1].element]);
  assert.deepEqual(
    read({ ...next, window: 9 }).map((c) => c.name),
    next.controls.map((c) => c.name),
  );
});

test('AX polling remembers a transition and discards late samples after cancellation', async () => {
  const watch = new AXWatch(),
    parent = new AbortController();
  let polls = 0;
  watch.start(frame, parent.signal, async () => ({ ...frame, window: ++polls === 1 ? 5 : 2 }), 2);
  await delay(20);
  assert.equal(watch.consume(), true);
  assert.equal(watch.consume(), false);
  const started = Promise.withResolvers<void>();
  watch.start(
    frame,
    parent.signal,
    async () => {
      started.resolve();
      await delay(10);
      return { ...frame, window: 7 };
    },
    1,
  );
  await Promise.race([started.promise, delay(100)]);
  parent.abort();
  await delay(20);
  assert.equal(watch.consume(), false);
});

test('edit evidence keeps the intermediate change without inferring persistence', () => {
  const evidence = new AXEvidence();
  const clean = { ...frame, state: { edited: false } };
  const dirty = { ...frame, state: { edited: true } };
  assert.deepEqual(evidence.observe(clean), []);
  assert.deepEqual(evidence.observe(dirty), [{ editTransition: 'dirty' }]);
  assert.deepEqual(evidence.observe(clean), [{ editTransition: 'cleared' }]);
  assert.deepEqual(evidence.observe(clean), [{ editTransition: 'cleared' }]);
  assert.deepEqual(evidence.observe({ ...clean, window: 9 }), []);
  evidence.observe({ ...dirty, window: 9 });
  evidence.observe({ ...frame, window: 9 });
  assert.deepEqual(evidence.observe({ ...clean, window: 9 }), []);
});

test('OCR comparison ignores pixel drift but separates text, request scope and windows', () => {
  const evidence = new AXEvidence();
  const read = (text: string, x: number) => ({ ...frame, lines: [{ text, x }] });
  assert.equal(evidence.repeated(read('private', 1), true), false);
  assert.equal(evidence.repeated(read('private', 2), true), true);
  assert.doesNotMatch(JSON.stringify(evidence), /private/);
  assert.equal(evidence.repeated(read('other', 2), true), false);
  assert.equal(evidence.repeated(read('other', 2), false), false);
  assert.equal(evidence.repeated({ ...read('other', 2), window: 9 }, false), false);
  evidence.reset();
  assert.equal(evidence.repeated({ ...read('other', 2), window: 9 }, false), false);
});

test('AX wait returns on first observable change and never polls after cancellation', async () => {
  const signal = new AbortController().signal;
  const original = { ...frame, state: { edited: true } };
  for (const next of [
    { ...original, state: { edited: false } },
    { ...original, state: { edited: true, modal: true } },
    { ...original, controls: [] },
    { ...original, window: 9 },
  ]) {
    let reads = 0;
    const result = await waitForAXChange(original, 1000, signal, async () => {
      reads++;
      return next;
    });
    assert.equal(result.changed, true);
    assert.equal(result.frame, next);
    assert.equal(reads, 1);
  }
  const controller = new AbortController();
  let reads = 0;
  const pending = waitForAXChange(undefined, 5000, controller.signal, async () => {
    reads++;
    return frame;
  });
  await delay(10);
  controller.abort();
  await assert.rejects(pending, /abort/i);
  assert.equal(reads, 1);
  await assert.rejects(waitForAXChange(frame, 500, signal, async () => {
    throw Error('DEVICE_STOPPED');
  }), /DEVICE_STOPPED/);
});

test('input evidence counts ordered nonempty lines once and cannot follow a window switch', () => {
  const evidence = new AXEvidence();
  const clean = { ...frame, state: { edited: false } };
  const visible = (...values: string[]) => ({ ...clean, lines: values.map(text => ({ text })) });
  evidence.observe({ ...frame, state: { edited: true } });
  evidence.observe(clean);
  evidence.rememberInput('private\r\n\n 甲\n甲');
  assert.deepEqual(evidence.observe(clean), []);
  assert.deepEqual(evidence.compareInput(visible('甲', 'private', '甲')), [
    { lastInputOCR: { matchedInOrder: 2, nonEmptyLines: 3 } },
  ]);
  assert.deepEqual(evidence.compareInput(visible('private', '甲', '乙', '甲')), [
    { lastInputOCR: { matchedInOrder: 3, nonEmptyLines: 3 } },
  ]);
  assert.doesNotMatch(JSON.stringify(evidence), /private|甲/);
  evidence.observe({ ...clean, window: 5 });
  evidence.observe(clean);
  assert.deepEqual(evidence.compareInput(visible('private')), []);
  evidence.rememberInput('甲\n'.repeat(41));
  assert.deepEqual(evidence.compareInput(visible('甲')), []);
});

test('alternating OCR and AX inspections keep independent comparisons until another write', () => {
  const evidence = new AXEvidence();
  evidence.observe(frame);
  const ocr = { ...frame, lines: [{ text: 'sample' }] };
  assert.equal(evidence.repeated(ocr, true), false);
  assert.equal(evidence.repeated(frame, false), false);
  assert.equal(evidence.repeated(ocr, true), true);
  assert.equal(evidence.repeated(frame, false), true);
  evidence.rememberInput('updated');
  assert.equal(evidence.repeated(ocr, true), false);
});
