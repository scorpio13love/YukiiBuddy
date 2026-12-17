export type MaterialRef={scope:'user'|'session'|'attachment';source:string;revision:string};
export type MaterialSnapshot=MaterialRef&{kind:string;body:string};
/** Host owns ordered run events; relay never manufactures sequence numbers. */
export type RunStatus = 'queued' | 'waiting_device' | 'running' | 'cancelling' | 'waiting_approval' | 'completed' | 'cancelled' | 'failed' | 'needs_reconciliation';
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type ChatMessage = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string };
export type SessionEvent = { sessionId: string; seq: number; event: RunEvent };
export type MessagePart = { type: 'text'; text: string } | { type: 'material' | 'skill'; index: number };
export type Payload =
  | {type:'connector.attachments';callId:string;files:{id:string;name:string;mime:string;size:number}[]}
  | {type:'connector.changed';id:string;title:string;count:number;ready:boolean}
  | {type:'plan.invalidated'}
  | {type:'plan.ready';title:string;steps:string[];markdown?:string;series?:number;version?:number}
  | {type:'plan.entered'}
  | {type:'plan.question';question:string;options:string[]}
  | {type:'operation.status';approvalId:string;state:'pending'|'running'|'returned'|'unknown'|'succeeded'|'failed';jobId?:string}
  | {type:'context.budget';method:'utf8-conservative'|'usage-prefix'|'deepseek-v4.1-flash-chat';prefixTokens?:number;uncalibratedTokens?:number;inputTokens:number;toolTokens:number;windowTokens:number;outputTokens:number;safetyTokens:number;omittedGroups:number;excerptedGroups:number;shortenedToolResults:number}
  | {type:'connector.status';id:string;title:string;ready:boolean}
  | {type:'tool.approval.requested';approvalId:string;connector:string;callId:string;name:string;arguments:string;expiresAt:number}
  | {type:'tool.approval.resolved';approvalId:string;state:'approved'|'rejected'|'expired'|'revoked'|'consumed'}
  | { type:'workspace.changed' }
  | { type: 'context.compacted'; throughTurn:number; summaryChars:number }
  | { type: 'context.compaction_failed'; code:string }
  | { type: 'capabilities.loaded'; packages:string[]; titles?:Record<string,string> }
  | { type: 'turn/start'; turnId: string }
  | { type: 'turn/end'; turnId: string; outcome: 'completed' | 'failed' | 'cancelled' }
  | { type: 'message.user'; text: string; planId?:string; origin?:'goal'; goalId?:string; mode?:'default'|'ask'|'plan'; layout?:MessagePart[]; references?:{id:string;version:string;title:string}[];materials?:(MaterialRef&{chars:number})[] }
  | { type: 'tool.result'; callId: string; name: string; result: string; block?: {title:string;lines:string[]}; isError: boolean }
  | { type: 'tool.start'; callId: string; name: string }
  | { type: 'context.prepared'; omittedTurns: number; excerptedTurns?:number; sources: string[] }

  | { type: 'run.status'; status: RunStatus }
  | { type: 'model.usage'; purpose?:'summary'|'answer'|'retrieval'; model: string; promptTokens: number; completionTokens: number; totalTokens: number }
  | { type: 'run.error'; code: string }
  | { type: 'message.delta'; messageId: string; text: string }
  | { type: 'approval.requested'; approvalId: string; planVersion: number; expiresAt: string }
  | { type: 'approval.resolved'; approvalId: string; decision: 'approved' | 'rejected' };
export type RunEvent = { schemaVersion: 1; deviceId: string; runId: string; seq: number; eventId: string; payload: Payload };
export type StartRunCommand = { schemaVersion: 1; commandId: string; deviceId: string; taskId: string; text: string; expiresAt: string };
export type ApprovalCommand = { schemaVersion: 1; commandId: string; deviceId: string; runId: string; approvalId: string; planVersion: number; decision: 'approved' | 'rejected' };

// 只同步公开的目标信息。Keep private context and manifests out of the UI contract.
export type GoalView = {
  id: string;
  revision: number;
  status: 'active' | 'paused' | 'blocked' | 'complete' | 'cleared';
  text: string;
  layout?: MessagePart[];
  references?: { id: string; version: string; title: string }[];
  materials?: MaterialRef[];
};
// 未提供时沿用原目录，null 表示解绑。An omitted name keeps the binding, null clears it.
export type SessionAccess = { node?:string; permission: string; revision: number; projectName?: string | null };
export type SessionMode = { mode: 'default' | 'ask' | 'plan'; revision: number };
export type HostChangeBody = { sessionId?: string } & (
  | { type: 'settings.checkpoint' | 'feedback.changed' | 'schedule.changed' | 'session.list.changed' | 'session.config.changed'
      | 'memory.candidates.changed' | 'session.connectors.changed' | 'workspace.changed' }
  | { type: 'knowledge.changed'; scope: 'user' | 'session'; source?: string; sourceRevision?: string | null; deleted?: boolean }
  | { type: 'catalog.changed'; id?: string; version?: string }
  | { type: 'catalog.progress'; id: string; version: string; phase: string; count: number }
  | { type: 'collection.changed'; id: string; version: string; added: boolean }
  | { type: 'session.goal.changed'; sessionId: string; goal: GoalView | null; revision: number }
  | ({ type: 'session.mode.changed'; sessionId: string } & SessionMode)
  | ({ type: 'session.permission.changed'; sessionId: string } & SessionAccess)
);
export type HostChange = HostChangeBody & { seq: number };
