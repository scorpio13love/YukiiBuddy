import { existsSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export const linuxProfile = 'linux-bubblewrap-v1';
const binary = '/usr/bin/bwrap';

// A fixed mount point keeps host directory names out of the child environment.
// Never bind /, /home, /run or the host's process table into the sandbox.
export function linuxArguments(root: string, command: string) {
  const mounts = ['/usr/bin', '/usr/lib', '/usr/lib64', '/bin', '/lib', '/lib64'].flatMap((path) => [
    '--ro-bind-try',
    path,
    path,
  ]);
  return [
    '--unshare-user',
    '--disable-userns',
    '--unshare-ipc',
    '--unshare-pid',
    '--unshare-net',
    '--unshare-uts',
    '--die-with-parent',
    '--new-session',
    '--cap-drop',
    'ALL',
    '--clearenv',
    ...mounts,
    '--dev',
    '/dev',
    '--proc',
    '/proc',
    '--tmpfs',
    '/tmp',
    '--bind',
    root,
    '/workspace',
    '--chdir',
    '/workspace',
    '--setenv',
    'HOME',
    '/workspace',
    '--setenv',
    'TMPDIR',
    '/tmp',
    '--setenv',
    'PATH',
    '/usr/bin:/bin',
    '--setenv',
    'LANG',
    'C.UTF-8',
    '--',
    '/bin/bash',
    '--noprofile',
    '--norc',
    '-c',
    command,
  ];
}
let ready = false;
export function linuxCommand(root: string, command: string) {
  const directory = realpathSync(root);
  if (directory === '/' || !existsSync(binary)) throw Error('SANDBOX_UNAVAILABLE');
  // A binary can be installed while namespaces are disabled by the kernel.
  // Probe with no user command or workspace before accepting a background job.
  if (!ready) {
    const args = linuxArguments(directory, 'true');
    args.splice(args.indexOf('--bind'), 3, '--dir', '/workspace');
    const probe = spawnSync(binary, args, {
      cwd: '/',
      env: {},
      stdio: 'ignore',
      timeout: 2500,
      killSignal: 'SIGKILL',
    });
    if (probe.status !== 0) throw Error('SANDBOX_UNAVAILABLE');
    ready = true;
  }
  return { file: binary, args: linuxArguments(directory, command), profile: linuxProfile };
}
