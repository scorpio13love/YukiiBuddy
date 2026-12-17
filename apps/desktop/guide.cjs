const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { existsSync } = require('node:fs');

// Private child pipes only. Neither audio nor dictation events enter the Host event log.
function guide(binary, win, start = spawn) {
  let hud, voice, timer;
  function launch(args) {
    const child = start(binary, args, { stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' } });
    child.stdin.on('error', () => {});
    return child;
  }
  function endVoice(error) {
    if (!voice) return;
    const { child, id } = voice;
    voice = null;
    clearTimeout(timer);
    child.kill();
    if (!win.isDestroyed()) win.webContents.send('dictation', { id, error, ended: true });
  }
  function listen(id) {
    if (voice || hud || !win.isFocused() || !existsSync(binary)) return false;
    const child = launch(['--voice']);
    voice = { id, child };
    const current = () => voice?.child === child;
    const failed = () => {
      if (current()) endVoice('unavailable');
    };
    child.once('error', failed);
    child.once('close', (code) => {
      if (current()) endVoice(code ? 'unavailable' : undefined);
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!current() || win.isDestroyed()) return;
      try {
        const { error, text, status } = JSON.parse(line);
        if (error) return endVoice(error);
        win.webContents.send('dictation', { id, text, status });
      } catch {
        failed();
      }
    });
    timer = setTimeout(() => endVoice(), 60_000);
    return true;
  }
  function close() {
    endVoice();
    hud?.kill();
    hud = null;
  }
  win.on?.('blur', () => endVoice());
  win.on?.('closed', close);
  return {
    listen,
    close,
    endVoice,
    stop(id) {
      if (voice?.id === id) endVoice();
    },
    show(onTakeover) {
      close();
      if (!existsSync(binary)) return;
      const child = (hud = launch([]));
      const clear = () => {
        if (hud === child) hud = null;
      };
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (hud !== child) return;
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message?.action !== 'takeover') return;
        close();
        onTakeover?.();
      });
      child.once('error', clear);
      child.once('close', clear);
    },
    update({ action, x, y }) {
      if (!hud?.stdin.writable) return;
      if (!['open', 'inspect', 'point', 'click', 'move', 'drag', 'scroll', 'key', 'type'].includes(action)) return;
      const point = Number.isInteger(x) && Number.isInteger(y) ? { x, y } : {};
      hud.stdin.write(JSON.stringify({ action, ...point }) + '\n');
    },
  };
}
module.exports = { guide };
