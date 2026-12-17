import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { importManifest } from './loader.ts';
import { maxSkillBytes, validateSkillPath, type SkillFile } from './skill-files.ts';

// Local administrator import only. The HTTP API never accepts a host directory.
export function importSkill(root: string, directory?: string, version?: string) {
  if (!lstatSync(root).isDirectory()) throw Error('INVALID_SKILL_DIRECTORY');
  const files: SkillFile[] = [];
  let remaining = maxSkillBytes;
  function collect(path: string) {
    const full = join(root, path);
    const stat = lstatSync(full);
    if (
      (path === 'SKILL.md' && !stat.isFile()) ||
      (!path.includes('/') && path !== 'SKILL.md' && !stat.isDirectory())
    )
      throw Error('INVALID_SKILL_FILE');
    if (stat.isDirectory()) {
      if (path.split('/').length >= 12) throw Error('INVALID_SKILL_PATH');
      for (const name of readdirSync(full)) {
        if (name.startsWith('.') || name === '__pycache__') continue;
        collect(path + '/' + name);
      }
      return;
    }
    validateSkillPath(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining || files.length >= 128)
      throw Error('INVALID_SKILL_FILE');
    remaining -= stat.size;
    files.push({ path, base64: readFileSync(full).toString('base64') });
  }
  collect('SKILL.md');
  const text = Buffer.from(files[0].base64, 'base64')
    .toString('utf8')
    .replace(/^\uFEFF/, '');
  const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!header || header[1].length > 16384) throw Error('INVALID_SKILL_HEADER');
  const meta = parse(header[1], { maxAliasCount: 0, prettyErrors: false });
  const instructions = text.slice(header[0].length).trim();
  if (!instructions || typeof meta?.description !== 'string' || !meta.description.trim())
    throw Error('INVALID_SKILL_HEADER');
  for (const name of readdirSync(root)) if (['scripts', 'references', 'assets'].includes(name)) collect(name);
  return importManifest(
    {
      kind: 'skill',
      id: meta.name,
      title: meta.title ?? meta.name,
      description: meta.description.trim().slice(0, 300),
      instructions,
      version: String(version ?? meta.version ?? meta.metadata?.version ?? '1.0.0'),
      files,
    },
    directory,
  );
}
