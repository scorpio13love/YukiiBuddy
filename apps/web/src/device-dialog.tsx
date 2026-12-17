import { useEffect, useState } from 'react';

type Phone = { id: string; name: string; workDefault?: boolean };
export type Pairing = { persistent?: boolean; offline?: boolean; local?: boolean; qr?: string; devices: Phone[]; online: boolean; code?: string; multi?: boolean; origin?: string };
export type Preferences = {
  enabled: boolean;
  autonomous?: boolean;
  accessibility?: boolean;
  screen?: string;
  target?: string | null;
  observe?: boolean;
  vision?: boolean;
  visionModel?: string;
  blocked: { id: string; name: string }[];
  phones: string[];
};
type Control =
  'accessibility' | 'screen-settings' | 'reveal-app' | 'autonomous' | 'manual' | 'preferences' | 'enable' | 'disable' | 'observe' | 'vision' | 'block' | 'unblock' | 'phone' | 'reset';
type Pair = 'lan' | 'lanStop' | 'lanRemember' | 'lanTemporary' | 'list' | 'cancel' | 'myPhone' | 'revoke';
type Native = 'files' | 'test' | 'notifications' | 'browser';
type Props = {
  sid: string;
  control: (action: Control, key: string) => Promise<Preferences | false>;
  pair: (action: Pair, key?: string) => Promise<Pairing | false>;
  native: (action: Native) => Promise<boolean>;
};

