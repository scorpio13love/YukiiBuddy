import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash, sign, createPrivateKey } from 'node:crypto';
import { parseManifest } from '../../capabilities/src/loader.ts';
export const digest = (body: string) => createHash('sha256').update(body).digest('hex');
export type Presentation = {
  title: string;
  description: string;
  category: string;
  audience: string;
  examples: string[];
  outcome: string;
  publisher: string;
};
export function presentation(value: unknown): Presentation {
  const p = value as Presentation;
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('INVALID_PRESENTATION');
  for (const k of ['title', 'description', 'category', 'audience', 'outcome', 'publisher'] as const)
    if (typeof p[k] !== 'string' || !p[k].trim() || p[k].length > (k === 'title' ? 80 : 500))
      throw new Error('INVALID_PRESENTATION');
  if (
    !Array.isArray(p.examples) ||
    p.examples.length > 8 ||
    p.examples.some((s) => typeof s !== 'string' || s.length > 1000)
  )
    throw new Error('INVALID_PRESENTATION');
  return {
    title: p.title,
    description: p.description,
    category: p.category,
    audience: p.audience,
    outcome: p.outcome,
    publisher: p.publisher,
    examples: [...p.examples],
  };
}
export function signedBytes(p: any) {
  return Buffer.from(
    JSON.stringify([
      'yukii.release.v1',
      p.id,
      p.version,
      p.kind,
      p.sha256,
      presentation(p),
      p.dependencies ?? [],
      !!p.scripted,
    ]),
  );
}
/** Immutable release storage, independent of the executing computer and its credentials. */
export class Repository {
  db: DatabaseSync;
  private key;
  constructor(path: string, keyPath?: string) {
    if (keyPath) {
      this.key = createPrivateKey(readFileSync(keyPath));
      if (this.key.asymmetricKeyType !== 'ed25519') throw Error('INVALID_SIGNER');
    }
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS favorites(account TEXT,id TEXT,version TEXT,PRIMARY KEY(account,id,version));
 CREATE TABLE IF NOT EXISTS signatures(id TEXT,version TEXT,signature TEXT,PRIMARY KEY(id,version));
 CREATE TABLE IF NOT EXISTS highlights(id TEXT PRIMARY KEY,caption TEXT);
 CREATE TABLE IF NOT EXISTS releases(id TEXT,version TEXT,kind TEXT,metadata TEXT,body TEXT,sha256 TEXT,withdrawn INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(id,version));`);
  }
  publish(value: unknown, copy: unknown) {
    const m = parseManifest(value),
      p = presentation(copy),
      body = JSON.stringify(m);
    if (Buffer.byteLength(body) > 16384) throw new Error('PACKAGE_TOO_LARGE');
    const sha256 = digest(body),
      old = this.db
        .prepare('SELECT body,metadata FROM releases WHERE id=? AND version=?')
        .get(m.id, m.version);
    if (old) {
      if (old.body !== body || old.metadata !== JSON.stringify(p)) throw new Error('IMMUTABLE_RELEASE');
      return this.detail(m.id, m.version);
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare('INSERT INTO releases(id,version,kind,metadata,body,sha256) VALUES(?,?,?,?,?,?)')
        .run(m.id, m.version, m.kind, JSON.stringify(p), body, sha256);
      if (this.key)
        this.db
          .prepare('INSERT INTO signatures VALUES(?,?,?)')
          .run(
            m.id,
            m.version,
            sign(null, signedBytes(this.detail(m.id, m.version)), this.key).toString('base64'),
          );
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return this.detail(m.id, m.version);
  }
  list({
    q = '',
    category = '',
    offset = 0,
    limit = 24,
  }: { q?: string; category?: string; offset?: number; limit?: number } = {}) {
    if (
      q.length > 200 ||
      category.length > 100 ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new Error('INVALID_QUERY');
    const rows = this.db
      .prepare(
        'SELECT id,version FROM releases WHERE withdrawn=0 ORDER BY EXISTS(SELECT 1 FROM highlights h WHERE h.id=releases.id) DESC,rowid DESC',
      )
      .all();
    const all = rows.map((r) => this.detail(r.id as string, r.version as string));
    const items = all.filter(
      (p) =>
        (!category || p.category === category) &&
        `${p.title} ${p.description} ${p.audience}`.toLowerCase().includes(q.toLowerCase()),
    );
    return {
      items: items.slice(offset, offset + limit),
      total: items.length,
      offset,
      limit,
      categories: [...new Set(all.map((p) => p.category))],
    };
  }
  detail(id: string, version: string) {
    const r = this.db
      .prepare('SELECT * FROM releases WHERE id=? AND version=? AND withdrawn=0')
      .get(id, version);
    if (!r) throw new Error('RELEASE_NOT_FOUND');
    const m = JSON.parse(r.body as string);
    const signature = this.db
      .prepare('SELECT signature FROM signatures WHERE id=? AND version=?')
      .get(id, version)?.signature;
    const featured = this.db.prepare('SELECT caption FROM highlights WHERE id=?').get(id)?.caption;
    return {
      signature,
      featured,
      id,
      version,
      kind: r.kind,
      ...JSON.parse(r.metadata as string),
      sha256: r.sha256,
      dependencies: m.dependencies ?? [],
      scripted: !!m.script,
      permissions: ['按需使用对话与已保存的文字资料；不会自动授权外部账号'],
      source: 'repository',
    };
  }
  body(id: string, version: string) {
    this.detail(id, version);
    return this.db.prepare('SELECT body FROM releases WHERE id=? AND version=?').get(id, version)!
      .body as string;
  }
  withdraw(id: string, version: string) {
    this.db.prepare('UPDATE releases SET withdrawn=1 WHERE id=? AND version=?').run(id, version);
  }
  close() {
    this.db.close();
  }
}
