import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionProjection, applySessionEvent } from '../packages/client/src/session-stream.ts';

function replay(payloads: unknown[]) {
  const view = createSessionProjection('test');
  for (const [i, payload] of payloads.entries()) {
    const seq = i + 1;
    const envelope = { sessionId: 'test', seq, event: { schemaVersion: 1, runId: 'test', seq, payload } };
    assert.equal(applySessionEvent(view, envelope), true);
    assert.equal(applySessionEvent(view, envelope), false);
  }
  return view.runs[0];
}
test('diagnostics never echo untrusted names, prompts, errors, sources, tool data or identifiers', () => {
  const secret = 'private-fixture';
  const tool = { name: secret, callId: secret };
  const run = replay([
    { type: 'message.user', text: secret },
    { type: 'context.prepared', sources: [secret], omittedTurns: secret },
    { type: 'model.usage', model: secret, promptTokens: secret, totalTokens: secret },
    { type: 'tool.start', ...tool },
    { type: 'tool.approval.requested', ...tool, arguments: secret },
    {
      type: 'tool.result',
      ...tool,
      result: JSON.stringify({ error: { code: secret }, detail: secret }),
      isError: true,
    },
    { type: 'run.error', code: secret },
  ]);
  const report = JSON.stringify(run.diagnostics);
  assert.ok(!report.includes(secret));
  assert.match(report, /详情已隐藏/);
  assert.equal(run.usage, 0);
});
test('model and tool sequence preserves failed calls and deduplicates usage on SSE replay', () => {
  const usage = {
    type: 'model.usage',
    model: 'deepseek-flash',
    promptTokens: 10,
    completionTokens: 2,
    totalTokens: 12,
  };
  const tool = { name: 'read', callId: '1' };
  const run = replay([
    { ...usage, purpose: 'retrieval' },
    { ...usage, purpose: 'summary' },
    usage,
    { type: 'tool.start', ...tool },
    { type: 'tool.result', ...tool, result: '{"error":{"code":"ENOENT"}}', isError: true },
    usage,
    { type: 'run.status', status: 'completed' },
  ]);
  assert.equal(run.usage, 48);
  assert.equal(run.status, 'completed');
  assert.deepEqual(
    run.diagnostics.map((row) => row.title.split(' ')[0]),
    ['检索', '摘要', '回复', '调用工具', '工具结果', '回复'],
  );
  assert.match(run.diagnostics[4].detail, /文件或目录不存在/);
});
