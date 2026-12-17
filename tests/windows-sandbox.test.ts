import test from 'node:test';
import { Store } from '../packages/host/src/store.ts';
import { builtinPolicy } from '../packages/host/src/builtin-policy.ts';
import { runTurn, TurnSuspended } from '../packages/harness/src/index.ts';
import assert from 'node:assert/strict';
import {
  containerArgs,
  runContainer,
  supervisorEnv,
  windowsSandbox,
} from '../packages/builtin-tools/src/windows-sandbox.ts';
import { mkdtempSync, rmSync, realpathSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { execFileSync } from 'node:child_process';

const image = 'sha256:' + 'a'.repeat(64);
const root = 'D:\\季度 项目\\input & files';
test('Windows requires a pinned Docker image, local drive and fixed Linux engine', () => {
  const present = () => true;
  for (const value of [undefined, '', 'bash.exe', 'latest', 'ubuntu:24.04', image + ' --privileged'])
    assert.throws(() => windowsSandbox(root, value, present), /SANDBOX_UNAVAILABLE/);
  assert.throws(() => windowsSandbox(root, image, () => false), /SANDBOX_UNAVAILABLE/);
  for (const path of [
    'D:\\',
    'relative',
    'D:\\a\\..\\b',
    '\\\\server\\data',
    'D:\\dir,readonly',
    'D:\\a:b',
    'D:\\a"b',
  ])
    assert.throws(() => windowsSandbox(path, image, present), /SANDBOX_UNAVAILABLE/);
  const engine = windowsSandbox(root, image, present);
  assert.equal(engine.host, 'npipe:////./pipe/dockerDesktopLinuxEngine');
  assert.match(engine.file, /^C:\\Program Files\\Docker\\.*docker\.exe$/);
  const env = supervisorEnv('win32', {
    SystemRoot: 'C:\\Windows',
    YUKII_WINDOWS_BASH_IMAGE: image,
    DOCKER_HOST: 'tcp://example.invalid',
    PATH: 'untrusted',
    DEEPSEEK_API_KEY: 'fixture',
  });
  assert.deepEqual(Object.keys(env).sort(), ['SystemRoot', 'YUKII_WINDOWS_BASH_IMAGE']);
});
test('Windows container has a single bind and no shell or network fallback', () => {
  const args = containerArgs(root, image, 120);
  for (const flag of [
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pull=never',
    '--user=65534:65534',
    '--rm',
    '--no-healthcheck',
  ])
    assert.ok(args.includes(flag));
  assert.equal(args.filter((arg) => arg === '--mount').length, 1);
  assert.equal(args[args.indexOf('--mount') + 1], 'type=bind,source=' + root + ',target=/workspace');
  assert.deepEqual(args.slice(args.indexOf(image) + 1), [
    '-s',
    'KILL',
    '120',
    '/bin/bash',
    '--noprofile',
    '--norc',
    '-s',
  ]);
  assert.throws(() => containerArgs(root, image, 121), /SANDBOX_UNAVAILABLE/);
});
test('missing Docker binary never executes the supplied Bash input', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'no-provider-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, 'not-created');
  await assert.rejects(
    runContainer(
      { file: join(dir, 'missing'), host: 'invalid', image },
      dir,
      `echo bad > "${target}"`,
      Date.now() + 5000,
      new AbortController().signal,
    ),
    /SANDBOX_UNAVAILABLE/,
  );
  assert.equal(existsSync(target), false);
});

