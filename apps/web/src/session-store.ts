import { useSyncExternalStore } from 'react';
import type { SessionAccess, SessionMode, GoalView, HostChange } from '../../../packages/contracts/src/index';
import { subscribeSession, type SessionProjection } from '../../../packages/client/src/session-stream.ts';
const statusNames: Record<string, string> = {
  connecting: '正在连接',
  connected: '实时同步',
  reconnecting: '断线重连中',
  unavailable: '连接不可用',
  'replay-error': '同步异常，请刷新',
};
export const goalNames: Record<string, string> = {
  active: '正在推进',
  paused: '已暂停',
  blocked: '需要处理',
  complete: '已完成',
  cleared: '已清除',
};

type Snapshot = Readonly<{
  id: string;
  mode: string;
  modeRevision: number;
  permission: string;
  permissionRevision: number;
  node?: string;
  projectName?: string | null;
  goal: GoalView | null;
  connection: string;
  sending: boolean;
}>;
let current: Snapshot = {
  id: '',
  mode: 'default',
  modeRevision: 0,
  permission: 'auto',
  permissionRevision: 0,
  goal: null,
  connection: 'connecting',
  sending: false,
};
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(next: Snapshot) {
  current = next;
  for (const notify of listeners) notify();
}

// 只发布当前会话的快照，旧请求不能覆盖新版本。Reject stale responses after navigation or SSE updates.
export const session = {
  get current() {
    return current;
  },
  activate(id: string, access: SessionAccess, mode: SessionMode, goal: GoalView | null) {
    publish({
      id,
      mode: mode.mode,
      modeRevision: mode.revision,
      permission: access.permission,
      permissionRevision: access.revision,
      node: access.node,
      projectName: access.projectName,
      goal,
      connection: 'connecting',
      sending: false,
    });
  },
  setAccess(id: string, access: SessionAccess) {
    if (id !== current.id || access.revision < current.permissionRevision) return;
    publish({
      ...current,
      permission: access.permission,
      permissionRevision: access.revision,
      node: access.node ?? current.node,
      projectName: 'projectName' in access ? access.projectName : current.projectName,
    });
  },
  setMode(id: string, mode: SessionMode) {
    if (id === current.id && mode.revision >= current.modeRevision)
      publish({ ...current, mode: mode.mode, modeRevision: mode.revision });
  },
  setGoal(id: string, goal: GoalView | null) {
    if (id === current.id && (goal?.revision ?? 0) >= (current.goal?.revision ?? 0))
      publish({ ...current, goal });
  },
  setSending(id: string, sending: boolean) {
    if (id === current.id) publish({ ...current, sending });
  },
};
export function useSession() {
  const snapshot = useSyncExternalStore(subscribe, () => current);
  const g = snapshot.goal;
  const goal =
    g && g.status !== 'cleared'
      ? { ...g, label: g.status === 'active' ? '进行中的目标' : goalNames[g.status] + '的目标' }
      : null;
  return { ...snapshot, goal, connectionLabel: statusNames[snapshot.connection] };
}

// 设置游标属于 Host，切换对话时保留。Only the Host settings cursor survives navigation.
const settingsView = { seq: 0 };
let active: AbortController | undefined;
export function disconnect() {
  active?.abort();
  active = undefined;
}
export function connect(
  view: SessionProjection,
  onChange: (event: HostChange) => void,
  paint: () => void,
  onActivity: () => void,
) {
  disconnect();
  active = new AbortController();
  const { signal } = active;
  let timer: number | undefined;
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  function onStatus(connection: string) {
    if (!signal.aborted) publish({ ...current, connection });
  }
  void subscribeSession({
    url: '/api/sessions/' + view.sessionId + '/events',
    view,
    signal,
    onStatus,
    settings: { view: settingsView, onEvent: onChange },
    onEvent() {
      onActivity();
      timer ??= window.setTimeout(() => {
        timer = undefined;
        paint();
      }, 35);
    },
  }).catch(() => onStatus('unavailable'));
}
