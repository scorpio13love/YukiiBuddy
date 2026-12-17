import '../packages/host/src/private-logs.cjs';
import { operator } from '../apps/catalog-service/src/operator.ts';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
const path = process.env.YUKII_CATALOG_DB ?? '.local/catalog.sqlite';
mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
const secret = process.env.YUKII_CATALOG_ADMIN_TOKEN;
if (!secret || secret === process.env.YUKII_CATALOG_TOKEN) throw Error('请配置独立管理凭据');
operator(path, secret, process.env.YUKII_CATALOG_SIGNING_KEY).listen(4333, '127.0.0.1', () =>
  console.log('http://127.0.0.1:4333'),
);
