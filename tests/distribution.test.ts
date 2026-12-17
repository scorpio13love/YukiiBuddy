import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { publishGroup, recoverPackages } from '../packages/capabilities/src/publication.ts';
import { loadRegistry } from '../packages/capabilities/src/loader.ts';
import { CatalogClient } from '../packages/catalog/src/client.ts';
import { Repository, digest } from '../packages/catalog/src/repository.ts';
import { operator } from '../apps/catalog-service/src/operator.ts';
import { createCatalogServer } from '../apps/catalog-service/src/server.ts';

const skill = { id: 'test-release', version: '1.0.0', kind: 'skill' as const, instructions: 'test' };
const copy = {
  title: '会议摘要',
  description: '提炼要点',
  category: '写作',
  audience: '办公',
  examples: [],
  outcome: '清单',
  publisher: 'Test',
};
function temp(t) {
  const path = mkdtempSync(join(tmpdir(), 'distribution-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
async function serve(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    if (server.listening) server.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}
test('group visibility and crash recovery preserve unrelated versions', (t) => {
  const dir = temp(t),
    group = [skill, { ...skill, version: '2.0.0' }];
  const visible = () => loadRegistry([], dir).manifests.filter((m) => m.id === skill.id);
  assert.throws(
    () =>
      publishGroup(dir, group, () => {
        assert.equal(visible().length, 0);
        throw Error('ENOSPC');
      }),
    /ENOSPC/,
  );
  assert.equal(visible().length, 0);
  const child = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    `import {publishGroup} from './packages/capabilities/src/publication.ts';publishGroup(process.argv[1],${JSON.stringify(group)},()=>process.exit(41))`,
    dir,
  ]);
  assert.equal(child.status, 41, child.stderr.toString());
  assert.equal(visible().length, 0);
  recoverPackages(dir);
  assert.equal(existsSync(join(dir, '.yukii-pending')), false);
  publishGroup(dir, group, () => assert.equal(visible().length, 0));
  assert.equal(visible().length, 2);
  assert.throws(() => publishGroup(dir, [skill]), /EEXIST/);
  assert.equal(visible().length, 2);
});
test('operator publishes signed releases; account-scoped offline cache, syncing and trust checks', async (t) => {
  const dir = temp(t),
    path = join(dir, 'catalog.sqlite'),
    key = join(dir, 'key');
  const keys = generateKeyPairSync('ed25519');
  writeFileSync(key, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const publicKey = String(keys.publicKey.export({ type: 'spki', format: 'pem' }));
  const secret = () => randomBytes(32).toString('hex');
  const admin = secret(),
    alice = secret(),
    bob = secret(),
    service = secret();
  const origin = await serve(t, operator(path, admin, key));
  const manage = (data, auth = admin) =>
    fetch(origin + '/manage', {
      method: 'POST',
      headers: { origin, authorization: 'Bearer ' + auth },
      body: JSON.stringify(data),
    });
  assert.equal((await manage({ action: 'list' }, service)).status, 403);
  assert.equal((await manage({ action: 'publish', manifest: skill, copy })).status, 200);
  assert.equal((await manage({ action: 'feature', ...skill, caption: '每周推荐' })).status, 200);
  const server = createCatalogServer(path, service, { Alice: digest(alice), Bob: digest(bob) });
  const url = await serve(t, server);
  const cache = new DatabaseSync(':memory:');
  t.after(() => cache.close());
  const client = (token: string) => new CatalogClient({ url, token, publicKey }, cache);
  const a = client(alice),
    b = client(bob);
  assert.equal((await a.list()).account, 'Alice');
  await a.favorite(skill.id, skill.version, true);
  assert.equal((await client(alice).list()).items[0].added, true);
  assert.equal((await b.list()).items[0].added, false);
  assert.equal((await b.list()).items[0].featured, '每周推荐');
  const phases: string[] = [];
  await a.install(skill.id, skill.version, join(dir, 'packs'), (phase) => phases.push(phase));
  assert.deepEqual(phases, ['download', 'verify', 'publish']);
  const repo = new Repository(path);
  t.after(() => repo.close());
  repo.db.exec("UPDATE signatures SET signature='bad'");
  await assert.rejects(a.list(), /PACKAGE_SIGNATURE/);
  await assert.rejects(a.install(skill.id, skill.version, join(dir, 'bad')), /PACKAGE_SIGNATURE/);
  assert.equal(existsSync(join(dir, 'bad')), false);
  assert.equal((await manage({ action: 'withdraw', ...skill })).status, 200);
  await assert.rejects(a.detail(skill.id, skill.version), /UNAVAILABLE/);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  assert.ok((await client(alice).list()).cachedAt);
  assert.equal((await b.list()).items[0].added, false);
  await assert.rejects(client(secret()).list(), /OFFLINE/);
  await assert.rejects(a.install(skill.id, skill.version, join(dir, 'offline')));
  assert.equal(existsSync(join(dir, 'offline')), false);
  await assert.rejects(
    new CatalogClient({ url: 'https://catalog.invalid', token: secret() }).install(
      skill.id,
      skill.version,
      dir,
    ),
    /PACKAGE_SIGNATURE/,
  );
});
