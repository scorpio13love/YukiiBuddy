import { closeSync, constants, fchmodSync, fstatSync, mkdirSync, openSync } from 'node:fs';

// Only the application's default directory. Never chmod a custom DB parent.
export function ensureLocalDirectory() {
  mkdirSync('.local', { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  const fd = openSync('.local', constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const { mode, uid } = fstatSync(fd);
    if (uid !== process.getuid!()) throw Error('INVALID_DATA_OWNER');
    if (mode & 0o077) fchmodSync(fd, mode & 0o700);
  } finally {
    closeSync(fd);
  }
}
