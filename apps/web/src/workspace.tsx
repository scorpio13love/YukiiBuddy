import { api } from './api';
import { Monitor } from 'lucide-react';
import { ProfileMenu } from './settings';
import { LibraryDialog, type LibraryRequest } from './composer/library-dialog';
import { ComputerDictation } from './computer-dictation';
import { bindComposer, type EditorHandle, type EditorConfig } from './editor';
import { ContextPicker, type PickerState } from './composer/picker';
import { useSession } from './session-store';
import { ThemePicker } from './theme';
import { ModelPicker } from './providers';
import { SelectionQuote } from './selection-quote';
import { Schedules } from './schedules';
import { Dialog } from './dialog';
import { Catalog } from './catalog';
import { FilePanel, type Panel } from './files';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { type ReactNode, memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, Check, Target, Square, ChevronDown, ShieldCheck } from 'lucide-react';
import { Action, Icon, Portrait } from './controls';
import { SessionList } from './navigation';
import { Transcript } from './transcript';
import type { Workspace, Navigation, Run, Formatters } from './model';

const Sidebar = memo(function Sidebar({ ui, nav }: { ui: Workspace; nav: Navigation }) {
  const style = (page: string) => 'nav-item' + (ui.page === page ? ' active' : '');
  return (
    <aside className={'sidebar' + (ui.drawer ? ' open' : '')}>
      <div className="brand">
        <Portrait />
        <b>YukiiBuddy</b>
        <ThemePicker />
      </div>
      <div className="new-chat-row">
        <Action id="new" style="nav-item" icon="edit">新对话</Action>
        <NodeChatMenu />
      </div>
      <Action id="page:workbench" style={style('workbench')} icon="workbench">
        工作台
      </Action>
      <Action id="page:schedules" style={style('schedules')} icon="schedules">
        自动任务
      </Action>
      <Action id="page:skills" style={style('skills')} icon="skills">
        技能与连接器
      </Action>
      <Action id="page:library" style={style('library')} icon="library">
        资料库
      </Action>
      <div className="session-tools">
        <Icon name="search" />
        <input
          type="search"
          maxLength={128}
          aria-label="搜索对话"
          placeholder="搜索对话"
          defaultValue={nav.query}
        />
        <Action id="archive-view">{nav.archive ? '返回最近' : '已归档'}</Action>
      </div>
      <div id="session-list">
        <SessionList nav={ui.page === 'chat' ? nav : { ...nav, active: '' }} />
      </div>
      <ProfileMenu />
    </aside>
  );
});

function QuickMenu({ label, mode, children }: { label: string; mode?: boolean; children: ReactNode }) {
  const root = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const el = root.current!;
    const dismiss = (event: Event) => {
      if (el.open && !el.contains(event.target as Node)) el.open = false;
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, []);
  return (
    <details
      className="quick-menu"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && e.currentTarget.open) {
          e.currentTarget.open = false;
          e.currentTarget.querySelector('summary')?.focus();
        }
      }}
    >
      <summary
        className={mode ? 'chip' : 'icon-button'}
        aria-label={label}
        title={label}
        data-action={mode ? 'mode' : 'more-chat'}
      >
        {mode ? (
          <>
            {label}
            <ChevronDown />
          </>
        ) : (
          <Icon name="more" />
        )}
      </summary>
      <div
        className="quick-options"
        onClick={(e) => {
          if ((e.target as Element).closest('button')) root.current!.open = false;
        }}
      >
        {children}
      </div>
    </details>
  );
}

function NodeChatMenu() {
  const [nodes, setNodes] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      api<{ nodes: typeof nodes }>('/sessions/execution-targets')
        .then(result => { if (active) setNodes(result.nodes); })
        .catch(() => { if (active) setNodes([]); });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => { active = false; window.removeEventListener('focus', refresh); };
  }, []);
  if (!nodes?.length) return null;
  return (
    <details className="new-node" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }} onKeyDown={event => { if (event.key === 'Escape') event.currentTarget.open = false; }}>
      <summary aria-label="在执行节点新建对话"><ChevronDown /></summary>
      <div>
        <small>在执行节点新建对话</small>
        {nodes.map(n => <button type="button" key={n.id} data-action={'node-new:' + n.id}
          onClick={event => { event.currentTarget.closest('details')!.open = false; }}>
          <Monitor />{n.name}<small>只读</small>
        </button>)}
      </div>
    </details>
  );
}

function ExecutionPicker() {
  const live = useSession();
  const root = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const el = root.current!;
    const dismiss = (e: Event) => { if (!el.contains(e.target as Node)) el.open = false; };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, []);
  const label = live.node ?? (window.buddyDesktop ? '本机' : 'Gateway');
  return (
    <details ref={root} className="quick-menu execution-picker"
      onKeyDown={e => { if (e.key === 'Escape') e.currentTarget.open = false; }}>
      <summary className="chip quick-source" aria-label={'执行环境 · ' + label} title={'执行环境 · ' + label}>
        <Monitor /><span>{label}</span>
      </summary>
      <div className="quick-options" onClick={e => {
        if ((e.target as Element).closest('button')) root.current!.open = false;
      }}>
        {live.mode === 'default' && (live.node || window.buddyDesktop?.computer) && (
          <button type="button" data-action="computer-mode"><span>电脑控制<small>在当前对话使用 /computer</small></span></button>
        )}
        <button type="button" disabled><span>{label}<small>当前对话的执行位置</small></span><Check /></button>
      </div>
    </details>
  );
}

