import { readTabs } from './workspace-tabs';
import { deliverable } from './deliverable';
import { safe, toast } from './feedback';
import { createFileController } from './file-controller';
import { createCatalogController } from './catalog-controller';
import { changeMode, modeLabels, goalAction, showGoalHistory } from './session-actions';
import { session, connect, disconnect } from './session-store';
import { api } from './api';

import type { HostChange, GoalView, SessionMode, SessionAccess } from '../../../packages/contracts/src/index';
import type { WorkspaceState } from './workspace-state';
import type { ComposerNode, ComposerRef } from './composer/composer-document';
import { openSettings } from './settings';
import { modelReady } from './providers';

import { createElement } from 'react';
import { Rename } from './forms';
import { modal } from './dialog';
import type { Capability } from './cards';
import type { Conversation } from './model';
type GoalResponse = { goal: GoalView | null };
import { mount, toggleFilePanel, updateCatalog, updateMessages, updateNavigation } from './workspace';
import { writeTransfer, selectedRange } from './composer/reference-transfer';
import { article } from './reader';
import type { EditorConfig, EditorHandle } from './editor';
import { sentDocument } from './sent-document';
import { compileDocument } from './composer/composer-document';
import { createSessionProjection } from '../../../packages/client/src/session-stream.ts';
const permissions: Record<string, string> = {
  always: '始终询问',
  auto: '按需确认',
  allow: '全部允许',
};
const state: WorkspaceState = {
  sessions: [],
  view: null,
  page: 'chat',
  draft: '',
  references: [],
  drawer: false,
  panel: false,
};
let editor: EditorHandle | null = null,
  listTimer: number | undefined,
  selectionGeneration = 0;

let fileTimer: number | undefined;
const { refreshFiles, openFile, readArticle, showReader, invalidateFiles } = createFileController({
  state,
  render,
  capture,
  quoteSelection,
  permissions,
  applyPermission,
});
const {
  eco,
  memories,
  libraryPage,
  pageTitle,
  openPage,
  ecoResults,
  bindPage,
  previewMaterial,
  refreshCatalog,
  showVersions,
  ecosystemAction,
  sessionCapabilities,
  showMemoryCandidates,
  refreshConnectors,
} = createCatalogController({
  state,
  capture,
  render,
  newSession,
  saveReferences,
  draftKey,
});
function draftKey() {
  return `buddy-draft:${session.current.id}`;
}
function capture() {
  if (editor && document.querySelector<HTMLElement>('#prompt')!) {
    state.nodes = editor.read();
    const c = compileDocument(state.nodes);
    state.draft = c.text;
    state.references = state.nodes.filter((n) => n.type === 'reference').map((n) => n.ref);
    sessionStorage.setItem('buddy-doc:' + session.current.id, JSON.stringify(state.nodes));
    sessionStorage.setItem(draftKey(), state.draft);
    saveReferences();
  }
}
function saveReferences() {
  sessionStorage.setItem(`buddy-refs:${session.current.id}`, JSON.stringify(state.references));
}
// Read only the selected user bubble, without copying tool output or attachment bodies.
function transferSent(e: ClipboardEvent | DragEvent) {
  const drag = 'dataTransfer' in e;
  const origin = drag ? (e.target as HTMLElement) : window.getSelection()!?.anchorNode;
  const bubble = (
    origin?.nodeType === 3 ? origin.parentElement : (origin as HTMLElement)
  )?.closest<HTMLElement>('.user-bubble');
  if (!bubble) return;
  const run = state.view?.runs.find((r) => r.id === bubble.dataset.run);
  if (!run) return;
  const range = selectedRange(bubble),
    chip = drag && (e.target as HTMLElement).closest<HTMLElement>('.sent-skill');
  const fragment = chip && (!range || !range.intersectsNode(chip)) ? chip : range?.cloneContents();
  if (!fragment) return;
  const nodes: ComposerNode[] = [];
  function walk(el: Node) {
    if (el instanceof Text) {
      nodes.push({ type: 'text', text: el.data });
      return;
    }
    if (el instanceof HTMLElement && el.matches('.sent-skill')) {
      const index = Number(el.dataset.index);
      const m = run!.materials?.[index];
      const ref: ComposerRef | undefined =
        el.dataset.kind === 'skill'
          ? run!.references?.[index]
          : m && {
              kind: 'document',
              scope: m.scope,
              revision: m.revision,
              source: m.source,
              title: m.source,
            };
      if (ref) nodes.push({ type: 'reference' as const, ref });
      return;
    }
    for (const child of el.childNodes) walk(child);
  }
  walk(fragment);
  if (writeTransfer(drag ? e.dataTransfer : e.clipboardData, nodes)) {
    if (drag) e.dataTransfer!.effectAllowed = 'copy';
    else e.preventDefault();
  }
}
document.addEventListener('copy', transferSent);
document.addEventListener('dragstart', transferSent);
function quoteSelection(text: string, reader: boolean) {
  if (!editor || session.current.sending || editor.isChecking()) return toast('请稍后再引用。');
  const source =
    reader && state.reader && !state.reader.reply
      ? String(state.reader.path).replace(/[\r\n]/g, ' ')
      : 'YukiiBuddy 回复';
  const nodes = editor.read();
  const tail = nodes.at(-1);
  const gap = !tail || (tail.type === 'text' && tail.text.endsWith('\n\n')) ? '' : '\n\n';
  const quote = gap + '> ' + source + '\n> ' + text.replace(/\r\n?|\n/g, '\n> ') + '\n\n';
  const next: ComposerNode[] = [...nodes, { type: 'text', text: quote }];
  try {
    compileDocument(next);
  } catch {
    return toast('引用后将超出消息限制，请缩短选段或草稿。');
  }
  editor.setNodes(next);
}

