import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Action, Icon } from './controls';
import type { Navigation, Conversation } from './model';

function SessionActions({ session }: { session: Conversation }) {
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // 只在展开时聚焦，避免 SSE 更新抢走焦点。Focus once on open, never on stream updates.
    group.current?.querySelector('button')?.focus();
    group.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    const count = buttons.length;
    if (index < 0) return;
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % count;
        break;
      case 'ArrowUp':
        next = (index + count - 1) % count;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    buttons[next].focus();
  }

  const { id, pinned, archived } = session;
  return (
    <div ref={group} className="session-actions" role="group" aria-label="对话操作" onKeyDown={navigate}>
      <Action icon="edit" id={'rename:' + id}>
        重命名
      </Action>
      {!archived && (
        <Action icon={pinned ? 'unpin' : 'pin'} id={'pin:' + id}>
          {pinned ? '取消置顶' : '置顶'}
        </Action>
      )}
      <Action icon={archived ? 'restore' : 'archive'} id={'archive:' + id}>
        {archived ? '恢复对话' : '归档'}
      </Action>
    </div>
  );
}

export function SessionList({ nav }: { nav: Navigation }) {
  if (!nav.rows.length)
    return (
      <p className="list-empty">{nav.query ? '没有匹配的对话' : nav.archive ? '暂无归档对话' : '暂无对话'}</p>
    );
  const group = (title: string, rows: Conversation[]) =>
    rows.length > 0 && (
      <>
        <div className="nav-label">{title}</div>
        {rows.map((s) => (
          <div key={s.id} className={'session-item' + (nav.active === s.id ? ' selected' : '')}>
            <Action style="recent" icon={s.pinned ? 'pin' : 'chat'} id={'session:' + s.id}>
              <span>{s.title}</span>
            </Action>
            <button
              type="button"
              className="session-more"
              aria-label="对话操作"
              aria-expanded={nav.menu === s.id}
              data-action={'session-menu:' + s.id}
            >
              <Icon name="more" />
            </button>
            {nav.menu === s.id && <SessionActions session={s} />}
          </div>
        ))}
      </>
    );
  return nav.archive ? (
    group('已归档', nav.rows)
  ) : (
    <>
      {group(
        '置顶',
        nav.rows.filter((s) => s.pinned),
      )}
      {group(
        '最近对话',
        nav.rows.filter((s) => !s.pinned),
      )}
    </>
  );
}