test('all three permission levels retain the sandbox check after a grant', async () => {
  for (const level of ['always', 'auto', 'allow'] as const) {
    const store = new Store(':memory:');
    try {
      const sid = store.createSession();
      if (level !== 'auto') store.setPermission(sid, level, 0);
      const run = store.create('test', 'test', sid);
      store.claim();
      let attempts = 0,
        requests = 0;
      const tools = builtinPolicy(store, run, [
        {
          name: 'bash',
          description: 'test',
          parameters: {},
          validate: () => true,
          execute: async () => {
            attempts++;
            windowsSandbox(root, undefined);
          },
        },
      ]);
      const options: Parameters<typeof runTurn>[0] = {
        tools,
        input: 'test',
        context: [],
        emit: () => {},
        model: async (messages) => {
          if (requests++ === 0)
            return {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call',
                  type: 'function',
                  function: {
                    name: 'bash',
                    arguments: JSON.stringify({ command: 'echo test', background: true }),
                  },
                },
              ],
            };
          assert.equal(JSON.parse(messages.at(-1)!.content!).ok, false);
          return { role: 'assistant', content: 'unavailable' };
        },
      };
      if (level === 'allow') await runTurn(options);
      else {
        const pending = await runTurn(options).catch((error) => error);
        assert.ok(pending instanceof TurnSuspended);
        assert.equal(attempts, 0);
        store.approvals.resolve(sid, pending.checkpoint.approvalId, 'approved');
        await runTurn({ ...options, resume: pending.checkpoint });
      }
      assert.equal(attempts, 1);
    } finally {
      store.close();
    }
  }
});

// Optional local Docker Desktop integration. 只挂载本测试创建的临时目录。
if (process.env.YUKII_TEST_DOCKER_IMAGE)
  test('Docker Desktop runs the Windows provider policy in an isolated Linux container', async (t) => {
    const parent = realpathSync(mkdtempSync(join(tmpdir(), 'yukii-test-')));
    const dir = mkdtempSync(join(parent, 'isolated workspace-'));
    t.after(() => rmSync(parent, { recursive: true, force: true }));
    if (process.platform !== 'win32') chmodSync(dir, 0o777);
    const image = process.env.YUKII_TEST_DOCKER_IMAGE!;
    const engine =
      process.platform === 'win32'
        ? windowsSandbox(dir, image)
        : {
            file: '/opt/homebrew/bin/docker',
            host: execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {
              encoding: 'utf8',
            }).trim(),
            image,
          };
    if (process.platform !== 'win32') assert.match(engine.host, /^unix:\/\//);
    const output = new PassThrough();
    let text = '';
    output.on('data', (data) => (text += data));
    const run = (command: string, signal = AbortSignal.timeout(20000)) =>
      runContainer(engine, dir, command, Date.now() + 20000, signal, output, output);
    process.env.YUKII_CONTAINER_TEST_SECRET = 'private';
    t.after(() => {
      delete process.env.YUKII_CONTAINER_TEST_SECRET;
    });
    const code = await run(`set -eu
test "$PWD" = /workspace
test "$(id -u)" = 65534
test -z "\${YUKII_CONTAINER_TEST_SECRET:-}"
test ! -e /var/run/docker.sock
test ! -e /sys/class/net/eth0
test ! -w /usr
grep -Eq ' / [^ ]+ ro[, ]' /proc/mounts
grep -Eq '^CapEff:[[:space:]]+0+$' /proc/self/status
grep -Eq '^NoNewPrivs:[[:space:]]+1' /proc/self/status
printf '隔离成功' > result.txt
cat result.txt
exit 7`);
    assert.equal(code, 7, text);
    assert.equal(readFileSync(join(dir, 'result.txt'), 'utf8'), '隔离成功');
    assert.equal(text, '隔离成功');
    await assert.rejects(
      runContainer(
        { ...engine, image: 'sha256:' + '0'.repeat(64) },
        dir,
        'touch fallback',
        Date.now() + 20000,
        AbortSignal.timeout(20000),
      ),
      /SANDBOX_UNAVAILABLE/,
    );
    assert.equal(existsSync(join(dir, 'fallback')), false);
    const controller = new AbortController();
    output.once('data', () => controller.abort());
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      await assert.rejects(
        run('cat /etc/hostname > container-id; echo started; sleep 20', controller.signal),
        /SANDBOX_UNAVAILABLE/,
      );
      assert.match(text, /started/);
      const id = readFileSync(join(dir, 'container-id'), 'utf8').trim();
      assert.match(id, /^[a-f0-9]{12}$/);
      assert.equal(
        execFileSync(engine.file, ['--host', engine.host, 'ps', '-aq', '--filter', 'id=' + id], {
          encoding: 'utf8',
        }).trim(),
        '',
      );
    } finally {
      clearTimeout(timer);
    }
  });
