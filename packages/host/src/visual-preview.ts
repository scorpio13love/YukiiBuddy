import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm, lstat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const helper = join(import.meta.dirname, 'scan');
export const canScan = process.platform === 'darwin' && (existsSync(helper) || existsSync('/usr/bin/swift'));

export async function recognize(bytes: Buffer, mode: 'ocr'|'pdf'|'jpeg' = 'ocr') {
  if (!canScan || bytes.length > 12 << 20) throw Error('PREVIEW_UNAVAILABLE');
  const compiled = existsSync(helper);
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      compiled ? helper : '/usr/bin/swift',
      [...(compiled ? [] : [helper + '.swift']), ...(mode==='ocr'?[]:['--'+mode])],
      {
        timeout: 30000,
        maxBuffer: mode==='jpeg'?4 << 20:128 << 10,
        encoding: mode==='jpeg'?'base64':'utf8',
        env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, TMPDIR: tmpdir() },
      },
      (error, out) => (error ? reject(Error(error.code===2?'MATERIAL_TOO_LARGE':'PREVIEW_UNAVAILABLE')) : resolve(out.trim())),
    );
    child.stdin?.on('error', () => {}).end(bytes);
  });
}

// Use a trusted local installation. Never search the session/project directory for executables.
const binary = process.env.YUKII_SOFFICE || '/Applications/LibreOffice.app/Contents/MacOS/soffice';
export const canLayout =
  process.platform === 'darwin' &&
  binary.startsWith('/') &&
  binary.endsWith('.app/Contents/MacOS/soffice') &&
  existsSync(binary) &&
  existsSync('/usr/bin/sandbox-exec');

async function convert(bytes: Buffer, extension: string) {
  if (!canLayout || !['xlsx', 'docx', 'pptx'].includes(extension)) throw Error('PREVIEW_UNAVAILABLE');
  const exe = realpathSync(binary);
  const app = resolve(exe, '../../..');
  const dir = realpathSync(await mkdtemp(join(tmpdir(), 'yukii-render-')));
  try {
    const job = dir.split('/').pop()!;
    if (!/^yukii-render-[A-Za-z0-9]+$/.test(job)) throw Error('PREVIEW_UNAVAILABLE');
    const name = 'preview.' + extension;
    await writeFile(join(dir, name), bytes, { mode: 0o600 });
    // Documents may contain links. Block network, user files and writes outside this job.
    const profile = `(version 1)
      (allow default)
      (deny network* file-write* process-exec)
      (deny file-read-data (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders"))
      (allow process-exec (literal (param "EXE")))
      (allow file-read-data (regex #"^/private/var/folders/[^/]+/[^/]+/T/${job}") (subpath (param "APP")) (subpath "/System") (subpath "/usr")
        (subpath "/Library/Fonts") (subpath "/Library/Preferences") (subpath "/private/etc")
        (subpath "/dev") (subpath "/private/var/db/dyld"))
      (allow file-read* file-write* (subpath (param "JOB")) (literal "/dev/null"))`;
    await run(
      '/usr/bin/sandbox-exec',
      [
        '-D',
        'EXE=' + exe,
        '-D',
        'APP=' + app,
        '-D',
        'JOB=' + dir,
        '-p',
        profile,
        exe,
        '-env:UserInstallation=' + pathToFileURL(join(dir, 'profile')).href,
        '--headless',
        '--norestore',
        '--safe-mode',
        '--convert-to',
        'pdf',
        '--outdir',
        dir,
        join(dir, name),
      ],
      {
        cwd: dir,
        timeout: 25000,
        killSignal: 'SIGKILL',
        env: {
          HOME: dir,
          TMPDIR: dir + '/',
          XDG_CACHE_HOME: dir,
          PATH: '/usr/bin:/bin',
          LANG: 'en_US.UTF-8',
        },
      },
    );
    const target = join(dir, 'preview.pdf');
    const info = await lstat(target);
    if (!info.isFile() || info.size > 8 << 20) throw Error('PREVIEW_UNAVAILABLE');
    return await readFile(target);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// A single short-lived conversion per host. Authorization and source version are checked on each page.
export function layoutRenderer() {
  let cached: { key: string; result: Promise<Buffer> } | undefined;
  return async (key: string, bytes: Buffer, extension: string) => {
    if (cached?.key === key) return cached.result;
    const entry = { key, result: convert(bytes, extension) };
    cached = entry;
    try {
      const pdf = await entry.result;
      setTimeout(() => {
        if (cached?.key === key) cached = undefined;
      }, 60000).unref();
      return pdf;
    } catch {
      if (cached === entry) cached = undefined;
      throw Error('PREVIEW_UNAVAILABLE');
    }
  };
}
