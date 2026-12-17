import { useEffect, useState } from 'react';

type Existing = { kind: string; body: string; revision: string };
export type Suggestion = {
  id: string;
  source: string;
  body: string;
  evidence: string;
  revision: number;
  reviewRevision: string | null;
  existingUser?: Existing | null;
  existingSession?: Existing | null;
  related: { duplicate?: boolean; contradiction?: boolean; scope: string; source: string; body: string }[];
};
export function Suggestions({
  items,
  edit,
  decide,
  refresh,
}: {
  items: Suggestion[];
  edit: (item: Suggestion) => void;
  refresh: () => void;
  decide: (item: Suggestion, scope: 'user' | 'session' | 'dismiss') => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    const update = () => setChanged(true);
    window.addEventListener('yukii-candidates', update);
    return () => window.removeEventListener('yukii-candidates', update);
  }, []);
  async function submit(item: Suggestion, scope: 'user' | 'session' | 'dismiss') {
    setBusy(true);
    try {
      await decide(item, scope);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <p className="muted">这些只是从你的原话提出的建议，尚未写入记忆。确认后才用于后续对话。</p>
      <div className="memory-list">
        {!items.length && <p>暂无待确认建议。普通任务内容不需要保存为长期记忆。</p>}
        {items.map((item, i) => {
          const duplicate = item.related.some((r) => r.duplicate);
          return (
            <article key={item.id}>
              <h3>{item.source}</h3>
              <p>{item.body}</p>
              {item.related.map((r, j) => (
                <p key={j} className="muted">
                  {r.duplicate
                    ? '内容已保存'
                    : r.contradiction
                      ? '偏好可能相互矛盾，请核对'
                      : '可能涉及同一偏好'}{' '}
                  · {r.scope === 'user' ? '我的记忆' : '本对话'} · {r.source}
                  <br />
                  {r.body}
                </p>
              ))}
              <details>
                <summary>原话依据</summary>
                <p>{item.evidence}</p>
              </details>
              {[item.existingUser, item.existingSession].map(
                (entry, j) =>
                  entry && (
                    <p className="muted" key={j}>
                      {j ? '本对话' : '我的记忆'}中已有同名
                      {entry.kind === 'document' ? '资料（不能替换）' : '记忆'} · {entry.body}
                    </p>
                  ),
              )}
              <div className="detail-actions">
                <button
                  disabled={busy}
                  data-candidate-edit={i}
                  className="secondary"
                  onClick={() => edit(item)}
                >
                  编辑建议
                </button>
                {!duplicate && item.existingUser?.kind !== 'document' && (
                  <button
                    disabled={busy}
                    data-candidate={i}
                    data-scope="user"
                    className="primary"
                    onClick={() => submit(item, 'user')}
                  >
                    {item.existingUser ? '替换我的同名记忆' : '保存到我的记忆'}
                  </button>
                )}
                {!duplicate && item.existingSession?.kind !== 'document' && (
                  <button
                    disabled={busy}
                    data-candidate={i}
                    data-scope="session"
                    className="secondary"
                    onClick={() => submit(item, 'session')}
                  >
                    {item.existingSession ? '替换本对话同名记忆' : '仅本对话记住'}
                  </button>
                )}
                <button
                  disabled={busy}
                  data-candidate={i}
                  data-scope="dismiss"
                  className="text-button"
                  onClick={() => submit(item, 'dismiss')}
                >
                  忽略
                </button>
              </div>
            </article>
          );
        })}
      </div>
      <p data-candidate-error="" role="alert">
        {failed && '保存失败，请刷新后核对最新记忆。'}
      </p>
      <button
        data-candidate-refresh=""
        hidden={!failed && !changed}
        disabled={busy}
        className="secondary"
        onClick={refresh}
      >
        其他端有更新，刷新列表
      </button>
    </>
  );
}

type HistoryItem = {
  seq: number;
  goal: {
    status: string;
    reason: string;
    text: string;
    updatedAt: number;
    revision: number;
    turns: number;
    tokens: number;
    references?: { title: string; version: string }[];
    materials?: { source: string }[];
  };
};
export function GoalHistory({
  load,
  names,
  reasons,
}: {
  load: (cursor: number | null) => Promise<{ items: HistoryItem[]; next: number | null }>;
  names: Record<string, string>;
  reasons: Record<string, string>;
}) {
  const [rows, setRows] = useState<HistoryItem[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [latest, setLatest] = useState(0);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  async function read(before: number | null) {
    setBusy(true);
    setFailed(false);
    try {
      const page = await load(before);
      setRows((old) => (before ? [...old, ...page.items] : page.items));
      setCursor(page.next);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const sync = (e: Event) => setLatest((old) => Math.max(old, (e as CustomEvent<number>).detail));
    window.addEventListener('yukii-goal-history', sync);
    void read(null);
    return () => window.removeEventListener('yukii-goal-history', sync);
  }, []);
  return (
    <>
      <p>记录目标创建、编辑和状态变化。清除目标不会删除这些记录。</p>
      <button
        className="secondary"
        data-history-refresh=""
        hidden={!failed && latest <= (rows[0]?.seq ?? 0)}
        disabled={busy}
        onClick={() => read(null)}
      >
        {failed ? '加载失败，重试' : '有新变化，刷新'}
      </button>
      <div data-history-list="" aria-live="polite">
        {!rows.length && !busy && !failed && '还没有目标记录。'}
        {rows.map(({ seq, goal: g }) => (
          <article key={seq} className="goal-history-entry">
            <header>
              <b>{names[g.status] ?? g.status}</b>
              <small>
                {new Date(g.updatedAt).toLocaleString()} · v{g.revision}
              </small>
            </header>
            <p>{g.text}</p>
            <small>{reasons[g.reason] ?? g.reason}</small>
            <div>
              {g.references?.map((r, i) => (
                <span className="sent-skill" key={i}>
                  {r.title} · {r.version}
                </span>
              ))}
              {g.materials?.map((m, i) => (
                <span className="sent-skill" key={i}>
                  {m.source}
                </span>
              ))}
            </div>
            <small>
              {g.turns} 轮 · {g.tokens} tokens
            </small>
          </article>
        ))}
      </div>
      <button
        className="secondary"
        data-history-more=""
        hidden={!cursor}
        disabled={busy}
        onClick={() => read(cursor)}
      >
        加载更多
      </button>
    </>
  );
}
