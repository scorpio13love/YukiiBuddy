// Synthetic observations only. No desktop process, screen access or input posting.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../packages/host/src/store.ts';
import { computerTools, WindowReading } from '../packages/host/src/computer.ts';
import { runTurn } from '../packages/harness/src/index.ts';
import { streamCompletion } from '../packages/models/src/deepseek.ts';

const root = mkdtempSync(join(tmpdir(), 'ax-replay-'));
const path = join(root, 'lease');
const store = new Store(':memory:');
const sid = store.createSession(),
  command = randomUUID();
const input =
  '/computer 在当前编辑器空白文档写两行，第一行是今日进展，第二行是明日计划731。保存到原文件并核实，保持文档打开。';
const run = store.create(command, input, sid);
store.claim();
const reading = new WindowReading();
const text = '今日进展\n明日计划731';
const lease = {
  sid,
  command,
  pid: 42,
  bundle: 'test.editor',
  width: 800,
  height: 600,
  observe: true,
  expires: Date.now() + 60000,
};
writeFileSync(path, JSON.stringify(lease));
let edited = false,
  writes = 0,
  saved = '',
  requests = 0;
const [tool] = computerTools(
  store,
  run,
  sid,
  { YUKII_DEVICE_LEASE: path, YUKII_DEVICE_BINARY: 'mock' },
  async (_, body: any) => {
    if (body.name === 'capabilities') return { accessibility: true, target_pid: 42, bundle_id: lease.bundle };
    if (body.insert === text) {
      edited = true;
      writes++;
      return { executed: true };
    }
    if (body.name === 'computer_key' && body.args.key === 'cmd+s' && edited) {
      saved = text;
      edited = false;
      return { executed: true };
    }
    assert.ok('controlsOnly' in body);
    return {
      launch: 1,
      window: 1,
      bounds: [0, 0, 640, 480],
      state: { edited, modal: false },
      controls: [{ role: 'AXTextArea', name: '文本编辑区', bounds: [0, 0, 600, 400], focused: true }],
      lines: body.includeText ? saved.split('\n').map((text) => ({ text })) : [],
    };
  },
  reading,
);
try {
  // Reproduce the recorded prefix. The live model decides what to do after verification.
  const prefix = [
    {
      action: 'batch',
      actions: [
        { action: 'type', text },
        { action: 'key', key: 'cmd+s' },
      ],
    },
    { action: 'inspect', includeText: true },
  ];
  const transcript = await runTurn({
    input,
    tools: [tool],
    context: [],
    emit: () => {},
    signal: AbortSignal.timeout(50000),
    model: async (messages, tools, emit, id, signal) => {
      await reading.refresh(messages, 8192, signal!);
      const attached = reading.attach(messages, 8192);
      if (requests > 0) assert.match(attached.at(-1)!.content!, /"editTransition":"cleared"/);
      const args = prefix[requests++];
      if (args)
        return {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: randomUUID(),
              type: 'function',
              function: { name: 'computer', arguments: JSON.stringify(args) },
            },
          ],
        };
      assert.match(attached.at(-1)!.content!, /明日计划731/);
      assert.match(attached.at(-1)!.content!, /"lastInputOCR":\{"matchedInOrder":2,"nonEmptyLines":2\}/);
      assert.doesNotMatch(messages.at(-1)!.content!, /lastInputOCR|明日计划731/);
      assert.ok(process.env.DEEPSEEK_API_KEY);
      const response = await streamCompletion(
        {
          apiKey: process.env.DEEPSEEK_API_KEY,
          baseUrl: 'https://api.deepseek.com',
          model: process.env.DEEPSEEK_MODEL ?? 'deepseek-flash',
          signal,
        },
        attached,
        tools,
        emit,
        id,
      );
      // No model-generated action will be dispatched during this probe.
      assert.ok(!response.tool_calls?.length, 'Model requested another action after verification');
      return response;
    },
  });
  assert.equal(writes, 1);
  assert.equal(saved, text);
  assert.ok(transcript.at(-1)?.content);
  console.log('DeepSeek replay: final response after verification; no extra action requested.');
} finally {
  store.close();
  rmSync(root, { recursive: true, force: true });
}
