import type { Run } from '../packages/client/src/session-stream.ts';

type Plan = NonNullable<Run['progress']>;
export type Observation = { seq: number; tool: string; error: boolean; plan?: Plan; source?: string };

// A rewritten label is evidence of a text change only. Review the trace for the reason.
export function measureProgress(events: Observation[]) {
  const plans = events.flatMap((e) =>
    e.tool === 'update_plan' && !e.error && e.plan?.length ? [e.plan] : [],
  );
  const seen = new Map<string, string>();
  let changedStates = false;
  for (const plan of plans) {
    for (const { step, status } of plan) {
      if (seen.has(step) && seen.get(step) !== status) changedStates = true;
      seen.set(step, status);
    }
  }
  return {
    snapshots: plans.length,
    decomposed: plans.some((plan) => plan.length > 1),
    changedSteps: new Set(plans.map((plan) => JSON.stringify(plan.map((s) => s.step)))).size > 1,
    changedStates,
    closed: plans.at(-1)?.every((s) => s.status === 'completed') ?? false,
  };
}

// A new sequence after a source read is a review candidate, not proof of causality.
export function reviewChanges(events: Observation[], outputs: readonly string[] = []) {
  let prior: Plan | undefined;
  const sources = new Set<string>();
  const candidates: { seq: number; sources: string[] }[] = [];
  for (const event of events) {
    if (event.error) continue;
    if (
      prior &&
      event.tool === 'read' &&
      event.source &&
      (event.source.startsWith('archive/') || outputs.includes(event.source))
    )
      sources.add(event.source);
    if (event.tool !== 'update_plan' || !event.plan?.length) continue;
    const plan = event.plan;
    if (prior && (prior.length !== plan.length || prior.some((s, i) => s.step !== plan[i].step))) {
      if (sources.size) candidates.push({ seq: event.seq, sources: [...sources] });
      sources.clear();
    }
    prior = plan;
  }
  return candidates;
}
