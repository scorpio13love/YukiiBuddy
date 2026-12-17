import { benchmarkEvents } from './benchmark-events.ts';
import { benchmarkOpen, openGoals } from './open-goals.ts';
import { benchmarkGoal, handover } from './goal-benchmark.ts';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  lstatSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { Store } from '../packages/host/src/store.ts';
import { workspace } from '../packages/builtin-tools/src/index.ts';
import { cases, pathCases, pathMetrics, checkAnswer, type OfficeCase } from './office-cases.ts';

const { DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL, DEEPSEEK_MODEL, PATH } = process.env;
if (!DEEPSEEK_API_KEY) throw Error('DEEPSEEK_API_KEY required');

// No model text, paths, arguments or arbitrary tool names in the report.
const knownTools = new Set([
  'read',
  'write',
  'edit',
  'apply_patch',
  'mkdir',
  'move',
  'delete',
  'glob',
  'grep',
  'bash',
]);
const label = (name: string) => (knownTools.has(name) ? name : 'other');

async function evaluate(task: OfficeCase) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'yukii-eval-')));
  const db = join(dir, 'host.sqlite');
  const store = new Store(db);
  const issues: string[] = [];
  const trace: string[] = [];
  let calls = 0,
    tokens = 0,
    errors = 0,
    tools = 0,
    turns = 0;
  const start = Date.now();
  let goal: Awaited<ReturnType<typeof benchmarkGoal | typeof benchmarkOpen>> | undefined;
  const open = openGoals.find((item) => item === task);
  let worker: ReturnType<typeof spawn> | undefined;
  try {
    const sid = store.createSession();
    store.setPackages(sid, []);
    // Only the synthetic CSV sessions can execute sandboxed commands unattended.
    if (open?.id === 'regions' || open?.id === 'roster')
      store.setPermission(sid, 'allow', store.permission(sid).revision);
    const root = workspace(db, sid);
    for (const [name, body] of Object.entries(task.files)) {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body);
    }
    // Isolate cases and keep private connectors out of the child. 独立库、空连接器、环境变量白名单。
    worker = spawn(process.execPath, ['apps/agent-runtime/src/deepseek-main.ts'], {
      stdio: 'ignore',
      env: {
        PATH,
        HOME: dir,
        TMPDIR: dir,
        DEEPSEEK_API_KEY,
        DEEPSEEK_MODEL,
        DEEPSEEK_BASE_URL,
        YUKII_DB: db,
        YUKII_CONTEXT_THRESHOLD: task === handover ? '2000' : undefined,
        YUKII_MCP_CONFIG: '',
      },
    });
    if (task === handover || open) {
      const alive = () => worker?.exitCode === null && !worker.signalCode;
      goal = open
        ? await benchmarkOpen(store, sid, root, alive, open, suite === '--efficiency')
        : await benchmarkGoal(store, sid, root, alive);
      issues.push(...goal.issues);
      ({ tokens, calls, tools, errors, turns } = goal);
    }
    for (const prompt of task.prompts) {
      const id = store.create(randomUUID(), prompt, sid);
      turns++;
      while (['running', 'queued'].includes(store.status(id) ?? '')) {
        if (worker.exitCode !== null || worker.signalCode) {
          issues.push('runtime_exit');
          break;
        }
        if (Date.now() - start > 120000) {
          issues.push('timeout');
          break;
        }
        await wait(100);
      }
      let text = '';
      let failedRead = false,
        recovered = false;
      for (const { payload: e } of benchmarkEvents(store, id)) {
        if (e.type === 'message.delta') text += e.text;
        if (e.type === 'tool.start') {
          tools++;
          trace.push(label(e.name));
          // Only score the final response, excluding interim progress. 只评最后一次工具后的答复。
          text = '';
        }
        if (e.type === 'tool.approval.requested') trace.push('approval:' + label(e.name));
        if (e.type === 'tool.result' && e.name === 'read') {
          if (e.isError) failedRead = true;
          else if (failedRead) recovered = true;
        }
        if (e.type === 'tool.result' && e.isError) errors++;
        if (e.type === 'model.usage') {
          calls++;
          tokens += e.totalTokens;
        }
      }
      if (issues.length) break;
      if (store.status(id) !== 'completed') {
        issues.push(store.status(id) ?? 'missing_run');
        break;
      }
      if (turns === task.prompts.length) {
        if (task.output) {
          const path = join(root, task.output);
          if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
            issues.push('missing_output');
            break;
          }
          text = readFileSync(path, 'utf8');
        }
        issues.push(...checkAnswer(task, text));
        if (task.recovery && !recovered) issues.push('recovery_not_exercised');
      }
    }
    for (const [name, body] of Object.entries(task.files)) {
      const path = join(root, name);
      if (!lstatSync(path, { throwIfNoEntry: false })?.isFile() || readFileSync(path, 'utf8') !== body) {
        issues.push('source_changed');
        break;
      }
    }
    if (!calls || !tokens) issues.push('usage_missing');
  } catch {
    issues.push('evaluation_error');
  } finally {
    if (worker && worker.exitCode === null && !worker.signalCode) {
      const stopped = once(worker, 'exit');
      worker.kill('SIGTERM');
      const timer = setTimeout(() => worker?.kill('SIGKILL'), 3000);
      await stopped;
      clearTimeout(timer);
    }
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return {
    id: task.id,
    turns,
    calls,
    tools,
    errors,
    tokens,
    ms: Date.now() - start,
    trace,
    issues,
    steps: goal?.steps,
    status: goal?.status,
    duplicates: goal && 'duplicates' in goal ? goal.duplicates : undefined,
    ...(goal && 'bashSuccess' in goal
      ? {
          bashSuccess: goal.bashSuccess,
          bashFailed: goal.bashFailed,
          eventCount: goal.eventCount,
          ...goal.efficiency,
        }
      : {}),
  };
}
const results = [];
const [suite, selected, ...extra] = process.argv.slice(2);
const suites: Record<string, OfficeCase[]> = {
  '--open': openGoals,
  '--efficiency': openGoals.filter((t) => t.id === 'roster' || t.id === 'regions'),
  '--paths': pathCases,
  '--goal': [handover],
};
const tasks = suite === undefined ? cases : Object.hasOwn(suites, suite) ? suites[suite] : [];
const selection = selected ? tasks.filter((task) => task.id === selected) : tasks;
if (!selection.length || extra.length) throw Error('INVALID_BENCHMARK_SELECTION');
for (const task of selection) {
  const result = await evaluate(task);
  console.log(
    JSON.stringify(suite === '--paths' ? { ...result, ...pathMetrics(task, result.trace) } : result),
  );
  results.push(result);
}
const passed = results.filter((row) => !row.issues.length).length;
console.log(
  JSON.stringify({ passed, total: results.length, tokens: results.reduce((n, r) => n + r.tokens, 0) }),
);
if (passed !== results.length) process.exitCode = 1;
