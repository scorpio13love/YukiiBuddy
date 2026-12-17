import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { posix, win32 } from 'node:path';
import { promisify } from 'node:util';

const prompt = '授权 YukiiBuddy 在此对话中读写文件夹并按权限运行命令。内容可能发送给模型，请勿选择含密钥的目录。';
const appleScript = `try
  return POSIX path of (choose folder with prompt "${prompt}" default location (path to documents folder))
 on error number -128
  return ""
 end try`;

// Fixed script only. 所选路径只通过标准输出返回，不拼接到命令。
const windowsScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
try {
  $dialog.Description = '${prompt}'
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Write($dialog.SelectedPath)
  }
} finally { $dialog.Dispose() }`;

function executable(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const execute = promisify(execFile);
type Runner = (file: string, args: string[]) => Promise<string>;
const run: Runner = async (file, args) =>
  (
    await execute(file, args, {
      timeout: 120000,
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: 256 * 1024,
    })
  ).stdout;

// UI availability and the actual dialog must use the same Host-side capability.
export function projectPicker(
  platform = process.platform,
  env = process.env,
  available = executable,
  invoke = run,
) {
  let file: string, args: string[];
  if (platform === 'darwin') {
    file = '/usr/bin/osascript';
    args = ['-e', appleScript];
  } else if (platform === 'win32' && env.SystemRoot && /^[A-Za-z]:[\\/]/.test(env.SystemRoot)) {
    file = win32.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    args = ['-NoProfile', '-NonInteractive', '-STA', '-Command', windowsScript];
  } else if (platform === 'linux' && (env.DISPLAY || env.WAYLAND_DISPLAY)) {
    if (available('/usr/bin/zenity')) {
      file = '/usr/bin/zenity';
      args = ['--file-selection', '--directory', '--title=' + prompt];
    } else {
      file = '/usr/bin/kdialog';
      args = ['--title', prompt, '--getexistingdirectory'];
    }
  } else return undefined;
  if (!available(file)) return undefined;

  return async () => {
    try {
      const stdout = await invoke(file, args);
      // Remove only the dialog's line terminator. 保留目录名两端的空格。
      const path = platform === 'win32' ? stdout : stdout.replace(/\n$/, '');
      if (!path) return null;
      if (
        /[\r\n\0\uFFFD]/.test(path) ||
        !(platform === 'win32' ? /^[A-Za-z]:\\/.test(path) : posix.isAbsolute(path))
      )
        throw Error();
      return path;
    } catch (error) {
      if (
        platform === 'linux' &&
        error instanceof Error &&
        'code' in error &&
        error.code === 1 &&
        !('stderr' in error && String(error.stderr).trim())
      )
        return null;
      throw Error('PROJECT_PICKER_UNAVAILABLE');
    }
  };
}
