// Opt-in live test. Only generated HTML is visible to the model.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Store } from '../packages/host/src/store.ts';
import { computerTools, WindowReading } from '../packages/host/src/computer.ts';
import { runTurn } from '../packages/harness/src/index.ts';
import { streamCompletion } from '../packages/models/src/deepseek.ts';

const apiKey = process.env.DEEPSEEK_API_KEY;
assert.ok(apiKey);
const root = mkdtempSync(join(tmpdir(), 'vision-form-'));
const file = join(root, 'lease');
const store = new Store(':memory:');
const sid = store.createSession(), command = randomUUID();
const input = '/computer 请在当前活动报名汇总表单填写部门“运营部”、确认人数 3，保存并核实。';
const run = store.create(command, input, sid);
store.claim();
const visionId = 'form-only';
writeFileSync(file, JSON.stringify({ sid, command, visionId, width: 720, height: 420, pid: 42,
  bundle: 'test.form', expires: Date.now() + 90000 }));
const child = spawn('python3', ['scripts/vision-form.py'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME }, stdio: ['pipe','pipe','inherit'],
});
const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
async function page(args: object) {
  child.stdin.write(JSON.stringify(args) + '\n');
  const line = await replies.next();
  if (line.done) throw Error('FORM_EXITED');
  return JSON.parse(line.value);
}
const reading = new WindowReading(visionId);
const metrics = { calls: 0, images: 0, bytes: 0, actions: 0, batches: 0 };
const [tool] = computerTools(store, run, sid, { YUKII_DEVICE_LEASE: file, YUKII_DEVICE_BINARY: 'fixture' },
  async (_, body: any) => {
    if (body.name === 'capabilities') return { accessibility: true, target_pid: 42, bundle_id: 'test.form' };
    if (body.visual) {
      if (body.identityOnly) return body.context === 'form' && body.window === 1;
      const jpeg = await page({ action: 'frame' });
      const thumbnail = createHash('sha256').update(jpeg).digest('hex').repeat(512);
      if (body.check) return thumbnail === body.thumbnail;
      return { context: 'form', window: 1, bounds: [0,0,720,420], thumbnail, jpeg };
    }
    metrics.actions++;
    console.log('dispatch', body.args.action, body.args.x ?? '', body.args.y ?? '');
    return { executed: await page(body.args) };
  }, reading);
const start = Date.now();
try {
  await runTurn({ input, tools: [tool], context: [], emit: () => {}, signal: AbortSignal.timeout(80000),
    model: async (messages, tools, emit, id, signal) => {
      assert.ok(metrics.calls < 14, 'benchmark request limit');
      metrics.calls++;
      await reading.refresh(messages, 16384, signal!);
      const last = messages.at(-1);
      if (last?.role === 'tool') console.log('receipt', JSON.parse(last.content!).error?.code ?? 'ok');
      const windowImage = reading.takeFrame(messages, 16384);
      if (windowImage) {
        metrics.images++;
        metrics.bytes += Buffer.byteLength(windowImage, 'base64');
      }
      const reply = await streamCompletion({ apiKey, provider: 'deepseek', model: 'deepseek-flash',
        visionId, windowImage, baseUrl: 'https://api.deepseek.com', signal },
        reading.attach(messages, 8192), tools, emit, id);
      for (const call of reply.tool_calls ?? []) {
        const args = JSON.parse(call.function.arguments);
        if (args.action === 'batch') metrics.batches++;
        console.log((args.actions ?? [args]).map((step: any) => step.action).join(' → '));
      }
      return reply;
    },
  });
  assert.equal(await page({ action: 'verify' }), true);
} finally {
  console.log({ ...metrics, ms: Date.now() - start });
  child.stdin.end();
  store.close();
  rmSync(root, { recursive: true, force: true });
}