function editMessage(id: string) {
  const run = state.view?.runs.find((r) => r.id === id);
  if (!editor || !run || run.origin === 'goal' || run.planId) return;
  if (session.current.sending || editor.isChecking()) return toast('请稍后再编辑。');
  capture();
  if (state.draft || state.nodes?.some((n) => n.type !== 'text')) {
    document.querySelector<HTMLElement>('#prompt')?.focus();
    return toast('已保留草稿，请先发送或清空输入框。');
  }
  editor.setNodes(
    sentDocument({
      input: run.input,
      references: run.references,
      materials: run.materials,
      layout: run.layout,
    }),
  );
  toast('修改后将作为新消息发送，原消息保留。');
}

function adjustPlan(id: string, choice?: string) {
  const run = state.view!.runs.at(-1);
  if (!run || run.mode !== 'plan' || run.status !== 'completed' || run.planInvalidated ||
      run.id !== id || session.current.mode !== 'plan')
    throw Error('请查看最新计划。');
  capture();
  if (state.draft.trim() || state.nodes?.some((n) => n.type !== 'text')) {
    document.querySelector<HTMLElement>('#prompt')!?.focus();
    toast('已保留草稿，可直接补充修改意见。');
    return;
  }
  editor!.setNodes([
    ...(run.references ?? []).map((ref) => ({
      type: 'reference' as const,
      ref,
    })),
    ...(run.materials ?? []).map((m) => ({
      type: 'reference' as const,
      ref: { ...m, kind: 'document' as const, title: m.source },
    })),
    { type: 'text', text: choice ? '/plan '+choice : run.question ? '/plan ' : run.plan ? '/plan 请调整上一份计划：' : '/plan 请将上面的需求整理为可执行的分步计划。' },
  ]);
}
async function executePlan(id: string, action:'execute'|'goal'|'revise'='execute',markdown?:string) {
  const sid = session.current.id;
  try {
    await api(`/sessions/${sid}/plans/${id}/execute`, 'POST', {
      action, markdown, expectedGoalRevision: session.current.goal?.revision ?? 0,
      expectedModeRevision: session.current.modeRevision,
      expectedPermissionRevision: session.current.permissionRevision,
    });
  } catch (error) {
    if ((error as { code?: string })?.code === 'PERMISSION_CONFLICT') await refreshPermission(sid);
    throw error;
  }
}
async function previewResult(path: string) {
  const { id, permissionRevision } = session.current;
  state.panel = true;
  clearTimeout(fileTimer);
  toggleFilePanel(true);
  try {
    await openFile(id, path, permissionRevision);
  } catch {
    if (session.current.id !== id || !state.panel) return;
    state.reader = null;
    toast(session.current.node ? '无法预览，请检查节点连接、交付版本及权限。' : '无法预览，请检查文件是否仍在当前工作目录。');
    await refreshFiles();
  }
}

