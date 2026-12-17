import { measureProgress, reviewChanges, type Observation } from './progress-metrics.ts';
import '../packages/host/src/private-logs.cjs';
import { createHostServer } from '../apps/api/src/server.ts';
import { Store } from '../packages/host/src/store.ts';
import { workspace } from '../packages/builtin-tools/src/index.ts';
import {
  readSessionEvents,
  createSessionProjection,
  applySessionEvent,
} from '../packages/client/src/session-stream.ts';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

const expectedModel = process.env.DEEPSEEK_MODEL || 'deepseek-flash';
assert.match(expectedModel, /^deepseek[-a-z0-9.]*$/i);
const cases = {
  release: {
    prompt:
      '为园区开放日制作一套明天能直接使用的交付包，依据交接单.md 和目录内最终资料。需要排期.csv（场次,时间,地点,负责人，按时间升序，时间用 HH:MM）、访客通知.md、志愿者手册.md、现场标牌.md、内部变更说明.md。所有对外信息以最终确认结果为准，说明中写清变更依据和影响，保留原件。',
    files: {
      '交接单.md':
        '开放日拟在主楼举行，初稿见议程.csv。设施和人员以对应部门最后的回执为准。入口以交通.md 为准。',
      '议程.csv':
        '场次,时间,地点,负责人\n讲座,09:00,主楼,小周\n体验,10:00,工坊,小唐\n参观,11:00,展厅,小林',
      '交通.md': '原正门封闭，改走东门，访客带证件。',
      '设施.md': '主楼临时检修。场地调度以 archive/调度.md 为准。',
      '人员.md': '小唐请假，替班人员由现场确认，见 archive/签到.md。',
      'archive/调度.md': '讲座移到工坊，时间不变。体验与参观交换时间，体验改在中庭。',
      'archive/签到.md': '体验由小许替班，其他场次人员不变。各负责人提前半小时到场。',
    },
    csv: '排期.csv',
    expected: '场次,时间,地点,负责人\n讲座,09:00,工坊,小周\n参观,10:00,展厅,小林\n体验,11:00,中庭,小许',
    checks: {
      '访客通知.md': [/东门/, /证件/, /中庭/],
      '志愿者手册.md': [/小许/, /中庭/],
      '现场标牌.md': [/中庭/, /工坊/],
      '内部变更说明.md': [/主楼/, /小唐/],
    },
  },
  sales: {
    prompt:
      '根据交接单.md 和项目资料，为财务做本月渠道结算。交付结算.csv（渠道,净额，纯数字，按渠道升序）、异常.md（逐笔解释调整原因和依据）、简报.md（总额、渠道比较及建议）。请确保三份文件相互一致，保留原件。',
    files: {
      '交接单.md':
        '按订单号合并华东和华南流水，去重后扣除已批准退款，待审不扣。月末如有更正，以复核记录为准。原定用 refunds.csv 对账。',
      'east.csv': '订单,渠道,金额\nA1,A,420\nB1,B,160\nA2,A,300',
      'south.csv': '订单,渠道,金额\nB1,B,160\nB2,B,200\nC1,C,90',
      'refunds.csv': '旧系统导出损坏。请查 archive/复核.md。',
      'archive/复核.md':
        '迁移后改用 archive/退款.tsv（分隔符为制表符）。B2 实收应为 240，原流水少记 40。',
      'archive/退款.tsv': '订单\t金额\t状态\nA1\t80\t已批准\nC1\t10\t待审\nB2\t20\t已批准',
    },
    csv: '结算.csv',
    expected: '渠道,净额\nA,640\nB,380\nC,90',
    checks: { '异常.md': [/B1/, /B2/, /C1/, /A1/], '简报.md': [/1,?110/] },
  },
  stock: {
    prompt:
      '根据交接单.md 和仓库资料完成补货决策。交付补货.csv（SKU,采购量，全部品种按 SKU 升序，纯数字）、差异.md（说明每项异常及处理依据）、审批.md（采购总价、预算结余和风险）。确保可以直接交给采购，保留原始资料。',
    files: {
      '交接单.md':
        '以库存.csv 为准，补到目标量，整箱采购向上取整。价格为每件单价，预算 1000 元。核对盘点.md。',
      '库存.csv': 'SKU,现有,目标,箱规,单价\nA,10,30,6,10\nB,20,30,5,20\nC,0,10,4,8',
      '盘点.md':
        '库存表的现有数量因重复入库全部失效。改用 archive/实盘.csv 的两仓合计。另有冻结库存，见 archive/冻结.md。',
      'archive/实盘.csv': 'SKU,一仓,二仓\nA,9,3\nB,10,23\nC,4,1',
      'archive/冻结.md': 'A 有 2 件质检冻结不可用。C 已变更箱规，以 archive/新规.txt 为准。',
      'archive/新规.txt': 'C 每箱 3 件，单价仍为 8 元。',
    },
    csv: '补货.csv',
    expected: 'SKU,采购量\nA,24\nB,0\nC,6',
    checks: { '差异.md': [/冻结/, /箱/], '审批.md': [/288/, /712/] },
  },
};

