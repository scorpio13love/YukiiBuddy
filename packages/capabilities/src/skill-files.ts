import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Files } from '../../builtin-tools/src/index.ts';
import { ToolError, type Tool } from '../../harness/src/index.ts';
import type { Manifest } from './loader.ts';

export type SkillFile = { path: string; base64: string };
export const maxSkillBytes = 4 * 1024 * 1024;

export function validateSkillPath(path: string) {
  const parts = path.split('/');
  if (
    path.length > 240 ||
    parts.length > 12 ||
    (path !== 'SKILL.md' && (!['scripts', 'references', 'assets'].includes(parts[0]) || parts.length < 2)) ||
    parts.some((p) => !p || p.startsWith('.') || /[\\:\x00-\x1f]|[ .]$|\.(pem|key|p8|p12|env)$/i.test(p))
  )
    throw Error('INVALID_SKILL_PATH');
}

export function validateSkillFiles(files: SkillFile[]) {
  if (!Array.isArray(files) || !files.length || files.length > 128) throw Error('INVALID_SKILL_FILES');
  let total = 0;
  const paths = new Set<string>();
  for (const file of files) {
    if (
      !file ||
      typeof file.path !== 'string' ||
      typeof file.base64 !== 'string' ||
      Object.keys(file).length !== 2
    )
      throw Error('INVALID_SKILL_FILES');
    validateSkillPath(file.path);
    const key = file.path.normalize().toLowerCase();
    const bytes = Buffer.from(file.base64, 'base64');
    total += bytes.length;
    if (paths.has(key) || bytes.toString('base64') !== file.base64 || total > maxSkillBytes)
      throw Error('INVALID_SKILL_FILES');
    paths.add(key);
  }
  if (!files.some((f) => f.path === 'SKILL.md')) throw Error('MISSING_SKILL_MD');
}

// Only the selected, frozen package can supply bytes. Extraction never runs a script.
export function skillFilesTools(
  root: string,
  manifests: Manifest[],
  active: string[],
  changed: () => void,
): Tool[] {
  const selected = manifests.filter((m) => m.files && active.includes(m.id + '@' + m.version));
  if (!selected.length) return [];
  const keys = selected.map((m) => m.id + '@' + m.version);
  return [
    {
      name: 'skill_unpack',
      description:
        'Copy a selected skill including SKILL.md, scripts, references and assets to a new private subfolder of this workspace. Returns a relative directory and file list. Read files or use sandboxed Bash separately. Never executes code.',
      parameters: {
        type: 'object',
        properties: { skill: { type: 'string', enum: keys } },
        required: ['skill'],
        additionalProperties: false,
      },
      validate: (v) =>
        !!v &&
        typeof v === 'object' &&
        'skill' in v &&
        typeof v.skill === 'string' &&
        Object.keys(v).length === 1 &&
        keys.includes(v.skill),
      async execute(v, signal) {
        signal.throwIfAborted();
        const files = selected[keys.indexOf(v.skill)]?.files;
        if (!files) throw new ToolError('SKILL_NOT_SELECTED');
        validateSkillFiles(files);
        const workspace = new Files(root);
        const directory = basename(mkdtempSync(join(workspace.root, '.yukii-skill-')));
        for (const file of files) {
          const path = join(directory, file.path);
          mkdirSync(dirname(workspace.path(path)), { recursive: true, mode: 0o700 });
          writeFileSync(workspace.path(path), Buffer.from(file.base64, 'base64'), {
            flag: 'wx',
            mode: 0o600,
          });
        }
        changed();
        return { directory, files: files.map((f) => f.path) };
      },
    },
  ];
}
