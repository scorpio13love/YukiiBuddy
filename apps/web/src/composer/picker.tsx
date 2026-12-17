import { useLayoutEffect, useRef } from 'react';
import type { Entry } from './sources';
import { iconPaths } from './icons';

export type PickerState = {
  items: Entry[];
  group: string;
  query: string;
  selected: number;
  loadError: boolean;
  search: (text: string) => void;
  choose: (index: number) => void;
  retry: () => void;
  back: () => void;
  hide: () => void;
  manage: () => void;
};

function SymbolIcon({ name }: { name: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={iconPaths[name] ?? iconPaths.skills} />
    </svg>
  );
}
function Empty({ loadError, query, group, retry, back, manage }: PickerState) {
  const skills = group === 'skills';
  const plugins = group === 'plugins';
  const [title, description] = loadError
    ? ['暂时无法加载', '请稍后重试，已输入的内容会保留。']
    : query
      ? ['没有找到相关内容', '试试更短的关键词，或返回查看全部分类。']
      : plugins
        ? ['暂无可用插件', '可在侧栏查看技能与连接器。']
        : skills
          ? ['还没有可选技能', '浏览技能目录，添加适合你的工作能力。']
          : ['还没有可引用的资料', '添加常用资料，下次就能在对话中引用。'];
  return (
    <div className="picker-empty">
      <span className="picker-empty-icon">
        <SymbolIcon name={query ? 'search' : plugins ? 'plugins' : skills ? 'skills' : 'materials'} />
      </span>
      <strong>{title}</strong>
      <p>{description}</p>
      {loadError ? (
        <button type="button" onClick={retry}>
          重新加载
        </button>
      ) : query ? (
        <button type="button" onClick={back}>
          查看全部
        </button>
      ) : (
        !plugins && (
          <button type="button" onClick={manage}>
            {skills ? '浏览技能' : '添加资料'}
          </button>
        )
      )}
    </div>
  );
}
function entryIcon(item: Entry, group: string) {
  if (item.category && item.id) return item.id;
  if (item.icon) return item.icon;
  if (item.mode || item.goal) return 'modes';
  if (item.ref?.kind === 'document') return 'materials';
  return group === 'plugins' ? 'plugins' : 'skills';
}

export function ContextPicker(props: PickerState) {
  const { items, group, query, selected, choose, hide, back, search } = props;
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (input.current && input.current.value !== query) input.current.value = query;
  }, [query]);
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest' });
  }, [selected, items]);
  return (
    <>
      <div
        className="picker-head"
        onMouseDown={(e) => {
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        }}
      >
        {group && (
          <button type="button" aria-label="返回全部分类" onClick={back}>
            <SymbolIcon name="back" />
          </button>
        )}
        <div className="picker-search">
          <SymbolIcon name="search" />
          <input
            ref={input}
            key={group}
            placeholder="搜索资料、技能或功能"
            aria-label="搜索上下文与能力"
            defaultValue={query}
            onChange={(e) => search(e.currentTarget.value)}
          />
        </div>
        <button type="button" aria-label="关闭选择面板" onClick={hide}>
          <SymbolIcon name="close" />
        </button>
      </div>
      <div className="picker-results" onMouseDown={(e) => e.preventDefault()}>
        {!items.length && <Empty {...props} />}
        {items.map((item, i) => (
          <button
            key={i}
            ref={selected === i ? active : null}
            type="button"
            className="picker-entry"
            data-selected={selected === i}
            aria-disabled={!!item.disabled}
            title={item.reason || item.description || item.title}
            onClick={() => choose(i)}
          >
            <span className="picker-icon">
              <SymbolIcon name={entryIcon(item, group)} />
            </span>
            <span className="picker-copy">
              <span className="picker-title">{item.title}</span>
              <small>{item.reason || item.description}</small>
            </span>
            {item.disabled ? (
              <span className="picker-status">未开放</span>
            ) : (
              item.category && <SymbolIcon name="chevron" />
            )}
          </button>
        ))}
      </div>
    </>
  );
}
