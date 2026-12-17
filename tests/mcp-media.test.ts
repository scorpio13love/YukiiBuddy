import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mcpFixture, sampleImage } from './fixtures/mcp-server.ts';
import { Store } from '../packages/host/src/store.ts';
import { runTurn } from '../packages/harness/src/index.ts';
import { connectorRevision } from '../packages/connectors/src/config.ts';
import { runtimeConnectors } from '../packages/connectors/src/index.ts';
import { mediaSink, readMedia } from '../packages/connectors/src/attachments.ts';
import { createSessionProjection, applySessionEvent } from '../packages/client/src/session-stream.ts';

test('live MCP list change refreshes model schemas; binary data never enters SSE or model input', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'media-')),
    path = join(root, 'config.json'),
    store = new Store(':memory:');
  const peer = await mcpFixture('dynamic');
  t.after(async () => {
    await peer.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const config = {
    id: 'demo',
    title: 'Office',
    description: 'Synthetic',
    url: peer.url,
    readOnlyTools: ['office_lookup'],
  };
  writeFileSync(path, JSON.stringify([config]));
  const sid = store.createSession();
  store.setConnector(sid, config.id, true, connectorRevision(config), 0);
  const run = store.create('media-test', 'test', sid);
  store.claim();
  const signal = new AbortController().signal,
    session = await runtimeConnectors(store, run, sid, signal, path);
  try {
    const original = session.tools[0];
    let step = 0;
    await runTurn({
      input: 'test',
      context: [],
      tools: [...session.tools],
      emit: (p) => store.emit(run, p),
      refreshTools: async () => ((await session.refresh()) ? [...session.tools] : undefined),
      model: async (messages, tools) => {
        if (!step++)
          return {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'one',
                type: 'function',
                function: { name: original.name, arguments: '{"query":"report"}' },
              },
            ],
          };
        assert.match(JSON.stringify(messages), /image\/png/);
        assert.ok(!JSON.stringify(messages).includes(sampleImage));
        assert.match(tools[0].description, /office_new/);
        assert.ok(!tools.some((t) => t.name === original.name));
        return { role: 'assistant', content: 'ok' };
      },
    });
    const log = store.sessionEvents(sid, 0);
    assert.ok(!JSON.stringify(log).includes(sampleImage));
    const view = createSessionProjection(sid);
    for (const e of log) applySessionEvent(view, e);
    const file = view.runs[0].blocks[0].files[0];
    assert.equal(readMedia(store.db, sid, file.id)?.bytes.toString('base64'), sampleImage);
    assert.equal(readMedia(store.db, store.createSession(), file.id), undefined);
    assert.equal(view.runs[0].connectors[0].count, 4);
    assert.equal(peer.methods.filter((v) => v === 'tools/list').length, 2);
  } finally {
    await session.close();
  }
});
test('media limits, unsafe formats and revocation leave no stored bytes', () => {
  const s = new Store(':memory:');
  try {
    const signal = new AbortController().signal,
      item = { type: 'image', mimeType: 'image/png', data: sampleImage };
    const save = mediaSink(s, 's', 'r', () => {
      throw Error('revoked');
    });
    assert.deepEqual(save([{ ...item, mimeType: 'image/svg+xml' }], signal, 'a'), []);
    assert.throws(() => save([item], signal, 'a'), /revoked/);
    assert.throws(() => save(Array(9).fill(item), signal, 'a'), /MCP_ATTACHMENT_LIMIT/);
    assert.throws(() => save([{ ...item, data: '!!' }], signal, 'a'), /MCP_INVALID_ATTACHMENT/);
    assert.equal(s.db.prepare('SELECT count(*) n FROM connector_media').get().n, 0);
  } finally {
    s.close();
  }
});