const modeHints = {
  default: '可使用工具执行任务',
  plan: '先读资料、拟方案，不写入文件',
  ask: '根据对话和资料回答，不使用工具',
};

const Header = memo(function Header({ ui }: { ui: Workspace }) {
  const live = useSession();
  return (
    <header className={ui.page === 'chat' ? 'chat-header' : 'section-header'}>
      <Action id="menu" icon="menu" label="打开导航" style="icon-button" />
      <span className="header-title">{ui.title}</span>
      {ui.page === 'chat' && (
        <>
          <span id="connection" role="status" data-status={live.connection} title={live.connectionLabel}>
            {live.connectionLabel}
          </span>
          <QuickMenu label="更多" key={live.id}>
            <Action id="goal-history" icon="history" label="目标历史">
              目标历史
            </Action>
            <Action id="session-capabilities" icon="options" label="会话能力">
              会话能力
            </Action>
          </QuickMenu>
          <Action id="files" label="查看文件" style="project-button" icon="folder">
            <span>{live.projectName}</span>
          </Action>
        </>
      )}
    </header>
  );
});

// The contenteditable controller owns the document nodes and IME selection.
const Composer = memo(function Composer({
  ui,
  format,
  editor,
  running,
}: {
  running?: string;
  ui: Workspace;
  format: Formatters;
  editor: EditorConfig;
}) {
  const live = useSession();
  const hasContent = (nodes: EditorConfig['nodes']) =>
    nodes.some((node) => node.type !== 'text' || node.text.trim().length > 0);
  const [drafting, setDrafting] = useState(() => hasContent(editor.nodes));
  const composer = useRef<EditorHandle | null>(null);
  const field = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [library, showLibrary] = useState<LibraryRequest | null>(null);
  const [revision, refresh] = useState(0);
  const [picker, showPicker] = useState<PickerState | null>(null);
  // 不用流式回复重建选区。React owns the shell, the browser owns IME composition and ranges.
  useLayoutEffect(() => {
    const handle = bindComposer({
      ...editor,
      onChange(nodes) {
        setDrafting(hasContent(nodes));
        editor.onChange(nodes);
      },
      field: field.current!,
      panel: panel.current!,
      showPicker,
      showLibrary,
      refreshLibrary: () => refresh((n) => n + 1),
    });
    composer.current = handle;
    editor.register(handle);
    return () => {
      handle.dispose();
      composer.current = null;
      editor.register(null);
    };
  }, [editor]);
  return (
    <div className="composer-wrap">
      {library && <LibraryDialog request={library} revision={revision} close={() => showLibrary(null)} />}
      <div id="goal-status">
        {live.goal && (
          <div className="goal-banner">
            <Target size={16} className="goal-symbol" aria-hidden="true" />
            <div className="goal-copy">
              <b>{live.goal.label}</b>
              <span title={live.goal.text}>{live.goal.text}</span>
            </div>
            <div className="goal-controls">
              <Action id="goal" icon="edit" label="编辑目标" style="icon-button" />
              {live.goal.status === 'active' ? (
                <Action id="goal-pause" label="暂停">
                  暂停
                </Action>
              ) : (
                live.goal.status !== 'complete' && (
                  <Action id="goal-resume" label="继续">
                    继续
                  </Action>
                )
              )}
              <Action id="goal-clear" icon="close" label="清除目标" style="icon-button" />
            </div>
          </div>
        )}
      </div>
      <div
        ref={panel}
        id="material-picker"
        className="material-picker"
        role="dialog"
        aria-label="添加上下文与能力"
        hidden={!picker}
      >
        {picker && <ContextPicker {...picker} />}
      </div>
      <form
        id="composer"
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          editor.onSubmit();
        }}
      >
        <div className="message-editor">
          <div
            ref={field}
            id="prompt"
            contentEditable
            role="textbox"
            aria-multiline="true"
            aria-label="消息"
            data-placeholder="描述任务，@ 引用资料，/ 使用技能"
          />
        </div>
        <div className="composer-foot">
          <div>
            <Action id="attach" style="icon-button" label="添加上下文" icon="plus" />
            <QuickMenu mode label={format.modeLabels[live.mode]} key={live.id}>
              {Object.entries(modeHints).map(([key, hint]) => (
                <button
                  type="button"
                  data-action={'set-mode:' + key}
                  key={key}
                  data-select-mode={key}
                  disabled={key === live.mode}
                >
                  <span>
                    {format.modeLabels[key]}
                    <small>{hint}</small>
                  </span>
                  {key === live.mode && <Check aria-hidden />}
                </button>
              ))}
              {live.goal?.status === 'active' && <small>切换到计划或问答会暂停当前目标</small>}
            </QuickMenu>
            <Action id="skills" icon="skills" label="技能" style="chip quick-source">
              <span>技能</span>
            </Action>
            <Action id="plugins" icon="plugin" label="插件" style="chip quick-source">
              <span>插件</span>
            </Action>
            <ExecutionPicker key={"target-" + live.id} />
            <label className="access-choice">
              <ShieldCheck aria-hidden />
              <select
                className="permission-select"
                aria-label="工具权限"
                title="当前对话的文件、命令和连接器权限"
                key={live.permission}
                defaultValue={live.permission}
              >
                {Object.entries(ui.permissions).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div>
            <ModelPicker />
            {live.mode === 'default' && !live.sending && window.buddyDesktop?.onDictation && (
              <ComputerDictation key={live.id} sid={live.id} editor={() => composer.current} />
            )}
            {running && !drafting ? (
              <button
                type="button"
                className="stop-generation"
                data-action={'cancel:' + running}
                aria-label="停止生成"
                title="停止生成"
              >
                <Square fill="currentColor" />
              </button>
            ) : (
              <button className="send" aria-label="发送消息" disabled={live.sending}>
                <Icon name="arrow" />
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
});

type Screen = {
  quote: (text: string, reader: boolean) => void;
  editor: EditorConfig;
  diagnostic?: string;
  content?: Panel;
  ui: Workspace;
  nav: Navigation;
  runs: Run[];
  format: Formatters;
};
const root = createRoot(document.getElementById('app')!);
let screen: Screen,
  revision = 0;
const Messages = memo(Transcript);
function nearLatest(node: HTMLElement) {
  return node.scrollHeight - node.scrollTop - node.clientHeight < 100;
}

function JumpToLatest() {
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    const list = document.getElementById('messages')!;
    const sync = () => setVisible(!nearLatest(list));
    const observer = new ResizeObserver(sync);
    observer.observe(list);
    list.addEventListener('scroll', sync, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', sync);
    };
  }, []);
  if (!visible) return null;
  return (
    <div className="latest-anchor">
      <button
        type="button"
        aria-label="回到最新消息"
        title="回到最新消息"
        onClick={() => {
          const list = document.getElementById('messages')!;
          list.scrollTop = list.scrollHeight;
        }}
      >
        <ArrowDown size={18} aria-hidden />
      </button>
    </div>
  );
}

