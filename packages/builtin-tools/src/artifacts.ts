import { lstatSync, opendirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

// Metadata only. An incomplete baseline could make old documents look new.
function snapshot(root: string) {
  const files = new Map<string, string>();
  let remaining = 5000;
  function scan(relative: string, depth: number) {
    const folder = join(root, relative);
    if (realpathSync(folder) !== folder) throw Error('workspace changed');
    const dir = opendirSync(folder);
    try {
      for (let entry; (entry = dir.readSync()); ) {
        if (--remaining < 0) throw Error('scan limit');
        const name = entry.name;
        if (/^[.~]|[\\\x00-\x1f]/.test(name) || name === 'node_modules') continue;
        const path = relative ? relative + '/' + name : name;
        if (entry.isDirectory() && depth < 6) scan(path, depth + 1);
        if (!entry.isFile() || !/\.(xlsx|pptx|docx|pdf|md|csv|txt|tsv|png|jpe?g)$/i.test(name)) continue;
        const stat = lstatSync(join(root, path), { bigint: true });
        if (stat.isFile() && stat.nlink === 1n)
          files.set(path, [stat.ino, stat.size, stat.mtimeNs].join(':'));
      }
    } finally {
      dir.closeSync();
    }
  }
  try {
    scan('', 0);
    return files;
  } catch {
    return undefined;
  }
}

export function trackArtifacts(root: string) {
  const before = snapshot(root);
  return () => {
    const paths: string[] = [];
    if (before) {
      for (const [path, stamp] of snapshot(root) ?? []) {
        if (before.get(path) === stamp) continue;
        if (JSON.stringify([...paths, path]).length > 2000) continue;
        paths.push(path);
        if (paths.length === 20) break;
      }
    }
    return paths.length ? JSON.stringify(paths) : null;
  };
}
