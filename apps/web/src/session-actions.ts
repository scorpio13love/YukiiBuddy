import { createElement } from 'react';
import { api } from './api';
import { toast } from './feedback';
import { modal } from './dialog';
import { GoalHistory } from './session-dialogs';
import { goalNames, session } from './session-store';
import type { GoalView, SessionMode } from '../../../packages/contracts/src/index';
type GoalResponse = { goal: GoalView | null };
export const modeLabels: Record<string, string> = {
  default: '默认模式',
  ask: '仅问答 Ask',
  plan: '计划 Plan',
};
export async function changeMode(mode: string) {
  const id = session.current.id;
  try {
    const value = await api<SessionMode>(`/sessions/${id}/mode`, 'PUT', {
      mode,
      expectedRevision: session.current.modeRevision,
    });
    if (session.current.id === id && value.revision >= session.current.modeRevision) {
      session.setMode(id, value);
      toast('已切换为' + modeLabels[value.mode] + '，对后续提交生效。');
    }
  } catch (e) {
    if (session.current.id === id) {
      const value = await api<SessionMode>(`/sessions/${id}/mode`);
      if (session.current.id !== id || value.revision < session.current.modeRevision) return;
      session.setMode(id, value);
    }
    throw e;
  }
}
const goalReasons: Record<string, string> = {
  cleared: '目标已清除，历史记录保留',
  created: '目标已保存',
  user_paused: '你已暂停',
  human_message: '新消息优先，目标已暂停',
  user_cancelled: '你已停止回复',
  mode_changed: '切换模式后暂停',
  mode_requires_default: '请切回默认模式，再恢复目标',
  runtime_unavailable: '运行服务尚未就绪，请稍后恢复',
  runtime_restarted: '运行服务重启，请核对结果后手动恢复',
  budget_exhausted: '达到轮数或时限上限',
  GOAL_BUDGET_EXHAUSTED: '达到时限上限',
  missing_progress_report: '本轮未报告目标进度，请查看回复',
  cancelled: '本轮已停止',
  runtime_interrupted: '执行中断，请核对结果',
};
export async function goalAction(action: string, extra = {}, expected = session.current.goal?.revision ?? 0) {
  const id = session.current.id;
  try {
    const { goal } = await api<GoalResponse>(`/sessions/${id}/goal`, 'PUT', {
      action,
      expectedRevision: expected,
      expectedPermissionRevision: session.current.permissionRevision,
      ...extra,
    });
    if (session.current.id === id) {
      session.setGoal(id, goal);
    }
    return goal;
  } catch (e) {
    const { goal } = await api<GoalResponse>(`/sessions/${id}/goal`);
    if (session.current.id === id) {
      session.setGoal(id, goal);
    }
    throw e;
  }
}
export function showGoalHistory() {
  const sid = session.current.id;
  const d = modal(
    '目标历史',
    createElement(GoalHistory, {
      load: (cursor) => api(`/sessions/${sid}/goal/history` + (cursor ? `?before=${cursor}` : '')),
      names: goalNames,
      reasons: goalReasons,
    }),
  );
  d.dataset.goalHistory = sid;
}

// Re-read account favorites on return and while the catalog is visible.
