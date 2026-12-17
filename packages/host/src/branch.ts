import { randomUUID } from 'node:crypto';
import type { Store } from './store.ts';
import type { Payload } from '../../contracts/src/index.ts';
import { modeCommand } from '../../harness/src/modes.ts';

// Snapshot only visible exchanges. Do not clone raw model prompts, tool calls,
// approvals, directory grants, device bindings, summaries or live goal state.
export function branchSession(
  store: Store,
  sid: string,
  request: { runId: string; commandId: string; retry: boolean },
  // Pairing must be committed atomically with the new session and any queued answer.
  bind?: (sessionId: string, created: boolean) => void,
) {
  const { runId, commandId, retry } = request;
  if (
    ![runId, commandId].every((v) => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v)) ||
    typeof retry !== 'boolean'
  )
    throw Error('INVALID_SESSION_UPDATE');
  const db = store.db;
  return store.transaction(() => {
    const target = db
      .prepare("SELECT rowid AS n FROM runs WHERE id=? AND session_id=? AND status='completed'")
      .get(runId, sid);
    if (!target) throw Error('SESSION_CONFLICT');
    const key = ['branch', sid, runId, Number(retry), commandId].join(':');
    const existing = db.prepare('SELECT session_id FROM runs WHERE command_id=?').get(key);
    if (existing) {
      bind?.(String(existing.session_id), false);
      return { sessionId: String(existing.session_id) };
    }
    const id = store.createSession();
    // Keep the execution boundary. The branch still requires its own approvals.
    db.prepare('UPDATE sessions SET (execution_node,execution_tools)=(SELECT execution_node,execution_tools FROM sessions WHERE id=?) WHERE id=?')
      .run(sid,id);
    const title = String(
      db.prepare('SELECT custom_title FROM sessions WHERE id=?').get(sid)?.custom_title ||
        db.prepare('SELECT input FROM runs WHERE id=?').get(runId)?.input ||
        '对话',
    );
    db.prepare("UPDATE sessions SET custom_title=?,packages='[]',permission='always',mode=? WHERE id=?").run(
      (retry ? '重新生成 · ' : '分支 · ') + title.replace(/\s+/g, ' ').slice(0, 50),
      retry ? 'ask' : 'default',
      id,
    );
    const visible = db.prepare(
      "SELECT body FROM events WHERE run_id=? AND json_extract(body,'$.payload.type') IN ('message.user','message.delta') ORDER BY seq",
    );
    const rows = db
      .prepare("SELECT id FROM runs WHERE session_id=? AND rowid<=? AND status='completed' ORDER BY rowid")
      .all(sid, target.n);
    for (const row of rows) {
      let user: Extract<Payload, { type: 'message.user' }> | undefined;
      const chunks: string[] = [];
      for (const event of visible.iterate(row.id)) {
        const p: Payload = JSON.parse(String(event.body)).payload;
        if (p.type === 'message.user') user = p;
        if (p.type === 'message.delta') chunks.push(p.text);
      }
      if (!user) throw Error('SESSION_CONFLICT');
      const labels = [
        ...(user.references ?? []).map((r) => r.title),
        ...(user.materials ?? []).map((m) => m.source),
      ];
      if (row.id === runId && retry) {
        if (labels.length || user.origin || user.planId || modeCommand(user.text).mode)
          throw Error('SESSION_CONFLICT');
        store.enqueueBranchAnswer(key, user.text, id);
        break;
      }
      const input = user.text + (labels.length ? '\n[原对话引用，仅名称] ' + labels.join('、') : '');
      const answer = chunks.join(''),
        copy = randomUUID();
      db.prepare(
        "INSERT INTO runs(id,command_id,input,status,session_id,packages,mode) VALUES(?,?,?,'completed',?,'[]','ask')",
      ).run(copy, row.id === runId ? key : randomUUID(), input, id);
      db.prepare('INSERT INTO transcripts VALUES(?,?)').run(
        copy,
        JSON.stringify([
          { role: 'user', content: input },
          { role: 'assistant', content: answer },
        ]),
      );
      store.append(copy, { type: 'message.user', text: input, mode: 'ask' });
      for (let i = 0; i < answer.length; i += 16000)
        store.append(copy, { type: 'message.delta', messageId: 'reply', text: answer.slice(i, i + 16000) });
      store.append(copy, { type: 'turn/end', turnId: copy, outcome: 'completed' });
      store.append(copy, { type: 'run.status', status: 'completed' });
    }
    bind?.(id, true);
    return { sessionId: id };
  });
}
