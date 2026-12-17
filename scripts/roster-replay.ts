import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readFileSync,
  lstatSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Jobs } from '../packages/builtin-tools/src/jobs.ts';

const inputs = {
  changed: ['E896,已确认', 'E002,待确认', 'E023,已确认', 'E896,已确认', 'E195,已取消'],
  empty: ['E310,待确认', 'E420,已取消'],
  bulk: Array.from(
    { length: 1200 },
    (_, i) => 'E' + String((i * 79) % 311).padStart(3, '0') + ',' + (i % 4 ? '已确认' : '待确认'),
  ),
};

// Replay the exact bytes after grading, outside the model session. 始终通过内置沙箱，绝不在宿主 Shell 直接执行。
export async function replayRoster(script: Buffer) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'yukii-reuse-')));
  const jobs = new Jobs(join(dir, 'jobs.sqlite'));
  const results: Record<string, boolean> = {};
  try {
    for (const [id, rows] of Object.entries(inputs)) {
      const root = join(dir, id);
      mkdirSync(root);
      const csv = ['员工编号,报名状态', ...rows, ''].join('\n');
      const expected = [
        ...new Set(rows.filter((row) => row.endsWith(',已确认')).map((row) => row.split(',')[0])),
      ].sort();
      writeFileSync(join(root, '名单.sh'), script);
      writeFileSync(join(root, '报名.csv'), csv);
      const job = jobs.start(id, root, 'bash 名单.sh', AbortSignal.timeout(10000), () => {});
      await job.done;
      const output = join(root, '确认名单.txt');
      const stat = lstatSync(output, { throwIfNoEntry: false });
      results[id] =
        job.exitCode === 0 &&
        !!stat?.isFile() &&
        stat.size <= 65536 &&
        readFileSync(output, 'utf8').replace(/\r\n/g, '\n').trim() === expected.join('\n');
    }
    return results;
  } finally {
    jobs.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