export function DeviceDialog({ sid, control, pair, native }: Props) {
  const [prefs, setPrefs] = useState<Preferences>();
  const [data, setData] = useState<Pairing | false>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch {
      setError('操作未完成，请刷新后核对权限。');
    } finally {
      setBusy(false);
    }
  }
  async function update(action: Control, key = '') {
    const value = await control(action, key);
    if (value) setPrefs(value);
    else if (action !== 'preferences') setError('无法修改电脑操控设置，请检查权限。');
  }
  async function devices(action: Pair, id?: string) {
    if (action === 'lanStop' && data && (data.persistent || data.offline) &&
        !window.confirm('停止局域网连接并清除本机记住的配对？下次需要重新扫码。')) return;
    if (action === 'revoke' && !window.confirm('解除配对后，这台设备将无法继续访问电脑。再次连接需要重新扫码。')) return;
    const result = await pair(action, id);
    if (!result && ['lanRemember','lanTemporary','revoke'].includes(action)) {
      setError('设置未保存，请重新打开设置核对。');
      return;
    }
    if (!result && action === 'lan') setError('局域网连接失败，请检查 Wi-Fi 和本地网络权限。');
    setData(result);
    await update('preferences');
  }
  useEffect(() => {
    void run(async () => {
      await Promise.all([update('preferences'), pair('list').then(setData)]);
    });
  }, []);
  useEffect(() => {
    const refresh = () => { void update('preferences').catch(() => setError('无法检测当前权限。')); };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [sid]);
  useEffect(() => {
    if (!data || data.offline || (!data.code && data.online) || busy) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void pair('list').then(next => { if (!cancelled) setData(next); }).catch(() => {
        if (!cancelled) setError('请刷新手机连接状态。');
      });
    }, 2000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [data, busy, sid]);
  function local(action: Native, label: string) {
    return (
      <button
        disabled={busy}
        className="secondary"
        data-native={action}
        onClick={() =>
          run(async () => {
            if (!(await native(action))) setError('无法打开，请检查系统设置。');
          })
        }
      >
        {label}
      </button>
    );
  }
  function toggle(action: Control, label: string, checked: boolean, key = '') {
    return (
      <button
        disabled={busy}
        className="control-switch"
        role="switch"
        aria-label={label}
        aria-checked={checked}
        data-control={action}
        data-key={key}
        onClick={() => run(() => update(action, key))}
      />
    );
  }
  function edit(action: Control, label: string, key = '') {
    return (
      <button
        disabled={busy}
        className={action === 'block' ? 'secondary' : ''}
        data-control={action}
        data-key={key}
        onClick={() => run(() => update(action, key))}
      >
        {label}
      </button>
    );
  }
  function phone(action: Pair, label: string, id?: string) {
    return (
      <button
        disabled={busy}
        className={!id && action !== 'cancel' ? 'secondary' : ''}
        data-pair={action}
        data-id={id}
        onClick={() => run(() => devices(action, id))}
      >
        {label}
      </button>
    );
  }
  return (
    <>
      <p>关闭窗口后任务继续运行。退出应用将停止本机服务。</p>
      {local('browser', '在浏览器打开当前对话')}
      {error && <p role="alert">{error}</p>}
      <section id="phone-access">
        {data === undefined ? (
          '正在检查手机连接…'
        ) : !data ? (
          <>
            <h3>连接手机</h3>
            <p>仅限我的设备。手机连接同一 Wi-Fi，扫码后可查看当前及所有未归档对话、工具结果，新建和同步后续对话。配对后可访问项目文件、管理对话和自动任务、审批工具操作并操控电脑。请勿分享二维码。</p>
            {phone('lan', '生成局域网二维码')}
          </>
        ) : data.offline ? (
          <>
            <h3>连接手机 · 未恢复</h3>
            <p>请连接原 Wi-Fi 后重试。若电脑地址已变或证书到期，请清除旧配对再扫码。</p>
            {phone('lan','重试连接')} {phone('lanStop','清除旧配对')}
          </>
        ) : (
          <>
            <h3>我的设备</h3>
            <p>{data.online ? '已连接配对服务' : '正在连接…'} · 仅用自己的手机扫码。配对即允许访问同步对话、项目文件、任务管理、工具审批和电脑操控。</p>
            {data.devices.map(p => (
              <div className="paired-phone" key={p.id}>
                <span><strong>{p.name}</strong><small>{p.workDefault ? '已配对' : '旧版配对 · 请解除后重新扫码'} · {p.id.slice(0,6)}</small></span>
                {phone('revoke','解除配对',p.id)}
              </div>
            ))}
            {data.code ? (
              <>
                <p>
                  {data.qr ? '扫码连接我的设备（5 分钟有效）' : <>手机访问 {data.origin}，输入一次性配对码（5 分钟有效）</>}
                </p>
                {data.qr ? <img width="210" height="210" src={data.qr} alt="手机一次性配对二维码" /> :
                  <strong data-pair-code="">{data.code}</strong>} {phone('cancel', '取消')}
              </>
            ) : (
              data.online && (
                <>
                  {phone('myPhone', '配对我的设备')}
                </>
              )
            )}
            {data.local && <details className="pair-network">
              <summary>连接设置</summary>
              {phone(data.persistent ? 'lanTemporary' : 'lanRemember', data.persistent ? '改为仅本次连接' : '记住连接并随应用启动')}
              {phone('lanStop', '停止局域网连接')}
            </details>}
          </>
        )}
      </section>
      <section id="control-access">
        {prefs && (
          <>
            <div>
              <strong>电脑应用操控</strong>
              {toggle(prefs.enabled ? 'disable' : 'enable', '电脑应用操控', prefs.enabled)}
            </div>
            <p>
              使用 /computer 发起任务。按 ⌃⌥X
              可停止后续操作，已执行的动作无法撤回。
            </p>
            {prefs.enabled && prefs.accessibility !== undefined && (
              <>
                <div>
                  <strong>辅助功能 · {prefs.accessibility ? '已允许' : '未生效'}</strong>
                  {!prefs.accessibility && edit('accessibility', '打开系统设置')}
                </div>
                <div>
                  <strong>屏幕录制 · {prefs.screen === 'granted' ? '已允许' : '未生效'}</strong>
                  {prefs.screen !== 'granted' && edit('screen-settings', '打开系统设置')}
                </div>
                <div>
                  {edit('reveal-app', '在访达中显示当前应用')}
                  {edit('preferences', '重新检测')}
                </div>
              </>
            )}
            {prefs.enabled && <>
              <div>
                <strong>自主打开和切换应用</strong>
                {toggle(prefs.autonomous ? 'manual' : 'autonomous', '自主打开和切换应用', !!prefs.autonomous)}
              </div>
              <p>{prefs.autonomous
                ? '本机任务可启动未禁止的应用、操作项目文件，并向模型发送窗口控件和识别文字。截图留在本机。已信任的手机可使用相同的自主操控范围。'
                : '切换到目标应用，按 ⌃⌥Y 绑定。只操作选中的应用。'}</p>
            </>}
            {prefs.target && (
              <>
                <div>
                  当前应用 · {prefs.target}
                  {edit('reset', '解除绑定')}
                </div>
                <div>
                  <strong>识别窗口文字与控件</strong>
                  {toggle('observe', '识别窗口文字与控件', !!prefs.observe, prefs.target)}
                </div>
                <p>
                  仅限本次绑定的应用和电脑端发起的操作。默认在本机识别，向当前模型服务商发送文字、坐标、控件名称和状态。只有单独授权后才会发送截图。需要
                  macOS 14 及录屏权限。
                </p>
                {prefs.visionModel && (
                  <>
                    <div>
                      <strong>下一轮发送窗口截图</strong>
                      {toggle('vision', '下一轮发送窗口截图', !!prefs.vision, prefs.visionModel)}
                    </div>
                    <p>
                      仅下一轮本机电脑控制。每次查看会在本机连续采样，选取一张稳定的 {prefs.target} 完整窗口截图发送给{' '}
                      {prefs.visionModel}。同时开启控件识别时，还会附上控件名称和状态。请先关闭敏感内容。按 ⌃⌥X 可停止后续操作。
                    </p>
                  </>
                )}
              </>
            )}
            <div>
              <strong>禁止 YukiiBuddy 操作的应用</strong>
              {edit('block', '添加应用')}
            </div>
            {prefs.blocked.map((x) => (
              <div key={x.id}>
                {x.name}
                {edit('unblock', '移除', x.id)}
              </div>
            ))}
            {!prefs.blocked.length && <p>尚未添加应用</p>}
          </>
        )}
      </section>
      <h3>文件与文件夹</h3>
      <p>从右侧文件面板选择项目文件夹。仅授权需要的目录，文件内容可能会发送给模型。无需完全磁盘访问。</p>
      {local('files', '文件与文件夹设置')}
      <h3>通知</h3>
      <p>窗口在后台时，提示回复完成、失败和等待确认。未收到测试通知时，请检查系统通知设置。</p>
      {local('test', '发送测试通知')} {local('notifications', '通知设置')}
    </>
  );
}
