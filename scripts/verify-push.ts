import assert from 'node:assert/strict';
import { randomBytes, X509Certificate } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRelay } from '../apps/relay/server.mjs';
import { connectRelay } from '../apps/desktop/pairing.ts';
import { Store } from '../packages/host/src/store.ts';

async function until(ok: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (ok()) return;
    await delay(50);
  }
  throw Error('PUSH_CHECK_TIMEOUT');
}
const dir = mkdtempSync(join(tmpdir(), 'push-test-'));
const store = new Store(':memory:');
try {
  const file = join(dir, 'cert.pem'),
    path = join(dir, 'key.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      path,
      '-out',
      file,
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-days',
      '1',
    ],
    { stdio: 'ignore' },
  );
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address === 'object');
  const { port } = address;
  probe.close();
  await once(probe, 'close');
  const origin = 'https://127.0.0.1:' + port,
    token = randomBytes(32).toString('hex'),
    cert = readFileSync(file);
  const relay = createRelay({ origin, token, cert, key: readFileSync(path) });
  relay.listen(port, '127.0.0.1');
  await once(relay, 'listening');
  const notices: string[] = [];
  const link = connectRelay(store, origin, token, cert, undefined, '', async (device, body) => {
    assert.equal(device, 'ab'.repeat(32));
    notices.push(body);
    throw Error('SIMULATED_OUTAGE');
  })!;
  const sid = store.createSession();
  try {
    await until(() => link.manage('list', sid, '').online);
    const invite = link.manage('invite', sid, '').code;
    const pin = new X509Certificate(cert).fingerprint256.replaceAll(':', '');
    const child = spawn('apps/ios/.build/debug/Probe', ['--push'], {
      stdio: ['pipe', 'inherit', 'inherit'],
      timeout: 20000,
      env: { HOME: dir, TMPDIR: dir },
    });
    const result = once(child, 'close');
    child.stdin.end(origin + '/#' + invite + '.' + pin + '\n');
    const registered = () => !!store.db.prepare('SELECT 1 FROM phone_push').get();
    await until(registered);
    const run = store.create('test', 'private', sid);
    store.claim();
    store.append(run, { type: 'run.status', status: 'waiting_approval' });
    await until(() => notices.length === 1);
    store.emit(run, { type: 'message.delta', messageId: 'answer', text: 'SSE ' });
    store.emit(run, { type: 'message.delta', messageId: 'answer', text: 'OK' });
    store.complete(run, []);
    assert.equal((await result)[0], 0);
    assert.equal(registered(), false);
    assert.doesNotMatch(notices.join(''), /private|SSE/);
  } finally {
    link.stop();
    relay.close();
  }
} finally {
  store.close();
  rmSync(dir, { recursive: true, force: true });
}
