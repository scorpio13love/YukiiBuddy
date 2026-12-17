import { useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../controls';
import type { DocumentRef } from './composer-document';
import { loadEntries, type LibraryPage } from './sources';
import { materialIdentity, materialVersion, staleMaterials } from './library-selection';

export type LibraryRequest = {
  sessionId: string;
  attached: DocumentRef[];
  cancel: () => void;
  insert: (refs: DocumentRef[]) => boolean;
};
type Query = { scope: string; offset: number; search: string };
const scopes = [
  ['all', '全部资料'],
  ['user', '我的资料'],
  ['session', '当前对话'],
];
export function LibraryDialog({
  request,
  close,
  revision,
}: {
  request: LibraryRequest;
  close: () => void;
  revision: number;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState<Query>({ scope: 'all', offset: 0, search: '' });
  const [selected, setSelected] = useState(new Map<string, DocumentRef>());
  const [result, setResult] = useState<LibraryPage | null>();
  const existing = new Set(request.attached.map(materialIdentity));
  const limit = Math.max(0, 8 - existing.size);
  const rows = result?.items ?? [];
  const stale = staleMaterials(selected, [...rows, ...(result?.checked ?? [])]);
  const valid = !!result && selected.size > 0 && !stale.size;
  function toggle(ref: DocumentRef, checked: boolean) {
    const next = new Map(selected);
    if (checked) next.set(materialVersion(ref), ref);
    else next.delete(materialVersion(ref));
    setSelected(next);
  }
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector('input')?.focus();
    return () => node.close();
  }, []);
  // 翻页和远端变更时重验已选版本。Revalidate off-page selections without losing checked rows.
  const selection = useRef(selected);
  useLayoutEffect(() => {
    selection.current = selected;
  }, [selected]);
  useLayoutEffect(() => {
    let active = true;
    setResult(undefined);
    list.current!.scrollTop = 0;
    loadEntries(request.sessionId, 'materials', query.search, {
      scope: query.scope,
      offset: query.offset,
      selected: [...selection.current.values()],
    }).then(
      (page) => {
        if (active) setResult(page);
      },
      () => {
        if (active) setResult(null);
      },
    );
    return () => {
      active = false;
    };
  }, [query, revision, request.sessionId]);
  function cancel() {
    dialog.current!.close();
    close();
    request.cancel();
  }
  function confirm() {
    if (!valid) return;
    // 先解除模态焦点限制，再把选区还给编辑器。Release modal focus before restoring the saved range.
    dialog.current!.close();
    if (request.insert([...selected.values()])) close();
    else dialog.current!.showModal();
  }
  return (
    <dialog
      className="library-picker"
      ref={dialog}
      aria-labelledby="library-picker-title"
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
    >
      <header>
        <div>
          <h2 id="library-picker-title">从资料库添加</h2>
          <p>选择资料，带入这条消息</p>
        </div>
        <button
          type="button"
          className="library-close"
          aria-label="关闭资料选择"
          title="关闭"
          onClick={cancel}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="library-toolbar">
        <input
          type="search"
          placeholder="搜索资料名称或正文"
          aria-label="搜索资料名称"
          value={query.search}
          onChange={(e) => setQuery({ ...query, offset: 0, search: e.currentTarget.value })}
        />
        <div className="library-scopes" role="group" aria-label="资料范围">
          {scopes.map(([scope, label]) => (
            <button
              key={scope}
              type="button"
              data-scope={scope}
              aria-pressed={query.scope === scope}
              onClick={() => setQuery({ ...query, scope, offset: 0 })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div ref={list} className="library-list" aria-live="polite">
        {result === undefined ? (
          <p className="library-empty">正在加载资料…</p>
        ) : result === null ? (
          <>
            <p className="library-empty">暂时无法加载资料</p>
            <button type="button" onClick={() => setQuery({ ...query })}>
              重新加载
            </button>
          </>
        ) : (
          <>
            {query.offset > 0 && (
              <button type="button" onClick={() => setQuery({ ...query, offset: query.offset - 30 })}>
                上一页
              </button>
            )}
            {!rows.length && (
              <div className="library-empty">
                <Icon name="folder" />
                <strong>{query.search ? '没有找到相关资料' : '这里还没有资料'}</strong>
                <p>{query.search ? '换个关键词试试。' : '可在左侧资料库中添加，之后在这里引用。'}</p>
              </div>
            )}
            {rows.map((row) => {
              const key = materialVersion(row.ref);
              const attached = existing.has(materialIdentity(row.ref));
              const subtitle = attached
                ? request.attached.some((r) => materialVersion(r) === key)
                  ? '已在消息中'
                  : '消息中已有旧版，请先移除旧引用'
                : row.description;
              return (
                <label className="library-row" key={key}>
                  <input
                    type="checkbox"
                    aria-label={row.title}
                    checked={attached || selected.has(key)}
                    disabled={attached || (!selected.has(key) && selected.size >= limit)}
                    onChange={(e) => toggle(row.ref, e.currentTarget.checked)}
                  />
                  <Icon name="folder" />
                  <span>
                    <strong>{row.title}</strong>
                    <small>{subtitle}</small>
                  </span>
                </label>
              );
            })}
            {result.more && (
              <button type="button" onClick={() => setQuery({ ...query, offset: query.offset + 30 })}>
                下一页
              </button>
            )}
          </>
        )}
      </div>
      <div className="library-selected" aria-label="已选资料" hidden={!selected.size}>
        {[...selected].map(([key, ref]) => {
          const reason = result && stale.get(key);
          return (
            <button
              key={key}
              type="button"
              className={'library-selected-chip' + (reason ? ' is-stale' : '')}
              aria-label={'取消选择 ' + ref.title}
              onClick={() => toggle(ref, false)}
            >
              <span>
                {ref.title}
                {reason && ' · ' + reason}
              </span>
              <Icon name="close" />
            </button>
          );
        })}
      </div>
      <footer>
        <span className="library-count">
          已选 {selected.size} 项 · 最多添加 {limit} 项
        </span>
        <div>
          <button type="button" className="library-cancel" onClick={cancel}>
            取消
          </button>
          <button type="button" className="library-confirm" onClick={confirm} disabled={!valid}>
            确认添加
          </button>
        </div>
      </footer>
    </dialog>
  );
}
