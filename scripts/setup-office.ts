import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { distribution } from '../packages/builtin-tools/src/office-python.ts';

if (process.platform !== 'darwin') throw Error('Requires macOS');
const dir = resolve(import.meta.dirname, '../.local/office-dist');
const root = join(dir, distribution);
const python = join(root, 'bin/python3');
const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: 'inherit' });
run('uv', ['python', 'install', '3.12.13', '--install-dir', dir, '--no-bin', '--no-registry']);
run('uv', [
  'pip',
  'install',
  '--python',
  python,
  '--break-system-packages',
  '--only-binary',
  ':all:',
  'python-pptx==1.0.2',
  'pypdf==6.14.2',
  'pypdfium2==5.10.1',
  'python-docx==1.2.0',
  'openpyxl==3.1.5',
  'et-xmlfile==2.0.0',
  'lxml==6.2.1',
  'pillow==13.0.0',
  'typing-extensions==4.16.0',
  'xlsxwriter==3.3.6',
]);
// macOS mimetypes discovers Apache settings outside the sandbox. Use Python's built-in MIME table.
writeFileSync(
  join(root, 'lib/python3.12/site-packages/sitecustomize.py'),
  'import mimetypes\nmimetypes.knownfiles = []\n',
);
run(python, ['-IB', '-c', 'import pptx, docx, openpyxl, PIL.Image, pypdf, pypdfium2']);
writeFileSync(join(root, '.ready'), '1');
