import { useEffect, useState, useRef, type ReactNode } from 'react';
import { Action, Icon } from './controls';
import type { MaterialSnapshot } from '../../../packages/contracts/src/index';
type Entry = Pick<MaterialSnapshot, 'source' | 'body' | 'kind' | 'revision'>;
type Save = (values: FormData, live: () => boolean) => Promise<void>;
function Form({
  children,
  label,
  save,
  kind,
}: {
  children: ReactNode;
  label: string;
  save: Save;
  kind: 'rename' | 'candidate' | 'memory';
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <form
      className="edit-form"
      id={kind === 'memory' ? 'memory-form' : undefined}
      data-candidate-form={kind === 'candidate' || undefined}
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const el = e.currentTarget;
        const live = () => !!el.closest('dialog[open]');
        setBusy(true);
        setError('');
        try {
          await save(new FormData(el), live);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset disabled={busy}>{children}</fieldset>
      <p
        role="alert"
        data-edit-error={kind === 'candidate' || undefined}
        data-memory-error={kind === 'memory' || undefined}
      >
        {error}
      </p>
      <button className="primary" disabled={busy} type="submit">
        {busy ? '正在保存…' : label}
      </button>
    </form>
  );
}
export function Rename({
  title,
  save,
}: {
  title: string;
  save: (name: string, live: () => boolean) => Promise<void>;
}) {
  return (
    <Form
      kind="rename"
      label="保存名称"
      save={(f, live) => {
        const title = String(f.get('title')).trim();
        if (!title) throw Error('请输入对话名称');
        return save(title, live);
      }}
    >
      <label>
        对话名称
        <input
          name="title"
          maxLength={100}
          required
          defaultValue={title}
          onFocus={(e) => e.target.select()}
        />
      </label>
    </Form>
  );
}
export function Candidate({
  item,
  save,
}: {
  item: { source: string; body: string; evidence: string };
  save: Save;
}) {
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    const notify = () => setChanged(true);
    window.addEventListener('yukii-candidates', notify);
    return () => window.removeEventListener('yukii-candidates', notify);
  }, []);
  return (
    <>
      {changed && <p role="status">记忆或建议有更新。已保留当前草稿，保存时会核对版本。</p>}
      <p className="muted">保存后请在列表确认，原话依据会保留。</p>
      <Form kind="candidate" label="保存建议" save={save}>
        <label>
          名称
          <input name="source" maxLength={80} required defaultValue={item.source} />
        </label>
        <label>
          建议内容
          <textarea name="body" maxLength={500} required defaultValue={item.body} />
        </label>
        <details>
          <summary>原话依据</summary>
          <p>{item.evidence}</p>
        </details>
      </Form>
    </>
  );
}
export function Memory({
  scope,
  items,
  summary,
  source,
  save,
  remove,
}: {
  scope: string;
  items: Entry[];
  summary?: { throughTurn: number; body: string };
  source?: string;
  save: (f: FormData, live: () => boolean, item?: Entry) => Promise<void>;
  remove: (item: Entry, live: () => boolean) => Promise<void>;
}) {
  const [entry, select] = useState(items.find((m) => m.source === source));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box}>
      <div className="scope-row">
        {['session', 'user'].map((s, i) => (
          <Action
            key={s}
            icon={i ? 'memory' : 'book'}
            id={'memory:' + s}
            style={scope === s ? 'primary' : 'secondary'}
          >
            {i ? '我的记忆（跨会话）' : '当前会话'}
          </Action>
        ))}
      </div>
      <p className="muted">删除资料不会清除已有的聊天记录。</p>
      <div className="memory-list">
        {items.length === 0 ? (
          <p>暂无保存的内容。</p>
        ) : (
          items.map((m, i) => (
            <article key={m.source}>
              <b>{m.source}</b>
              <small> · {m.kind === 'memory' ? '记忆' : '资料'}</small>
              <p>{m.body.slice(0, 180)}</p>
              <button
                type="button"
                data-action={'edit-memory:' + i}
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  select(m);
                  requestAnimationFrame(() => box.current?.querySelector<HTMLInputElement>('input')?.focus());
                }}
              >
                <Icon name="edit" />
                编辑
              </button>
              <button
                type="button"
                data-action={'delete-memory:' + i}
                disabled={busy}
                onClick={async (e) => {
                  e.stopPropagation();
                  setBusy(true);
                  try {
                    await remove(m, () => !!box.current?.closest('dialog[open]'));
                  } catch (err) {
                    setError(String(err));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Icon name="trash" />
                删除
              </button>
            </article>
          ))
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {scope === 'session' && summary && (
        <details>
          <summary>当前上下文摘要 · 前 {summary.throughTurn} 轮</summary>
          <p className="summary-text">{summary.body}</p>
        </details>
      )}
      <Form key={entry?.source} kind="memory" label="保存" save={(f, live) => save(f, live, entry)}>
        <label>
          名称
          <input name="source" required maxLength={256} defaultValue={entry?.source} />
        </label>
        <label>
          类型
          <select name="kind" defaultValue={entry?.kind}>
            <option value="memory">记忆</option>
            <option value="document">资料</option>
          </select>
        </label>
        <label>
          内容
          <textarea name="text" required maxLength={100000} defaultValue={entry?.body} />
        </label>
      </Form>
    </div>
  );
}
