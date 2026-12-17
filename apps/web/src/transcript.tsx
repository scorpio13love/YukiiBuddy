import { FeedbackButtons, FeedbackProvider } from './reply-feedback';
import { deliveries } from './deliverable';
import { FileSpreadsheet, BookOpen } from 'lucide-react';
import { ComputerSteps } from './computer-steps';
import { BrowserSteps } from './browser-steps';
import { Check, Copy } from 'lucide-react';
import { toast } from './feedback';
import { useEffect, useState, useRef } from 'react';
import {
  ChevronRight,
  CircleCheck,
  CircleAlert,
  CircleStop,
  Activity,
  FileText,
  Image as ImageIcon,
  Headphones,
} from 'lucide-react';
import { markdown } from './reader';
import { memo } from 'react';
import { sentLayout } from './sent-document';
import { Action, Icon, Portrait } from './controls';
import type { Block, Run, Formatters } from './model';

const toolStates: Record<string, string> = {
  running: '执行中',
  completed: '已完成',
  failed: '错误已返回模型',
  cancelled: '已停止',
  interrupted: '执行中断，结果未知',
};
const states: Record<string, string> = {
  queued: '排队中',
  waiting_approval: '等待确认',
  running: '回复中…',
  completed: '已完成',
  failed: '未完成',
  cancelling: '正在停止…',
  cancelled: '已停止',
  needs_reconciliation: '执行中断，结果未知',
};
const errors: Record<string, string> = {
  DEVICE_NOT_ARMED: '本轮没有有效的电脑授权，请在 Mac 桌面端重新发起。',
  TURN_STEP_LIMIT: '本轮模型调用已达上限，已执行的操作会保留。发送新消息可继续',
  MODEL_INVALID_TOOL: '工具参数不完整，未执行这次调用，请分批处理',
  MODEL_OUTPUT_LIMIT: '单次输出过长，请分批处理',
  TURN_CONTEXT_LIMIT: '当前请求、资料或工具定义超出上下文预算，请缩减内容后重试',
  PROJECT_UNAVAILABLE: '项目目录不可用，请在右侧文件面板重新选择或解除绑定',
  RUNTIME_INTERRUPTED: '运行服务已重启，部分操作可能已执行；可继续发消息核对文件与后台任务，不会自动重复执行',
  MODEL_EMPTY_RESPONSE: '模型没有返回正文',
};

// Keep previously rendered Markdown and native selections intact during streaming.
const Prose = memo(function Prose({ text, article }: { text: string; article: Formatters['article'] }) {
  return <div className="reply-text prose" dangerouslySetInnerHTML={{ __html: article(text) }} />;
});

