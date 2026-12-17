import type { RunEvent, RunStatus } from '../../contracts/src/index.ts';
export type RunView = {
  deviceId: string; runId: string; seq: number; status: RunStatus;
  messages: Record<string, string>;
  usage?: { model: string; promptTokens: number; completionTokens: number; totalTokens: number };
  error?: string;
  input?:string;
  tools?:Record<string,{name:string;status:'running'|'completed'|'failed'|'cancelled';result?:string}>;
  approvals: Record<string, { planVersion: number; expiresAt: string; decision: 'pending' | 'approved' | 'rejected' }>;
};
export function createRunView(deviceId: string, runId: string): RunView {
  return { deviceId, runId, seq: 0, status: 'queued', messages: {}, approvals: {} };
}
/** Duplicates are harmless; a gap requires replay before applying new events. */
export function reduceRunEvent(view: RunView, event: RunEvent): RunView {
  if (event.schemaVersion !== 1 || !Number.isSafeInteger(event.seq) || event.seq < 1) throw new Error('INVALID_EVENT');
  if (event.deviceId !== view.deviceId || event.runId !== view.runId) throw new Error('WRONG_RUN');
  if (event.seq <= view.seq) return view;
  if (event.seq !== view.seq + 1) throw new Error('REPLAY_REQUIRED');
  const next: RunView = { ...view, seq: event.seq, messages: { ...view.messages }, approvals: { ...view.approvals } };
  const p = event.payload;
  switch (p.type) {
    case 'context.budget': case 'capabilities.loaded': case 'context.compacted': case 'context.compaction_failed': case 'turn/start': case 'turn/end': case 'context.prepared': break;
    case 'message.user': next.input=p.text;break;
    case 'tool.start': next.tools={...next.tools,[p.callId]:{name:p.name,status:'running'}};break;
    case 'tool.result': next.tools={...next.tools,[p.callId]:{name:p.name,status:p.isError?'failed':'completed',result:p.result}};break;
    case 'model.usage': next.usage = { model:p.model,promptTokens:(view.usage?.promptTokens??0)+p.promptTokens,completionTokens:(view.usage?.completionTokens??0)+p.completionTokens,totalTokens:(view.usage?.totalTokens??0)+p.totalTokens }; break;
    case 'run.error': next.error=p.code; break;
    case 'run.status': next.status = p.status;if(p.status==='cancelled')next.tools=Object.fromEntries(Object.entries(next.tools??{}).map(([id,t])=>[id,t.status==='running'?{...t,status:'cancelled'}:t])); break;
    case 'message.delta': next.messages[p.messageId] = (next.messages[p.messageId] ?? '') + p.text; break;
    case 'approval.requested':
      if (next.approvals[p.approvalId]) throw new Error('APPROVAL_ID_REUSED');
      next.approvals[p.approvalId] = { planVersion: p.planVersion, expiresAt: p.expiresAt, decision: 'pending' }; break;
    case 'approval.resolved': {
      const previous = next.approvals[p.approvalId];
      if (!previous || previous.decision !== 'pending') throw new Error('INVALID_APPROVAL_TRANSITION');
      next.approvals[p.approvalId] = { ...previous, decision: p.decision }; break;
    }
    default: throw new Error('UNKNOWN_EVENT');
  }
  return next;
}

export type SessionView = { sessionId: string; seq: number; runs: Record<string, RunView> };
export function reduceSessionEvent(view: SessionView, envelope: import('../../contracts/src/index.ts').SessionEvent): SessionView {
  if (envelope.sessionId !== view.sessionId) throw new Error('WRONG_SESSION');
  if (!Number.isSafeInteger(envelope.seq) || envelope.seq < 1) throw new Error('INVALID_EVENT');
  if (envelope.seq <= view.seq) return view;
  if (envelope.seq !== view.seq + 1) throw new Error('REPLAY_REQUIRED');
  const e = envelope.event;
  return { ...view, seq: envelope.seq, runs: { ...view.runs, [e.runId]: reduceRunEvent(view.runs[e.runId] ?? createRunView(e.deviceId, e.runId), e) } };
}
