import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate as flush } from 'node:timers/promises';
import { Store } from '../packages/host/src/store.ts';
import { devices } from '../apps/desktop/pairing.ts';
import { apns, phonePush } from '../apps/desktop/push.ts';

const token = 'ab'.repeat(32);
function setup(t: test.TestContext) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const sid = store.createSession(),
    origin = 'https://example.invalid',
    access = devices(store, origin);
  const key = access.pair(access.manage('invite', sid).code!, 'private phone')!;
  const device = access.lookup(key)!.id;
  const run = store.create('cmd', 'private message', sid);
  return { store, sid, origin, access, device, run };
}
test('push respects registration time, shares and revocation without sending private content', async (t) => {
  const { store, sid, origin, access, device, run } = setup(t);
  const other = store.createSession(),
    second = store.create('other', 'private message', other);
  const sent: string[] = [];
  const push = phonePush(store, origin, async (_, body) => {
    sent.push(body);
    return 200;
  });
  store.append(run, { type: 'run.status', status: 'completed' });
  assert.equal(push.register(device, 'not-a-token'), 400);
  assert.equal(push.register(device, token), 200);
  store.append(run, { type: 'message.delta', messageId: 'm', text: 'private message' });
  store.append(run, { type: 'run.status', status: 'waiting_approval' });
  store.append(second, { type: 'run.status', status: 'failed' });
  push.register(device, token);
  push.poll();
  push.poll();
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse(sent[0]), {
    aps: { alert: { title: 'YukiiBuddy', body: '有操作等待你确认' }, sound: 'default' },
  });
  access.manage('share', other, device);
  store.append(second, { type: 'run.status', status: 'failed' });
  push.poll();
  access.manage('unshare', other, device);
  store.append(second, { type: 'run.status', status: 'completed' });
  push.poll();
  assert.equal(sent.length, 2);
  assert.doesNotMatch(sent.join(''), new RegExp('private|' + sid + '|' + device));
  store.setPermission(sid, 'always', 0);
  store.append(run, { type: 'run.status', status: 'completed' });
  push.poll();
  assert.equal(sent.length, 2);
  access.manage('revoke', sid, device);
  assert.equal(store.db.prepare('SELECT * FROM phone_push').get(), undefined);
});

test('a late 410 cannot erase a rotated token, failed pushes do not replay', async (t) => {
  const { store, origin, device, run } = setup(t);
  const next = 'cd'.repeat(32),
    sent: string[] = [];
  const push = phonePush(store, origin, async (value) => {
    sent.push(value);
    if (sent.length === 2) throw Error('offline');
    return 410;
  });
  function complete() {
    store.append(run, { type: 'run.status', status: 'completed' });
    push.poll();
  }
  push.register(device, token);
  complete();
  push.register(device, next);
  await flush();
  complete();
  await flush();
  push.poll();
  complete();
  await flush();
  complete();
  assert.deepEqual(sent, [token, next, next]);
  push.register(device, token);
  push.register(device, '');
  complete();
  assert.equal(sent.length, 3);
  assert.equal(phonePush(store, origin).register(device, token), 503);
});

test('APNs signs the sandbox request using a temporary P-256 key and injected transport', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'apns-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'test.p8');
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  assert.equal(apns({}), undefined);
  const send = apns(
    {
      YUKII_APNS_KEY_FILE: path,
      YUKII_APNS_KEY_ID: 'fixture',
      YUKII_APNS_TEAM: 'test',
      YUKII_APNS_ENV: 'sandbox',
    },
    async (origin, headers, body) => {
      assert.equal(origin, 'https://api.sandbox.push.apple.com');
      assert.equal(headers[':path'], '/3/device/' + token);
      assert.equal(headers['apns-topic'], 'local.yukiibuddy.mobile');
      assert.equal(headers['apns-push-type'], 'alert');
      const [a, b, sig] = headers.authorization.slice(7).split('.');
      assert.ok(
        verify(
          'sha256',
          Buffer.from(a + '.' + b),
          { key: publicKey, dsaEncoding: 'ieee-p1363' },
          Buffer.from(sig, 'base64url'),
        ),
      );
      assert.equal(body, '{}');
      return 200;
    },
  );
  assert.equal(await send!(token, '{}'), 200);
});
