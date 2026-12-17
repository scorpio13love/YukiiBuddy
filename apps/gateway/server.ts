import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import type { Server } from 'node:http';
import { dirname, join } from 'node:path';
import { createHostServer } from '../api/src/server.ts';
import { createCatalogServer } from '../catalog-service/src/server.ts';
import { createWebServer } from '../web/server.mjs';
import { ensureLocalDirectory } from '../../packages/host/src/private-directory.ts';
import { superviseRuntime } from '../../packages/host/src/runtime-supervisor.ts';
import { seedCatalog } from '../../scripts/seed-catalog.ts';

type Hooks = Pick<Parameters<typeof superviseRuntime>[0], 'onLaunch' | 'onRestart' | 'onExhausted'>;
type Options = Hooks & { nodePreview?:import('../api/src/node-files.ts').NodePreview; db?: string; catalogDB?: string; hostPort?: number; webPort?: number; container?: boolean; catalogPort?: number };

// Host and catalog stay on loopback. Only the Web listener needs container networking.
export async function startGateway(options: Options = {}) {
  const db = options.db ?? '.local/host.sqlite';
  const catalogDB = options.catalogDB ?? '.local/catalog.sqlite';
  if (!options.db || !options.catalogDB) ensureLocalDirectory();
  mkdirSync(dirname(db), { recursive: true, mode: 0o700 });
  const servers: Server[] = [];
  async function listen(server: Server, port = 0, bind = '127.0.0.1') {
    servers.push(server);
    server.listen(port, bind);
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('GATEWAY_LISTEN_FAILED');
    return 'http://127.0.0.1:' + address.port;
  }
  let runtime: ReturnType<typeof superviseRuntime> | undefined;
  function stop() {
    runtime?.stop();
    runtime = undefined;
    for (const server of servers.splice(0).reverse()) {
      server.close();
      server.closeAllConnections();
    }
  }
  try {
    const token = process.env.YUKII_HOST_TOKEN || randomBytes(32).toString('hex');
    let catalogURL = process.env.YUKII_CATALOG_URL;
    let catalogToken = process.env.YUKII_CATALOG_TOKEN || '';
    if (!catalogURL) {
      mkdirSync(dirname(catalogDB), {recursive:true,mode:0o700});
      seedCatalog(catalogDB);
      catalogToken ||= randomBytes(32).toString('hex');
      catalogURL = await listen(createCatalogServer(catalogDB, catalogToken), options.catalogPort);
    }
    const host = createHostServer(db, token, { nodePreview:options.nodePreview, catalog: {url:catalogURL, token:catalogToken} });
    const hostURL = await listen(host, options.hostPort);
    const url = await listen(createWebServer({hostURL, token}), options.webPort, options.container ? '0.0.0.0' : '127.0.0.1');
    const {onLaunch, onRestart, onExhausted} = options;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !key.startsWith('YUKII_APNS_') && key !== 'YUKII_RELAY_TOKEN'));
    runtime = superviseRuntime({
      onLaunch, onRestart, onExhausted,
      entry: join(import.meta.dirname, '../agent-runtime/src/deepseek-main.ts'),
      env: {...env, YUKII_DB:db, YUKII_HOST_TOKEN:token, PORT:new URL(hostURL).port},
    });
    return {db, url, runtime, stop};
  } catch (error) {
    stop();
    throw error;
  }
}
