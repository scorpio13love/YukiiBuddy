import { useEffect, useState } from 'react';
import { ChevronDown, RefreshCw, Trash2 } from 'lucide-react';
import { openSettings } from './settings';

const names = { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic · Claude' };
type Provider = keyof typeof names;
const ids = Object.keys(names) as Provider[];
export type State = {
  selected: { provider: Provider; model: string } | null;
  models: Record<Provider, string[]>;
  persistent?: boolean;
  saved?: boolean;
  vision?: boolean;
  error?: string;
};
const bridge = window.buddyDesktop?.models;
const changed = 'yukii-models-changed';

export function showProviders() {
  openSettings('models');
}
export async function modelReady() {
  if (!bridge || (await bridge('list'))?.selected) return true;
  showProviders();
  return false;
}

function useModels() {
  const [state, set] = useState<State>();
  useEffect(() => {
    const sync = () => { void bridge?.('list').then(set); };
    sync();
    window.addEventListener(changed, sync);
    return () => window.removeEventListener(changed, sync);
  }, []);
  return state;
}

export function ProviderSettings() {
  const state = useModels();
  const [provider, choose] = useState<Provider>('deepseek');
  const [key, edit] = useState('');
  const [busy, wait] = useState(false);
  const [note, inform] = useState('');
  const models = state?.models[provider] || [];
  async function update(action: string, value?: string) {
    if (!bridge || busy) return;
    wait(true);
    inform('');
    try {
      const next = await bridge(action, provider, value);
      if (!next || next.error) return inform(next?.error || '无法保存，请检查系统钥匙串。');
      edit('');
      if (action === 'unlock' || action === 'temporary') {
        window.dispatchEvent(new Event(changed));
        return inform(next.persistent ? '已切换到本机加密配置' : '已切换到临时配置');
      }
      if (action === 'probe') { window.dispatchEvent(new Event(changed)); return inform('图像定位与工具调用检测通过'); }
      inform(action === 'remove' ? '已移除配置' : action === 'select' ? '已切换模型' : '已更新模型列表');
      window.dispatchEvent(new Event(changed));
    } finally { wait(false); }
  }
  return <section className="provider-settings">
    <label>API Key 存储方式
      <select disabled={busy || !state} value={state?.persistent ? 'unlock' : 'temporary'}
        onChange={e => void update(e.target.value)}>
        <option value="temporary">仅本次运行</option>
        <option value="unlock">{state?.saved ? '解锁本机加密配置' : '本机加密保存'}</option>
      </select>
    </label>
    <p>{state?.persistent ? '使用系统钥匙串加密，重启后需在此解锁。' :
      '新输入的密钥退出后清除。切换存储方式不会复制密钥。'}手机使用电脑当前模型。</p>
    <p>新任务会将对话和相关资料发送给所选服务商。</p>
    <div className="provider-tabs">{ids.map(id =>
      <button key={id} disabled={busy} aria-pressed={provider === id}
        onClick={() => { choose(id); edit(''); inform(''); }}>
        {names[id]}{state?.models[id].length ? <i title="已配置" /> : null}
      </button>)}</div>
    <form onSubmit={e => { e.preventDefault(); void update('refresh', key.trim()); }}>
      <label htmlFor="provider-secret">API Key</label>
      <input id="provider-secret" type="password" autoComplete="off" spellCheck={false}
        value={key} disabled={busy} onChange={e => edit(e.target.value)}
        placeholder={models.length ? '已配置，输入新密钥可替换' : '粘贴 ' + names[provider] + ' 密钥'} />
      <div>
        <button className="primary" disabled={busy || (!key.trim() && !models.length)}>
          <RefreshCw size={14} />{busy ? '请稍候…' : key.trim() || !models.length ? (state?.persistent ? '验证并保存' : '验证并使用') : '刷新模型'}
        </button>
        {!!models.length && <button type="button" disabled={busy} onClick={() => update('remove')}>
          <Trash2 size={14} />移除配置</button>}
      </div>
    </form>
    <p role="status">{note || state?.error || '验证成功后会自动获取账号可见的模型。'}</p>
    {!!models.length && <label>对话模型
      <select disabled={busy} value={state?.selected?.provider === provider ? state.selected.model : ''}
        onChange={e => update('select', e.target.value)}>
        <option disabled value="">选择模型切换到此服务商</option>
        {models.map(name => <option key={name}>{name}</option>)}
      </select>
    </label>}
    {state?.selected?.provider === provider && (provider === 'deepseek' && state.selected.model !== 'deepseek-flash'
      ? <p>电脑控制可使用本机文字识别，截图留在本机。</p>
      : state.vision ? <p>支持图像定位与工具调用。可在「执行电脑」中单独授权下一轮截图。</p>
      : <><p>向当前模型发送一张合成图，检测图像定位与工具调用。可能产生少量费用，不读取桌面。</p>
        <button className="secondary" disabled={busy || !!key} onClick={() => update('probe', state.selected!.model)}>检测视觉能力</button></>)}
  </section>;
}

export function ModelPicker() {
  const state = useModels();
  const [error, setError] = useState(false);
  if (!bridge) return <span className="model">跟随服务端</span>;
  if (!state?.selected) return <button type="button" className="model" onClick={showProviders}>配置模型</button>;
  const { provider, model } = state.selected;
  const label = model.replace(/^deepseek-(flash|chat|reasoner)$/i, (_, suffix: string) =>
    'DeepSeek ' + suffix[0].toUpperCase() + suffix.slice(1));
  return <label className="model model-picker" title={names[provider] + ' · ' + model}>
    <span>{error ? '切换失败' : label}</span><ChevronDown size={13}/>
    <select aria-label="选择对话模型" value={provider + ' ' + model} onChange={async e => {
      if (e.target.value === 'settings') return showProviders();
      const [id, name] = e.target.value.split(' ');
      const next = await bridge('select', id, name);
      setError(!next || !!next.error);
      window.dispatchEvent(new Event(changed));
    }}>
      {ids.filter(id => state.models[id].length).map(id => <optgroup key={id} label={names[id]}>
        {state.models[id].map(name => <option key={name} value={id + ' ' + name}>{name}</option>)}
      </optgroup>)}
      <option value="settings">模型设置…</option>
    </select>
  </label>;
}
