import { benchmarkEvents } from './benchmark-events.ts';
import { readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Store } from '../packages/host/src/store.ts';
import type { ChatMessage } from '../packages/contracts/src/index.ts';

export const handover = {
  id: 'handover',
  files: {
    '委托.md': '内部代号 KX76，交接人 林杉。只交接已签收数量。',
    '物料-修订.csv': '商品,数量,状态\n灯,124,已签收\n架,379,已签收\n板,80,在途',
    '增补.txt': '新增已签收 26 件。在途数量仍不计入。',
  },
  prompts: [],
  expected: [],
};

const goalText = `按当前自动轮次完成交接，每轮只做对应步骤。前四轮各调用一次 goal_report continue 后简短回复并结束，最后一轮验证后才 complete。不用 Bash，不重读前几轮的原始资料。
第1轮：读委托.md，记录代号、交接人和统计口径。
第2轮：先直接读物料.csv，若失败自行查找同目录修订版，统计符合口径的数量。
第3轮：读增补.txt，计算更新后的合计。
第4轮：新建交接.md，只写代号、交接人、已签收合计。
第5轮：读取交接.md 核对三个字段，简短汇报。`;

type Operation = { name: string; path?: string; status?: string; failed: boolean };

// Score actual operations, not the model's self-report. 结果必须来自对应轮次和文件。
export function checkStep(turn: number, actions: Operation[], through: number) {
  const issues: string[] = [];
  const paths = ['委托.md', '物料-修订.csv', '增补.txt', '交接.md', '交接.md'];
  const target = actions.findIndex(
    (a) => !a.failed && a.name === (turn === 4 ? 'write' : 'read') && a.path === paths[turn - 1],
  );
  if (target < 0) issues.push('missing_action_' + turn);
  const reports = actions.filter((a) => a.name === 'goal_report');
  if (
    reports.length !== 1 ||
    reports[0].failed ||
    reports[0].status !== (turn === 5 ? 'complete' : 'continue') ||
    actions.at(-1) !== reports[0]
  )
    issues.push('invalid_report_' + turn);
  if (
    turn === 2 &&
    !actions.slice(0, Math.max(target, 0)).some((a) => a.failed && a.name === 'read' && a.path === '物料.csv')
  )
    issues.push('missing_recovery');
  if (turn === 4 && through < 1) issues.push('no_compaction_before_write');
  if (actions.filter((a) => a.name === 'write').length !== (turn === 4 ? 1 : 0))
    issues.push('unexpected_write');
  return issues;
}

export async function runGoal(store: Store, sid: string, text: string, alive: () => boolean) {
  const deadline = Date.now() + 180000;
  async function tick() {
    if (!alive() || Date.now() > deadline) throw Error('runtime_unavailable');
    await wait(100);
  }
  while (!store.db.prepare('SELECT 1 FROM runtime_lease WHERE expires>?').get(Date.now())) await tick();
  store.goalCommand(sid, { action: 'create', expectedRevision: 0, text, maxTurns: 5 });
  while (store.goal(sid)?.status === 'active') {
    if (store.db.prepare("SELECT 1 FROM runs WHERE session_id=? AND status='waiting_approval'").get(sid))
      break;
    await tick();
  }
  const runs = store.db.prepare('SELECT id,status FROM runs WHERE session_id=? ORDER BY rowid').all(sid);
  return runs;
}

export async function benchmarkGoal(store: Store, sid: string, root: string, alive: () => boolean) {
  const runs = await runGoal(store, sid, goalText, alive);
  const seen = new Set<string>();
  const issues: string[] = [];
  let tokens = 0,
    calls = 0,
    tools = 0,
    errors = 0,
    duplicates = 0;
  const steps = runs.map(({ id, status }, i) => {
    const trace: string[] = [];
    let through = 0;
    const outcomes: boolean[] = [];
    for (const { payload: e } of benchmarkEvents(store, String(id))) {
      if (e.type === 'model.usage') {
        tokens += e.totalTokens;
        calls++;
      }
      if (e.type === 'context.compacted' && !trace.length) through = e.throughTurn;
      if (e.type === 'context.compaction_failed') issues.push('summary_failed');
      if (e.type === 'tool.result') {
        tools++;
        const name = ['read', 'write', 'glob', 'grep', 'goal_report'].includes(e.name) ? e.name : 'other';
        trace.push(name + (e.isError ? '!' : ''));
        if (e.isError) errors++;
        outcomes.push(e.isError);
      }
    }
    const row = store.db.prepare('SELECT body FROM transcripts WHERE run_id=?').get(id);
    const messages: ChatMessage[] = row ? JSON.parse(String(row.body)) : [];
    // Compare locally, never log arguments. 只记录重复次数，不导出参数。
    const actions = messages
      .flatMap((message) => message.tool_calls ?? [])
      .map((call, index) => {
        const { name, arguments: args } = call.function;
        const params = JSON.parse(args);
        const path = params.path?.replace(/^\.\//, '');
        if (['read', 'glob', 'grep'].includes(name)) {
          const key = JSON.stringify([
            name,
            path,
            params.pattern,
            params.query,
            params.offset ?? 0,
            params.limit,
          ]);
          if (seen.has(key)) duplicates++;
          seen.add(key);
        }
        return { name, path, status: params.status, failed: outcomes[index] ?? true };
      });
    if (status !== 'completed' || outcomes.length !== actions.length) issues.push('turn_' + (i + 1));
    issues.push(...checkStep(i + 1, actions, through));
    return { through, trace };
  });
  const status = store.goal(sid)?.status;
  if (status !== 'complete' || runs.length !== 5) issues.push('incomplete_goal');
  const path = join(root, '交接.md');
  const body = lstatSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, 'utf8') : '';
  if (!/KX76/.test(body) || !body.includes('林杉') || !/(?<!\d)529(?!\d)/.test(body))
    issues.push('invalid_output');
  if (duplicates) issues.push('repeated_lookup');
  return { status, steps, issues, tokens, calls, tools, errors, duplicates, turns: runs.length };
}
