import { officeRoot } from './office-python.ts';
import { runContainer } from './windows-sandbox.ts';
// Detached group leader. Only this live group is signalled, never a PID from disk.
// The sandbox inherits the output pipes but not the supervisor's IPC channel.
import { spawn } from 'node:child_process';
import { sandboxCommand } from './sandbox.ts';

function terminate(): never {
  try {
    process.kill(-process.pid, 'SIGKILL');
  } finally {
    process.exit(1);
  }
}
if (!process.connected) process.exit(1);
const cancel = new AbortController();
process.once('disconnect', () => {
  if (process.platform !== 'win32') terminate();
  cancel.abort();
});
process.on('SIGTERM', () => {}); // let the sandbox handle TERM during the grace period
process.once('message', ({ root, command, deadline }) => {
  if (!process.connected || Date.now() >= deadline) process.exit(1);
  let sandbox: ReturnType<typeof sandboxCommand>;
  try {
    sandbox = sandboxCommand(root, command);
  } catch {
    process.send!({ code: null, error: 'SANDBOX_UNAVAILABLE' }, () => process.exit(1));
    return;
  }
  if ('host' in sandbox) {
    const timer = setTimeout(() => cancel.abort(), deadline - Date.now());
    const done = (result: object) => {
      clearTimeout(timer);
      if (!process.connected) process.exit(0);
      process.send!(result, () => { if (process.connected) process.disconnect(); });
    };
    runContainer(sandbox, root, command, deadline, cancel.signal).then(
      (code) => done({ code }),
      () => done({ code: null, error: Date.now() >= deadline ? 'TIMEOUT' : 'SANDBOX_UNAVAILABLE' }),
    );
    return;
  }
  const child = spawn(sandbox.file, sandbox.args, {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      PYTHONNOUSERSITE: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      PATH: (officeRoot ? officeRoot + '/bin:' : '') + '/usr/bin:/bin:/usr/sbin:/sbin',
      HOME: root,
      TMPDIR: root,
      LANG: 'en_US.UTF-8',
      // Keep UTF-8 character handling. macOS awk 在沙箱内比较中文字段时使用字节序，避免不同状态被判为相等。
      ...(process.platform === 'darwin' ? { LC_COLLATE: 'C' } : {}),
    },
  });
  child.once('error', terminate);
  child.once('exit', (code) => process.send!({ code }, terminate));
});
