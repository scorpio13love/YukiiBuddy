import { useEffect, useState } from 'react';
import {api} from './api';
import { Inbox } from 'lucide-react';
import type { Navigation } from './model';

type Channel = {
  id: string;
  title: string;
  revision: number;
  status: 'ready' | 'starting' | 'off' | 'error';
  sessionId: string;
};
const labels = { ready: '接收中', starting: '正在初始化', off: '未启用', error: '暂时无法读取，将自动重试' };
export function InboxSettings({ nav }: { nav: Navigation }) {
  const [channels, update] = useState<Channel[]>(),
    [error, report] = useState(''),
    [busy, wait] = useState(false);
  useEffect(() => {
    let n = 0;
    async function refresh() {
      const current = ++n;
      try {
        const data = await api<Channel[]>('/sessions/inbox');
        if (current === n) update(data);
      } catch {
        if (current === n) report('无法读取接收设置。');
      }
    }
    void refresh();
    window.addEventListener('schedule.changed', refresh);
    return () => {
      n++;
      window.removeEventListener('schedule.changed', refresh);
    };
  }, []);
  async function change(channel: Channel) {
    wait(true);
    report('');
    try {
      const response = await fetch('/api/sessions/inbox', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: channel.id,
          revision: channel.revision,
          sessionId: channel.sessionId ? '' : nav.active,
        }),
      });
      if (!response.ok) report('设置已变化，请核对后重试。');
      window.dispatchEvent(new Event('schedule.changed'));
    } catch {
      report('无法更新接收设置。');
    } finally {
      wait(false);
    }
  }
  return (
    <details className="inbox-settings">
      <summary>
        <Inbox size={16} />
        消息触发 · 只读
      </summary>
      <p>
        启用后，每 30
        秒检查新消息。白名单测试群的文字或指定发件人的邮件主题须以「YukiiBuddy：」开头。匹配的正文会发给模型，在绑定对话中生成处理建议，不调用工具、不对外回复。
      </p>
      {channels?.length === 0 && <p>尚未配置接收源。请在本机配置测试群或 IMAP 邮箱和发件人白名单后重启。</p>}
      {channels?.map((c) => (
        <article key={c.id}>
          <div>
            <strong>{c.title}</strong> · {labels[c.status]}
            {c.sessionId && (
              <button data-action={'session:' + c.sessionId}>
                查看对话 · {nav.rows.find((r) => r.id === c.sessionId)?.title || '已绑定'}
              </button>
            )}
          </div>
          <button disabled={busy || (!c.sessionId && !nav.active)} onClick={() => change(c)}>
            {c.sessionId ? '停止接收' : '在当前对话启用'}
          </button>
        </article>
      ))}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
