import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import type { Writable } from 'node:stream';

export const windowsProfile = 'windows-docker-linux-v1';
const docker = String.raw`C:\Program Files\Docker\Docker\resources\bin\docker.exe`;
const pipe = 'npipe:////./pipe/dockerDesktopLinuxEngine';
const unavailable = () => Error('SANDBOX_UNAVAILABLE');
const imageId = /^sha256:[a-f0-9]{64}$/;

export function windowsReady(image: string | undefined, exists = existsSync): image is string {
  return !!image && imageId.test(image) && exists(docker);
}

export function windowsSandbox(root: string, image: string | undefined, exists = existsSync) {
  // Reject drive roots, UNC/device names and ambiguous Docker mount strings.
  if (
    !windowsReady(image, exists) ||
    !/^[A-Za-z]:\\[^\\]/.test(root) ||
    win32.normalize(root) !== root ||
    /[,"\x00-\x1f:/]/.test(root.slice(2))
  )
    throw unavailable();
  return { file: docker, host: pipe, image, profile: windowsProfile };
}

// Pass only the pinned image through the two Node supervision processes.
export function supervisorEnv(platform = process.platform, env = process.env): NodeJS.ProcessEnv {
  if (platform !== 'win32') return { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' };
  return { SystemRoot: env.SystemRoot, YUKII_WINDOWS_BASH_IMAGE: env.YUKII_WINDOWS_BASH_IMAGE };
}

export function containerArgs(root: string, image: string, seconds: number) {
  if (
    !imageId.test(image) ||
    /[,"\r\n\0]/.test(root) ||
    !Number.isInteger(seconds) ||
    seconds < 1 ||
    seconds > 120
  )
    throw unavailable();
  return [
    'create',
    '--pull=never',
    '--interactive',
    '--rm',
    '--no-healthcheck',
    '--log-driver=none',
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user=65534:65534',
    '--pids-limit=128',
    '--memory=512m',
    '--cpus=1',
    '--tmpfs=/tmp:rw,nosuid,nodev,noexec,size=64m',
    '--mount',
    'type=bind,source=' + root + ',target=/workspace',
    '--workdir=/workspace',
    '--env=HOME=/workspace',
    '--env=TMPDIR=/tmp',
    '--entrypoint=/usr/bin/timeout',
    image,
    '-s',
    'KILL',
    String(seconds),
    '/bin/bash',
    '--noprofile',
    '--norc',
    '-s',
  ];
}

const exec = promisify(execFile);
type Engine = { file: string; host: string; image: string };
// Docker Desktop owns the process tree. Only remove the ID from this create call.
export async function runContainer(
  engine: Engine,
  root: string,
  command: string,
  deadline: number,
  signal: AbortSignal,
  stdout: Writable = process.stdout,
  stderr: Writable = process.stderr,
) {
  const { file, image, host } = engine;
  const prefix = ['--host', host];
  const options = {
    windowsHide: true,
    env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
    cwd: process.platform === 'win32' ? 'C:\\Windows' : '/',
  };
  const control = async (args: string[]) => {
    const result = await exec(file, [...prefix, ...args], {
      ...options,
      timeout: 8000,
      maxBuffer: 8192,
      killSignal: 'SIGKILL',
    });
    return result.stdout.trim();
  };
  let id = '';
  try {
    signal.throwIfAborted();
    // No implicit image volumes or remote pulls. 不向探测进程传递命令或工作目录。
    const meta = await control(['image', 'inspect', '--format', '{{.Os}} {{len .Config.Volumes}}', image]);
    if (meta !== 'linux 0') throw unavailable();
    signal.throwIfAborted();
    const created = await control(containerArgs(root, image, Math.ceil((deadline - Date.now()) / 1000)));
    if (!/^[a-f0-9]{64}$/.test(created)) throw unavailable();
    id = created;
    signal.throwIfAborted();
    if (Date.now() >= deadline) throw unavailable();
    // Stdin keeps the command out of Docker metadata and the Windows command line.
    return await new Promise<number>((resolve, reject) => {
      const child = spawn(file, [...prefix, 'start', '--attach', '--interactive', id], {
        ...options,
        signal,
      });
      child.stdout.pipe(stdout, { end: false });
      child.stderr.pipe(stderr, { end: false });
      child.once('error', reject);
      child.stdin.on('error', () => {
        child.kill();
        reject(unavailable());
      });
      child.once('close', (code) => (code === null ? reject(unavailable()) : resolve(code)));
      child.stdin.end(command + '\n');
    });
  } catch {
    throw unavailable();
  } finally {
    if (id) await control(['rm', '--force', id]).catch(() => {}); // --rm can already have removed it.
  }
}
