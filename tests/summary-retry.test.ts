import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ModelError } from '../packages/models/src/deepseek.ts';
import { requestSummary } from '../packages/models/src/summary.ts';

test('summary retries one interrupted or unusable response only', async () => {
  const { signal } = new AbortController();
  for (const first of [' ', 'x'.repeat(4001), new ModelError('MODEL_STREAM_INCOMPLETE')]) {
    let calls = 0;
    const result = await requestSummary(signal, async () => {
      if (++calls === 2) return '摘要';
      if (first instanceof Error) throw first;
      return first;
    });
    assert.equal(calls, 2);
    assert.equal(result, '摘要');
  }
  let attempts = 0;
  await assert.rejects(
    requestSummary(signal, async () => {
      attempts++;
      throw new ModelError('MODEL_HTTP_503');
    }),
    /MODEL_HTTP_503/,
  );
  assert.equal(attempts, 2);
});

test('summary never retries cancellation, auth, rate limits or unknown exceptions', async () => {
  for (const error of [
    new ModelError('MODEL_HTTP_401'),
    new ModelError('MODEL_HTTP_429'),
    Error('unknown'),
  ]) {
    let calls = 0;
    await assert.rejects(
      requestSummary(new AbortController().signal, async () => {
        calls++;
        throw error;
      }),
      error,
    );
    assert.equal(calls, 1);
  }
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    requestSummary(controller.signal, async () => {
      calls++;
      controller.abort();
      throw new ModelError('MODEL_STREAM_INTERRUPTED');
    }),
    { name: 'AbortError' },
  );
  assert.equal(calls, 1);
});
