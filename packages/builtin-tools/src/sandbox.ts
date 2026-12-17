import { officeRoot } from './office-python.ts';
import { windowsSandbox, windowsProfile, windowsReady } from './windows-sandbox.ts';
import { existsSync, realpathSync } from 'node:fs';
import { linuxCommand, linuxProfile } from './linux-sandbox.ts';
export const sandboxProfile =
  process.platform === 'win32' && windowsReady(process.env.YUKII_WINDOWS_BASH_IMAGE)
    ? windowsProfile
    : process.platform === 'linux'
      ? linuxProfile
      : process.platform === 'darwin'
        ? 'macos-seatbelt-v1'
        : 'unavailable';
/** Fail closed: no unsandboxed fallback or model-controlled profile overrides. */
export function sandboxCommand(root: string, command: string) {
  if (process.platform === 'win32')
    return windowsSandbox(realpathSync(root), process.env.YUKII_WINDOWS_BASH_IMAGE);
  if (process.platform === 'linux') return linuxCommand(root, command);
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec'))
    throw Error('SANDBOX_UNAVAILABLE');
  const path = JSON.stringify(realpathSync(root));
  const profile = `(version 1)
(deny default)
(allow process-fork)
(allow process-exec)
(allow signal (target same-sandbox))
(allow sysctl-read)
(allow file-read-metadata)
(allow file-map-executable (subpath "/System") (subpath "/usr/lib") (subpath "/bin") (subpath "/usr/bin") (subpath "/sbin") (subpath "/usr/sbin") (subpath ${path}))
${officeRoot ? '(allow file-read* file-map-executable (subpath ' + JSON.stringify(officeRoot) + '))' : ''}
(allow file-read* (literal "/"))
(allow file-read* (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/bin") (subpath "/usr/bin") (subpath "/sbin") (subpath "/usr/sbin") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random"))
(allow file-read* file-write* (subpath ${path}))
(allow file-write-data (literal "/dev/null"))
${officeRoot ? '(deny file-write* (subpath ' + JSON.stringify(officeRoot) + '))' : ''}
(deny network*)
(deny mach-lookup)
(deny process-info*)
`;
  return {
    file: '/usr/bin/sandbox-exec',
    args: ['-p', profile, '/bin/bash', '--noprofile', '--norc', '-c', command],
    profile: sandboxProfile,
  };
}
