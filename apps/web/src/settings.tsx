import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronsUpDown, Database, Server, Keyboard, Monitor, Palette, Search, Settings, SlidersHorizontal, UserRound } from 'lucide-react';
import { modal } from './dialog';
import { session } from './session-store';
import { Storage } from './storage';
import { ThemePicker } from './theme';
import { ProviderSettings } from './providers';
import { DeviceDialog } from './device-dialog';

const sections = [
  { id: 'appearance', title: '外观', group: '应用', icon: Palette, hint: '选择工作台的显示方式。', terms: '主题 浅色 深色 系统' },
  { id: 'models', title: '模型设置', group: '应用', icon: SlidersHorizontal, hint: '管理服务商、API Key 和对话模型。', terms: '密钥 钥匙串 DeepSeek OpenAI Claude Anthropic 视觉' },
  { id: 'gateway', title: 'Gateway', group: '应用', icon: Server, hint: '在独立窗口使用另一台主机，关闭窗口即可返回本机。', terms: '切换 本地 远程 主机 自部署 SSH' },
  { id: 'device', title: '执行电脑', group: '应用', icon: Monitor, hint: '连接手机，管理这台电脑的操作权限。', terms: '设备 手机 扫码 二维码 配对 局域网 权限 通知 控制' },
  { id: 'keys', title: '键盘快捷键', group: '应用', icon: Keyboard, hint: '在工作台中使用以下快捷键。', terms: '快捷键 设置 返回' },
  { id: 'storage', title: '存储管理', group: '数据与隐私', icon: Database, hint: '查看本机用量，压缩数据或创建加密备份。', terms: '备份 恢复 压缩 数据库 附件' },
] as const;
type Page = typeof sections[number]['id'];
const command = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';

export function openSettings(page: Page = window.buddyDesktop?.models ? 'models' : 'appearance') {
  modal('设置', <SettingsPage initial={page} />);
}

export function ProfileMenu() {
  const [open, show] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    function outside(e: Event) {
      if (!root.current?.contains(e.target as Node)) show(false);
    }
    function keyboard(e: KeyboardEvent) {
      if (document.querySelector('dialog[open]')) return;
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        show(false);
        openSettings();
      } else if (open && e.key === 'Escape') {
        show(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', keyboard);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', keyboard);
    };
  }, [open]);
  function go(page?: Page) {
    show(false);
    trigger.current?.focus();
    openSettings(page);
  }
  return <div className="sidebar-bottom profile-menu" ref={root}>
    <button ref={trigger} aria-label="本地用户菜单" aria-expanded={open} onClick={() => show(!open)}>
      <span className="local-avatar"><UserRound size={16}/></span>本地用户<ChevronsUpDown size={15}/>
    </button>
    {open && <div className="profile-popup">
      <div><span className="local-avatar"><UserRound size={16}/></span><span>本地用户<small>YukiiBuddy</small></span></div>
      <button onClick={() => go('appearance')}><Palette size={16}/>外观</button>
      <button onClick={() => go()}><Settings size={16}/>设置<kbd>{command} ,</kbd></button>
    </div>}
  </div>;
}

function DeviceSettings() {
  const desktop = window.buddyDesktop;
  const [sid] = useState(session.current.id);
  if (!desktop) return <p>手机配对请在桌面应用的「设置 → 执行电脑」中操作。浏览器会与电脑实时同步当前对话。</p>;
  return <DeviceDialog sid={sid}
    control={async (action, key) => session.current.id === sid && desktop.computer(action, sid, key)}
    pair={async (action, device) => session.current.id === sid && desktop.devices(action, sid, device)}
    native={async name => session.current.id === sid && (name === 'browser' ? desktop.browser(sid) : desktop.settings(name))}/>;
}