// Only auto-open new results observed during execution. Leave existing readers alone.
let observedRun = '';
function renderMessages() {
  const run = state.view?.runs.at(-1);
  if (run?.status === 'running' && !run.blocks.some(deliverable)) observedRun = run.id;
  if (run && observedRun === run.id) {
    const result = run.blocks.map(deliverable).find(Boolean);
    if (result) {
      observedRun = '';
      if (
        !result.remote &&
        !state.panel &&
        state.page === 'chat' &&
        window.innerWidth > 900
      )
        safe(() => previewResult(result.path));
    }
  }
  updateMessages(state.view?.runs ?? []);
}
function render() {
  if (state.panel) queueMicrotask(() => safe(refreshFiles));

  const title = state.sessions.find((s) => s.id === session.current.id)?.title ?? '新对话';
  mount({
    editor: editorOptions(),
    quote: quoteSelection,
    ui: {
      page: state.page,
      drawer: state.drawer,
      panel: state.panel,
      title: state.page === 'chat' ? title : pageTitle(),
      permissions,
      catalog:
        state.page === 'chat'
          ? undefined
          : {
              scope: eco.scope,
              filter: eco.filter,
              query: eco.query,
              distribution: eco.distribution,
              results: ecoResults(),
            },
    },
    nav: navigation(),
    runs: state.view?.runs.slice() ?? [],
    format: {
      sessionId: session.current.id,
      article,
      revisePlan: (id,markdown) => executePlan(id,'revise',markdown),
      get mode() {
        return session.current.mode;
      },
      modeLabels,
    },
  });
  paintList();
  if (state.page !== 'chat') {
    bindPage();
    return;
  }
}
function editorOptions(): EditorConfig {
  const initial: ComposerNode[] = state.nodes ?? [
    ...state.references.map((ref) => ({ type: 'reference' as const, ref })),
    { type: 'text', text: state.draft },
  ];
  const importSid = session.current.id;
  return {
    register: (handle) => {
      editor = handle;
    },
    nodes: initial,
    sessionId: importSid,
    checkReferences: async (nodes) => {
      const { references, materials } = compileDocument(nodes);
      const result = await api<{
        references: Pick<Capability, 'id' | 'version' | 'title'>[];
      }>('/sessions/' + importSid + '/references/check', 'POST', {
        references,
        materials,
      });
      for (const { ref } of nodes.filter((n) => n.type === 'reference'))
        if (
          ref &&
          ref.kind !== 'document' &&
          !result.references.some(
            (r) => r.id === ref.id && r.version === ref.version && r.title === ref.title,
          )
        )
          throw Error('技能名称或版本已变化');
    },
    parseDocument: async (data) =>
      (await api<{ body: string }>('/sessions/' + importSid + '/extract', 'POST', data)).body,
    onMode: (mode) => safe(() => changeMode(mode)),
    onGoal: () => safe(() => prepareGoal(false)),
    onChange: (nodes) => {
      state.nodes = nodes;
      capture();
    },
    onSubmit: () => safe(send),
    onPreview: (ref) => {
      capture();
      if (ref.kind === 'document') safe(() => previewMaterial(state.references.indexOf(ref)));
      else modal(ref.title, createElement('p', null, '本条消息引用的能力 · ', ref.version));
    },
    onError: (e) => toast(e.message),
    onManage: (page) => safe(() => openPage(page)),
  };
}
const sidebar = {
  query: '',
  archive: false,
  menu: null as string | null,
  results: null as Set<string> | null,
};
let listRequest = 0,
  filterTimer: number | undefined;
