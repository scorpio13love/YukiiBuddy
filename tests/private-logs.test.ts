import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sentinel = 'PRIVATE_FIXTURE_7ed9';
function run(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    timeout: 10000,
    env: { PATH: process.env.PATH, ...env },
  });
  assert.ifError(result.error);
  assert.equal((result.stderr + result.stdout).includes(sentinel), false);
  return result;
}

test('fatal errors and rejected promises terminate without stack, codes, paths or credentials', () => {
  for (const source of [
    'throw Object.assign(new Error(process.env.PRIVATE),{code:process.env.PRIVATE})',
    'Promise.reject({get code(){throw Error(process.env.PRIVATE)}})',
    "throw Object.assign(new Error(process.env.PRIVATE),{code:'ENOENT'})",
  ]) {
    const result = run(['--require', './packages/host/src/private-logs.cjs', '-e', source], {
      PRIVATE: sentinel,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^YukiiBuddy stopped: (UNCAUGHT|REJECTED|FILE_MISSING)\n$/);
  }
  const relay = run(['apps/relay/server.mjs'], {
    TLS_CERT: join(tmpdir(), sentinel, 'cert'),
    YUKII_RELAY_TOKEN: sentinel,
  });
  assert.equal(relay.status, 1);
  assert.match(relay.stderr, /FILE_MISSING/);
});

test('supervised Runtime cannot print raw child stdout or stderr', () => {
  const dir = mkdtempSync(join(tmpdir(), 'buddy-output-'));
  try {
    const entry = join(dir, 'fixture.mjs');
    writeFileSync(entry, 'console.log(process.env.PRIVATE);console.error(process.env.PRIVATE);');
    const result = run(
      [
        '--input-type=module',
        '-e',
        `
 import {superviseRuntime} from './packages/host/src/runtime-supervisor.ts';
 const worker=superviseRuntime({entry:process.env.ENTRY,env:process.env,onRestart(){worker.stop();console.log('restarted')}});
 `,
      ],
      { ENTRY: entry, PRIVATE: sentinel },
    );
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), 'restarted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('report metrics retain counters only, including nested runs and failed turns', () => {
  const result = run(
    [
      '--input-type=module',
      '-e',
      `
 import {reportJSON} from './scripts/private-report.ts';
 const secret=process.env.PRIVATE;
 console.log(reportJSON({answer:secret,root:secret,error:secret,passed:false,turns:[{status:secret,tools:[{result:secret}],tokens:secret,usage:{model:secret,totalTokens:42}}],toJSON(){return secret}}))
 `,
    ],
    { PRIVATE: sentinel },
  );
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    passed: false,
    turns: [{ toolsCount: 1, usage: { totalTokens: 42 } }],
  });
});

test(
  'default storage is private and refuses directory symlinks',
  { skip: process.platform === 'win32' },
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'buddy-storage-mode-'));
    try {
      const result = run(
        [
          '--input-type=module',
          '-e',
          `
 import {ensureLocalDirectory} from './packages/host/src/private-directory.ts';
 import {mkdirSync,chmodSync,statSync,symlinkSync,renameSync} from 'node:fs';
 import assert from 'node:assert/strict';
 process.chdir(process.env.FIXTURE);
 mkdirSync('.local');chmodSync('.local',0o755);
 ensureLocalDirectory();
 assert.equal(statSync('.local').mode&0o777,0o700);
 renameSync('.local','elsewhere');chmodSync('elsewhere',0o755);
 symlinkSync('elsewhere','.local');
 assert.throws(ensureLocalDirectory);
 assert.equal(statSync('elsewhere').mode&0o777,0o755);
 `,
        ],
        { FIXTURE: dir },
      );
      assert.equal(result.status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
