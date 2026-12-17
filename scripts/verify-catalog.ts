import { createHostServer } from '../apps/api/src/server.ts';
import { createWebServer } from '../apps/web/server.mjs';
import { createCatalogServer } from '../apps/catalog-service/src/server.ts';
import { operator } from '../apps/catalog-service/src/operator.ts';
import { Store } from '../packages/host/src/store.ts';
import { digest } from '../packages/catalog/src/repository.ts';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
const dir = mkdtempSync(join(tmpdir(), 'catalog-check-')),
  path = join(dir, 'repo.sqlite');
const secret = () => randomBytes(32).toString('hex');
const account = secret(),
  admin = secret(),
  servers = [];
async function listen(server) {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}
try {
  const keys = generateKeyPairSync('ed25519'),
    file = join(dir, 'private');
  writeFileSync(file, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const adminURL = await listen(operator(path, admin, file));
  const service = createCatalogServer(path, secret(), { Demo: digest(account) });
  const url = await listen(service);
  const clients = [];
  for (const n of ['a', 'b']) {
    const db = join(dir, n + '.sqlite'),
      token = secret(),
      store = new Store(db),
      sid = store.createSession();
    store.close();
    const hostURL = await listen(
      createHostServer(db, token, {
        packDirectory: join(dir, n),
        catalog: { url, token: account, publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }) },
      }),
    );
    clients.push((await listen(createWebServer({ hostURL, token }))) + '/?session=' + sid);
  }
  const child = spawn('python3', ['scripts/catalog-browser.py', adminURL, ...clients], {
    env: { HOME: process.env.HOME, PATH: process.env.PATH, TMPDIR: dir, DEMO: admin },
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 45000,
  });
  child.stdout.on('data', (data) => {
    if (data.toString().includes('STOP_CATALOG')) {
      service.closeAllConnections();
      service.close();
    } else process.stdout.write(data);
  });
  assert.equal((await once(child, 'exit'))[0], 0);
} finally {
  for (const s of servers)
    if (s.listening) {
      s.closeAllConnections();
      s.close();
    }
  rmSync(dir, { recursive: true, force: true });
}
