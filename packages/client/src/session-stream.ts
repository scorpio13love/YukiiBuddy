import type { Payload, RunStatus, SessionEvent, HostChange } from '../../contracts/src/index';
type EventOf<T extends Payload['type']> = Extract<Payload, { type: T }>;
type UserMessage = EventOf<'message.user'>;
export type Block =
  | { kind: 'text'; id: string; text: string }
  | {
      kind: 'tool';
      id: string;
      files?: EventOf<'connector.attachments'>['files'];
      name: string;
      status: string;
      result?: string;
      card?: { title: string; lines: string[] };
    };
export type Run = {
  layout?: UserMessage['layout'];
  seq: number;
  goalId?: string;
  packages?: string[];
  packageTitles?: Record<string,string>;
  input: string;
  id: string;
  origin?: UserMessage['origin'];
  mode?: UserMessage['mode'];
  references?: UserMessage['references'];
  materials?: UserMessage['materials'];
  status: RunStatus;
  usage: number;
  diagnostics?: { title: string; detail: string; failed?: boolean; input?: number; output?: number }[];
  blocks: Block[];
  connectors?: { id: string; title: string; ready: boolean; count?: number }[];
  sources?: string[];
  progress?: { step: string; status: 'pending' | 'in_progress' | 'completed' }[];
  plan?: Pick<EventOf<'plan.ready'>, 'title' | 'steps' | 'markdown' | 'version' | 'series'>;
  question?: Pick<EventOf<'plan.question'>, 'question' | 'options'>;
  planInvalidated?: boolean;
  planId?: string;
  approvals?: {
    jobId?: string;
    approvalId: string;
    state: string;
    outcome?: string;
    name: string;
    arguments: string;
  }[];
  error?: string;
  compacted?: number;
  excerptedTurns?: number;
  compactionError?: string;
  contextBudget?: Omit<EventOf<'context.budget'>, 'type'>;
};