function navigation() {
  const rows = state.sessions.filter(
    (s) => s.archived === sidebar.archive && (!sidebar.results || sidebar.results.has(s.id)),
  );
  return {
    rows,
    active: session.current.id,
    menu: sidebar.menu,
    archive: sidebar.archive,
    query: sidebar.query,
  };
}
function paintList() {
  updateNavigation(navigation());
  const selected = state.sessions.find((s) => s.id === session.current.id);
  const title = (selected?.archived ? '已归档 · ' : '') + (selected?.title ?? '新对话');
  const heading = document.querySelector<HTMLElement>('.header-title')!;
  if (heading) heading.textContent = state.page === 'chat' ? title : pageTitle();
  document.title = title + ' · YukiiBuddy';
}
async function refreshList() {
  const request = ++listRequest,
    q = sidebar.query.trim();
  const [sessions, matches] = await Promise.all([
    api<Conversation[]>('/sessions'),
    q ? api<Conversation[]>('/sessions?q=' + encodeURIComponent(q)) : null,
  ]);
  if (request !== listRequest) return;
  state.sessions = sessions;
  sidebar.results = matches && new Set(matches.map((s: Conversation) => s.id));
  paintList();
}
document.addEventListener('input', (e) => {
  if (!(e.target instanceof HTMLInputElement) || !e.target.matches('.session-tools input')) return;
  sidebar.query = e.target.value;
  sidebar.menu = null;
  listRequest++;
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => safe(refreshList), 140);
});
function closeSessionMenu() {
  if (sidebar.menu) {
    sidebar.menu = null;
    paintList();
  }
}
// A native dialog can restore :focus-visible to its trigger after a pointer close.
document.addEventListener(
  'pointerdown',
  () => {
    document.documentElement.dataset.pointerFocus = '';
  },
  true,
);
document.addEventListener(
  'keydown',
  (e) => {
    if (!e.metaKey && !e.ctrlKey && !e.altKey) delete document.documentElement.dataset.pointerFocus;
  },
  true,
);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !sidebar.menu) return;
  if (document.activeElement?.closest('.session-actions')) {
    document.querySelector<HTMLButtonElement>('.session-more[aria-expanded=true]')?.focus();
  }
  closeSessionMenu();
});
document.addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('.session-item')) closeSessionMenu();
});
async function sessionAction(action: string) {
  const [verb, id] = action.split(':');
  if (verb === 'archive-view') {
    sidebar.archive = !sidebar.archive;
    sidebar.menu = null;
    paintList();
    return;
  }
  const row = state.sessions.find((s) => s.id === id);
  if (!row) return;
  if (verb === 'session-menu') {
    sidebar.menu = sidebar.menu === id ? null : id;
    paintList();
    return;
  }
  closeSessionMenu();
  const update = async (patch: Partial<Pick<Conversation, 'title' | 'archived' | 'pinned'>>) => {
    try {
      await api('/sessions/' + id, 'PATCH', {
        expectedRevision: row.revision,
        ...patch,
      });
    } finally {
      await refreshList();
    }
  };
  if (verb === 'rename') {
    const d = modal(
      '重命名对话',
      createElement(Rename, {
        title: row.title,
        save: async (title, live) => {
          await update({ title });
          if (live()) d.close();
        },
      }),
    );
  } else if (verb === 'pin') await update({ pinned: !row.pinned });
  else await update({ archived: !row.archived });
}
async function select(id: string) {
  capture();
  const generation = ++selectionGeneration;
  const [access, mode, { goal }] = await Promise.all([
    api<SessionAccess>(`/sessions/${id}/permission`),
    api<SessionMode>(`/sessions/${id}/mode`),
    api<GoalResponse>(`/sessions/${id}/goal`),
  ]);
  if (generation !== selectionGeneration) return;
  state.reader = null;
  sidebar.menu = null;
  invalidateFiles();
  clearTimeout(fileTimer);
  state.page = 'chat';
  disconnect();
  session.activate(id, access, mode, goal);
  state.draft = sessionStorage.getItem(draftKey()) ?? '';
  try {
    const refs = JSON.parse(sessionStorage.getItem(`buddy-refs:${id}`) ?? '[]');
    state.references = Array.isArray(refs) ? refs.slice(0, 24) : [];
  } catch {
    state.references = [];
  }
  try {
    state.nodes = JSON.parse(sessionStorage.getItem('buddy-doc:' + id) ?? 'null');
  } catch {
    state.nodes = null;
  }
  observedRun = '';
  state.view = createSessionProjection(id);
  state.drawer = false;
  const url = new URL(location.href);
  url.searchParams.set('session', id);
  history.replaceState(null, '', url);
  render();
  connect(state.view, handleHostChange, renderMessages, () => {
    if (state.panel && !state.reader) {
      clearTimeout(fileTimer);
      fileTimer = setTimeout(() => safe(refreshFiles), 500);
    }
  });
}
let branching = false;
async function branchFrom(runId: string, retry: boolean) {
  if (branching || session.current.sending) return;
  branching = true;
  const source = session.current.id;
  try {
    if (retry && (!(await modelReady()) || session.current.id !== source)) return;
    const { sessionId } = await api<{ sessionId: string }>('/sessions/' + source + '/branches', 'POST', {
      runId,
      retry,
      commandId: crypto.randomUUID(),
    });
    if (session.current.id !== source) return;
    sidebar.archive = false;
    sidebar.query = '';
    await refreshList();
    if (session.current.id !== source) return;
    await select(sessionId);
    toast(retry ? '已在新对话中重新回答，不执行工具。' : '已复制对话文字，文件和授权保留在原对话。');
  } finally {
    branching = false;
  }
}
async function newSession() {
  sidebar.archive = false;
  sidebar.query = '';
  sidebar.menu = null;
  const { sessionId } = await api<{ sessionId: string }>('/sessions', 'POST', {});
  await refreshList();
  await select(sessionId);
}
async function send() {
  if (editor?.isChecking()) return toast('正在检查引用，请稍后发送。');
  capture();
  const text = state.draft;
  const origin = editor;
  const submitted = JSON.stringify(state.nodes);
  const unchanged = () => origin === editor && JSON.stringify(state.nodes) === submitted;
  if (!text || session.current.sending || !(await modelReady())) return;
  // 选择模型期间可能已切换会话。Never send an old draft to a newly selected session.
  if (!origin || !unchanged() || session.current.sending) return;
  if (compileDocument(state.nodes ?? []).goal) {
    await sendGoal(unchanged);
    return;
  }
  if (/^\/goal(\s|$)/.test(text)) {
    await goalSlash(text, unchanged);
    return;
  }
  const modeOnly = text.trim().match(/^\/(plan|ask)(?:\s+(off))?$/i);
  if (modeOnly) {
    await changeMode(modeOnly[2] ? 'default' : modeOnly[1].toLowerCase());
    if (!unchanged()) return;
    state.nodes = (state.nodes ?? []).filter((n) => n.type !== 'text');
    state.draft = '';
    render();
    capture();
    document.querySelector<HTMLElement>('#prompt')!?.focus();
    return;
  }

  const id = session.current.id,
    key = `buddy-pending:${id}`;
  let pending:
    | (Pick<ReturnType<typeof compileDocument>, 'references' | 'materials' | 'layout' | 'text'> & {
        commandId: string;
        expectedModeRevision: number;
        expectedPermissionRevision: number;
      })
    | null = null;
  try {
    pending = JSON.parse(sessionStorage.getItem(key) ?? 'null');
  } catch {}
  const { references, materials, layout } = compileDocument(state.nodes ?? []);
  if (
    !pending ||
    pending.text !== text ||
    JSON.stringify(pending.references ?? []) !== JSON.stringify(references) ||
    JSON.stringify(pending.materials ?? []) !== JSON.stringify(materials) ||
    JSON.stringify(pending.layout ?? []) !== JSON.stringify(layout)
  )
    pending = {
      commandId: crypto.randomUUID(),
      text,
      references,
      materials,
      layout,
      expectedModeRevision: session.current.modeRevision,
      expectedPermissionRevision: session.current.permissionRevision,
    };
  const submittedDoc = sessionStorage.getItem('buddy-doc:' + id);
  sessionStorage.setItem(key, JSON.stringify(pending));
  session.setSending(id, true);
  try {
    if (/^\/computer(?:\s|$)/.test(text)) {
      if (session.current.mode !== 'default') return toast('请在默认模式发起电脑控制。');
      if (!text.slice(9).trim()) return toast('请描述需要执行的动作。');
      const {nodeControl} = await api<{nodeControl?:boolean}>(`/sessions/${id}/permission`);
      if (session.current.id !== id || sessionStorage.getItem('buddy-doc:' + id) !== submittedDoc)
        return toast('草稿已变化，请重新发起。');
      if (nodeControl === false) return toast('此会话未授权远程电脑控制。');
      if (nodeControl) {
        toast('请在执行节点上切换到目标应用并按 ⌃⌥Y，按 ⌃⌥X 停止。');
      } else {
        if (!window.buddyDesktop?.computer)
          return toast('请在 Mac 桌面端的默认模式发起电脑控制。');
        if (!(await window.buddyDesktop.computer('reusable', id, '')))
          toast('手动绑定时请切换到目标应用并按 ⌃⌥Y。⌃⌥X 可随时停止。');
        const armed = await window.buddyDesktop.computer('arm', id, pending.commandId);
        if (armed !== true) return toast(typeof armed === 'string' ? armed : '未启用电脑控制。');
        if (session.current.id !== id || sessionStorage.getItem('buddy-doc:' + id) !== submittedDoc) {
          await window.buddyDesktop.computer('stop', id, pending.commandId);
          return toast('草稿已变化，请重新发起。');
        }
      }
    }
    try {
      await api(`/sessions/${id}/turns`, 'POST', pending);
    } catch (error) {
      if (/^\/computer\s/.test(text)) await window.buddyDesktop?.computer('stop', id, pending.commandId);
      throw error;
    }
    sessionStorage.removeItem(key);
    // A delayed acknowledgement must not discard edits made while sending.
    if (sessionStorage.getItem('buddy-doc:' + id) === submittedDoc) {
      if (session.current.id === id) {
        editor?.clear();
        state.nodes = [];
        state.draft = '';
        state.references = [];
      }
      sessionStorage.removeItem(`buddy-draft:${id}`);
      sessionStorage.removeItem(`buddy-refs:${id}`);
      sessionStorage.removeItem('buddy-doc:' + id);
    }
    await refreshList();
  } catch (e) {
    if ((e as { code?: string })?.code === 'PERMISSION_CONFLICT') {
      sessionStorage.removeItem(key);
      await refreshPermission(id);
    }
    if ((e as { code?: string })?.code === 'MODE_CONFLICT') {
      sessionStorage.removeItem(key);
      const value = await api<SessionMode>(`/sessions/${id}/mode`);
      if (session.current.id === id) {
        session.setMode(id, value);
      }
    }
    throw e;
  } finally {
    session.setSending(id, false);
  }
}
function handleHostChange(event: HostChange) {
  if (event.type === 'feedback.changed') {
    window.dispatchEvent(new CustomEvent('feedback.changed', { detail: event.sessionId }));
    return;
  }
  if (event.type === 'schedule.changed') {
    window.dispatchEvent(new Event('schedule.changed'));
    return;
  }
  if (event.type === 'catalog.progress') {
    const label = document.querySelector<HTMLElement>('#modal[open] [data-install]');
    if (label?.dataset.install === event.id + '@' + event.version) {
      label.textContent =
        event.phase === 'publish'
          ? '正在安装 ' + event.count + ' 项能力…'
          : (event.phase === 'verify' ? '正在校验' : '正在获取') + '第 ' + event.count + ' 项能力…';
    }
    return;
  }
  if (event.type === 'session.list.changed') {
    clearTimeout(listTimer);
    listTimer = setTimeout(() => safe(refreshList), 50);
    return;
  }
  const versions = document.querySelector<HTMLDialogElement>('#modal')!;
  if (
    versions?.open &&
    versions.dataset.versions === session.current.id &&
    (event.type === 'catalog.changed' || event.type === 'session.config.changed')
  )
    safe(() => showVersions(true));
  if (event.type === 'catalog.changed') {
    safe(refreshCatalog);
    return;
  }

  if (event.type === 'memory.candidates.changed') {
    if (event.sessionId === session.current.id) {
      const d = document.querySelector<HTMLDialogElement>('#modal')!;
      if (d?.open && d.dataset.memoryCandidates === session.current.id)
        window.dispatchEvent(new Event('yukii-candidates'));
    }
    return;
  }

  if (event.type === 'session.connectors.changed') {
    if (event.sessionId === session.current.id) safe(refreshConnectors);
    return;
  }

  if (event.type === 'knowledge.changed') {
    if (event.scope !== 'user' && event.sessionId !== session.current.id) return;
    editor?.refreshMaterials();
    const d = document.querySelector<HTMLDialogElement>('#modal')!;
    if (d?.open && d.dataset.memoryCandidates === session.current.id)
      window.dispatchEvent(new Event('yukii-candidates'));
    if (
      d?.open &&
      d.dataset.knowledgeScope === event.scope &&
      (event.scope === 'user' || d.dataset.knowledgeSession === event.sessionId)
    ) {
      const hint = d.querySelector<HTMLButtonElement>('[data-memory-error]')!;
      if (hint) hint.textContent = '资料或记忆有更新。当前草稿已保留；保存时会核对版本。';
    }
    if (state.page === 'library' && eco.scope === event.scope) safe(() => libraryPage(eco.offset));
    return;
  }
  if (event.type === 'session.goal.changed') {
    if (event.sessionId === session.current.id && event.revision >= (session.current.goal?.revision ?? 0)) {
      session.setGoal(event.sessionId, event.goal);
      window.dispatchEvent(new CustomEvent('yukii-goal-history', { detail: event.seq }));
    }
    return;
  }
  if (event.type === 'session.permission.changed') {
    applyPermission(event.sessionId, event);
    if (event.sessionId === session.current.id) safe(() => refreshPermission(event.sessionId));
    if (event.sessionId === session.current.id && state.panel) safe(refreshFiles);
    return;
  }
  if (event.type === 'session.mode.changed') {
    if (event.sessionId === session.current.id && event.revision >= session.current.modeRevision) {
      session.setMode(event.sessionId, event);
      renderMessages();
    }
    return;
  }

  if (event.type === 'workspace.changed') {
    if (event.sessionId === session.current.id && state.panel) {
      if (state.reader && !state.reader.reply) {
        const { path } = state.reader;
        safe(async () => {
          try {
            await openFile(session.current.id, path, session.current.permissionRevision);
          } catch (e) {
            if (session.current.id === event.sessionId && state.reader?.path === path) {
              state.reader = null;
              await refreshFiles();
            }
          }
        });
      } else if (!state.reader) safe(refreshFiles);
    }
    return;
  }
  if (event.type === 'collection.changed') {
    for (const item of eco.items)
      if (item.id === event.id && item.version === event.version) item.added = event.added;
    const results = document.querySelector<HTMLElement>('#eco-results')!;
    if (results && ['skills', 'workbench'].includes(state.page)) updateCatalog(ecoResults());
    const item = eco.items.find((i) => i.id === event.id && i.version === event.version);
    if (item) {
      const key = encodeURIComponent(item.id) + '@' + item.version;
      const b = [...document.querySelectorAll<HTMLElement>('#modal [data-action]')].find(
        (b) => b.dataset.action === 'eco:collect:' + key,
      );
      if (b)
        b.textContent = item.added
          ? '从我的列表移除'
          : '添加到我的' + (item.kind === 'workbench' ? '工作台' : '技能');
    }
  } else if (event.sessionId === session.current.id) {
    const d = document.querySelector<HTMLDialogElement>('#modal')!;
    if (d?.open && d.dataset.sessionCapabilities === session.current.id)
      safe(() => sessionCapabilities(true));
  }
}
function applyPermission(id: string, value: SessionAccess) {
  if (id !== session.current.id || value.revision < session.current.permissionRevision) return;
  if ('projectName' in value) {
    if (value.revision > session.current.permissionRevision && state.reader && !state.reader.reply)
      state.reader = null;
  }
  session.setAccess(id, value);
}
async function refreshPermission(id: string) {
  applyPermission(id, await api<SessionAccess>(`/sessions/${id}/permission`));
}
document.addEventListener('change', (e) => {
  const field = e.target;
  if (!(field instanceof HTMLSelectElement) || !field.matches('.permission-select')) return;
  const id = session.current.id,
    permission = field.value,
    expectedRevision = session.current.permissionRevision;
  field.value = session.current.permission;
  if (
    permission === 'allow' &&
    !confirm(
      '允许本对话直接操作工作区文件、运行命令和调用已连接的服务？后续目标轮次也会使用此权限。已有的确认请求仍需处理。',
    )
  )
    return;
  field.disabled = true;
  safe(async () => {
    try {
      applyPermission(
        id,
        await api<SessionAccess>(`/sessions/${id}/permission`, 'PUT', {
          permission,
          expectedRevision,
        }),
      );
      if (id === session.current.id) toast('权限已更新，已有的确认请求仍需处理。');
    } catch (error) {
      await refreshPermission(id);
      throw error;
    } finally {
      field.disabled = false;
    }
  });
});
document.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')?.dataset.action;
  if (!a) return;
  safe(async () => {
    if (/^(session-menu:|pin:|archive:|rename:|archive-view$)/.test(a)) return sessionAction(a);
    if (a.startsWith('diagnose:')) {
      const closed = !state.panel;
      state.panel = true;
      toggleFilePanel(true, a.slice(9));
      if (closed) await refreshFiles();
      return;
    }
    if (a === 'resume-panel') return toggleFilePanel(true);
    if (a.startsWith('result-file:')) return previewResult(a.slice(12));
    if (a.startsWith('read-article:')) return readArticle(a.slice(13));
    if (a === 'computer-mode' && editor) {
      const nodes = editor.read();
      if (!compileDocument(nodes).text.startsWith('/computer '))
        editor.setNodes([{ type: 'text', text: '/computer ' }, ...nodes]);
      return;
    }
    if (a === 'reader-toggle') {
      if (state.reader) {
        state.reader.raw = !state.reader.raw;
        showReader();
      }
      return;
    }
    if (a === 'back-files' || a === 'close-preview') {
      toggleFilePanel(true);
      state.reader = null;
      document.querySelector<HTMLElement>('.panel-content')!?.scrollTo(0, 0);
      return refreshFiles();
    }
    if (a.startsWith('branch:') || a.startsWith('regenerate:'))
      return branchFrom(a.split(':')[1], a.startsWith('regenerate:'));
    if (a.startsWith('edit-message:')) return editMessage(a.slice(13));
    if (a.startsWith('adjust-plan:')) return adjustPlan(a.split(':')[1]);
    if (a.startsWith('cancel-plan:')) {
      const run = state.view?.runs.at(-1);
      if (run?.id !== a.slice('cancel-plan:'.length) || session.current.mode !== 'plan')
        throw Error('请查看最新计划。');
      return changeMode('default');
    }
    if (a.startsWith('plan-choice:')) {
      const [,id,index] = a.split(':');
      return adjustPlan(id,state.view?.runs.at(-1)?.question?.options[Number(index)]);
    }
    if (a.startsWith('goal-plan:')) return executePlan(a.split(':')[1],'goal');
    if (a.startsWith('execute-plan:')) return executePlan(a.split(':')[1]);
    if (a === 'memory-candidates') return showMemoryCandidates();
    if (a.startsWith('approve:')) {
      const [, id, decision] = a.split(':');
      const sid = session.current.id;
      await api(`/sessions/${sid}/approvals/${id}`, 'POST', { decision });
      return;
    }
    if (a.startsWith('oauth:')) {
      const [, action, id] = a.split(':'),
        sid = session.current.id,
        c = eco.connectors.find((item) => item.id === id);
      if (!c?.oauth) return;
      if (action === 'revoke' && !confirm('撤销「' + c.title + '」在当前对话的授权并停用？')) return;
      const popup = action === 'login' ? window.open('about:blank', '_blank') : null;
      if (action === 'login' && !popup) throw Error('请允许打开登录窗口后重试。');
      if (popup) popup.opener = null;
      try {
        const result = await api<{ url: string; revoked: boolean }>(
          '/sessions/' + sid + '/connectors',
          'POST',
          {
            id,
            action,
            expectedRevision: c.revision,
          },
        );
        if (popup) popup.location.replace(result.url);
        else toast(result.revoked ? '已撤销授权并停用。' : '已停用并清除本机凭据，请前往服务方确认撤销。');
      } catch (error) {
        popup?.close();
        throw error;
      } finally {
        if (session.current.id === sid) await refreshConnectors();
      }
      return;
    }
    if (a.startsWith('connector:')) {
      const c = eco.connectors.find((c) => c.id === a.slice(10));
      if (c) {
        try {
          await api(`/sessions/${session.current.id}/connectors`, 'PUT', {
            id: c.id,
            enabled: !c.enabled,
            expectedRevision: c.revision,
          });
        } finally {
          await refreshConnectors();
        }
      }
      return;
    }
    if (a === 'dismiss') {
      document.querySelector<HTMLDialogElement>('#modal')!.close();
      if (state.page === 'library') return openPage('library');
      return;
    }
    if (a.startsWith('node-new:')) {
      const {sessionId} = await api<{sessionId:string}>('/sessions/execution-targets','POST',{id:a.slice(9)});
      sidebar.archive = false;
      sidebar.query = '';
      await refreshList();
      return select(sessionId);
    }
    if (a === 'new') return newSession();
    if (a.startsWith('session:')) return select(a.slice(8));
    if (a === 'menu') {
      capture();
      state.drawer = !state.drawer;
      render();
    } else if (a === 'files') {
      state.panel = !state.panel;
      state.reader = null;
      invalidateFiles();
      clearTimeout(fileTimer);
      toggleFilePanel(state.panel);
      if (state.panel) {
        const { active } = readTabs(session.current);
        if (active) await previewResult(active);
        else await refreshFiles();
      }
    } else if (a === 'memory' || a.startsWith('memory:')) {
      document.querySelector<HTMLDialogElement>('#modal')!?.close();
      return memories(a.split(':')[1] ?? (state.page === 'library' ? eco.scope : 'session'));
    } else if (a.startsWith('preview-reference:')) return previewMaterial(Number(a.split(':')[1]));
    else if (a.startsWith('sent-material:')) return previewMaterial(Number(a.split(':')[2]), a.split(':')[1]);
    else if (a === 'session-capabilities') return sessionCapabilities();
    else if (a.startsWith('page:')) return openPage(a.slice(5));
    else if (a.startsWith('eco:')) return ecosystemAction(a.slice(4));
    else if (a.startsWith('cancel:')) {
      await api(`/sessions/${session.current.id}/runs/${a.slice(7)}/cancel`, 'POST', {});
    } else if (a === 'storage' || a === 'device' || a === 'models') openSettings(a);
    else if (a === 'attach') editor?.open('+');
    else if (a === 'skills' || a === 'plugins') editor?.open(a);
    else if (a.startsWith('set-mode:')) await changeMode(a.slice(9));
    else if (a === 'goal') prepareGoal(true);
    else if (a === 'goal-history') await showGoalHistory();
    else if (a === 'goal-resume') await goalAction('resume');
    else if (a === 'goal-clear') await goalAction('clear');
    else if (a === 'goal-pause') await goalAction('pause');
  });
});
render();
safe(async () => {
  await refreshList();
  const requested = new URL(location.href).searchParams.get('session');
  const id =
    state.sessions.find((s) => s.id === requested)?.id ?? state.sessions.find((s) => !s.archived)?.id;
  if (id) await select(id);
  else await newSession();
});
window.addEventListener('beforeunload', () => {
  capture();
  disconnect();
  clearTimeout(listTimer);
});

