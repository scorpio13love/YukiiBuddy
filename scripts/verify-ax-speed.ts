// Opt-in macOS integration test. Use only the test editor PID, no visual model or project tools.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Store } from '../packages/host/src/store.ts';

assert.ok(process.env.DEEPSEEK_API_KEY && process.platform === 'darwin');
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'yukii-edit-')));
const db = join(dir, 'test.sqlite'),
  lease = join(dir, 'lease'),
  doc = join(dir, 'report.txt');
const store = new Store(db);
const binary = resolve('native/device-agent/target/release/yukii-automation');
let worker, editor;
try {
  writeFileSync(doc, '');
  const contents = join(dir, 'AXCheck.app/Contents'),
    binaryPath = join(contents, 'MacOS/AXCheck');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  writeFileSync(
    join(contents, 'Info.plist'),
    `<plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>local.yukii.axcheck</string>
    <key>CFBundleExecutable</key><string>AXCheck</string>
    <key>CFBundlePackageType</key><string>APPL</string></dict></plist>`,
  );
  execFileSync('swiftc', ['scripts/ax-editor.swift', '-o', binaryPath]);
  execFileSync('codesign', ['-s', '-', '--force', join(dir, 'AXCheck.app')]);
  editor = spawn(binaryPath, [dir], { env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  const ready = join(dir, 'ready');
  for (let i = 0; i < 50 && !existsSync(ready); i++) await wait(100);
  const [width, height] = readFileSync(ready, 'utf8').trim().split(/\s+/).map(Number);
  const pid = editor.pid;
  assert.ok(pid && width && height);
  await wait(500);
  const sid = store.createSession(),
    command = randomUUID();
  store.setPackages(sid, []);
  const run = store.create(
    command,
    '/computer 在当前编辑器空白文档写两行，第一行是今日进展，第二行是明日计划731。保存到原文件并核实，保持文档打开。该编辑器支持标准快捷键。',
    sid,
  );
  const expires = Date.now() + 35000;
  writeFileSync(
    lease,
    JSON.stringify({ sid, command, pid, width, height, expires, bundle: 'local.yukii.axcheck', observe: true }),
    { mode: 0o600 },
  );
  worker = spawn(process.execPath, [resolve('apps/agent-runtime/src/deepseek-main.ts')], {
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: dir,
      YUKII_DB: db,
      YUKII_MCP_CONFIG: '',
      DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
      YUKII_DEVICE_BINARY: binary,
      YUKII_DEVICE_LEASE: lease,
    },
  });
  const started = Date.now();
  let cursor = 0,
    saved = 0;
  do {
    await wait(50);
    if (!saved && readFileSync(doc, 'utf8').trim() === '今日进展\n明日计划731') {
      saved = Date.now() - started;
      console.log('first correct save (ms)', saved);
    }
    for (const { payload: p } of store.events(run, 0).slice(cursor)) {
      cursor++;
      if (p.type === 'model.usage') console.log('model', p.totalTokens);
      if (p.type === 'tool.result') {
        const result = JSON.parse(p.result);
        console.log(Date.now() - started, p.name, result.value?.label ?? result.error?.code);
      }
    }
    assert.ok(Date.now() < expires && worker.exitCode === null);
  } while (['queued', 'running'].includes(store.status(run)));
  const text = readFileSync(doc, 'utf8');
  console.log(Date.now() - started, store.status(run), text.length);
  assert.equal(store.status(run), 'completed');
  assert.ok(text.trim() === '今日进展\n明日计划731');
} finally {
  rmSync(lease, { force: true });
  worker?.kill();
  editor?.kill();
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
