import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual, createHash } from 'node:crypto';
import { Repository } from '../../../packages/catalog/src/repository.ts';
// Distribution credentials cannot publish releases.
export function createCatalogServer(
  path: string,
  token: string,
  accounts: Record<string, string> = process.env.YUKII_CATALOG_ACCOUNTS
    ? JSON.parse(readFileSync(process.env.YUKII_CATALOG_ACCOUNTS, 'utf8'))
    : {},
) {
  if (token.length < 24) throw new Error('CATALOG_TOKEN_REQUIRED');
  const repository = new Repository(path);
  const identities = new Map(
    Object.entries(accounts).map(([name, hash]) => {
      if (!/^[a-f0-9]{64}$/.test(hash) || !name.trim() || name.length > 64) throw Error('INVALID_ACCOUNT');
      return [hash, name];
    }),
  );
  if (
    identities.size !== Object.keys(accounts).length ||
    identities.has(createHash('sha256').update(token).digest('hex'))
  )
    throw Error('DUPLICATE_ACCOUNT_CREDENTIAL');
  const server = createServer((req, res) => {
    const a = Buffer.from(req.headers.authorization ?? ''),
      b = Buffer.from(`Bearer ${token}`);
    const auth = req.headers.authorization ?? '';
    const account =
      auth.startsWith('Bearer ') && auth.length >= 31
        ? identities.get(createHash('sha256').update(auth.slice(7)).digest('hex'))
        : undefined;
    if (!account && (a.length !== b.length || !timingSafeEqual(a, b))) {
      res.writeHead(401).end();
      return;
    }
    const json = (data: unknown, status = 200) =>
      res
        .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        .end(JSON.stringify(data));
    if (account && req.url?.startsWith('/favorites/')) {
      const m = req.url.match(/^\/favorites\/([a-z][a-z0-9.-]{0,63})\/(\d+\.\d+\.\d+)$/);
      if (m && ['PUT', 'DELETE'].includes(req.method ?? '')) {
        try {
          if (req.method === 'PUT') {
            repository.detail(m[1], m[2]);
            repository.db.prepare('INSERT OR IGNORE INTO favorites VALUES(?,?,?)').run(account, m[1], m[2]);
          } else
            repository.db
              .prepare('DELETE FROM favorites WHERE account=? AND id=? AND version=?')
              .run(account, m[1], m[2]);
          json({ saved: true });
        } catch {
          json({ error: 'UNAVAILABLE' }, 409);
        }
        return;
      }
    }
    if (req.method !== 'GET') {
      json({ error: 'READ_ONLY' }, 405);
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (url.pathname === '/items') {
        const page = repository.list({
          q: url.searchParams.get('q') ?? '',
          category: url.searchParams.get('category') ?? '',
          offset: Number(url.searchParams.get('offset') ?? 0),
          limit: Number(url.searchParams.get('limit') ?? 24),
        });
        if (account)
          for (const item of page.items)
            item.added = !!repository.db
              .prepare('SELECT 1 FROM favorites WHERE account=? AND id=? AND version=?')
              .get(account, item.id, item.version);
        json({ ...page, account });
        return;
      }
      const match = url.pathname.match(/^\/releases\/([a-z][a-z0-9.-]{0,63})\/(\d+\.\d+\.\d+)(\/package)?$/);
      if (match) {
        if (match[3]) {
          res
            .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
            .end(repository.body(match[1], match[2]));
        } else json(repository.detail(match[1], match[2]));
        return;
      }
      json({ error: 'NOT_FOUND' }, 404);
    } catch (e) {
      json(
        { error: e instanceof Error && e.message === 'RELEASE_NOT_FOUND' ? 'NOT_FOUND' : 'INVALID_QUERY' },
        e instanceof Error && e.message === 'RELEASE_NOT_FOUND' ? 404 : 400,
      );
    }
  });
  server.on('close', () => repository.close());
  return server;
}