type ToolBlock = Extract<Block, { kind: 'tool' }>;
function Attachment({ file, session }: { file: NonNullable<ToolBlock['files']>[number]; session: string }) {
  const [open, toggle] = useState(false);
  const [text, show] = useState('');
  const url = '/api/sessions/' + encodeURIComponent(session) + '/media/' + encodeURIComponent(file.id);
  const image = file.mime.startsWith('image/'),
    audio = file.mime.startsWith('audio/');
  const Graphic = image ? ImageIcon : audio ? Headphones : FileText;
  async function click() {
    toggle(!open);
    if (open || image || audio || text) return;
    show('正在读取…');
    try {
      const response = await fetch(url);
      if (!response.ok) throw Error();
      const data: unknown = await response.json();
      if (!data || typeof data !== 'object' || !('text' in data) || typeof data.text !== 'string')
        throw Error();
      show(data.text);
    } catch {
      show('无法提取附件文字，请检查文件或本机解析组件。');
    }
  }
  return (
    <section className="connector-media">
      <button type="button" aria-expanded={open} onClick={click}>
        <Graphic size={18} />
        {file.name}
        <small>
          {Math.ceil(file.size / 1024)} KB · {open ? '收起' : '预览'}
        </small>
      </button>
      {open &&
        (image ? (
          <img src={url} alt={file.name} />
        ) : audio ? (
          <audio controls src={url} />
        ) : (
          <pre>{text}</pre>
        ))}
    </section>
  );
}
const actions: Record<string, string> = {
  office_create_xlsx: '创建 Excel 工作簿',
  office_save_version: '另存修改后的副本',
  office_read: '读取文档内容',
  skill_read: '读取技能说明',
  bash: '运行本地命令',
  write: '写入文件',
  edit: '修改文件',
  read: '读取文件',
  glob: '查找文件',
  grep: '搜索内容',
};
function Tool({ block: b, session }: { session: string; block: Extract<Block, { kind: 'tool' }> }) {
  let label = actions[b.name] ?? (b.name.startsWith('script_') ? '运行技能脚本' : b.name);
  let status = b.status;
  let note = '';
  if (b.result) {
    try {
      const { value, error } = JSON.parse(b.result);
      if (error?.code === 'PARSER_MISSING') note = '本机缺少文档处理组件，请安装对应的 Office 依赖后重试。';
      if (b.name === 'bash' && value) {
        if (value.status === 'failed' || (typeof value.exitCode === 'number' && value.exitCode !== 0)) {
          status = 'failed';
          note = '命令退出码 ' + (value.exitCode ?? '未知');
        } else if (value.status === 'running') label = '启动后台任务';
      }
      if (b.name === 'skill_read' && value?.title) label = '读取技能说明 · ' + String(value.title);
    } catch {
      /* Older events may contain plain text. */
    }
  }
  const issue = status === 'failed' || status === 'interrupted';
  const Status = issue
    ? CircleAlert
    : b.status === 'running'
      ? Activity
      : b.status === 'completed'
        ? CircleCheck
        : CircleStop;
  return (
    <>
      <details className="tool-process" data-status={status}>
        <summary>
          <Status aria-hidden="true" />
          <span>{label}</span>
          <small>{toolStates[status] ?? status}</small>
          <ChevronRight className="tool-chevron" aria-hidden="true" />
        </summary>
        <pre>{b.result || (b.status === 'running' ? '等待工具结果…' : '没有返回内容')}</pre>
      </details>
      {note && <small className="muted">{note}</small>}
      {b.files?.map((file) => (
        <Attachment key={file.id} file={file} session={session} />
      ))}
      {b.card && (
        <section className="plugin-output">
          <strong>{b.card.title}</strong>
          <ul>
            {b.card.lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function ContextNotes({ run: r }: { run: Run }) {
  return (
    <>
      {r.connectors
        ?.filter((c) => !c.ready || c.count !== undefined)
        .map((c, i) => (
          <p key={i} className="muted">
            {c.title} {c.ready ? '工具目录已更新 · ' + c.count + ' 项' : '暂不可用，本轮仍可继续对话。'}
          </p>
        ))}
      {r.error && (
        <p className="error">
          本轮未完成：
          {Object.hasOwn(errors, r.error) ? errors[r.error] : '请查看执行诊断'}
          。可以继续发消息。
        </p>
      )}
      {!!r.compacted && <p className="muted">已将前 {r.compacted} 轮压缩为摘要，原始记录仍保留。</p>}
      {!!(r.excerptedTurns || r.contextBudget?.excerptedGroups) && (
        <p className="muted">部分超长历史已保留为摘录，原文仍可回查。</p>
      )}
      {r.compactionError && <p className="muted">摘要暂不可用，本轮使用近期完整上下文。</p>}
    </>
  );
}

export function Diagnostics({ run }: { run: Run }) {
  const b = run.contextBudget;
  const rows = run.diagnostics ?? [];
  const calls = rows.filter((row) => row.input !== undefined);
  return (
    <div className="diagnostics">
      <section>
        <strong>
          {states[run.status]} · 本轮已报告 {calls.length} 次模型用量
        </strong>
        {b && (
          <details className="budget-note">
            <summary>
              上下文预算（
              {b.method === 'deepseek-v4.1-flash-chat'
                ? 'DeepSeek V4.1 本地分词'
                : b.method === 'usage-prefix'
                  ? '历史用量校准'
                  : '保守估算'}
              ）
            </summary>
            <p>
              输入 {b.inputTokens} · 其中工具定义 {b.toolTokens} · 输出预留 {b.outputTokens} · 安全余量{' '}
              {b.safetyTokens} · 应用上限 {b.windowTokens}
            </p>
            <p>
              实际用量以模型返回为准。历史省略 {b.omittedGroups} 组，工具结果摘录 {b.shortenedToolResults}{' '}
              条。
            </p>
          </details>
        )}
        {calls.length > 0 && (
          <p>
            输入 {calls.reduce((n, r) => n + (r.input ?? 0), 0)} · 输出{' '}
            {calls.reduce((n, r) => n + (r.output ?? 0), 0)} · 合计 {run.usage} tokens
          </p>
        )}
        <ol>
          {rows.map((row, i) => (
            <li key={i} className={row.failed ? 'issue' : ''}>
              <b>{row.title}</b>
              <span>{row.detail}</span>
            </li>
          ))}
        </ol>
        <small>按事件顺序显示。仅统计模型返回的用量，预算为估算值。已隐藏正文、路径和工具参数及输出。</small>
      </section>
    </div>
  );
}

function CopyMessage({ run, user = false }: { run: Run; user?: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy() {
    const text = user
      ? run.input
      : run.blocks
          .filter((b) => b.kind === 'text')
          .map((b) => b.text)
          .join('\n');
    if (!text) return;
    try {
      if (window.buddyDesktop?.copyText) {
        if (!(await window.buddyDesktop.copyText(text))) throw Error();
      } else await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
      toast('复制失败，请选中正文后按 ⌘C 或 Ctrl+C。');
    }
  }
  const label = user ? '复制提问' : '复制回复';
  return (
    <button
      type="button"
      className={user ? 'copy-message user-copy' : 'copy-message'}
      aria-label={label}
      title={copied ? '已复制' : label}
      onClick={copy}
    >
      {copied ? <Check className="copy-success" /> : <Copy />}
    </button>
  );
}

function MessageActions({ run: r, format: f }: { run: Run; format: Formatters }) {
  return (
    <div className="message-actions">
      {r.mode && r.mode !== 'default' && <span>{f.modeLabels[r.mode]}</span>}
      {r.status !== 'completed' && <span className={'run-' + r.status}>{states[r.status] ?? r.status}</span>}

      {!!r.sources?.length && <span>参考：{r.sources.join('、')}</span>}
      {['queued', 'running', 'waiting_approval'].includes(r.status) && (
        <Action id={'cancel:' + r.id}>{r.status === 'queued' ? '取消排队' : '停止回复'}</Action>
      )}
      {r.status === 'completed' && r.blocks.some((b) => b.kind === 'text') && (
        <Action id={'read-article:' + r.id} icon="read">
          展开阅读
        </Action>
      )}
      {r.status === 'completed' && r.blocks.some((b) => b.kind === 'text') && (
        <>
          <Action id={'branch:' + r.id} icon="branch" label="从这里新建分支，仅复制对话文字" />
          {!r.origin &&
            !r.planId &&
            !r.references?.length &&
            !r.materials?.length &&
            !/^\s*\//.test(r.input) && (
              <Action
                id={'regenerate:' + r.id}
                icon="regenerate"
                label="在新对话中重新生成，仅回答，不执行工具"
              />
            )}
        </>
      )}
      <button
        className={r.status === 'completed' ? 'text-button run-completed' : 'text-button'}
        data-action={'diagnose:' + r.id}
        title="执行诊断"
        aria-label="执行诊断"
      >
        <Activity />
      </button>
      {r.blocks.some((b) => b.kind === 'text' && b.text) && <CopyMessage run={r} />}
      {r.status === 'completed' && r.blocks.some(b => b.kind === 'text' && b.text) &&
        <FeedbackButtons sid={f.sessionId} run={r.id} />}
    </div>
  );
}

export function Transcript({ runs, format: f }: { runs: Run[]; format: Formatters }) {
  if (!runs.length)
    return (
      <div className="empty-chat">
        <Portrait />
        <h1>今天想做些什么？</h1>
        <p className="muted">
          <kbd>@</kbd> 引用资料　<kbd>/</kbd> 选择技能
        </p>
      </div>
    );
  return <FeedbackProvider key={f.sessionId} sid={f.sessionId}>
    {runs.map((r) => <Turn key={r.id} run={r} format={f} runs={runs} />)}
  </FeedbackProvider>;
}

function isStep(b: Block) {
  return b.kind === 'tool' && (b.name !== 'update_plan' || b.status === 'failed') && !b.card && !b.files?.length && !['browser', 'computer'].includes(b.name);
}

function Turn({ run: r, format: f, runs }: { runs: Run[]; run: Run; format: Formatters }) {
  const steps = r.blocks.filter((b): b is ToolBlock => isStep(b));
  const files = deliveries(r.blocks);
  const active = ['queued', 'running', 'waiting_approval'].includes(r.status);
  const expanded = active || r.status !== 'completed' || steps.some((b) => b.status !== 'completed');
  return (
    <>
      <div className="user-row">
        {r.input && <CopyMessage run={r} user />}
        {r.origin !== 'goal' && !r.planId && (
          <Action id={'edit-message:' + r.id} icon="edit" label="编辑为新消息" style="edit-message" />
        )}
        <div className="user-bubble" data-run={r.id}>
          {r.origin === 'goal' && (
            <>
              <small>目标自动推进</small>
              <br />
            </>
          )}
          {sentLayout(r).map((part, position) => {
            if (part.type === 'text') return part.text;
            // 拖拽使用引用表下标。 Drag uses the reference index, independent of text positions.
            const attrs = {
              className: 'sent-skill',
              draggable: true,
              'data-kind': part.type,
              'data-index': part.index,
            };
            if (part.type === 'skill') {
              return (
                <span key={position} {...attrs}>
                  {r.references?.[part.index]?.title}
                </span>
              );
            }
            return (
              <button
                key={position}
                {...attrs}
                type="button"
                data-action={'sent-material:' + r.id + ':' + part.index}
              >
                <Icon name="folder" />
                {r.materials?.[part.index]?.source}
              </button>
            );
          })}
        </div>
      </div>
      <div className="assistant-message">
        <div className="assistant-label">
          <Portrait />
          YukiiBuddy
        </div>
        <div className="message-body">
          {(steps.length > 0 || !!r.packages?.length) && (
            <details className="run-steps" open={expanded}>
              <summary>
                <ChevronRight />
                {active ? '正在处理' : '执行过程'}
                {steps.length > 0 && ' · ' + steps.length + ' 步'}
              </summary>
              {r.packages?.map((key) => {
                const [id, version] = key.split('@');
                const title =
                  r.packageTitles?.[key] ??
                  r.references?.find((ref) => ref.id === id && ref.version === version)?.title;
                return (
                  title && (
                    <div key={key} className="skill-loaded">
                      <BookOpen size={15} />
                      已加载 {title} <small>v{version}</small>
                    </div>
                  )
                );
              })}
              {steps.map((block, i) => (
                <Tool key={i} block={block} session={f.sessionId} />
              ))}
            </details>
          )}
          {files.map((file) => (
            <button
              key={file.path}
              type="button"
              className="local-result"
              data-action={'result-file:' + file.path}
            >
              {/\.xlsx$/i.test(file.path) ? <FileSpreadsheet /> : <FileText />}
              <span>
                <strong>{file.path}</strong>
                <small>{file.dimensions && file.dimensions + ' · '}{file.remote ? '已保存在执行节点 · 点击预览' : '保存在工作目录 · 点击预览'}</small>
              </span>
              <ChevronRight size={16} />
            </button>
          ))}
          {r.progress && (
            <details className="task-progress" open={r.status === 'running' || r.status === 'waiting_approval'}>
              <summary>执行进度 {r.progress.filter(s => s.status === 'completed').length}/{r.progress.length}</summary>
              {r.progress.map(({step, status}, i) => (
                <div key={i} data-state={status}>
                  <span>{status === 'completed' ? '✓' : status === 'pending' ? '○' : r.status === 'running' ? '进行中' : '未完成'}</span>
                  {step}
                </div>
              ))}
            </details>
          )}
          {r.blocks.map((b, i) =>
            isStep(b) || (b.kind === 'tool' && b.name === 'update_plan') ? null : b.kind === 'tool' ? (
              b.name === 'computer' ? (
                r.blocks.findIndex((x) => x.kind === 'tool' && x.name === 'computer') === i ? (
                  <ComputerSteps key={i} run={r} session={f.sessionId} />
                ) : null
              ) : b.name === 'browser' ? (
                r.blocks.findIndex((x) => x.kind === 'tool' && x.name === 'browser') === i ? (
                  <BrowserSteps
                    key={i}
                    steps={r.blocks.filter((x): x is ToolBlock => x.kind === 'tool' && x.name === 'browser')}
                    session={f.sessionId}
                    run={r.id}
                    active={r.status === 'running' || r.status === 'waiting_approval'}
                  />
                ) : null
              ) : (
                <Tool key={i} block={b} session={f.sessionId} />
              )
            ) : r.plan && r.status === 'completed' && i === r.blocks.length - 1 ? (
              <Plan key={i} run={r} runs={runs} mode={f.mode} format={f} />
            ) : (
              <Prose key={i} text={b.text} article={f.article} />
            ),
          )}
          {!r.plan && r.mode === 'plan' && f.mode === 'plan' && runs.at(-1) === r && r.status === 'completed' && (
            <PlanActions run={r} />
          )}
          <Approvals run={r} />
          <ContextNotes run={r} />
        </div>
        <MessageActions run={r} format={f} />
      </div>
    </>
  );
}
const outcomes: Record<string, string> = {
  unknown: '未收到可靠回执，请检查结果。',
  failed: '命令异常结束，可能已有部分改动。',
  running: '后台任务运行中',
  rejected: '已拒绝',
  expired: '确认已过期',
  revoked: '确认已撤销',
};
function Approvals({ run }: { run: Run }) {
  return run.approvals?.map((a) => {
    const pending = a.state === 'pending' && ['running', 'waiting_approval'].includes(run.status);
    const status = outcomes[a.outcome ?? ''] ?? outcomes[a.state];
    const channel = a.name === 'send_mail' ? '邮件' : a.name === 'send_feishu' ? '飞书群消息' : '';
    const lookup = a.name === 'check_send_status';
    const browser = a.name === 'browser';
    let preview = a.arguments;
    if (a.name === 'computer') {
      try {
        const v = JSON.parse(a.arguments);
        const actions: Record<string, string> = {
          inspect: '查看设备',
          click: '点击',
          move: '移动',
          drag: '拖拽',
          scroll: '滚动',
          type: '输入文字',
          key: '按键',
        };
        const mods = ['command', 'option', 'control', 'shift'].filter((k) => v[k]);
        preview =
          [
            v.app,
            actions[v.action],
            v.x !== undefined && '(' + v.x + ', ' + v.y + ')',
            v.toX !== undefined && '→ (' + v.toX + ', ' + v.toY + ')',
            v.button === 'right' ? '右键' : v.button === 'middle' ? '中键' : '',
            v.count === 2 && '双击',
            v.dy !== undefined && '纵向 ' + v.dy,
            v.text,
            v.key && [...mods, v.key].join('+'),
          ]
            .filter(Boolean)
            .join(' · ') + '\n确认后请在 6 秒内切回目标应用。';
      } catch {}
    }
    if (browser) {
      try {
        const v = JSON.parse(a.arguments);
        const actions: Record<string, string> = {
          open: '打开网页',
          read: '查看页面',
          click: '点击',
          fill: '填写',
          scroll: '滚动',
        };
        preview = [
          v.site,
          actions[v.action],
          v.control || (v.id && '控件 ' + v.id),
          v.text,
          v.dy && v.dy + ' px',
        ]
          .filter(Boolean)
          .join(' · ');
      } catch {
        /* Preserve original arguments. */
      }
    }
    if (lookup) {
      try {
        const { service, target } = JSON.parse(a.arguments);
        preview = (service === 'mail' ? '邮件' : '飞书') + ' · ' + target + '。仅读取最近一次发送记录。';
      } catch {
        preview = '仅读取最近一次发送记录。';
      }
    }
    if (channel) {
      try {
        const { target, subject, text } = JSON.parse(a.arguments);
        preview = ['发送至　' + target, ...(subject ? ['主题　' + subject] : []), '', text].join('\n');
      } catch {
        /* Keep the original arguments for older messages. */
      }
    }
    if (!pending)
      return status ? (
        <p key={a.approvalId} className="muted">
          {lookup ? '查询发送状态' : channel || a.name} · {status}
        </p>
      ) : null;
    return (
      <article className="approval-card" key={a.approvalId}>
        <strong>
          {lookup
            ? '允许查询发送状态？'
            : a.name === 'computer'
              ? '允许电脑操作？'
              : browser
                ? '允许浏览器操作？'
                : channel
                  ? '确认发送' + channel + '？'
                  : '允许执行 ' + a.name + '？'}
        </strong>
        <pre>{preview}</pre>
        <div className="approval-actions">
          <Action id={'approve:' + a.approvalId + ':approved'} style="primary">
            {channel ? '确认发送' : '允许这一次'}
          </Action>
          <Action id={'approve:' + a.approvalId + ':rejected'} style="secondary">
            拒绝
          </Action>
        </div>
      </article>
    );
  });
}
const executionStates: Record<string, string> = {
  completed: '执行轮次已结束',
  failed: '执行未完成',
  cancelled: '已停止',
  waiting_approval: '等待确认',
  queued: '排队中',
};
function PlanActions({ run }: { run: Run }) {
  return (
    <div className="plan-actions">
      <Action id={'cancel-plan:' + run.id} style="secondary">取消计划</Action>
      {run.question?.options.map((option,i)=><Action key={i} id={'plan-choice:'+run.id+':'+i} style="secondary">{option}</Action>)}
      <Action id={'adjust-plan:' + run.id} style="secondary">{run.question ? '补充回答' : run.plan ? '调整计划' : '整理为计划'}</Action>
      {run.plan && <Action id={'goal-plan:' + run.id} style="secondary">Goal 持续执行</Action>}
      {run.plan && <Action id={'execute-plan:' + run.id} style="primary">开始执行</Action>}
    </div>
  );
}
function Plan({ run, runs, mode, format }: { run: Run; runs: Run[]; mode: string; format: Formatters }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, edit] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [version, select] = useState(run.id);
  const versions = runs.filter(r=>r.plan?.markdown && r.plan.series===run.plan?.series);
  const selected = versions.find(r=>r.id===version)?.plan ?? run.plan;
  if (!run.plan) return null;
  const { title, steps } = run.plan;
  const current = !run.planInvalidated && runs.at(-1) === run && mode === 'plan';
  const execution = runs.findLast((r) => r.planId === run.id);
  const label = execution
    ? (executionStates[execution.status] ?? '执行中')
    : current
      ? '尚未执行'
      : '历史计划';
  return (
    <article className="plan-card" aria-label="执行计划">
      <div className="plan-meta">
        <span>计划 · {run.plan.version ? 'V'+run.plan.version : steps.length+' 步'}</span>
        <small>{label}</small>
      </div>
      <h3 dangerouslySetInnerHTML={{ __html: markdown(title) }} />
      {run.plan.markdown && selected && <>
        <div className="plan-excerpt"><Prose text={run.plan.markdown} article={format.article} /></div>
        <button className="plan-open" onClick={()=>{select(run.id);dialog.current?.showModal()}}>查看计划文档 ↗</button>
        <dialog className="plan-document" ref={dialog} onClose={()=>{edit(undefined); setError('')}}>
          <header>
            <strong>计划文档</strong>
            <select aria-label="历史版本" value={version} disabled={draft!==undefined} onChange={e=>select(e.target.value)}>
              {versions.map(r=><option key={r.id} value={r.id}>V{r.plan?.version} · {r.plan?.title}</option>)}
            </select>
            <button onClick={()=>dialog.current?.close()}>关闭</button>
          </header>
          {draft===undefined ? <Prose text={selected.markdown??''} article={format.article}/> :
            <textarea aria-label="编辑计划" value={draft} onChange={e=>edit(e.target.value)} />}
          {error && <p role="alert">{error}</p>}
          {current && format.revisePlan && <footer>
            {draft===undefined ? <button onClick={()=>edit(selected.markdown)}>{version===run.id?'编辑文档':'以此版本编辑'}</button> :
              <><button onClick={()=>edit(undefined)}>放弃编辑</button>
                <button disabled={saving||!draft.trim()||draft===run.plan.markdown} onClick={async()=>{
                  setSaving(true);
                  try{await format.revisePlan!(run.id,draft);dialog.current?.close()}
                  catch{setError('未保存，请检查连接及最新版本。')}
                  finally{setSaving(false)}
                }}>保存新版本</button></>}
          </footer>}
        </dialog>
      </>}
      {!!steps.length && <ol>
        {steps.map((step, i) => (
          <li key={i}>
            <span dangerouslySetInnerHTML={{ __html: markdown(step) }} />
          </li>
        ))}
      </ol>}
      {current && !execution && <PlanActions run={run} />}
    </article>
  );
}
