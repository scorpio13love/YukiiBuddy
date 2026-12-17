// Live, opt-in benchmark. Only the goal is provided to the model. Check the outcome independently.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { Store } from '../packages/host/src/store.ts';
import { builtinPolicy } from '../packages/host/src/builtin-policy.ts';
import { builtinTools, Files, Jobs } from '../packages/builtin-tools/src/index.ts';
import { computerTools, nativeRequest, WindowReading } from '../packages/host/src/computer.ts';
import { projectDocument } from '../apps/desktop/native.ts';
import { runTurn } from '../packages/harness/src/index.ts';
import { runtimeInstructions } from '../packages/harness/src/modes.ts';
import { streamCompletion } from '../packages/models/src/deepseek.ts';

assert.equal(process.env.YUKII_LIVE_DESKTOP, '1', 'Set YUKII_LIVE_DESKTOP=1 to allow foreground input');
const apiKey = process.env.DEEPSEEK_API_KEY;
assert.ok(apiKey, 'Missing model key');
const input = '帮我在文本编辑里写一份今天的工作日报，内容你自己发挥。';
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'yukii-autonomy-')));
const root = join(tmp, 'project'),
  lease = join(tmp, 'lease');
const store = new Store(':memory:'),
  files = new Files(root);
const sid = store.createSession(),
  command = randomUUID();
const run = store.create(command, '/computer ' + input, sid);
store.claim();
assert.deepEqual(files.list().entries, []);
// Avoid sending recent file names from the system Open panel to the provider.
class TestReading extends WindowReading {
  override set(id: string, lines: unknown[], guard: () => void) {
    super.set(
      id,
      lines
        .filter(
          (item: any) =>
            item.role === 'AXTextArea' ||
            (item.role === 'AXButton' && /^(打开|取消|新建文稿|完成|存储|保存)$/.test(item.name)),
        )
        .map((item: any) => (item.role === 'AXTextArea' ? { ...item, name: '文本编辑区' } : item)),
      guard,
    );
  }
}
const reading = new TestReading();
const steps: string[] = [];
let usage = 0;
try {
  assert.throws(() => execFileSync('/usr/bin/pgrep', ['-x', 'TextEdit'], {stdio:'ignore'}),
    {status:1}, 'TextEdit is already running. Test skipped to protect existing documents.');
  execFileSync('swiftc', ['scripts/textedit-target.swift', '-o', join(tmp, 'check')]);
  // Compile the isolation guard only into the disposable benchmark helper.
  const observer = join(tmp, 'observer');
  execFileSync('swiftc', [
    '-parse-as-library', '-D', 'YUKII_TEST_DESKTOP', '-O',
    'native/device-agent/Observe.swift', 'native/device-agent/OpenApplication.swift',
    'native/device-agent/freefall/Sources/FreefallCore/OpenTarget.swift', '-o', observer,
  ]);
  writeFileSync(
    lease,
    JSON.stringify({
      sid,
      command,
      pid: 0,
      bundle: '',
      autonomous: true,
      blocked: [],
      isolatedBundle: 'com.apple.TextEdit',
      observe: true,
      width: 10000,
      height: 10000,
      expires: Date.now() + 150000,
    }),
  );
  // A benchmark retry must never spawn another GUI instance on the user's desktop.
  let launched = false;
  const tools = computerTools(
    store,
    run,
    sid,
    {
      YUKII_DEVICE_BINARY: resolve('native/device-agent/target/release/yukii-automation'),
      YUKII_DEVICE_LEASE: lease,
    },
    async (binary, body) => {
      if ('open' in body && 'previous' in body && !body.previous) {
        if (launched) throw Error('TEST_INSTANCE_LIMIT');
        launched = true;
      }
      return nativeRequest(binary.endsWith('-observe') ? observer : binary, body);
    },
    reading,
    undefined,
    {
      tools: builtinPolicy(store, run, builtinTools(root, sid, new Jobs())),
      document: (path) => projectDocument(root, path),
    },
  );
  await runTurn({
    input,
    context: [{ role: 'system', content: runtimeInstructions('default', tools) }],
    tools,
    signal: AbortSignal.timeout(140000),
    emit: (e) => {
      if (e.type === 'model.usage') usage += e.totalTokens;
      if (e.type === 'tool.start') steps.push(e.name);
      if (e.type === 'tool.result') {
        const r = JSON.parse(e.result);
        if (r.error) steps.push(r.error.code);
        if (r.value?.label) steps.push(r.value.label);
      }
    },
    model: (messages, spec, emit, id, signal) =>
      streamCompletion(
        { apiKey, model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com', signal, maxTokens: 4096 },
        reading.attach(messages, 8192),
        spec,
        emit,
        id,
      ),
  });
  await wait(500);
  // Match the actual foreground TextEdit document against the new project, never a supplied filename.
  let verified = false;
  for (const item of files.list().entries) {
    const path = projectDocument(root, item.path);
    try {
      execFileSync(join(tmp, 'check'), [path], { stdio: 'ignore' });
    } catch {
      continue;
    }
    const text = readFileSync(path, 'utf8');
    if (text.length > 100 && /日报|今日工作/.test(text)) {
      console.log({
        path,
        characters: text.length,
        subfolder: item.path.includes('/'),
        date: new Date().toLocaleDateString('sv-SE'),
        visible: true,
      });
      verified = true;
    }
  }
  assert.ok(verified, 'No generated daily report visible in TextEdit');
} finally {
  console.log({ steps, usage });
  rmSync(lease, { force: true });
  store.close();
}
