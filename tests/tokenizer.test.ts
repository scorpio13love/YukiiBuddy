import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deepSeekCounter } from '../packages/context/src/deepseek-count.ts';
import { fitCounted, fitRequest } from '../packages/context/src/request-budget.ts';
import { runTurn } from '../packages/harness/src/index.ts';
import type { ChatMessage } from '../packages/contracts/src/index.ts';

const config = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' };
const budget = { windowTokens: 4096, outputTokens: 512, safetyTokens: 512 };
const user: ChatMessage = { role: 'user', content: '仅回答 1。' };
const system: ChatMessage = { role: 'system', content: '你是办公助手。' };
const tool = {
  name: 'read',
  description: '读取虚构资料',
  parameters: { type: 'object', properties: { file: { type: 'string' } }, required: ['file'] },
  validate: () => true,
  execute: async () => null,
};
const call = {
  type: 'function' as const,
  id: 'call_1',
  function: { name: 'read', arguments: '{"file":"demo"}' },
};

test('no tokenizer reuse for another deployment, model, image or prefix', () => {
  for (const other of [
    { provider: 'openai' },
    { model: 'deepseek-v4-pro' },
    { baseUrl: 'https://api.deepseek.com.invalid' },
    { windowImage: 'data' },
    { prefix: 'partial' },
  ])
    assert.equal(deepSeekCounter({ ...config, ...other }), undefined);
});

test('tokenizer failure falls back, cancellation and oversized input do not', async () => {
  let closed = 0;
  const bad = () => ({
    close() {
      closed++;
    },
    async count() {
      throw Error('offline');
    },
  });
  const fallback = await fitCounted([], [user], [], budget, undefined, bad);
  assert.deepEqual(fallback, fitRequest([], [user], [], budget));
  assert.equal(closed, 1);
  await assert.rejects(fitCounted([], [user], [], budget, undefined, bad, AbortSignal.abort()), /abort/i);
  await assert.rejects(
    fitCounted([], [user], [], budget, undefined, () => ({
      close() {},
      async count() {
        return { inputTokens: 3500, toolTokens: 0 };
      },
    })),
    /TURN_CONTEXT_LIMIT/,
  );
});

test('model usage drift disables local counts for the remaining loop', async () => {
  const methods: string[] = [];
  let step = 0;
  await runTurn({
    input: 'test',
    context: [],
    tools: [tool],
    budget,
    counter: () => ({
      close() {},
      async count() {
        return { inputTokens: 400, toolTokens: 10 };
      },
    }),
    emit: (p) => {
      if (p.type === 'context.budget') methods.push(p.method);
    },
    model: async (_, __, emit) => {
      if (step++) return { role: 'assistant', content: 'done' };
      emit({
        type: 'model.usage',
        model: config.model,
        promptTokens: 450,
        completionTokens: 8,
        totalTokens: 458,
      });
      return { role: 'assistant', content: null, tool_calls: [call] };
    },
  });
  assert.deepEqual(methods, ['deepseek-v4.1-flash-chat', 'usage-prefix']);
});

test(
  'V4.1 chat golden prompts match provider usage and retain long Chinese text',
  { skip: !process.env.YUKII_TEST_TOKENIZER },
  async () => {
    const factory = deepSeekCounter(config);
    assert.ok(factory);
    const worker = factory([tool]);
    try {
      const chat = [system, user];
      assert.equal((await worker.count(chat)).inputTokens, 268);
      assert.equal(
        (
          await worker.count([
            ...chat,
            { role: 'assistant', content: null, tool_calls: [call] },
            { role: 'tool', tool_call_id: 'call_1', content: '虚构文本' },
          ])
        ).inputTokens,
        318,
      );
    } finally {
      worker.close();
    }
    const history: ChatMessage[] = [
      system,
      { role: 'user', content: '测试数据abc 123!'.repeat(500) },
      { role: 'assistant', content: '收到' },
    ];
    const fitted = await fitCounted(history, [user], [], budget, undefined, factory);
    assert.equal(fitted.diagnostic.inputTokens, 3019);
    assert.equal(fitted.diagnostic.omittedGroups, 0);
    assert.ok(fitRequest(history, [user], [], budget).diagnostic.excerptedGroups > 0);
    const trimmed = await fitCounted(
      [system, { role: 'user', content: 'older'.repeat(2000) }, ...history.slice(1)],
      [user],
      [],
      budget,
      undefined,
      factory,
    );
    assert.equal(trimmed.diagnostic.omittedGroups, 1);
    assert.deepEqual(trimmed.messages, fitted.messages);
  },
);
