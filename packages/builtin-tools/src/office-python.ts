import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Resolve from the application, never from a project, command or user PATH.
export const distribution =
  'cpython-3.12.13-macos-' + (process.arch === 'arm64' ? 'aarch64' : 'x86_64') + '-none';
const base = resolve(import.meta.dirname, '../../../.local/office-dist', distribution);
export const officeRoot =
  process.platform === 'darwin' && existsSync(join(base, '.ready')) ? realpathSync(base) : undefined;
export const officePython = officeRoot && join(officeRoot, 'bin/python3');
