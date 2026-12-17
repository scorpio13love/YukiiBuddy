import type { Payload, SessionEvent } from './index.ts';
import { createSessionProjection, applySessionEvent } from '../../client/src/session-stream.ts';

// Shared wire example exercises the subset projected by both Web and Swift.
const payloads: Payload[] = [
  { type: 'message.user', text: '整理会议纪要', mode: 'plan' },
  { type: 'run.status', status: 'running' },
  { type: 'tool.start', callId: 'lookup', name: 'read' },
  { type: 'tool.result', callId: 'lookup', name: 'read', result: '纪要', isError: false },
  { type: 'message.delta', messageId: 'answer', text: '收到' },
  { type: 'message.delta', messageId: 'answer', text: ' ✅' },
  { type: 'model.usage', model: 'fixture', promptTokens: 10, completionTokens: 4, totalTokens: 14 },
  { type: 'run.status', status: 'completed' },
];
const events: SessionEvent[] = payloads.map((payload, i) => ({
  sessionId: 'fixture',
  seq: i + 1,
  event: { schemaVersion: 1, deviceId: 'local', eventId: String(i + 1), runId: 'turn', seq: i + 1, payload },
}));
const view = createSessionProjection('fixture');
for (const e of events) {
  applySessionEvent(view, e);
  applySessionEvent(view, e);
}
console.log(JSON.stringify({ events, view }));
