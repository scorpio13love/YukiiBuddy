import assert from 'node:assert/strict';
import test from 'node:test';
import { projectPicker } from '../apps/api/src/pick-project.ts';

const present = () => true;
const windows = { SystemRoot: 'C:\\Windows' };
const desktop = { WAYLAND_DISPLAY: 'wayland-0' };

test('headless, unsupported and missing picker environments do not advertise a grant', () => {
  assert.equal(projectPicker('linux', {}, present), undefined);
  assert.equal(
    projectPicker('linux', desktop, () => false),
    undefined,
  );
  assert.equal(projectPicker('win32', {}, present), undefined);
  assert.equal(
    projectPicker('win32', windows, () => false),
    undefined,
  );
  assert.equal(projectPicker('freebsd', desktop, present), undefined);
});

test('Windows uses a fixed System32 dialog and treats the result as data', async () => {
  const path = 'C:\\团队 资料\\小组 & 计划 (1)';
  const choose = projectPicker('win32', windows, present, async (file, args) => {
    assert.equal(file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.ok(args.includes('-NoProfile') && args.includes('-STA'));
    assert.match(args.at(-1)!, /FolderBrowserDialog/);
    assert.ok(!args.join(' ').includes(path));
    return path;
  });
  assert.equal(await choose!(), path);
  assert.equal(await projectPicker('win32', windows, present, async () => '')!(), null);
  for (const bad of ['C:relative', '\\\\server\\share', 'C:\\one\r\nC:\\two']) {
    await assert.rejects(
      projectPicker('win32', windows, present, async () => bad)!(),
      /PROJECT_PICKER_UNAVAILABLE/,
    );
  }
});

test('Linux selects a directory with Zenity or KDialog and preserves spaces', async () => {
  for (const name of ['zenity', 'kdialog']) {
    const choose = projectPicker(
      'linux',
      desktop,
      (file) => file.endsWith(name),
      async (file, args) => {
        assert.equal(file, '/usr/bin/' + name);
        assert.ok(args.includes(name === 'zenity' ? '--directory' : '--getexistingdirectory'));
        return '/tmp/季度 计划 \n';
      },
    );
    assert.equal(await choose!(), '/tmp/季度 计划 ');
  }
});

test('dialog cancellation is inert and failures never disclose process diagnostics', async () => {
  const failed = (stderr: string) => async () => {
    throw Object.assign(Error('private'), { code: 1, stderr });
  };
  assert.equal(await projectPicker('linux', desktop, present, failed(''))!(), null);
  assert.equal(await projectPicker('darwin', {}, present, async () => '\n')!(), null);
  for (const invoke of [failed('/private/path'), async () => 'relative\n', async () => '/one\n/two\n']) {
    await assert.rejects(projectPicker('linux', desktop, present, invoke)!(), {
      message: 'PROJECT_PICKER_UNAVAILABLE',
    });
  }
});
