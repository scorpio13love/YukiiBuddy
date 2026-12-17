import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { linuxArguments, linuxCommand } from '../packages/builtin-tools/src/linux-sandbox.ts';

test('Linux isolates the command, workspace, processes and network with fixed arguments', () => {
  const root = '/tmp/project with spaces';
  const command = 'echo "quoted text"; pwd';
  const a = linuxArguments(root, command);
  for (const flag of [
    '--unshare-pid',
    '--unshare-net',
    '--unshare-user',
    '--disable-userns',
    '--die-with-parent',
    '--clearenv',
  ])
    assert.ok(a.includes(flag));
  assert.deepEqual(a.slice(a.indexOf('--bind'), a.indexOf('--chdir')), ['--bind', root, '/workspace']);
  assert.deepEqual(a.slice(a.indexOf('--')), ['--', '/bin/bash', '--noprofile', '--norc', '-c', command]);
  assert.equal(a.filter((arg) => arg === root).length, 1);
  assert.equal(a.filter((arg) => arg === command).length, 1);
  assert.throws(() => linuxCommand('/', 'true'), /SANDBOX_UNAVAILABLE/);
  if (!existsSync('/usr/bin/bwrap')) assert.throws(() => linuxCommand('.', 'true'), /SANDBOX_UNAVAILABLE/);
});
