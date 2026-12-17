import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { publishGroup } from '../../capabilities/src/publication.ts';
import { signedBytes } from './repository.ts';
import type { DatabaseSync } from 'node:sqlite';
import { loadRegistry, parseManifest, type Manifest } from '../../capabilities/src/loader.ts';
import { CapabilityRegistry } from '../../capabilities/src/index.ts';
import { digest, presentation } from './repository.ts';
export type CatalogConnection = { url: string; token: string; publicKey?: string };
export class CatalogClient {
  private base: URL;
  private token: string;
  private key;
  private cache?: DatabaseSync;
  private scope: string;
  constructor(config: CatalogConnection, cache?: DatabaseSync) {
    this.base = new URL(config.url);
    const pem =
      config.publicKey ??
      (process.env.YUKII_CATALOG_PUBLIC_KEY
        ? readFileSync(process.env.YUKII_CATALOG_PUBLIC_KEY, 'utf8')
        : undefined);
    if (pem) {
      this.key = createPublicKey(pem);
      if (this.key.asymmetricKeyType !== 'ed25519') throw Error('INVALID_PUBLIC_KEY');
    }
    this.scope = digest(JSON.stringify([this.base.origin, config.token, pem]));
    this.cache = cache;
    cache?.exec(
      'CREATE TABLE IF NOT EXISTS catalog_cache(k TEXT PRIMARY KEY,body TEXT,updated INTEGER,scope TEXT)',
    );
    this.token = config.token;
    if (
      this.base.username ||
      this.base.password ||
      this.base.search ||
      this.base.hash ||
      this.base.pathname !== '/' ||
      !(
        this.base.protocol === 'https:' ||
        (this.base.protocol === 'http:' && this.base.hostname === '127.0.0.1')
      ) ||
      this.token.length < 24
    )
      throw new Error('INVALID_CATALOG_CONNECTION');
  }
  private async read(path: string, limit = 524288, method = 'GET') {
    const r = await fetch(new URL(path, this.base), {
      method,
      headers: { authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    }).catch(() => {
      throw Error('CATALOG_OFFLINE');
    });
    if (!r.ok) {
      await r.body?.cancel();
      throw new Error(r.status >= 500 ? 'CATALOG_OFFLINE' : 'CATALOG_UNAVAILABLE');
    }
    const reader = r.body?.getReader();
    if (!reader) throw new Error('CATALOG_EMPTY');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) throw new Error('CATALOG_TOO_LARGE');
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  private item(value: any) {
    if (
      !value ||
      !/^([a-z][a-z0-9.-]{0,63})$/.test(value.id) ||
      !/^\d+\.\d+\.\d+$/.test(value.version) ||
      !/^[a-f0-9]{64}$/.test(value.sha256) ||
      !['skill', 'bundle', 'workbench', 'plugin'].includes(value.kind)
    )
      throw new Error('INVALID_CATALOG_ITEM');
    const ref = parseManifest({
      id: value.id,
      version: value.version,
      kind: value.kind,
      dependencies: value.dependencies,
    });
    if (
      this.key &&
      (!value.signature ||
        !verify(null, signedBytes(value), this.key, Buffer.from(value.signature, 'base64')))
    )
      throw Error('PACKAGE_SIGNATURE');
    return {
      featured: typeof value.featured === 'string' ? value.featured.slice(0, 80) : undefined,
      added: !!value.added,
      ...presentation(value),
      id: ref.id,
      version: ref.version,
      kind: ref.kind,
      dependencies: ref.dependencies ?? [],
      sha256: value.sha256,
      source: 'repository',
      scripted: value.scripted === true,
      permissions:
        value.scripted === true
          ? ['运行本机隔离脚本，仅处理传入内容，无法联网或访问工作目录']
          : ['按需使用对话与已保存的文字资料；不会自动授权外部账号'],
    };
  }
  async list(query = '') {
    const params = new URLSearchParams(query);
    if (!params.get('q')) params.delete('q');
    const key = digest(this.scope + params.toString());
    let body: string, cachedAt: number | undefined;
    try {
      body = await this.read('/items?' + query);
    } catch (e) {
      if (!(
        e instanceof TypeError ||
        ['TimeoutError', 'AbortError'].includes(e.name) ||
        e.message === 'CATALOG_OFFLINE'
      ))
        throw e;
      const row = this.cache?.prepare('SELECT * FROM catalog_cache WHERE k=?').get(key);
      if (!row) throw Error('CATALOG_OFFLINE');
      body = String(row.body);
      cachedAt = Number(row.updated);
    }
    const raw = JSON.parse(body);
    if (
      !Array.isArray(raw.items) ||
      raw.items.length > 100 ||
      !Number.isSafeInteger(raw.total) ||
      raw.total < 0
    )
      throw Error('INVALID_CATALOG_PAGE');
    const items = raw.items.map((v: any) => this.item(v));
    if (!cachedAt && this.cache) {
      this.cache
        .prepare('INSERT OR REPLACE INTO catalog_cache VALUES(?,?,?,?)')
        .run(key, body, Date.now(), this.scope);
      this.cache.exec(
        'DELETE FROM catalog_cache WHERE k IN (SELECT k FROM catalog_cache ORDER BY updated DESC LIMIT -1 OFFSET 32)',
      );
    }
    return {
      items,
      total: raw.total,
      cachedAt,
      account: typeof raw.account === 'string' ? raw.account : undefined,
      trust: this.key ? 'signed' : this.base.hostname === '127.0.0.1' ? 'local' : 'untrusted',
    };
  }
  async favorite(id: string, version: string, added: boolean) {
    parseManifest({ id, version, kind: 'skill' });
    await this.read('/favorites/' + id + '/' + version, 1024, added ? 'PUT' : 'DELETE');
    if (this.cache) {
      for (const row of this.cache
        .prepare('SELECT k,body FROM catalog_cache WHERE scope=?')
        .all(this.scope)) {
        const page = JSON.parse(String(row.body));
        for (const item of page.items) if (item.id === id && item.version === version) item.added = added;
        this.cache.prepare('UPDATE catalog_cache SET body=? WHERE k=?').run(JSON.stringify(page), row.k);
      }
    }
  }
  async detail(id: string, version: string) {
    parseManifest({ id, version, kind: 'skill' });
    const item = this.item(JSON.parse(await this.read(`/releases/${id}/${version}`)));
    if (item.id !== id || item.version !== version) throw new Error('RELEASE_ID_MISMATCH');
    return item;
  }
  async install(
    id: string,
    version: string,
    directory: string,
    progress: (phase: string, count: number) => void = () => {},
  ) {
    if (!this.key && this.base.hostname !== '127.0.0.1') throw Error('PACKAGE_SIGNATURE');
    const local = loadRegistry([], directory),
      available = new Map(local.manifests.map((m) => [`${m.id}@${m.version}`, m]));
    const staging = new Map<string, Manifest>(),
      hashes = new Map<string, string>(),
      active = new Set<string>();
    const visit = async (ref: { id: string; version: string }) => {
      const key = `${ref.id}@${ref.version}`;
      if (active.has(key)) throw new Error('PACKAGE_CYCLE');
      if (staging.has(key)) return;
      if (staging.size + active.size >= 32) throw new Error('PACKAGE_GRAPH_TOO_LARGE');
      active.add(key);
      progress('download', hashes.size + active.size);
      const detail = await this.detail(ref.id, ref.version);
      const body = await this.read(`/releases/${ref.id}/${ref.version}/package`, 16384);
      progress('verify', hashes.size + active.size);
      if (digest(body) !== detail.sha256) throw new Error('PACKAGE_INTEGRITY');
      const m = parseManifest(JSON.parse(body));
      if (
        m.id !== ref.id ||
        m.version !== ref.version ||
        m.kind !== detail.kind ||
        JSON.stringify(m.dependencies ?? []) !== JSON.stringify(detail.dependencies)
      )
        throw new Error('PACKAGE_ID_MISMATCH');
      const old = available.get(key);
      if (old && JSON.stringify(old) !== JSON.stringify(m)) throw new Error('LOCAL_VERSION_CONFLICT');
      for (const dep of m.dependencies ?? []) await visit(dep);
      active.delete(key);
      staging.set(key, m);
      hashes.set(key, detail.sha256);
    };
    await visit({ id, version });
    // Validate the whole graph before publishing any file to the Runtime's watched directory.
    const registry = new CapabilityRegistry();
    for (const m of staging.values()) registry.register(m);
    registry.resolve([{ id, version }]);
    progress('publish', staging.size);
    const current = loadRegistry([], directory);
    const fresh: Manifest[] = [];
    const results = Array.from(staging, ([key, m]) => {
      const old = current.manifests.find((p) => p.id === m.id && p.version === m.version);
      if (old && JSON.stringify(old) !== JSON.stringify(m)) throw Error('LOCAL_VERSION_CONFLICT');
      if (!old) fresh.push(m);
      return {
        id: m.id,
        version: m.version,
        status: old ? 'already_available' : 'installed',
        sha256: hashes.get(key)!,
      };
    });
    publishGroup(directory, fresh);
    return { items: results };
  }
}
