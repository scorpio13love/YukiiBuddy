const { execFile, execFileSync } = require('node:child_process');
const { join, basename } = require('node:path');
const { randomUUID } = require('node:crypto');
const { existsSync, writeFileSync, unlinkSync, readFileSync, renameSync } = require('node:fs');

function installComputer({
  activeModel = () => null,
  win,
  handle,
  env,
  root,
  send,
  bundleId = path => execFileSync('/usr/bin/plutil', [
    '-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(path, 'Contents/Info.plist'),
  ], { encoding: 'utf8', timeout: 2000 }).trim(),
  electron = require('electron'),
  launch = execFile,
  platform = process.platform,
}) {
  const {
    app,
    Tray,
    Menu,
    globalShortcut,
    desktopCapturer,
    screen,
    systemPreferences,
    shell,
    dialog,
    nativeImage,
  } = electron;

  if (platform !== 'darwin') return () => {};
  const binary = join(root, 'native/device-agent/target/release/yukii-automation');
  const guide = require('./guide.cjs').guide(binary+'-guide', win);
  const file = join(app.getPath('userData'), 'control-' + randomUUID());
  env.YUKII_DEVICE_BINARY = binary;
  env.YUKII_DEVICE_LEASE = file;
  const select = 'Control+Alt+Y',
    panic = 'Control+Alt+X';
  let lease, tray, resolve, timeout, run, permit;
  win.webContents.session.setDisplayMediaRequestHandler(async (request, done) => {
    const grant = permit;
    permit = null;
    if (
      !grant ||
      !lease ||
      grant.lease !== lease ||
      grant.until < Date.now() ||
      !request.userGesture ||
      request.frame !== win.webContents.mainFrame ||
      !request.videoRequested ||
      request.audioRequested
    )
      return done(null);
    try {
      const displays = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 0, height: 0 },
      });
      if (grant.lease === lease) returnFocus();
      const source = displays.find((s) => s.display_id === String(screen.getPrimaryDisplay().id));
      return done(source && lease === grant.lease ? { video: source } : null);
    } catch {
      return done(null);
    }
  });
  const id = (s) => typeof s === 'string' && /^[a-f0-9-]{36}$/.test(s);
  const prefs = join(app.getPath('userData'), 'computer-control.json');
  let settings = { enabled: false, blocked: [] };
  try {
    const saved = JSON.parse(readFileSync(prefs, 'utf8'));
    if (Array.isArray(saved.blocked) && saved.blocked.every(x => x?.id && typeof x.id === 'string'))
      settings = { enabled: saved.enabled === true, autonomous: saved.autonomous === true, blocked: saved.blocked };
  } catch {}
  let grant;
  const blocked = bundle => settings.blocked.some(x => x.id.toLowerCase() === bundle.toLowerCase());
  function save(next) {
    finish();
    const tmp = prefs + '.' + randomUUID();
    writeFileSync(tmp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, prefs);
    settings = next;
  }
  function status(sid) {
    const model = activeModel();
    const visionModel = model?.visionId ? model.provider + ' · ' + model.model : '';
    return { ...settings, accessibility: systemPreferences.isTrustedAccessibilityClient(false),
      screen: systemPreferences.getMediaAccessStatus('screen'), visionModel, vision: !!visionModel && grant?.sid === sid && grant.vision === model.visionId, observe: grant?.sid === sid && grant.observe === true, target: grant?.sid === sid ? grant.target.bundle : null,
      phones: grant?.sid === sid ? [...grant.devices] : [] };
  }
  function finish(cancel = true, keep = false) {
    guide.close();
    if (!keep) grant = null;
    if (!lease && !tray) return;
    const old = lease;
    lease = null;
    run = null;
    permit = null;

    try {
      unlinkSync(file);
    } catch (e) {
      if (old && e.code !== 'ENOENT') send({ action: 'device-stop', command: old.command });
    }
    if (!win.isDestroyed()) win.webContents.send('computer-ended');
    clearTimeout(timeout);
    globalShortcut.unregister(select);
    if (keep && grant) {
      tray.setTitle('电脑授权中 · ⌃⌥X');
      return;
    }
    grant = null;
    globalShortcut.unregister(panic);
    tray?.destroy();
    tray = null;
    resolve?.('已取消电脑控制');
    resolve = null;
    if (cancel && old) send({ action: 'device-stop', command: old.command });
  }
  function returnFocus() {
    if (!lease?.pid) return;
    const proc = launch(binary, [], { env: { PATH: '/usr/bin:/bin' }, timeout: 1500 }, () => {});
    proc.stdin.on('error', () => {});
    proc.stdin.end(
      JSON.stringify({ name: 'return_focus', owner: process.pid, pid: lease.pid, bundle: lease.bundle }),
    );
  }
  function activate(selected, target) {
    clearTimeout(timeout);
    Object.assign(selected, target, { expires: Date.now() + 300000 });
    try {
      writeFileSync(file, JSON.stringify(selected), { flag: 'wx', mode: 0o600 });
    } catch {
      finish(false);
      return;
    }
    guide.show(() => {
      if (lease === selected) finish();
    });
    tray.setTitle('电脑控制中 · ⌃⌥X');
    timeout = setTimeout(() => finish(), selected.expires - Date.now());
    if (!selected.remote) send({ action: 'device-watch', command: selected.command });
    returnFocus();
    resolve?.(true);
    resolve = null;
  }
  function capture() {
    const selected = lease;
    if (!selected || selected.pid) return;
    globalShortcut.unregister(select);
    const proc = launch(binary, [], { env: { PATH: '/usr/bin:/bin' }, timeout: 2500 }, (err, out) => {
      if (lease !== selected) return;
      let value;
      try {
        value = JSON.parse(out).value;
      } catch {}
      if (
        err ||
        !value?.accessibility ||
        !value.target_pid ||
        !value.bundle_id ||
        value.target_pid === process.pid
      ) {
        resolve?.('请确认辅助功能授权并切换到目标应用后重试。');
        finish(false);
        win.show();
        return;
      }
      if (!settings.enabled || blocked(value.bundle_id)) {
        resolve?.('该应用已禁止操控，请在「执行电脑」中查看。');
        finish(false);
        win.show();
        return;
      }
      const target = { pid: value.target_pid, bundle: value.bundle_id, ...screen.getPrimaryDisplay().size };
      grant = { sid: selected.sid, target, devices: new Set() };
      activate(selected, target);
    });
    proc.stdin.on('error', () => {});
    proc.stdin.end('{"name":"capabilities"}');
  }
  function matches(sid) {
    return settings.enabled && grant?.sid === sid && !blocked(grant.target.bundle);
  }
  handle('computer', async (action, sid, command) => {
    if (action === 'dictate') return !lease && id(command) && guide.listen(command);
    if (action === 'dictate-stop') { guide.stop(command); return true; }
    if (action === 'preferences') return status(sid);
    if (action === 'accessibility' || action === 'screen-settings') {
      const pane = action === 'accessibility' ? 'Accessibility' : 'ScreenCapture';
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_' + pane);
      return status(sid);
    }
    if (action === 'reveal-app') {
      shell.showItemInFolder(join(process.execPath, '../../..'));
      return status(sid);
    }
    if (action === 'autonomous' || action === 'manual') {
      save({ ...settings, enabled: true, autonomous: action === 'autonomous' });
      return status(sid);
    }
    if (action === 'enable' || action === 'disable') {
      save({ ...settings, enabled: action === 'enable' });
      return status(sid);
    }
    if (action === 'block') {
      const result = await dialog.showOpenDialog(win, {
        title: '禁止 YukiiBuddy 操作的应用', defaultPath: '/Applications',
        properties: ['openFile', 'multiSelections'], filters: [{ name: '应用程序', extensions: ['app'] }],
      });
      if (result.canceled) return status(sid);
      const list = [...settings.blocked];
      for (const path of result.filePaths) {
        if (!path.endsWith('.app')) throw Error('请选择应用程序');
        const id = bundleId(path);
        if (!id) throw Error('无法识别应用');
        if (!list.some(x => x.id.toLowerCase() === id.toLowerCase()))
          list.push({ id, name: basename(path, '.app') });
      }
      save({ ...settings, blocked: list });
      return status(sid);
    }
    if (action === 'unblock') {
      save({ ...settings, blocked: settings.blocked.filter(x => x.id !== command) });
      return status(sid);
    }
    if (action === 'vision' && matches(sid) && !lease && command === status(sid).visionModel && command) {
      grant.vision = status(sid).vision ? undefined : activeModel().visionId;
      return status(sid);
    }
    if (action === 'observe' && matches(sid) && command === grant.target.bundle) {
      if (grant.observe) {
        grant.observe = false;
        if (lease) finish();
      } else if (!lease) {
        grant.observe = true;
      } else throw Error('请先结束当前电脑操作');
      return status(sid);
    }
    if (action === 'reset') { finish(); return status(sid); }
    if (action === 'phone' && matches(sid) && id(command)) {
      if (grant.devices.has(command)) finish();
      else grant.devices.add(command);
      return status(sid);
    }
    if (action === 'reusable') return !!matches(sid) || !!(settings.enabled && settings.autonomous);
    if (action === 'permissions') {
      return {
        accessibility: systemPreferences.isTrustedAccessibilityClient(false),
        screen: systemPreferences.getMediaAccessStatus('screen'),
        installed: existsSync(binary),
      };
    }
    if (action === 'stop' && lease && lease.sid === sid && lease.command === command) {
      finish();
      return true;
    }
    if (action === 'takeover' && lease && lease.sid === sid && run && run === command) {
      finish();
      return true;
    }
    if (action === 'preview' && lease && lease.sid === sid && run && run === command) {
      permit = { lease, until: Date.now() + 2000 };
      return true;
    }
    if (action !== 'arm' || !id(sid) || !id(command)) return false;
    if (lease) return '另一轮正在使用电脑，请先接管或停止。';
    if (!existsSync(binary)) return '缺少原生输入组件，请重新构建桌面端。';
    if (!settings.enabled) {
      const result = await dialog.showMessageBox(win, {
        message: '启用电脑应用操控？',
        detail: '自主模式允许本机任务启动和切换应用、读取窗口控件及文字并操作项目文件。识别内容会发送给模型，截图留在本机。也可手动绑定一个应用。按 ⌃⌥X 停止。',
        buttons: ['取消', '手动绑定', '自主模式'], cancelId: 0, defaultId: 0,
      });
      if (![1,2].includes(result.response) || lease) return false;
      save({ ...settings, enabled: true, autonomous: result.response === 2 });
    }
    if (!systemPreferences.isTrustedAccessibilityClient(false)) {
      const { response } = await dialog.showMessageBox(win, {
        message: '当前版本还没有辅助功能权限',
        detail: '在「系统设置 → 隐私与安全性 → 辅助功能」中启用当前应用。如果旧版本已勾选，可移除旧条目，再将访达中的当前应用拖入列表。返回后点「重新检测并发送」。',
        buttons: ['打开设置并定位应用', '重新检测并发送', '取消'],
        defaultId: 0, cancelId: 2,
      });
      if (response === 0) {
        shell.showItemInFolder(join(process.execPath, '../../..'));
        await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
        return '草稿已保留。授权后返回 YukiiBuddy，按回车重新检测并发送。';
      }
      if (response !== 1) return false;
      if (!systemPreferences.isTrustedAccessibilityClient(false))
        return '辅助功能尚未生效，草稿已保留。请在「执行电脑」核对当前版本的权限。';
      if (lease || !settings.enabled) return false;

    }
    if (matches(sid)) {
      const visionId = status(sid).vision ? grant.vision : undefined;
      delete grant.vision;
      lease = { sid, command, observe: grant.observe === true, visionId };
      return new Promise(done => { resolve = done; activate(lease, grant.target); });
    }
    if (grant) finish(false);
    return selectTarget(sid,command,settings.autonomous === true,false);
  });
  function selectTarget(sid,command,auto,remote,personalPhone=false) {
    lease = remote ? {sid,command,remote:true,observe:true} : {sid,command};
    if (!globalShortcut.register(panic, () => finish()) || (!auto && !globalShortcut.register(select, capture))) {
      finish(false);
      return '无法注册电脑控制快捷键，请检查快捷键冲突。';
    }
    tray = new Tray(nativeImage.createEmpty());
    tray.setTitle(remote ? '远程控制 · 允许向网关和模型提供窗口文字 ⌃⌥Y' : '切换应用后按 ⌃⌥Y');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '查看对话', click: () => win.show() },
        { label: '我来接管并撤销授权', click: () => finish() },
        { label: '紧急停止  ⌃⌥X', click: () => finish() },
        {
          label: '屏幕录制权限',
          click: () =>
            shell.openExternal(
              'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
            ),
        },
      ]),
    );
    if (auto) {
      if (personalPhone) lease.personalPhone = true;
      lease.autonomous = true;
      lease.observe = true;
      lease.blocked = [...settings.blocked.map(item => item.id), 'local.yukiibuddy.desktop', 'com.github.Electron'];
      return new Promise(done => {
        resolve = done;
        activate(lease, {pid:0, bundle:'', ...screen.getPrimaryDisplay().size});
      });
    }
    timeout = setTimeout(() => finish(false), 60000);
    return new Promise((done) => {
      resolve = done;
    });
  }
  app.on('before-quit', () => finish());
  win.webContents.on('render-process-gone', () => finish());
  win.webContents.on('did-start-navigation', (_event, _url, inPlace, main) => {
    if (main && !inPlace) finish();
  });
  return (m) => {
    if (m.type === 'node-arm') {
      if (!id(m.command) || lease || grant || !settings.enabled || !existsSync(binary) ||
          !systemPreferences.isTrustedAccessibilityClient(false)) return false;
      // Never inherit desktop autonomous mode or a previous target across the network.
      return selectTarget(m.command,m.command,false,true);
    }
    if (m.type === 'device-remote') {
      // Trust comes from the paired device record, never from the phone payload.
      const ready = !lease && settings.enabled && existsSync(binary) &&
        systemPreferences.isTrustedAccessibilityClient(false) && m.command.startsWith('phone:' + m.device + ':');
      if (ready && matches(m.sid) && (m.trusted === true || grant.devices.has(m.device))) {
        lease = { sid: m.sid, command: m.command };
        activate(lease, grant.target);
      } else if (ready && !grant && m.trusted === true && settings.autonomous) {
        selectTarget(m.sid, m.command, true, false, true);
      }
      send({ action: 'device-reply', id: m.id, accepted: !!ready && lease?.command === m.command });
      return;
    }
    if (m.type === 'device-revoke' && (grant?.devices.has(m.device) || lease?.command.startsWith('phone:' + m.device + ':'))) return finish();
    if (!lease || m.command !== lease.command) return;
    if (m.type === 'device-guide') guide.update(m);
    if (m.type === 'device-end') finish(false, m.completed === true);
    if (m.type === 'device-active') run = m.run;
  };
}
module.exports = { installComputer };
