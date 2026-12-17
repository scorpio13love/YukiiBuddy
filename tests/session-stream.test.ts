import test from 'node:test';
import assert from 'node:assert/strict';
import { browserScript } from '../packages/client/src/browser.mjs';
import {
  createSessionProjection,
  readSessionEvents,
  subscribeSession,
} from '../packages/client/src/session-stream.ts';

function frame(seq: number, text: string) {
  const payload = { type: 'message.delta', messageId: 'answer', text };
  const event = { schemaVersion: 1, runId: 'run', seq, payload };
  return 'data: ' + JSON.stringify({ sessionId: 's', seq, event }) + '\r\n\r\n';
}

test('browser module replays UTF-8 across byte boundaries and ignores duplicate events', async () => {
  const client = await import('data:text/javascript;base64,' + browserScript().toString('base64'));
  const view = client.createSessionProjection('s');
  const bytes = new TextEncoder().encode(frame(1, '你好') + frame(1, '你好') + frame(2, '！'));
  const stream = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  for await (const event of client.readSessionEvents(stream)) client.applySessionEvent(view, event);
  assert.equal(view.seq, 2);
  assert.equal(view.runs[0].blocks[0].text, '你好！');
});

test('SSE limits individual frames across lines, not a batch of valid events', async () => {
  const text = 'a'.repeat(540000);
  const batch = new Response(frame(1, text) + frame(2, text));
  assert.equal((await Array.fromAsync(readSessionEvents(batch.body))).length, 2);
  const oversized = new Response('data: ' + text + '\ndata: ' + text + '\n\n');
  await assert.rejects(Array.fromAsync(readSessionEvents(oversized.body)), /FRAME_LIMIT/);
});

test('switching sessions stops dispatch even with buffered events', async () => {
  const abort = new AbortController();
  const view = createSessionProjection('s');
  await subscribeSession({
    url: '/events',
    view,
    signal: abort.signal,
    fetcher: async () => new Response(frame(1, 'first') + frame(2, 'second')),
    onEvent: () => abort.abort(),
  });
  assert.equal(view.seq, 1);
});
