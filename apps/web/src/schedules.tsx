import { InboxSettings } from './inbox';
import { useState, useEffect, useCallback, useRef } from 'react';
import { CalendarClock, Pause, Play, Plus, Trash2 } from 'lucide-react';
import { modal } from './dialog';
import type { Navigation } from './model';

type Task = {
  id: string;
  sessionId: string;
  source: string;
  prompt: string;
  nextAt: number | null;
  revision: number;
  status: 'paused' | 'active' | 'done';
  rule: string;
};
async function request<T>(method = 'GET', data?: unknown): Promise<T> {
  const r = await fetch('/api/sessions/schedules', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!r.ok) throw Error();
  return r.json();
}
const date = (n: number) => new Date(n).toLocaleString('zh-CN', { hour12: false });
function Create({ sid, title, refresh }: { sid: string; title: string; refresh: () => void }) {
  const [text, set] = useState(''),
    [error, warn] = useState(''),
    [busy, wait] = useState(false);
  const [preview, show] = useState<Task>();
  const [id] = useState(() => crypto.randomUUID());
  async function submit() {
    wait(true);
    warn('');
    try {
      const result = await request<Task>('POST', {
        sessionId: sid,
        id,
        source: text,
        preview: !preview,
      });
      if (!preview) show(result);
      else {
        document.querySelector<HTMLDialogElement>('#modal')?.close();
        refresh();
      }
    } catch {
      warn(preview ? '创建失败，请重新核对时间。' : '请先写时间，再写任务内容。可参考下面的示例。');
      show(undefined);
    } finally {
      wait(false);
    }
  }
  return (
    <form
      className="edit-form schedule-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label>
        在「{title}」中执行
        <textarea
          required
          maxLength={4096}
          rows={3}
          disabled={busy}
          placeholder="每个工作日上午 9 点，整理昨天的讨论"
          value={text}
          onChange={(e) => {
            set(e.target.value);
            show(undefined);
            warn('');
          }}
        />
      </label>
      <div className="examples">
        {[
          '10分钟后提醒我休息',
          '明天上午9点整理会议要点',
          '每天18:00总结今天的工作',
          '每周五下午3点起草周报',
        ].map((x) => (
          <button
            type="button"
            key={x}
            disabled={busy}
            onClick={() => {
              set(x);
              show(undefined);
              warn('');
            }}
          >
            {x}
          </button>
        ))}
      </div>
      <p className="muted">
        按电脑本地时间执行，沿用对话的工具权限。工作日按周一至周五计算。电脑离线时，恢复后仅补一次。
      </p>
      {preview?.nextAt && (
        <div role="status">
          首次执行约在 {date(preview.nextAt)}
          <br />
          {preview.prompt}
        </div>
      )}
      <div role="alert">{error}</div>
      <button disabled={busy || !text.trim()} className="primary">
        {preview ? '确认创建' : '预览时间'}
      </button>
    </form>
  );
}
export function Schedules({ nav }: { nav: Navigation }) {
  const [rows, set] = useState<Task[]>(),
    [error, warn] = useState('');
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++generation.current;
    try {
      const data = await request<Task[]>();
      if (n === generation.current) set(data);
    } catch {
      if (n === generation.current) warn('加载失败，请重新打开自动任务。');
    }
  }, []);
  useEffect(() => {
    void refresh();
    window.addEventListener('schedule.changed', refresh);
    return () => window.removeEventListener('schedule.changed', refresh);
  }, [refresh]);
  async function change(t: Task, status: string) {
    warn('');
    try {
      await request('PATCH', { id: t.id, revision: t.revision, status });
    } catch {
      warn('操作未完成，请核对最新状态。');
    }
    await refresh();
  }
  const name = (id: string) => nav.rows.find((x) => x.id === id)?.title || '关联对话';
  return (
    <section className="schedules">
      <div className="eco-heading">
        <div>
          <h1>
            <CalendarClock />
            自动任务
          </h1>
          <p>当前对话 · {name(nav.active)}</p>
        </div>
        <button
          className="primary"
          disabled={!nav.active}
          onClick={() =>
            modal('新建自动任务', <Create sid={nav.active} title={name(nav.active)} refresh={refresh} />)
          }
        >
          <Plus size={16} />
          新建自动任务
        </button>
      </div>
      <InboxSettings nav={nav} />
      {error && <p role="alert">{error}</p>}
      {rows?.length === 0 && (
        <div className="schedule-empty">
          <CalendarClock size={32} strokeWidth={1.4} />
          <h3>让重复的工作定时开始</h3>试试「每周五下午 3 点，根据本周对话起草周报」
        </div>
      )}
      {rows?.map((t) => (
        <article key={t.id}>
          <div>
            <strong>{t.source}</strong>
            <p>
              {t.status === 'paused'
                ? '已暂停'
                : t.status === 'done'
                  ? '已触发'
                  : t.nextAt && '下次执行 · ' + date(t.nextAt)}
            </p>
            <button data-action={'session:' + t.sessionId}>查看对话 · {name(t.sessionId)}</button>
          </div>
          {t.status !== 'done' && (
            <button onClick={() => change(t, t.status === 'paused' ? 'active' : 'paused')}>
              {t.status === 'paused' ? (
                <>
                  <Play size={15} />
                  恢复
                </>
              ) : (
                <>
                  <Pause size={15} />
                  暂停
                </>
              )}
            </button>
          )}
          <button onClick={() => change(t, 'cancelled')}>
            <Trash2 size={15} />
            {t.status === 'done' ? '移除' : '取消'}
          </button>
        </article>
      ))}
      {!!rows?.length && (
        <p>暂停和取消仅影响后续触发。已触发的任务可在对话中停止。过期的单次任务恢复后立即执行。</p>
      )}
    </section>
  );
}