function paint() {
  const { ui, nav, runs, format } = screen;
  flushSync(() =>
    root.render(
      <div className="shell" key={revision}>
        <Sidebar ui={ui} nav={nav} />
        <main>
          <Header ui={ui} />
          {ui.page === 'chat' ? (
            <div className={'chat-layout' + (ui.panel ? ' with-panel' : '')}>
              <section className="conversation">
                <div className="message-scroll" id="messages">
                  <Messages runs={runs} format={format} />
                </div>
                <JumpToLatest />
                <Composer
                  running={runs.find((r) => r.status === 'running' || r.status === 'waiting_approval')?.id}
                  editor={screen.editor}
                  ui={ui}
                  format={format}
                />
              </section>
              <SelectionQuote onQuote={screen.quote} />
              {ui.panel && <FilePanel content={screen.content} runs={runs} diagnostic={screen.diagnostic} />}
            </div>
          ) : ui.page === 'schedules' ? (
            <Schedules nav={nav} />
          ) : (
            ui.catalog && <Catalog page={ui.page} title={ui.title} view={ui.catalog} />
          )}
        </main>
        <Dialog />
        <div id="toast" role="status" />
      </div>,
    ),
  );
}
export function mount(next: Screen) {
  screen = next;
  revision++;
  paint();
}
export function updateNavigation(nav: Navigation) {
  if (!screen) return;
  screen.nav = nav;
  paint();
}
export function updateMessages(runs: Run[]) {
  const node = document.getElementById('messages');
  if (!node) return;
  const follow = nearLatest(node);
  screen.runs = runs.slice();
  paint();
  if (follow) node.scrollTop = node.scrollHeight;
}
// Keep the editor and message list mounted while the preview changes the layout.
export function toggleFilePanel(visible: boolean, diagnostic?: string) {
  const list = document.getElementById('messages');
  const follow = list && nearLatest(list);
  screen.ui = { ...screen.ui, panel: visible };
  if (!visible) screen.content = undefined;
  screen.diagnostic = diagnostic;
  paint();
  if (follow) list.scrollTop = list.scrollHeight;
}
export function updatePanel(content: Panel) {
  screen.content = content;
  paint();
}

export function updateCatalog(results: import('./cards').Results) {
  if (!screen.ui.catalog) return;
  screen.ui = { ...screen.ui, catalog: { ...screen.ui.catalog, results } };
  paint();
}