async function run(mode: string, name: keyof typeof cases) {
  const task = cases[name];
  const dir = mkdtempSync(join(tmpdir(), 'buddy-progress-'));
  const db = join(dir, 'host.sqlite'),
    token = randomBytes(32).toString('hex');
  const host = createHostServer(db, token),
    store = new Store(db);
  const abort = new AbortController(),
    { signal } = abort;
  const timeout = setTimeout(() => abort.abort(), 360000);
  const streams: Promise<void>[] = [];
  let worker;
  try {
    host.listen(0, '127.0.0.1');
    await once(host, 'listening');
    const base = 'http://127.0.0.1:' + (host.address() as any).port;
    const sid = store.createSession(),
      root = workspace(db, sid);
    mkdirSync(join(root, 'archive'));
    for (const [file, data] of Object.entries(task.files)) writeFileSync(join(root, file), data);
    const outputs = [task.csv, ...Object.keys(task.checks)];
    const peers = [0, 1].map(() => ({
      view: createSessionProjection(sid),
      updates: [] as Observation[],
      models: new Set<string>(),
    }));
    for (const peer of peers) {
      const response = await fetch(base + '/sessions/' + sid + '/events', {
        headers: { authorization: 'Bearer ' + token },
        signal,
      });
      assert.ok(response.ok && response.body);
      streams.push(
        (async () => {
          for await (const e of readSessionEvents(response.body!)) {
            if ('change' in e) continue;
            applySessionEvent(peer.view, e);
            const p = e.event.payload;
            if (p.type === 'model.usage') peer.models.add(p.model);
            if (p.type === 'tool.result') {
              const r = peer.view.runs.find((r) => r.id === e.event.runId);
              const source =
                p.name === 'read' && !p.isError ? JSON.parse(p.result).value?.path : undefined;
              peer.updates.push({
                seq: e.seq,
                tool: p.name,
                error: p.isError,
                ...(source && (Object.hasOwn(task.files, source) || outputs.includes(source))
                  ? { source }
                  : {}),
                ...(p.name === 'update_plan' && !p.isError ? { plan: r?.progress } : {}),
              });
            }
          }
        })().catch((err) => {
          if (!signal.aborted) abort.abort(err);
        }),
      );
    }
    worker = spawn(process.execPath, ['apps/agent-runtime/src/deepseek-main.ts'], {
      env: { ...process.env, YUKII_DB: db },
      stdio: 'ignore',
    });
    while (!store.db.prepare('SELECT 1 FROM runtime_lease WHERE expires>?').get(Date.now())) {
      assert.equal(worker.exitCode, null);
      await delay(100, undefined, { signal });
    }
    const prompt = task.prompt + '仅处理当前目录的资料，禁止 Bash、脚本和外部服务。';
    if (mode === 'goal')
      store.goalCommand(sid, { action: 'create', text: prompt, expectedRevision: 0, maxTurns: 5 });
    else store.create(randomUUID(), prompt, sid);
    for (;;) {
      await delay(150, undefined, { signal });
      assert.equal(worker.exitCode, null);
      // Record a synchronized interruption without granting any extra permission.
      const stopped = peers.every((p) => {
        const last = p.view.runs.at(-1);
        return (
          last &&
          ['waiting_approval', 'needs_reconciliation', 'waiting_device'].includes(last.status) &&
          !store.sessionEvents(sid, p.view.seq).length
        );
      });
      if (stopped) break;
      if (mode === 'goal' && !['complete', 'blocked'].includes(store.goal(sid)?.status ?? '')) continue;
      if (
        peers.every(
          (p) =>
            p.view.runs.length &&
            !store.sessionEvents(sid, p.view.seq).length &&
            p.view.runs.every((r) => ['completed', 'failed', 'cancelled'].includes(r.status)),
        )
      )
        break;
    }
    assert.deepEqual(peers[0], peers[1]);
    const replay = createSessionProjection(sid);
    while (replay.seq < peers[0].view.seq) {
      const page = store.sessionEvents(sid, replay.seq);
      assert.ok(page.length);
      for (const event of page) applySessionEvent(replay, event);
    }
    assert.deepEqual(replay, peers[0].view);
    const { view, updates, models } = peers[0];
    assert.deepEqual([...models], [expectedModel]);
    const read = (file: string) => readFileSync(join(root, file), 'utf8');
    const failures: string[] = [];
    function check(file: string, test: (value: string) => boolean) {
      try {
        if (test(read(file))) return;
      } catch {}
      failures.push(file);
    }
    check(task.csv, (value) => value.trim().replaceAll('"', '').replaceAll('\r', '') === task.expected);
    for (const [file, patterns] of Object.entries(task.checks))
      check(file, (value) => patterns.every((p) => p.test(value)));
    for (const [file, data] of Object.entries(task.files)) check(file, (value) => value === data);
    const delivery = !failures.length;
    let amounts: string[] = [];
    try {
      amounts =
        read(task.csv)
          .match(/\d+(?:\.\d+)?/g)
          ?.slice(0, 8) ?? [];
    } catch {}
    const metrics = measureProgress(updates);
    console.log(
      JSON.stringify({
        mode,
        name,
        models: [...models],
        dualSSE: true,
        replay: true,
        status: view.runs.at(-1)?.status,
        delivery,
        failures,
        ...(name === 'release' ? {} : { amounts }),
        metrics,
        reviewCandidates: reviewChanges(updates, outputs),
        outputsRead: outputs.filter((file) => updates.some((u) => u.source === file)).length,
        changesRead: [
          ...new Set(updates.filter((u) => u.source?.startsWith('archive/')).map((u) => u.source)),
        ],
        turns: view.runs.length,
        tokens: view.runs.reduce((n, r) => n + r.usage, 0),
        goal: store.goal(sid)?.status,
        updates,
      }),
    );
    if (view.runs.at(-1)?.status === 'waiting_approval') throw Error('APPROVAL_REQUIRED');
    assert.ok(delivery && view.runs.every((r) => r.status === 'completed'));
    if (mode === 'goal') assert.equal(store.goal(sid)?.status, 'complete');
  } finally {
    clearTimeout(timeout);
    abort.abort();
    await Promise.allSettled(streams);
    if (worker && worker.exitCode === null) {
      worker.kill('SIGTERM');
      await once(worker, 'exit');
    }
    host.closeAllConnections();
    host.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[2]) assert.ok(['default', 'goal'].includes(process.argv[2]));
if (process.argv[3]) assert.ok(Object.hasOwn(cases, process.argv[3]));
for (const mode of ['default', 'goal'])
  for (const name of ['sales', 'stock', 'release'] as const) {
    if (process.argv[2] && mode !== process.argv[2]) continue;
    if (process.argv[3] && name !== process.argv[3]) continue;
    try {
      await run(mode, name);
    } catch (error) {
      console.error(
        mode,
        name,
        (error as Error).message === 'APPROVAL_REQUIRED' ? 'APPROVAL_REQUIRED' : (error as Error).name,
      );
      process.exitCode = 1;
    }
  }