export type SessionProjection = { sessionId: string; seq: number; runs: Run[]; compactions: number };
type Cursor = { seq: number };
type Frame = SessionEvent | { change: HostChange };
type Status = 'connecting' | 'connected' | 'unavailable' | 'reconnecting' | 'replay-error';
type Subscription = {
  url: string;
  view: SessionProjection;
  signal: AbortSignal;
  onEvent?: (event: SessionEvent) => void;
  onStatus?: (status: Status) => void;
  fetcher?: typeof fetch;
  project?: typeof applySessionEvent;
  settings?: { view: Cursor; onEvent: (event: HostChange) => void };
};
/** Shared browser/Node session projection and reconnecting SSE transport. */
export function createSessionProjection(sessionId: string): SessionProjection {
  return { sessionId, seq: 0, runs: [], compactions: 0 };
}
export function applySessionEvent(view: SessionProjection, envelope: SessionEvent) {
  if (envelope.sessionId !== view.sessionId || !Number.isSafeInteger(envelope.seq) || envelope.seq < 1)
    throw new Error('INVALID_EVENT');
  if (envelope.seq <= view.seq) return false;
  if (envelope.seq !== view.seq + 1) throw new Error('REPLAY_REQUIRED');
  const e = envelope.event;
  if (e?.schemaVersion !== 1 || typeof e.runId !== 'string' || !e.payload) throw new Error('INVALID_EVENT');
  let run = view.runs.find((r) => r.id === e.runId);
  if (!run) {
    if (e.seq !== 1) throw new Error('REPLAY_REQUIRED');
    run = { id: e.runId, seq: 0, input: '', status: 'queued', blocks: [], usage: 0 };
    view.runs.push(run);
  }
  if (e.seq !== run.seq + 1) throw new Error('REPLAY_REQUIRED');
  const p = e.payload;
  recordDiagnostic(run, p);
  if (p.type === 'message.user') {
    if (p.planId) run.planId = p.planId;
    run.origin = p.origin;
    run.goalId = p.goalId;
    run.mode = p.mode ?? 'default';
    run.input = p.text;
    run.references = p.references ?? [];
    run.materials = p.materials ?? [];
    run.layout = p.layout ?? [];
  } else if (p.type === 'plan.invalidated') run.planInvalidated = true;
  else if (p.type === 'plan.entered') run.mode = 'plan';
  else if (p.type === 'plan.question') run.question = {question:p.question,options:p.options};
  else if (p.type === 'plan.ready') run.plan = { title: p.title, steps: p.steps,
    ...(p.markdown ? {markdown:p.markdown,version:p.version,series:p.series} : {}) };
  else if (p.type === 'run.status') {
    run.status = p.status;
    if (['cancelled', 'needs_reconciliation'].includes(p.status))
      for (const b of run.blocks)
        if (b.kind === 'tool' && b.status === 'running')
          b.status = p.status === 'cancelled' ? 'cancelled' : 'interrupted';
  } else if (p.type === 'run.error') run.error = p.code;
  else if (p.type === 'message.delta') {
    let block = run.blocks.find((b) => b.kind === 'text' && b.id === p.messageId);
    if (block?.kind !== 'text') {
      block = { kind: 'text', id: p.messageId, text: '' };
      run.blocks.push(block);
    }
    block.text += p.text;
  } else if (p.type === 'tool.start')
    run.blocks.push({ kind: 'tool', id: p.callId, name: p.name, status: 'running' });
  else if (p.type === 'connector.attachments') {
    const block = run.blocks.findLast((b) => b.kind === 'tool' && b.id === p.callId);
    if (block?.kind === 'tool') block.files = p.files;
  } else if (p.type === 'connector.changed') {
    run.connectors = [...(run.connectors ?? []).filter((c) => c.id !== p.id), p];
  } else if (p.type === 'tool.result') {
    const block = run.blocks.findLast((b) => b.kind === 'tool' && b.id === p.callId);
    if (block?.kind !== 'tool') throw new Error('INVALID_TOOL_RESULT');
    block.status = p.isError ? 'failed' : 'completed';
    block.result = p.result;
    if (block.name === 'update_plan' && !p.isError) {
      try {
        const value = JSON.parse(p.result).value;
        if (Array.isArray(value?.plan) && value.plan.length && value.plan.every((s: any) =>
          typeof s?.step === 'string' && ['pending', 'in_progress', 'completed'].includes(s.status)))
          run.progress = value.plan;
      } catch { /* Keep the previous valid snapshot during replay. */ }
    }
    if (p.block && !p.isError) block.card = p.block;
  } else if (p.type === 'tool.approval.requested') {
    (run.approvals ??= []).push({ ...p, state: 'pending' });
  } else if (p.type === 'tool.approval.resolved') {
    const a = run.approvals?.find((a) => a.approvalId === p.approvalId);
    if (a) a.state = p.state;
  } else if (p.type === 'operation.status') {
    const a = run.approvals?.find((a) => a.approvalId === p.approvalId);
    if (a) {
      a.outcome = p.state;
      a.jobId = p.jobId;
    }
  } else if (p.type === 'connector.status') {
    (run.connectors ??= []).push(p);
  } else if (p.type === 'model.usage') run.usage += count(p.totalTokens);
  else if (p.type === 'context.compacted') {
    view.compactions++;
    run.compacted = p.throughTurn;
  } else if (p.type === 'context.compaction_failed') run.compactionError = p.code;
  else if (p.type === 'context.prepared') {
    run.sources = p.sources;
    run.excerptedTurns = p.excerptedTurns ?? 0;
  } else if (p.type === 'context.budget') run.contextBudget = p;
  else if (p.type === 'capabilities.loaded') {
    run.packages = p.packages;
    run.packageTitles = p.titles;
  }
  else if (
    !['workspace.changed', 'turn/start', 'turn/end', 'approval.requested', 'approval.resolved'].includes(
      p.type,
    )
  )
    throw new Error('UNKNOWN_EVENT');
  run.seq = e.seq;
  view.seq = envelope.seq;
  return true;
}
export async function* readSessionEvents(body: ReadableStream<Uint8Array> | null): AsyncGenerator<Frame> {
  if (!body) throw new Error('DISCONNECTED');
  const reader = body.getReader(),
    decoder = new TextDecoder();
  // 一个网络分片可能包含多条事件。Bound each SSE frame independently of network chunks.
  const frameLimit = 1_048_576;
  let frameLength = 0;
  let buffer = '';
  let lines: string[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        frameLength += end + 1;
        if (frameLength > frameLimit) throw new Error('FRAME_LIMIT');
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        if (line === '') {
          frameLength = 0;
          if (lines.length) {
            let frame: Frame;
            try {
              frame = JSON.parse(lines.join('\n'));
            } catch {
              throw new Error('INVALID_EVENT');
            }
            if (!frame || typeof frame !== 'object') throw new Error('INVALID_EVENT');
            yield frame;
            lines = [];
          }
        } else if (line.startsWith('data:')) lines.push(line.slice(5).trimStart());
      }
      if (frameLength + buffer.length > frameLimit) throw new Error('FRAME_LIMIT');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
// 会话与主机设置分别续传，不能共用游标。Resume chat and Host settings from independent cursors.
export async function subscribeSession({
  url,
  view,
  signal,
  onEvent = () => {},
  onStatus = (_status) => {},
  fetcher = fetch,
  project = applySessionEvent,
  settings,
}: Subscription) {
  let wait = 250;
  while (!signal.aborted) {
    try {
      onStatus('connecting');
      const response = await fetcher(
        `${url}?after=${view.seq}${settings ? `&settings=1&changesAfter=${settings.view.seq}` : ''}`,
        { signal, cache: 'no-store' },
      );
      if (!response.ok) {
        if ([401, 403, 404].includes(response.status)) {
          onStatus('unavailable');
          return;
        }
        throw new Error('HTTP_ERROR');
      }
      onStatus('connected');
      for await (const e of readSessionEvents(response.body)) {
        if (signal.aborted) return;
        if ('change' in e) {
          if (settings && applyHostChange(settings.view, e.change)) settings.onEvent(e.change);
          continue;
        }
        if (project(view, e)) {
          wait = 250;
          onEvent(e);
        }
      }
      if (!signal.aborted) throw new Error('DISCONNECTED');
    } catch (e) {
      if (signal.aborted) break;
      if (
        e instanceof Error &&
        ['REPLAY_REQUIRED', 'INVALID_EVENT', 'UNKNOWN_EVENT', 'INVALID_TOOL_RESULT', 'FRAME_LIMIT'].includes(
          e.message,
        )
      ) {
        onStatus('replay-error');
        return;
      }
      onStatus('reconnecting');
    }
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, wait);
      signal.addEventListener('abort', done, { once: true });
    });
    wait = Math.min(wait * 2, 5000);
  }
}

