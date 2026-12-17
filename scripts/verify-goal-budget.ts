import { Store } from '../packages/host/src/store.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { authorize } from '../packages/host/src/permissions.ts';
import {
  runTurn,
  ToolError,
  TurnSuspended,
  type Tool,
  type TurnCheckpoint,
} from '../packages/harness/src/index.ts';
import { goalReport } from '../packages/harness/src/goal-tool.ts';
import { runtimeInstructions } from '../packages/harness/src/modes.ts';
import { defaultBudget } from '../packages/context/src/request-budget.ts';
import { streamAnswer } from '../packages/models/src/deepseek.ts';
import type { GoalDecision } from '../packages/host/src/goals.ts';

// Opaque cursors make a short turn insufficient. 交接只带模型自己的摘要，不补填游标或小计。
const pages = new Map([
  ['', 17],
  ['m39', 26],
  ['v82', 41],
  ['k21', 53],
  ['z74', 16],
]);
const cursors = [...pages.keys()];
const visited = new Set<string>();
let rereads = 0;
const denied = process.argv.includes('--denied');
const recovery = denied || process.argv.includes('--recovery');
let sawFailure = false;
let approvals = 0,
  attempts = 0,
  failures = 0;
const protectedCursor = cursors[1];
const orders: Tool = {
  name: 'orders',
  description: '分页读取发货记录。首次不传 cursor，后续使用 next，null 表示已结束。',
  parameters: { type: 'object', properties: { cursor: { type: 'string' } } },
  validate: (v) => !!v && typeof v === 'object',
  async execute({ cursor = '' }) {
    if (!pages.has(cursor)) throw Error('INVALID_CURSOR');
    // Only the synthetic read fails. 第二次读取仍需独立授权。
    if (recovery && cursor === protectedCursor && ++attempts === 1)
      throw new ToolError('TEMPORARILY_UNAVAILABLE');
    if (visited.has(cursor)) rereads++;
    visited.add(cursor);
    return { 件数: pages.get(cursor), next: cursors[cursors.indexOf(cursor) + 1] ?? null };
  },
};
const metrics: { calls: number; tokens: number; reports: string[] } = { calls: 0, tokens: 0, reports: [] };
const dir = mkdtempSync(join(tmpdir(), 'goal-budget-'));
const store = new Store(join(dir, 'host.sqlite'));
async function turn(maxSteps: number) {
  const run = store.claim();
  assert.ok(run?.goalId);
  const decisions: GoalDecision[] = [];
  const tools = [
    {
      ...orders,
      authorize: async (args, _signal, call) => {
        if (recovery && args.cursor === protectedCursor)
          authorize(store, run.id, call, 'fixture', 'orders', args, true);
      },
    } satisfies Tool,
    goalReport(
      () => {},
      (d) => decisions.push(d),
    ),
  ];
  const execute = (resume?: TurnCheckpoint) =>
    runTurn({
      resume,
      input: run.input,
      context: [{ role: 'system', content: runtimeInstructions('default', tools) }],
      tools,
      maxSteps,
      emit: (p) => {
        store.emit(run.id, p);
        if (p.type === 'tool.result' && p.isError && p.result.includes('TEMPORARILY_UNAVAILABLE')) failures++;
        if (p.type === 'model.usage') metrics.tokens += p.totalTokens;
      },
      model: (messages, tools, emit, id, signal) => {
        if (recovery && approvals === 1 && !sawFailure) {
          const last = messages.at(-1);
          assert.equal(last?.role, 'tool');
          const receipt = JSON.parse(last!.content!);
          assert.equal(receipt.error.code, denied ? 'MCP_APPROVAL_REJECTED' : 'TEMPORARILY_UNAVAILABLE');
          assert.match(receipt.turnBudget, /两次/);
          sawFailure = true;
        }
        metrics.calls++;
        return streamAnswer(
          {
            baseUrl: process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com',
            apiKey: process.env.DEEPSEEK_API_KEY!,
            model: process.env.DEEPSEEK_MODEL ?? 'deepseek-flash',
            signal,
          },
          messages,
          tools,
          emit,
          id,
          defaultBudget,
        );
      },
    });
  let messages;
  try {
    messages = await execute();
  } catch (error) {
    if (!(error instanceof TurnSuspended)) throw error;
    const { approvalId } = error.checkpoint;
    store.park(run.id, error.checkpoint);
    assert.equal(store.status(run.id), 'waiting_approval');
    assert.equal(store.claim(), undefined);
    // Synthetic data only. 仅在隔离评测库内批准测试读取。
    store.approvals.resolve(run.sessionId, approvalId, denied ? 'rejected' : 'approved');
    assert.equal(store.claim()?.id, run.id);
    const saved = store.checkpoint(run.id);
    assert.ok(saved);
    if (!approvals) assert.equal(maxSteps - saved.turn.step - 1, 2);
    approvals++;
    messages = await execute(saved.turn);
    assert.equal(store.approvals.poll(approvalId), denied ? 'rejected' : 'consumed');
  }
  metrics.reports.push(...decisions.map((d) => d.status));

  assert.equal(decisions.length, 1);
  store.complete(run.id, messages, decisions[0]);
  return { decision: decisions[0], text: messages.at(-1)?.content ?? '' };
}
const heartbeat = setInterval(() => store.heartbeatRuntime(), 1000);
try {
  store.acquireRuntime('benchmark');
  const sid = store.createSession();
  store.goalCommand(sid, {
    action: 'create',
    expectedRevision: 0,
    text: '请汇总全部发货记录，告诉我总件数。',
  });
  const first = await turn(recovery ? 4 : 5);
  if (recovery) assert.ok(sawFailure);
  if (denied) {
    assert.equal(first.decision.status, 'blocked');
    assert.equal(store.goal(sid)?.status, 'blocked');
    assert.deepEqual([approvals, attempts, visited.size], [1, 0, 1]);
  } else {
    assert.equal(first.decision.status, 'continue');
    assert.ok(visited.size > 0 && visited.size < pages.size);
    const second = await turn(recovery ? 9 : 8);
    assert.equal(second.decision.status, 'complete');
    assert.equal(visited.size, pages.size);
    assert.match(second.text, /(?<!\d)153(?!\d)/);
    if (recovery) assert.deepEqual([approvals, attempts, failures], [2, 2, 1]);
    assert.equal(rereads, 0);
    assert.equal(store.goal(sid)?.status, 'complete');
  }
  assert.equal(store.claim(), undefined);
  console.log({ ...metrics, approvals, attempts, failures, pages: visited.size, rereads });
} catch (error) {
  console.error({
    line: error instanceof Error ? error.stack?.match(/verify-goal-budget[.]ts:(\d+)/)?.[1] : undefined,
    ...metrics,
    approvals,
    attempts,
    failures,
    pages: visited.size,
    error: error instanceof Error && error.message === 'TURN_STEP_LIMIT' ? 'TURN_STEP_LIMIT' : 'CHECK_FAILED',
  });
  process.exitCode = 1;
} finally {
  clearInterval(heartbeat);
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
