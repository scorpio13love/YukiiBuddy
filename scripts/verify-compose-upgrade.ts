// Run with two trusted, locally built Gateway images. Never attach to a personal volume.
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync,
  openSync,
  statSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { readSessionEvents } from '../packages/client/src/session-stream.ts';

const amd64 = process.argv.includes('--amd64');
const large = process.argv.includes('--large');
const [oldImage, newImage] = process.argv.slice(2);
assert.ok(
  oldImage && newImage && process.env.DEEPSEEK_API_KEY,
  'Provide old/new local image tags and DEEPSEEK_API_KEY',
);
const imageId = (tag: string) =>
  execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', tag], { encoding: 'utf8' }).trim();
assert.notEqual(imageId(oldImage), imageId(newImage));
async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const addr = probe.address();
  assert.ok(addr && typeof addr !== 'string');
  probe.close();
  await once(probe, 'close');
  return String(addr.port);
}
const webPort = await freePort(),
  mobilePort = await freePort();
assert.notEqual(webPort, mobilePort);
const web = 'http://127.0.0.1:' + webPort,
  origin = 'https://127.0.0.1:' + mobilePort;
const dir = mkdtempSync(join(tmpdir(), 'buddy-upgrade-'));
const root = join(dir, 'project'),
  cert = join(dir, 'cert.pem'),
  key = join(dir, 'key.pem'),
  override = join(dir, 'test.yaml');
const main = 'buddy-check-' + randomUUID(),
  restored = main + '-restored',
  rollback = main + '-rollback';
let project = main,
  image = oldImage,
  node: ChildProcess | undefined;
function compose(args: string[], io?: { input?: number; output?: number }) {
  return execFileSync(
    'docker',
    [
      'compose',
      '--env-file',
      '/dev/null',
      '-f',
      'compose.yaml',
      '-f',
      'compose.mobile.yaml',
      '-f',
      override,
      '-p',
      project,
      ...args,
    ],
    {
      timeout: io ? 600000 : 120000,
      stdio: [io?.input ?? 'pipe', io?.output ?? 'pipe', 'inherit'],
      env: {
        ...process.env,
        WEB_PORT: webPort,
        MOBILE_BIND: '127.0.0.1',
        MOBILE_PORT: mobilePort,
        MOBILE_HOST: '127.0.0.1',
        MOBILE_CERT: cert,
        MOBILE_KEY: key,
        TEST_IMAGE: image,
        DEEPSEEK_API_KEY: project === main && args[0] === 'up' ? process.env.DEEPSEEK_API_KEY : '',
      },
    },
  );
}
const exec = (...args: string[]) =>
  compose(['exec', '-T', 'gateway', ...args])
    .toString()
    .trim();
const admin = (...args: string[]) => exec('node', 'apps/gateway/nodes.ts', ...args);
const archive = ['run', '--rm', '--no-deps', '-T', 'gateway', 'tar', '-C', '/app/.local'];
// Pass the archive through file descriptors. Do not buffer a volume in Node.
function transfer(name: string, restore = false) {
  const file = join(dir, name + '.tgz');
  const fd = openSync(file, restore ? 'r' : 'wx', 0o600);
  try {
    if (restore) compose([...archive, '-xzf', '-'], { input: fd });
    else compose([...archive, '-czf', '-', '.'], { output: fd });
  } finally {
    closeSync(fd);
  }
  const size = statSync(file).size;
  assert.ok(size > (large ? 64 << 20 : 0));
  console.log(name, restore ? 'restored' : 'backed up', size, 'bytes');
}

// Mix high-entropy blocks and repetitive data so the archive exceeds 64 MiB.
// 仅在隔离的容器卷内生成样本，每次校验都重新读取全部文件。
function corpus(workspace: string, seed = false) {
  return exec(
    'python3',
    '-I',
    '-c',
    `
from pathlib import Path
import hashlib,os,sys
root=Path(sys.argv[1])/'资料'
if sys.argv[2]=='seed':
    root.mkdir()
    for i in range(2048):
        folder=root/str(i//64)
        folder.mkdir(exist_ok=True)
        (folder/f'{i}.bin').write_bytes(os.urandom(64*1024)+bytes([i%256])*(448*1024))
h=hashlib.sha256()
files=sorted(root.glob('*/*.bin'))
assert len(files)==2048
for path in files:
    assert path.is_file() and not path.is_symlink() and path.stat().st_size==524288
    h.update(path.relative_to(root).as_posix().encode())
    h.update(path.read_bytes())
print(h.hexdigest())`,
    workspace,
    seed ? 'seed' : 'verify',
  );
}