/** Separate Host-wide control stream; never fabricate chat runs for settings changes. */
export function applyHostChange(view: Cursor, event: HostChange) {
  if (
    !Number.isSafeInteger(event.seq) ||
    event.seq < 1 ||
    ![
      'settings.checkpoint',
      'feedback.changed', 'schedule.changed',
      'catalog.progress',
      'session.list.changed',
      'catalog.changed',
      'memory.candidates.changed',
      'session.connectors.changed',
      'knowledge.changed',
      'collection.changed',
      'session.config.changed',
      'workspace.changed',
      'session.permission.changed',
      'session.mode.changed',
      'session.goal.changed',
    ].includes(event.type)
  )
    throw new Error('INVALID_EVENT');
  if (event.seq <= view.seq) return false;
  if (event.type !== 'settings.checkpoint' && event.seq !== view.seq + 1) throw new Error('REPLAY_REQUIRED');
  view.seq = event.seq;
  return true;
}

// Diagnostic rows are a separate allowlisted view. Never copy event objects,
// model input, arbitrary identifiers, source names or tool output into them.
const diagnosticTools = new Set(
  'read write edit apply_patch mkdir move delete glob grep bash job_list job_output job_kill conversation_read conversation_search'.split(
    ' ',
  ),
);
const diagnosticModels = new Set(['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash']);
const reasons = new Map(
  Object.entries({
    ENOENT: '文件或目录不存在',
    EACCES: '没有文件访问权限',
    EEXIST: '文件已存在',
    ENOTDIR: '目标不是目录',
    EISDIR: '目标是目录',
    ENOTEMPTY: '目录非空',
    INVALID_PATH: '路径无效',
    PATH_OUTSIDE_WORKSPACE: '超出工作目录范围',
    SYMLINK_NOT_ALLOWED: '不允许访问符号链接',
    FILE_VERSION_CHANGED: '文件版本已变化',
    READ_REQUIRED_OR_FILE_CHANGED: '请重新读取文件后修改',
    SANDBOX_UNAVAILABLE: '沙箱不可用',
    MODEL_HTTP_500: '模型服务异常',
    MODEL_HTTP_503: '模型暂不可用',
    MODEL_HTTP_400: '模型请求无效',
    MODEL_HTTP_401: '模型凭证无效',
    MODEL_HTTP_403: '模型访问被拒绝',
    MODEL_HTTP_402: '模型账户余额不足',
    MODEL_HTTP_429: '模型请求限流',
    MODEL_CONNECTION_FAILED: '无法连接模型服务',
    MODEL_STREAM_INTERRUPTED: '模型连接中断',
    MODEL_STREAM_INCOMPLETE: '模型响应不完整',
    MODEL_OUTPUT_LIMIT: '模型输出达到上限',
    MODEL_EMPTY_RESPONSE: '模型没有返回正文',
    MODEL_CONFIG_MISSING: '缺少模型配置',
    MODEL_TOOL_TRUNCATED: '工具参数超过单次输出上限，本批操作未执行',
    MODEL_INVALID_TOOL: '模型返回的工具调用不完整',
    RUNTIME_INTERRUPTED: '运行服务中断',
    RUNTIME_FAILURE: '运行服务异常',
    PROJECT_UNAVAILABLE: '项目目录不可用',
    TURN_CONTEXT_LIMIT: '超过上下文预算',
    USER_PROMPT_LIMIT: '输入过长',
    TURN_STEP_LIMIT: '达到工具循环步数上限',
    TOOL_NOT_FOUND: '工具不可用',
    TOOL_INVALID_ARGUMENTS: '工具参数不符合要求',
    TOOL_INVALID_JSON: '工具参数格式错误',
    TOOL_TIMEOUT: '工具执行超时',
    TOOL_OUTPUT_LIMIT: '工具输出过长',
    TOOL_EXECUTION_FAILED: '工具执行失败',
    TOOL_DEFINITION_CHANGED: '工具定义发生变化',
    TOOL_APPROVAL_FAILED: '工具授权失败',
  }),
);
function reason(code: unknown) {
  return typeof code === 'string' && reasons.has(code)
    ? reasons.get(code) + ' · ' + code
    : '未识别的异常（详情已隐藏）';
}
function count(n = 0) {
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}
function recordDiagnostic(run: Run, p: Payload) {
  if (p.type === 'message.delta') return;
  const rows = (run.diagnostics ??= []);
  const add = (title: string, detail: string, failed = false) => rows.push({ title, detail, failed });
  switch (p.type) {
    case 'context.prepared':
      add(
        '上下文',
        `参考 ${count(p.sources?.length)} 项 · 省略 ${count(p.omittedTurns)} 轮 · 摘录 ${count(p.excerptedTurns)} 轮`,
      );
      break;
    case 'context.compacted':
      add('历史压缩', `截至第 ${count(p.throughTurn)} 轮 · 摘要 ${count(p.summaryChars)} 字符`);
      break;
    case 'context.compaction_failed':
      add('摘要失败', reason(p.code), true);
      break;
    case 'context.budget':
      add(
        '请求预算',
        `预计输入 ${count(p.inputTokens)}（含工具定义 ${count(p.toolTokens)}） · 输出预留 ${count(p.outputTokens)} · 窗口 ${count(p.windowTokens)}`,
      );
      break;
    case 'model.usage': {
      const input = count(p.promptTokens),
        output = count(p.completionTokens);
      const label = p.purpose === 'summary' ? '摘要' : p.purpose === 'retrieval' ? '检索' : '回复';
      const model = diagnosticModels.has(p.model) ? p.model : '其他模型';
      rows.push({
        title: label + ' · ' + model,
        detail: `输入 ${input} · 输出 ${output} · 合计 ${count(p.totalTokens)} tokens`,
        input,
        output,
      });
      break;
    }
    case 'tool.start':
      add('调用工具', diagnosticTools.has(p.name) ? p.name : '扩展工具');
      break;
    case 'tool.result': {
      let code;
      if (p.isError) {
        try {
          code = JSON.parse(p.result)?.error?.code;
        } catch {}
      }
      add('工具结果', p.isError ? reason(code) : '成功', !!p.isError);
      break;
    }
    case 'tool.approval.requested':
      add('权限', '等待确认');
      break;
    case 'tool.approval.resolved':
      add('权限', p.state === 'approved' ? '已允许' : '未获授权', p.state !== 'approved');
      break;
    case 'run.error':
      add('运行异常', reason(p.code), true);
      break;
  }
}
