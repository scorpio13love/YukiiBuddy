import '../../packages/host/src/private-logs.cjs';
import {serveNodeCalls} from './node-rpc.ts';
import { nodeListener } from './execution-nodes.ts';
import { startGateway } from './server.ts';

import { once } from 'node:events';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../packages/host/src/store.ts';
import { createRelay } from '../relay/server.mjs';
import { connectRelay, directPhone } from '../desktop/pairing.ts';

const workspacePair = process.argv.includes('--pair-workspace');
const pair = workspacePair || process.argv.includes('--pair');
const gatewayTokenHash = process.env.YUKII_GATEWAY_TOKEN_SHA256 || undefined;
delete process.env.YUKII_GATEWAY_TOKEN_SHA256;
if (gatewayTokenHash && !/^[a-f0-9]{64}$/.test(gatewayTokenHash)) throw Error('INVALID_GATEWAY_TOKEN_HASH');
const directOrigin = process.env.YUKII_MOBILE_ORIGIN;
const mobile = !!directOrigin || pair || process.argv.includes('--mobile');
const origin = directOrigin ?? process.env.YUKII_RELAY_URL ?? '';
const token = process.env.YUKII_RELAY_TOKEN ?? '';
delete process.env.YUKII_RELAY_TOKEN;
if (directOrigin && (process.env.YUKII_RELAY_URL || token)) throw Error('AMBIGUOUS_MOBILE_CONFIG');
if (mobile && !directOrigin && (!origin || !token)) throw Error('MISSING_RELAY_CONFIG');

let nodes: ReturnType<typeof nodeListener> | undefined;
const gateway = await startGateway({
  container: process.argv.includes('--container'),
  db: process.env.YUKII_DB,
  catalogDB: process.env.YUKII_CATALOG_DB,
  hostPort: Number(process.env.PORT ?? 4330),
  webPort: Number(process.env.WEB_PORT ?? 4341),
  catalogPort: Number(process.env.CATALOG_PORT ?? 4332),
  nodePreview:(node,path,proof,part)=>nodes?.rpc.preview(node,path,proof,part)??Promise.reject(Error('PREVIEW_UNAVAILABLE')),
  onLaunch: child=>serveNodeCalls(child,()=>nodes?.rpc),
  onRestart: attempt => console.error('Restarting runtime, attempt', attempt),
  onExhausted: () => console.error('Runtime unavailable. Restart Gateway after fixing the error.'),
});
console.log('YukiiBuddy: ' + gateway.url);

let listener: ReturnType<typeof createRelay> | undefined;
let store: Store | undefined;
let relay: ReturnType<typeof connectRelay>;
let invitation: string | undefined;
let expiry: NodeJS.Timeout | undefined;
function clearInvite() {
  clearTimeout(expiry);
  if (invitation) rmSync(invitation,{recursive:true,force:true});
  invitation = undefined;
}
function stop() {
  nodes?.stop();
  listener?.close();
  listener?.closeAllConnections();
  relay?.stop();
  gateway.stop();
  store?.close();
  clearInvite();
}
try {
  if (mobile) {
    store = new Store(gateway.db);
    if (directOrigin) {
      const db = store;
      nodes = nodeListener(db.db,origin);
      listener = createRelay({
        upgradeNode: nodes.upgrade,
        origin,
        cert: readFileSync(process.env.YUKII_MOBILE_CERT ?? ''),
        key: readFileSync(process.env.YUKII_MOBILE_KEY ?? ''),
        direct(respond: (data:object) => void) {
          relay = directPhone(db,origin,gateway.url,respond,gatewayTokenHash);
          return relay.receive;
        }
      });
      listener.listen(Number(process.env.YUKII_MOBILE_LISTEN_PORT || new URL(origin).port || 443), process.env.YUKII_MOBILE_BIND ?? '127.0.0.1');
      await once(listener,'listening');
    } else {
      relay = connectRelay(store,origin,token,undefined,undefined,gateway.url);
    }
    if (!relay) throw Error('MISSING_RELAY_CONFIG');
    const devices = relay;
    const db = store;
    function invite(workspace: boolean) {
      clearInvite();
      // Never put the one-time link in stdout, process arguments or workspace files.
      if(workspace)console.error('仅供本人设备。配对可访问同步项目文件、审批工具请求，并使用节点已授权的电脑操控。');
      const {code} = devices.manage(workspace ? 'myPhone' : 'multi',db.createSession(),'');
      if (!code) throw Error('INVITE_FAILED');
      invitation = mkdtempSync(join(tmpdir(),'buddy-pair-'));
      const file = join(invitation,'link');
      writeFileSync(file,origin + '/#' + code,{mode:0o600,flag:'wx'});
      expiry = setTimeout(clearInvite,300000);
      console.log('Pairing file (5 min): ' + file);
    }
    if (directOrigin && process.platform !== 'win32') process.on('SIGUSR2',()=>invite(true));
    if (pair) invite(workspacePair);
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
} catch (error) {
  stop();
  throw error;
}