function up() {
  compose([
    'up',
    '-d',
    '--no-build',
    '--pull',
    'never',
    '--force-recreate',
    '--wait',
    '--wait-timeout',
    '90',
  ]);
  const platform = exec('node', '-p', 'process.platform + "/" + process.arch');
  if (amd64) assert.equal(platform, 'linux/x64');
  assert.equal(exec('id', '-u'), '1000');
  console.log('Started', image, platform);
}
let cookie = '',
  binding = '';
async function mobile(path: string, body?: object) {
  const req = request(origin + path, {
    method: body ? 'POST' : 'GET',
    ca: readFileSync(cert),
    agent: false,
    signal: AbortSignal.timeout(90000),
    headers: { origin, cookie, 'x-buddy-binding': binding, 'content-type': 'application/json' },
  });
  const response = once(req, 'response');
  req.end(JSON.stringify(body));
  const [res] = await response;
  assert.ok(res.statusCode >= 200 && res.statusCode < 300, path + ' HTTP ' + res.statusCode);
  if (path === '/events') return Readable.toWeb(res);
  if (path === '/pair') cookie = res.headers['set-cookie'][0].split(';')[0];
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString();
  return text ? JSON.parse(text) : null;
}
async function collect(body: ReadableStream<Uint8Array>, remaining: number) {
  const events = [];
  for await (const event of readSessionEvents(body)) {
    events.push(event);
    const p = event.event.payload;
    if (p.type === 'run.error') throw Error(p.code);
    if (p.type === 'run.status' && ['completed', 'failed', 'cancelled'].includes(p.status)) {
      assert.equal(p.status, 'completed');
      if (--remaining === 0) return events;
    }
  }
  throw Error('SSE closed early');
}
try {
  writeFileSync(
    override,
    'services:\n  gateway:\n' +
      (amd64 ? '    platform: linux/amd64\n' : '') +
      '    image: ${TEST_IMAGE}\n    command: ["node","apps/gateway/main.ts","--container","--pair-workspace"]\n',
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  const marker = randomUUID(),
    nextMarker = randomUUID(),
    decoy = randomUUID();
  mkdirSync(root);
  writeFileSync(join(root, 'notice.txt'), marker);
  up();

  const sid = exec(
    'node',
    '--input-type=module',
    '-e',
    `
    import {Store} from './packages/host/src/store.ts';
    const store=new Store('.local/host.sqlite'),sid=store.createDesktopSession();
    store.setPackages(sid,[{id:'office-xlsx',version:'1.0.0'}]);store.close();console.log(sid)`,
  );
  assert.match(sid, /^[a-f0-9-]{36}$/);
  const workspace = '.local/workspaces/' + sid;
  exec('mkdir', '-p', workspace);
  const expected = large ? corpus(workspace, true) : '';
  exec(
    'node',
    '-e',
    "require('fs').writeFileSync(process.argv[1],process.argv[2])",
    workspace + '/notice.txt',
    decoy,
  );
  node = spawn(process.execPath, ['apps/execution-node/main.ts', '--pair', '--create'], {
    env: { PATH: process.env.PATH, HOME: dir, NODE_EXTRA_CA_CERTS: cert, YUKII_NODE_READ_ROOT: root },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  node.stdin!.end(admin('invite', 'fixture'));
  await once(node.stdout!, 'data', { signal: AbortSignal.timeout(20000) });
  const id = JSON.parse(admin('list'))[0].id;
  admin('bind', id, sid, '--create');
  const link = new URL(exec('sh', '-c', 'cat /tmp/buddy-pair-*/link'));
  assert.ok(link.origin === origin);
  await mobile('/pair', { code: link.hash.slice(1), name: 'test' });
  const session = await mobile('/session');
  const api = web + '/api/sessions/' + sid;
  async function verify() {
    for (let i = 0; i < 60; i++) {
      const entry = JSON.parse(admin('list')).find((n: any) => n.id === id);
      if (entry?.status === 'online') break;
      assert.ok(i < 59 && node?.exitCode === null, 'node failed to reconnect');
      await sleep(500);
    }
    if (large) {
      assert.equal(corpus(workspace), expected);
      console.log('Verified 2048 files / 1 GiB', expected);
    }
    assert.ok(exec('cat', workspace + '/notice.txt') === decoy);
    binding = session.binding;
    const directory = await mobile('/sessions', { search: '' });
    const item = directory.items.find((s: any) => s.id === sid);
    assert.ok(item, 'Shared conversation missing');
    // Before G05f1 clients did not receive node labels. Verify the stored identity on both versions.
    assert.equal(
      exec(
        'node',
        '-e',
        `const db=new(require('node:sqlite').DatabaseSync)('.local/host.sqlite');
      console.log(db.prepare('SELECT execution_node FROM sessions WHERE id=?').get(process.argv[1]).execution_node)`,
        sid,
      ),
      id,
    );
    if (image === newImage) assert.equal(item.node, 'fixture');
    binding += ':' + sid;
    if (image === newImage) assert.equal((await (await fetch(api + '/permission')).json()).node, 'fixture');
  }
  async function compare(turns: number) {
    const phone = await mobile('/events');
    const desktop = await fetch(api + '/events', { signal: AbortSignal.timeout(90000) });
    assert.ok(desktop.ok && desktop.body);
    const [a, b] = await Promise.all([collect(phone, turns), collect(desktop.body, turns)]);
    const events = JSON.stringify(a);
    assert.ok(events === JSON.stringify(b) && events.includes(marker) && !events.includes(decoy));
    console.log('Desktop and phone SSE matched', a.length);
    return events;
  }
  await verify();
  await mobile('/turn', { commandId: randomUUID(), text: '请读取 notice.txt，仅回复交付编号。' });
  const history = await compare(1);
  compose(['stop']);
  transfer('before');
  console.log('Cold backup and old device bindings verified');
  image = newImage;
  up();
  await verify();
  writeFileSync(join(root, 'notice.txt'), nextMarker);
  await mobile('/turn', {
    commandId: randomUUID(),
    text: '请重新读取刚更新的 notice.txt，把新编号整理为 report.xlsx，包含表头和新编号，回复时附新编号。',
  });
  const events = await compare(2);
  assert.ok(events.startsWith(history.slice(0, -1) + ','));
  const path = 'report.xlsx';
  const bytes = readFileSync(join(root, path));
  execFileSync('python3', [
    '-I',
    '-c',
    `import openpyxl,sys
assert any(sys.argv[2] in str(c.value) for row in openpyxl.load_workbook(sys.argv[1]).active for c in row)`,
    join(root, path),
    nextMarker,
  ]);
  exec('test', '!', '-e', workspace + '/' + path);
  exec('node', 'apps/gateway/devices.ts', 'workOn', session.binding, sid);
  exec('node', 'apps/gateway/devices.ts', 'previewOn', session.binding, sid);
  assert.ok((await mobile('/work', { action: 'preview', path })).body.includes(nextMarker));
  up();
  await verify();
  assert.ok((await compare(2)) === events);
  assert.ok((await mobile('/work', { action: 'preview', path })).body.includes(nextMarker));
  console.log('Upgrade, node-only XLSX, restart and preview verified');
  compose(['stop']);
  if (large) {
    transfer('after');
    project = restored;
    transfer('after', true);
    up();
    await verify();
    assert.ok((await compare(2)) === events);
    assert.ok((await mobile('/work', { action: 'preview', path })).body.includes(nextMarker));
    compose(['stop']);
  }
  project = rollback;
  image = oldImage;
  transfer('before', true);
  up();
  await verify();
  assert.ok((await compare(1)) === history);
  assert.equal(
    exec(
      'node',
      '-e',
      `const db=new(require('node:sqlite').DatabaseSync)('.local/host.sqlite');
    console.log(db.prepare('SELECT count(*) AS n FROM runs WHERE session_id=?').get(process.argv[1]).n)`,
      sid,
    ),
    '1',
  );
  assert.ok(readFileSync(join(root, path)).equals(bytes));
  console.log('Rollback to separate volume verified');
} finally {
  node?.kill();
  try {
    for (project of [rollback, ...(large ? [restored] : []), main]) compose(['down', '-v']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