function prepareGoal(edit = false) {
  capture();
  const g = session.current.goal,
    editing = edit && g && g.status !== 'cleared';
  const nodes = editing
    ? sentDocument({ ...g, input: g.text })
    : (state.nodes ?? []).filter((n) => n.type !== 'goal');
  editor!.setNodes([
    {
      type: 'goal',
      goalId: editing ? g.id : null,
      expectedRevision: g?.revision ?? 0,
    },
    ...nodes,
  ]);
}
async function sendGoal(unchanged: () => boolean) {
  const id = session.current.id,
    { text, goal, references, materials, layout } = compileDocument(state.nodes ?? []);
  if (!text.trim()) return;
  session.setSending(id, true);
  try {
    await goalAction(
      goal!.goalId ? 'edit' : 'create',
      { text, references, materials, layout },
      goal!.expectedRevision,
    );
    if (session.current.id === id && unchanged()) {
      editor?.clear();
      capture();
    }
  } finally {
    session.setSending(id, false);
  }
}
async function goalSlash(text: string, unchanged: () => boolean) {
  const tail = text.trim().slice(5).trim();
  if (!tail) {
    editor!.setNodes((state.nodes ?? []).filter((n) => n.type !== 'text'));
    prepareGoal(false);
    return;
  }
  const match = tail.match(/^(edit|pause|resume|clear)(?:\s+([\s\S]*))?$/);
  if (match && ['pause', 'resume', 'clear'].includes(match[1]) && match[2])
    throw Error('此命令无需正文；可用 /goal 插入目标标签。');
  await goalAction(
    match?.[1] ?? 'create',
    match?.[1] === 'edit' ? { text: match[2] ?? '' } : match ? {} : { text: tail },
  );
  if (!unchanged()) return;
  state.nodes = (state.nodes ?? []).filter((n) => n.type !== 'text');
  state.draft = '';
  render();
  capture();
  document.querySelector<HTMLElement>('#prompt')!?.focus();
}
