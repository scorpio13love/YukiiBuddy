import { ToolError, type Tool } from './index.ts';
import type { GoalDecision } from '../../host/src/goals.ts';
export function goalReport(check: () => void, report: (decision: GoalDecision) => void): Tool {
  return {
    name: 'goal_report',
    description:
      'Final tool call of a goal turn, once only. Never use for intermediate updates or alongside other calls. Report: complete with evidence, blocked with the missing information or permission, continue for remaining work. This does not bypass tool permissions.',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['continue', 'complete', 'blocked'] },
        summary: { type: 'string' },
      },
      required: ['status', 'summary'],
      additionalProperties: false,
    },
    validate: (v: any) =>
      !!v &&
      typeof v === 'object' &&
      ['continue', 'complete', 'blocked'].includes(v.status) &&
      typeof v.summary === 'string' &&
      v.summary.trim().length > 0 &&
      v.summary.length <= 2000 &&
      Object.keys(v).length === 2,
    execute: async (v, signal) => {
      signal.throwIfAborted();
      try {
        check();
      } catch {
        throw new ToolError('GOAL_INACTIVE');
      }
      report({ status: v.status, summary: v.summary });
      return {
        recorded: true,
        status: v.status,
        applies: 'when this turn completes successfully',
        next: 'Progress recorded. End this turn with a concise user-facing reply. Do not report again. No further tools this turn.',
      };
    },
  };
}
