import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../.local/dsv41/', import.meta.url));
const revision = '314113f8a7dadb388215396ba5fbee2c610a04d6';
const files = {
  'encoding.py': '13231c592e958fb39e2af6001dae69d90e7a36b265702b9b390236fb387599e2',
  'tokenizer.json': 'c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b',
  LICENSE: 'f2c6c602815669d292889e5be8c802f2ed950653b77999b1584e8e6aed25d040',
};

export function tokenizerAssets(destination) {
  const assets = [];
  for (const [name, expected] of Object.entries(files)) {
    let data;
    try {
      data = readFileSync(join(root, name));
    } catch {
      if (destination) return false;
    }
    const valid = () => data && createHash('sha256').update(data).digest('hex') === expected;
    if (!valid() && !destination) {
      const url =
        'https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash/resolve/' +
        revision +
        '/' +
        (name === 'encoding.py' ? 'encoding/' : '') +
        name;
      data = execFileSync(
        'curl',
        ['-q', '--proto', '=https', '--proto-redir', '=https', '-fsSL', '--max-time', '120', url],
        { maxBuffer: 10000000 },
      );
    }
    if (!valid()) throw Error('Invalid DeepSeek tokenizer asset ' + name);
    assets.push([name, data]);
  }
  const dir = destination ? join(destination, '.local/dsv41') : root;
  mkdirSync(dir, { recursive: true });
  for (const [name, data] of assets) {
    const file = join(dir, name);
    writeFileSync(file + '.' + process.pid, data, { flag: 'wx' });
    renameSync(file + '.' + process.pid, file);
  }
  return true;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  tokenizerAssets();
  console.log('Verified DeepSeek V4.1 Flash assets', revision);
}
