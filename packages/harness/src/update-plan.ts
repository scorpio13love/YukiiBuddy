import type { Tool } from './index.ts';

const states = ['pending', 'in_progress', 'completed'] as const;
type Step = { step: string; status: typeof states[number] };
export function validProgress(value: unknown): value is { plan: Step[] } {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1 || !('plan' in value)) return false;
  const plan = value.plan;
  return Array.isArray(plan) && plan.length > 0 && plan.length <= 32 &&
    plan.every(s => s && typeof s === 'object' && Object.keys(s).length === 2 &&
      typeof s.step === 'string' && s.step.trim() && s.step.length <= 160 && states.includes(s.status)) &&
    plan.filter(s => s.status === 'in_progress').length <= 1;
}

export const updatePlan: Tool = {
  name: 'update_plan',
  description: 'Optionally maintain a visible checklist for complex multi-step work. Send the full revised plan as work progresses, including completed steps. Adapt, reorder or replace steps as needed. At most one in_progress. Mark completed only after verifying results. Skip for simple requests. Does not execute actions, grant permissions or finish a goal.',
  parameters: {
    type: 'object', additionalProperties: false, required: ['plan'],
    properties: { plan: { type: 'array', minItems: 1, maxItems: 32, items: {
      type: 'object', additionalProperties: false, required: ['step', 'status'],
      properties: { step: { type: 'string', maxLength: 160 }, status: { type: 'string', enum: states } },
    } } },
  },
  validate: validProgress,
  async execute(value, signal) {
    signal.throwIfAborted();
    return value;
  },
};
