import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Repository } from '../../../packages/catalog/src/repository.ts';

// Separate loopback-only process. Never expose operator actions on the distribution server.
export function operator(path: string, secret: string, keyPath?: string) {
  if (!secret || secret.length < 24) throw Error('设置独立的 YUKII_CATALOG_ADMIN_TOKEN（至少 24 字符）');
  const repo = new Repository(path, keyPath);
  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    if (req.headers.host !== host) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === 'GET' && (req.url === '/' || req.url === '/operator.js')) {
      const js = req.url !== '/';
      res.setHeader('Content-Type', js ? 'text/javascript;charset=utf-8' : 'text/html;charset=utf-8');
      res.end(readFileSync(new URL(js ? './operator.js' : './operator.html', import.meta.url)));
      return;
    }
    const a = Buffer.from(req.headers.authorization ?? ''),
      b = Buffer.from('Bearer ' + secret);
    if (
      req.method !== 'POST' ||
      req.url !== '/manage' ||
      req.headers.origin !== 'http://' + host ||
      a.length !== b.length ||
      !timingSafeEqual(a, b)
    ) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    try {
      const chunks: Buffer[] = [];
      let count = 0;
      for await (const chunk of req) {
        count += chunk.length;
        if (count > 65536) throw Error();
        chunks.push(chunk);
      }
      const { action, manifest, copy, id, version, caption } = JSON.parse(Buffer.concat(chunks).toString());
      if (action === 'publish') repo.publish(manifest, copy);
      else if (action === 'withdraw') {
        repo.detail(id, version);
        repo.withdraw(id, version);
      } else if (action === 'feature') {
        repo.detail(id, version);
        if (typeof caption !== 'string' || caption.length > 80) throw Error();
        if (caption.trim())
          repo.db.prepare('INSERT OR REPLACE INTO highlights VALUES(?,?)').run(id, caption.trim());
        else repo.db.prepare('DELETE FROM highlights WHERE id=?').run(id);
      } else if (action !== 'list') throw Error();
      const items = repo.db
        .prepare('SELECT id,version FROM releases WHERE withdrawn=0 ORDER BY rowid DESC')
        .all()
        .map((r) => {
          const p = repo.detail(String(r.id), String(r.version));
          return {
            id: p.id,
            version: p.version,
            title: p.title,
            featured: p.featured,
            signed: !!p.signature,
          };
        });
      res.end(JSON.stringify({ items }));
    } catch {
      res.writeHead(400).end('{"error":"INVALID_RELEASE"}');
    }
  });
  server.on('close', () => repo.close());
  return server;
}