function SettingsPage({ initial }: { initial: Page }) {
  const [page, select] = useState(initial);
  const [query, search] = useState('');
  const current = sections.find(s => s.id === page)!;
  const matches = sections.filter(s => (s.id !== 'gateway' || window.buddyDesktop?.gateway) && (s.id !== 'models' || window.buddyDesktop?.models) &&
    [s.title,s.group,s.terms,s.hint].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  function jump(id: Page) { select(id); search(''); }
  return <div className="settings-page">
    <nav aria-label="设置分类">
      <button onClick={e => e.currentTarget.closest('dialog')?.close()}><ArrowLeft/>返回应用</button>
      <label><Search/><input type="search" placeholder="搜索" aria-label="搜索设置" value={query}
        onChange={e => search(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches[0]) jump(matches[0].id); }}/></label>
      {['应用','数据与隐私'].map(group => {
        const items = matches.filter(s => s.group === group);
        return items.length > 0 && <section key={group}>
          <h3>{group}</h3>
          {items.map(({id,title,icon:Icon}) => <button key={id} data-settings={id}
            aria-current={page === id ? 'page' : undefined} onClick={() => jump(id)}><Icon/>{title}</button>)}
        </section>;
      })}
      {!matches.length && <p role="status">没有匹配的设置</p>}
    </nav>
    <div className="settings-body" key={page}>
      <div>
        <h1>{current.title}</h1><p>{current.hint}</p>
        {page === 'appearance' && <section><h3>主题</h3><ThemePicker previews /></section>}
        {page === 'models' && <ProviderSettings />}
        {page === 'gateway' && <GatewaySettings />}
        {page === 'device' && <DeviceSettings />}
        {page === 'storage' && <Storage />}
        {page === 'keys' && <>
          <div className="preference-row">打开设置<kbd>{command} ,</kbd></div>
          <div className="preference-row">返回应用<kbd>Esc</kbd></div>
        </>}
      </div>
    </div>
  </div>;
}

function GatewaySettings() {
  const [address, setAddress] = useState('');
  useEffect(() => {
    window.buddyDesktop?.gatewayOrigin?.().then(value => {
      if (value) setAddress(current => current || value);
    });
  }, []);
  const [direct, setDirect] = useState(true);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const offline = '连接失败，请检查服务器地址、网络和 HTTPS 证书。';
  return <section className="gateway-settings">
    <h3>连接独立 Gateway</h3>
    <label>连接方式 <select value={direct ? 'https' : 'ssh'} onChange={event => { setDirect(event.target.value === 'https'); setToken(''); setError(''); }} disabled={busy}>
      <option value="https">HTTPS · 远程服务器</option><option value="ssh">本机 / SSH · 完整工作区</option>
    </select></label>
    {direct ? <p>仅向你信任的服务器提交 Gateway Token。首次连接后会保存设备凭据，有效期内可留空。</p> : <><p>输入本机服务端口。连接远程主机时，先通过 SSH 转发到本机同一端口。</p>
    <pre>ssh -N -L 127.0.0.1:4341:127.0.0.1:4341 user@host</pre></>}
    <form className="gateway-form" onSubmit={async event => {
      event.preventDefault();
      const port = Number(new FormData(event.currentTarget).get('port'));
      setBusy(true);
      setError('');
      try {
        const ok = await window.buddyDesktop?.gateway?.(direct ? address.trim() : port, direct ? token.trim() : '');
        if (ok === 'denied') return setError('Gateway Token 无效或服务器未启用密钥登录。');
        if (ok === 'missing') return setError('请填写 Gateway Token 或有效的一次性配对码。');
        if (!ok) return setError(direct ? offline : '请检查本机端口或 SSH 隧道。');
        if (direct) setAddress(new URL(address.trim()).origin);
      } catch { setError(offline); }
      finally { setToken(''); setBusy(false); }
    }}>
      {direct ? <label>服务器地址 <input type="url" required placeholder="https://example.com" value={address} disabled={busy} onChange={event => { setAddress(event.target.value); setToken(''); setError(''); }} /></label> : <label>本机端口 <input name="port" type="number" required min={1024} max={65535} defaultValue={4341} /></label>}
      {direct && <label>Gateway Token <input type="password" autoComplete="off" spellCheck={false} disabled={busy}
        placeholder="首次填写，也可用一次性配对码" value={token} onChange={event => setToken(event.target.value)} /></label>}
      <button type="submit" disabled={busy}>{busy ? '正在连接…' : '打开工作区'}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <p>仅连接自己信任的主机。新窗口使用独立缓存，关闭前请发送或另存草稿。</p>
  </section>;
}
