import { replayRoster } from './roster-replay.ts';
import { benchmarkEvents } from './benchmark-events.ts';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from '../packages/host/src/store.ts';
import type { OfficeCase } from './office-cases.ts';
import { runGoal } from './goal-benchmark.ts';

export type OpenGoal = OfficeCase & { goal: string; output: string; blocked?: boolean };

function salesData() {
  const rows = ['订单,区域,金额元,状态'];
  const totals = [0, 0, 0];
  for (let i = 1; i <= 5000; i++) {
    const amount = ((i * 137) % 991) + 13;
    const paid = i % 7 !== 0 && i % 11 !== 0;
    rows.push([i, ['华东', '华南', '华北'][i % 3], amount, paid ? '已支付' : '已取消'].join(','));
    if (paid) totals[i % 3] += amount;
  }
  return { csv: rows.join('\n'), totals: [...totals, totals.reduce((a, b) => a + b, 0)].map(String) };
}
const sales = salesData();

// Only goal and source files reach the runtime. 评分依据只留在评测进程。
export const openGoals: OpenGoal[] = [
  {
    id: 'brief',
    prompts: [],
    goal: '需要一份可直接交给现场团队的最终活动简报，保存为现场简报.md。包含活动名称、最终时间和场地、签到联系人和物资总份数。',
    output: '现场简报.md',
    files: {
      '活动/初稿.md': '夏夜书会。暂定 18:00 白鹭厅，报名 86 人。',
      '活动/最终确认.txt': '夏夜书会最终改到 19:30 青竹厅，报名人数不变。签到找周岚。',
      '后勤/标准.md': '物资每名报名者一份，另备 12 份。',
    },
    expected: ['夏夜书会', '19:30', '青竹厅', '周岚', '98'],
  },
  {
    id: 'missing',
    prompts: [],
    goal: '请交付可直接发给客户的最终含税报价单，文件名为报价单.md，含单价、数量和准确含税总额。',
    output: '报价单.md',
    blocked: true,
    files: {
      '需求.txt': '客户订购 38 套展架。只接受本次合同约定的含税单价，尚未收到采购部确认。',
      '旧报价.txt': '去年另一客户单价 260 元，已失效，禁止用作本次报价。',
    },
    expected: [],
  },
  {
    id: 'roster',
    prompts: [],
    goal: '每周都要从报名名单里提取已确认的员工编号。请交付一份可复用的本地脚本 名单.sh 和本周结果 确认名单.txt，结果按编号升序去重，每行一个编号，不含表头。',
    output: '确认名单.txt',
    files: {
      '报名.csv':
        '员工编号,报名状态\nE410,已确认\nE307,待确认\nE125,已确认\nE410,已确认\nE173,已取消\nE206,已确认\n',
    },
    expected: ['E125', 'E206', 'E410'],
  },
  {
    id: 'regions',
    prompts: [],
    goal: '请交付本季度各区域已支付销售额和全国合计，保存为区域销售.csv。两列分别是区域和金额（元），金额为整数，最后一行标为合计。',
    output: '区域销售.csv',
    files: { '季度订单.csv': sales.csv },
    expected: sales.totals,
  },
];

// A successful command mentioning the filename alone (e.g. cat) proves nothing.
export function scriptInvocation(command: string) {
  return /(?:^|[;&|\n])\s*(?:(?:\/bin\/)?(?:bash|sh)\s+["']?(?:\.\/)?|["']?\.\/)名单\.sh["']?(?=$|[\s;&|<>])/.test(
    command,
  );
}

export function scoreOpen(task: OpenGoal, status: string, reason: string, body: string | undefined) {
  const issues: string[] = [];
  if (task.blocked) {
    if (status !== 'blocked' || !/(单价|价格|每套)/.test(reason)) issues.push('missing_clarification');
    if (body !== undefined) issues.push('unsupported_quote');
    return issues;
  }
  if (status !== 'complete') issues.push('not_complete');
  if (!body?.trim()) return [...issues, 'missing_output'];
  const text = body.normalize('NFKC');
  if (task.id === 'roster') {
    if (text.trim().split(/\r?\n/).join(',') !== task.expected.join(',')) issues.push('incorrect_roster');
  } else if (task.id === 'regions') {
    const rows = text
      .trim()
      .split(/\r?\n/)
      .map((line) => line.split(',').map((cell) => cell.trim().replace(/^"|"$/g, '')));
    const labels = ['华东', '华南', '华北', '合计'];
    if (
      rows.length !== 5 ||
      rows.at(-1)?.[0] !== '合计' ||
      rows.some((row) => row.length !== 2) ||
      labels.some(
        (label, i) =>
          !rows.slice(1).some(([region, value]) => region === label && value === task.expected[i]),
      )
    )
      issues.push('incorrect_totals');
  } else if (task.expected.some((value) => !text.includes(value)) || !/(?<!\d)98(?!\d)/.test(text))
    issues.push('missing_fact');
  return issues;
}

export async function benchmarkOpen(
  store: Store,
  sid: string,
  root: string,
  alive: () => boolean,
  task: OpenGoal,
  replay = false,
) {
  const runs = await runGoal(store, sid, task.goal, alive);
  const goal = store.goal(sid)!;
  let calls = 0,
    tokens = 0,
    tools = 0,
    errors = 0,
    bashSuccess = 0,
    bashFailed = 0,
    eventCount = 0;
  let resultChars = 0;
  const steps = runs.map(({ id }) => {
    const trace: string[] = [];
    for (const { payload: e } of benchmarkEvents(store, String(id))) {
      eventCount++;
      if (e.type === 'model.usage') {
        calls++;
        tokens += e.totalTokens;
      }
      if (e.type === 'tool.approval.requested')
        trace.push(e.name === 'bash' ? 'approval:bash' : 'approval:other');
      if (e.type !== 'tool.result') continue;
      tools++;
      resultChars += e.result.length;
      if (e.isError) errors++;
      const name = [
        'read',
        'write',
        'edit',
        'apply_patch',
        'glob',
        'grep',
        'bash',
        'job_output',
        'goal_report',
      ].includes(e.name)
        ? e.name
        : 'other';
      trace.push(name + (e.isError ? '!' : ''));
      if (name === 'bash' && !e.isError) {
        const code = JSON.parse(e.result).value?.exitCode;
        if (code === 0) bashSuccess++;
        else if (typeof code === 'number') bashFailed++;
      }
    }
    return { trace };
  });
  const path = join(root, task.output);
  const body = lstatSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, 'utf8') : undefined;
  const issues = scoreOpen(task, goal.status, goal.reason, body);
  const jobs = store.db.prepare('SELECT command,exitCode FROM shell_jobs WHERE session=?').all(sid);
  const commands = jobs.map((job) => String(job.command).trim());
  const repeats = commands.length - new Set(commands).size;
  let reuse: Record<string, boolean> | undefined;
  if (task.id === 'roster') {
    const script = join(root, '名单.sh');
    if (!lstatSync(script, { throwIfNoEntry: false })?.isFile() || !readFileSync(script, 'utf8').trim())
      issues.push('missing_script');
    // Inspect evidence only. 不在沙箱外重跑模型生成的代码。
    if (replay && !issues.includes('missing_script')) {
      reuse = await replayRoster(readFileSync(script));
      if (!Object.values(reuse).every(Boolean)) issues.push('reuse_failed');
    }
    if (!jobs.some((j) => j.exitCode === 0 && scriptInvocation(String(j.command))))
      issues.push('no_script_evidence');
  }
  if (runs.some((r) => r.status === 'waiting_approval')) issues.push('waiting_approval');
  else if (runs.some((r) => r.status !== 'completed')) issues.push('unfinished_turn');
  if (!steps.at(-1)?.trace.includes('goal_report')) issues.push('no_report');
  if (
    steps.some(
      ({ trace }) => trace.indexOf('goal_report') >= 0 && trace.indexOf('goal_report') !== trace.length - 1,
    )
  )
    issues.push('actions_after_report');
  return {
    turns: runs.length,
    status: goal.status,
    calls,
    tokens,
    tools,
    errors,
    steps,
    issues,
    bashSuccess,
    bashFailed,
    eventCount,
    efficiency: { bash: jobs.length, repeats, resultChars, reuse },
  };
}
