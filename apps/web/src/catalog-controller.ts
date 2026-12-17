import { Suggestions, type Suggestion } from './session-dialogs';
import {
  MaterialPreview,
  CapabilityDetail,
  VersionList,
  InstallStatus,
  SessionCapabilities,
  type Versions,
  type InstalledSummary,
} from './catalog-dialogs';
import { api } from './api';
import { session } from './session-store';
import { safe, toast } from './feedback';
import { createElement } from 'react';
import { modal } from './dialog';
import { Memory, Candidate } from './forms';
import { updateCatalog } from './workspace';
import { capabilityEntry, type DocumentRef } from './composer/composer-document';
import type { Results, Capability, Material } from './cards';
import type { WorkspaceState } from './workspace-state';
type CatalogPage = Pick<Results, 'trust' | 'account' | 'cachedAt' | 'items' | 'total' | 'distribution'>;
type Configuration = Versions['config'] & { summary?: { throughTurn: number; body: string } };

type CatalogActions = {
  state: Pick<WorkspaceState, 'page' | 'drawer' | 'nodes' | 'draft' | 'references'>;
  capture: () => void;
  render: () => void;
  newSession: () => Promise<void>;
  saveReferences: () => void;
  draftKey: () => string;
};
export function createCatalogController({
  state,
  capture,
  render,
  newSession,
  saveReferences,
  draftKey,
}: CatalogActions) {
  let searchTimer: number | undefined,
    searchGeneration = 0;
  async function memories(scope = 'session', source?: string) {
    const id = session.current.id;
    const [items, config] = await Promise.all([
      api<Material[]>(
        `/sessions/${id}/knowledge?scope=${scope}${source ? '&source=' + encodeURIComponent(source) : ''}`,
      ),
      api<Configuration>(`/sessions/${id}/config`),
    ]);
    if (id !== session.current.id) return;
    const path = '/sessions/' + id + '/knowledge?scope=' + scope;
    const d = modal(
      '添加或编辑文字',
      createElement(Memory, {
        scope,
        items,
        source,
        summary: config.summary,
        async save(f, live, entry) {
          const data = {
            ...Object.fromEntries(f),
            expectedRevision: entry && entry.source === f.get('source') ? entry.revision : null,
          };
          const result = await api<{ confirmation?: string; reviewed: boolean; warnings: string[] }>(
            path,
            'PUT',
            data,
          );
          if (!live()) return;
          if (result?.confirmation) {
            const hint = result.reviewed
              ? '以下偏好可能相互矛盾：\n' + result.warnings.join('\n')
              : '未完成语义核对，请手动检查内容。';
            if (!confirm(hint + '\n仍要保存本次修改吗？')) return;
            await api(path, 'PUT', { ...data, confirmation: result.confirmation });
          }
          if (live()) {
            d.close();
            await memories(scope);
          }
        },
        async remove(item, live) {
          await api(path, 'DELETE', { source: item.source, expectedRevision: item.revision });
          if (live()) {
            d.close();
            await memories(scope);
          }
        },
      }),
    );
    d.dataset.knowledgeScope = scope;
    d.dataset.knowledgeSession = id;
  }

  const eco: Omit<Results, 'panels' | 'page' | 'loadMore'> = {
    more: false,
    offset: 0,
    connectors: [],
    items: [],
    filter: 'all',
    query: '',
    scope: 'user',
    records: [],
    loading: false,
    error: '',
    distribution: 'bundled-local',
    total: 0,
  };
  function recordSource(page: Pick<Results, 'trust' | 'account' | 'cachedAt'>) {
    eco.trust = page.trust;
    eco.account = page.account;
    eco.cachedAt = page.cachedAt;
  }
  let libraryTicket = 0;
  async function libraryPage(offset = 0) {
    const ticket = ++libraryTicket,
      sid = session.current.id,
      scope = eco.scope,
      q = eco.query;
    const page = await api<{ items: Material[]; more: boolean }>(
      '/sessions/' +
        sid +
        '/knowledge?' +
        new URLSearchParams({ scope, q, limit: '24', offset: String(offset) }),
    );
    if (
      ticket !== libraryTicket ||
      state.page !== 'library' ||
      sid !== session.current.id ||
      q !== eco.query ||
      scope !== eco.scope
    )
      return;
    if (!page.items.length && offset) return libraryPage();
    Object.assign(eco, { records: page.items, offset, more: page.more });
    const results = document.querySelector<HTMLElement>('#eco-results')!;
    if (results) updateCatalog(ecoResults());
  }
  function pageTitle() {
    return (
      { schedules: '自动任务', workbench: '工作台', skills: '技能与连接器', library: '资料库' }[state.page] ??
      '对话'
    );
  }
  async function openPage(page: string) {
    searchGeneration++;
    clearTimeout(searchTimer);
    capture();
    state.page = page;
    if (page === 'schedules') {
      state.drawer = false;
      render();
      return;
    }
    state.drawer = false;
    eco.filter = 'all';
    eco.query = '';
    eco.loading = true;
    eco.error = '';
    render();
    try {
      if (page === 'library') await libraryPage();
      else {
        const page = await api<CatalogPage>('/catalog?limit=100');
        recordSource(page);
        eco.items = page.items;
        eco.total = page.total ?? page.items.length;
        eco.distribution = page.distribution;
      }
    } catch (e) {
      eco.error = (e as Error).message;
    } finally {
      eco.loading = false;
      if (state.page === page) render();
    }
  }
  function ecoResults() {
    const panels =
      state.page === 'workbench'
        ? eco.items.filter(
            (p) =>
              p.panel &&
              !capabilityEntry(p).disabled &&
              (eco.filter !== 'mine' || p.added) &&
              (p.panel + ' ' + p.title).toLowerCase().includes(eco.query.toLowerCase()),
          )
        : [];
    const items = eco.items.filter(
      (p) =>
        (state.page === 'workbench' ? p.kind === 'workbench' : p.kind !== 'workbench') &&
        (eco.filter !== 'mine' || p.added) &&
        (p.title + ' ' + p.description + ' ' + p.category + ' ' + p.audience)
          .toLowerCase()
          .includes(eco.query.toLowerCase()),
    );
    return {
      ...eco,
      panels,
      items,
      page: state.page,
      loadMore: eco.distribution === 'repository' && eco.items.length < eco.total,
    };
  }
  function bindPage() {
    const input = document.querySelector<HTMLInputElement>('#eco-search')!;
    if (input)
      input.oninput = () => {
        const query = (eco.query = input.value);
        if (state.page === 'library') {
          clearTimeout(searchTimer);
          searchTimer = setTimeout(() => safe(() => libraryPage()), 180);
          return;
        }
        updateCatalog(ecoResults());
        clearTimeout(searchTimer);
        if (eco.distribution === 'repository' && state.page !== 'library') {
          const generation = ++searchGeneration;
          searchTimer = setTimeout(
            () =>
              safe(async () => {
                if (eco.cachedAt) return;
                const page = await api<CatalogPage>('/catalog?limit=100&q=' + encodeURIComponent(query));
                if (generation !== searchGeneration) return;
                recordSource(page);
                eco.items = page.items;
                eco.total = page.total;
                updateCatalog(ecoResults());
              }),
            250,
          );
        }
      };
  }
  function addMaterial(m: Material, scope: DocumentRef['scope']) {
    const existing = state.references.find(
      (r) => r.kind === 'document' && r.scope === scope && r.source === m.source,
    );
    if (!existing && state.references.filter((r) => r.kind === 'document').length >= 8)
      throw new Error('每条消息最多引用 8 份资料。');
    state.references = state.references.filter((r) => r !== existing);
    const ref: DocumentRef = {
      kind: 'document',
      scope,
      source: m.source,
      revision: m.revision,
      title: m.source,
    };
    state.references.push(ref);
    state.nodes = [...(state.nodes ?? [{ type: 'text', text: state.draft }]), { type: 'reference', ref }];
    sessionStorage.setItem('buddy-doc:' + session.current.id, JSON.stringify(state.nodes));
    saveReferences();
  }
  async function previewMaterial(index: number, runId?: string) {
    const sid = session.current.id;
    if (runId) {
      const items = await api<Material[]>(`/sessions/${sid}/runs/${runId}/materials`);
      if (session.current.id !== sid) return;
      const m = items[index];
      if (!m) return;
      modal(
        m.source,
        createElement(MaterialPreview, {
          body: m.body,
          notice: '本轮发送时的资料快照 · ' + m.body.length + ' 字符',
        }),
      );
      return;
    }
    const ref = state.references[index];
    if (!ref || ref.kind !== 'document') return;
    if (ref.scope === 'attachment') {
      const m = await api<{ body: string }>(
        '/sessions/' +
          sid +
          '/sources?' +
          new URLSearchParams({ source: ref.source, revision: ref.revision }),
      );
      if (session.current.id === sid && state.references[index] === ref)
        modal(
          ref.title,
          createElement(MaterialPreview, {
            body: m.body,
            notice: '仅本会话可用 · ' + m.body.length + ' 字符',
          }),
        );
      return;
    }
    const items: Material[] = await api(
      `/sessions/${sid}/knowledge?scope=${ref.scope}&source=${encodeURIComponent(ref.source)}`,
    );
    if (session.current.id !== sid || state.references[index] !== ref) return;
    const m = items.find((entry) => entry.source === ref.source);
    const notice = !m
      ? '资料已删除，请移除引用标签后再发送。'
      : m.revision === ref.revision
        ? '当前选中的资料版本'
        : '资料已更新，以下是最新内容。请移除旧标签并重新选入。';
    modal(ref.title, createElement(MaterialPreview, { body: m?.body, notice }));
  }
  let versionRequest = 0;
  let latestCatalog: Promise<void> | undefined;
  let catalogRequest = 0;
  function refreshCatalog(): Promise<void> {
    // An install acknowledgement and its SSE notification can race. Both callers
    // must see the latest applied catalog before reopening a detail dialog.
    latestCatalog = loadCatalog(++catalogRequest);
    return latestCatalog;
  }
  async function loadCatalog(request: number): Promise<void> {
    const page = state.page,
      query = eco.query;
    if (!['skills', 'workbench'].includes(page)) return;
    const result = await api<CatalogPage>(
      '/catalog?limit=100' + (query ? '&q=' + encodeURIComponent(query) : ''),
    );
    if (request !== catalogRequest) return latestCatalog;
    if (state.page !== page || eco.query !== query) return;
    recordSource(result);
    eco.items = result.items;
    eco.total = result.total ?? result.items.length;
    eco.distribution = result.distribution;
    const target = document.querySelector<HTMLElement>('#eco-results')!;
    if (target) updateCatalog(ecoResults());
  }
  async function showVersions(refresh = false) {
    const sid = session.current.id,
      request = ++versionRequest,
      old = document.querySelector<HTMLDialogElement>('#modal')!;
    const data: Versions = await api('/catalog/installed?session=' + encodeURIComponent(sid));
    if (
      request !== versionRequest ||
      session.current.id !== sid ||
      (refresh && (!old?.open || old.dataset.versions !== sid))
    )
      return;
    const focusKey = old?.contains(document.activeElement)
        ? (document.activeElement as HTMLElement).dataset.versionKey
        : null,
      scroll = old?.querySelector('.modal-content')?.scrollTop ?? 0;
    const d = modal(
      '本机能力版本',
      createElement(VersionList, {
        data,
        onChange: (verb, { id, version }) =>
          safe(() =>
            perform(async () => {
              if (verb === 'use') {
                const packages = data.config.packages.filter((x) => x.id !== id);
                packages.push({ id, version });
                await api('/sessions/' + sid + '/config', 'PUT', {
                  packages,
                  expectedRevision: data.config.revision,
                });
                toast('已切换当前对话能力版本');
                return;
              }
              if (verb === 'remove') {
                const result = await api<{ removed: boolean; blockers: string[] }>(
                  '/catalog/uninstall',
                  'POST',
                  { id, version },
                );
                if (!result.removed) toast(result.blockers.join('；'));
              } else {
                await api('/catalog/restore', 'POST', { id, version });
              }
              await refreshCatalog();
            }),
          ),
      }),
    );
    d.dataset.versions = sid;
    if (refresh) {
      d.querySelector('.modal-content')!.scrollTop = scroll;
      [...d.querySelectorAll<HTMLButtonElement>('[data-version-key]')]
        .find((b) => b.dataset.versionKey === focusKey && !b.disabled)
        ?.focus({ preventScroll: true });
    }
    const perform = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
        if (d.open && d.dataset.versions === sid) await showVersions(true);
      } catch (e) {
        if (d.open && d.dataset.versions === sid)
          d.querySelector<HTMLButtonElement>('[data-version-error]')!.textContent =
            (e as Error).message === 'CONFIG_CONFLICT'
              ? '另一端已更新会话，请关闭后重新打开再选择。'
              : (e as Error).message;
      }
    };
  }
  async function ecosystemAction(action: string) {
    if (action === 'next' || action === 'prev')
      return libraryPage(Math.max(0, eco.offset + (action === 'next' ? 24 : -24)));
    if (action === 'versions') return showVersions();

    if (action === 'more') {
      const page = await api<CatalogPage>(
        '/catalog?limit=100&offset=' + eco.items.length + '&q=' + encodeURIComponent(eco.query),
      );
      eco.items.push(...page.items);
      eco.total = page.total;
      render();
      return;
    }
    if (action.startsWith('filter:')) {
      eco.filter = action.slice(7);
      if (eco.filter === 'connectors') await refreshConnectors();
      render();
      return;
    }
    if (action.startsWith('scope:')) {
      const scope = action.slice(6);
      if (scope !== 'user' && scope !== 'session') return;
      eco.scope = scope;
      return openPage('library');
    }
    if (action.startsWith('reference:')) {
      const m = eco.records[Number(action.slice(10))];
      if (!m) return;
      addMaterial(m, eco.scope);
      saveReferences();
      document.querySelector<HTMLDialogElement>('#modal')!?.close();
      state.page = 'chat';
      render();
      document.querySelector<HTMLElement>('#prompt')!.focus();
      return;
    }
    if (action.startsWith('edit:')) {
      const m = eco.records[Number(action.slice(5))];
      if (!m) return;
      document.querySelector<HTMLDialogElement>('#modal')!?.close();
      return memories(eco.scope, m.source);
    }
    if (action.startsWith('read:')) {
      const m = eco.records[Number(action.slice(5))];
      if (!m) return;
      const sid = session.current.id,
        scope = eco.scope;
      modal(
        m.source,
        createElement(MaterialPreview, {
          body: m.body,
          onAction: (verb) => {
            const index = eco.records.findIndex(
              (row) => row.source === m.source && row.revision === m.revision,
            );
            if (sid !== session.current.id || scope !== eco.scope || index < 0) {
              modal(
                m.source,
                createElement(MaterialPreview, {
                  notice: '资料列表已更新，请关闭预览并重新选择资料。',
                }),
              );
              return;
            }
            safe(() => ecosystemAction(verb + ':' + index));
          },
        }),
      );
      return;
    }
    const [verb, key, index] = action.split(':');
    const idx = Number(index);
    const item = eco.items.find((p) => encodeURIComponent(p.id) + '@' + p.version === key);
    if (!item) return;
    if (verb === 'shortcut' && item.commands?.[idx]) {
      const draft = state.nodes ?? [{ type: 'text', text: state.draft }];
      state.nodes = draft.filter(
        (n) => n.type !== 'reference' || n.ref.kind === 'document' || n.ref.id !== item.id,
      );
      state.nodes.push({ type: 'text', text: (state.draft ? '\n' : '') + item.commands[idx].prompt });
      state.draft += (state.draft ? '\n' : '') + item.commands[idx].prompt;
      return useCapability(item);
    }
    if (verb === 'detail') {
      modal(
        item.title,
        createElement(CapabilityDetail, {
          item,
          cachedAt: eco.cachedAt,
          trust: eco.trust,
          onExample: (prompt) => safe(() => useCapability(item, prompt)),
        }),
      );
      return;
    }
    if (verb === 'collect') {
      const added = !item.added;
      await api('/catalog/collection', 'PUT', { id: item.id, version: item.version, added });
      item.added = added;
      document.querySelector<HTMLDialogElement>('#modal')!.close();
      render();
      return;
    }
    if (verb === 'install') {
      const d = modal(item.title, createElement(InstallStatus, { item }));
      const label = d.querySelector<HTMLElement>('[data-install]')!;
      try {
        await api('/catalog/install', 'POST', { id: item.id, version: item.version });
        await refreshCatalog();
      } catch (error) {
        if (label.isConnected) label.textContent = (error as Error).message;
        return;
      }
      if (!d.open || !label.isConnected) return;
      d.close();
      return ecosystemAction('detail:' + key);
    }
    if (verb === 'use') return useCapability(item);
  }
  async function useCapability(item: Capability, prompt = '') {
    if (item.scriptUnavailable || (item.kind === 'plugin' && !item.scripted && !item.extended)) {
      toast(capabilityEntry(item).reason);
      return;
    }
    if (item.availability !== 'ready') {
      toast(capabilityEntry(item).reason);
      return;
    }
    // Adding to a personal list, installing a release and binding a conversation are distinct states.
    if (item.kind === 'workbench') await newSession();
    if (item.kind === 'workbench') {
      const sid = session.current.id;
      const config = await api<Configuration>(`/sessions/${sid}/config`);
      if (session.current.id !== sid) return;
      await api(`/sessions/${sid}/config`, 'PUT', {
        packages: [{ id: item.id, version: item.version }],
        expectedRevision: config.revision,
      });
      if (session.current.id !== sid) return;
    } else {
      if (
        !state.references.some((r) => r.kind !== 'document' && r.id === item.id) &&
        state.references.filter((r) => r.kind !== 'document').length >= 16
      )
        throw new Error('每条消息最多引用 16 项能力。');
      state.references = state.references.filter((r) => r.kind === 'document' || r.id !== item.id);
      const ref = { id: item.id, version: item.version, title: item.title };
      state.references.push(ref);
      state.nodes = [...(state.nodes ?? [{ type: 'text', text: state.draft }]), { type: 'reference', ref }];
      saveReferences();
    }
    document.querySelector<HTMLDialogElement>('#modal')!?.close();
    state.page = 'chat';
    state.draft = prompt || state.draft;
    if (prompt)
      state.nodes = [
        ...(state.nodes ?? []).filter((n) => n.type === 'reference'),
        { type: 'text', text: prompt },
      ];
    sessionStorage.setItem(draftKey(), state.draft);
    render();
    toast(
      item.kind === 'workbench'
        ? `已进入「${item.title}」工作台。`
        : `已引用「${item.title}」。只用于本条消息，可退格或点击 × 移除。`,
    );
    document.querySelector<HTMLElement>('#prompt')!.focus();
  }
  let capabilityRequest = 0;
  async function sessionCapabilities(refresh = false) {
    const id = session.current.id,
      request = ++capabilityRequest;
    const current = () => session.current.id === id && request === capabilityRequest;
    const open = () =>
      document.querySelector<HTMLDialogElement>('#modal[open]')?.dataset.sessionCapabilities === id;
    const [config, catalog]: [Versions['config'], { packages: InstalledSummary[] }] = await Promise.all([
      api<Configuration>(`/sessions/${id}/config`),
      api<{ packages: InstalledSummary[] }>('/capabilities?view=summary'),
    ]);
    if (!current() || (refresh && !open())) return;
    const d = modal(
      '当前会话的能力',
      createElement(SessionCapabilities, {
        selected: config.packages,
        installed: catalog.packages,
        async onRemove(index) {
          try {
            await api('/sessions/' + id + '/config', 'PUT', {
              packages: config.packages.filter((_, i) => i !== index),
              expectedRevision: config.revision,
            });
          } catch (error) {
            if (current() && open()) toast((error as Error).message);
          }
          if (current() && open()) safe(() => sessionCapabilities(true));
        },
      }),
    );
    d.dataset.sessionCapabilities = id;
  }
  async function showMemoryCandidates() {
    const sid = session.current.id;
    const items: Suggestion[] = await api(`/sessions/${sid}/memory-candidates`);
    if (sid !== session.current.id) return;
    const d = modal(
      '待确认的记忆建议',
      createElement(Suggestions, {
        items,
        refresh: () => safe(showMemoryCandidates),
        edit(c) {
          if (session.current.id !== sid) return;
          const edit = modal(
            '编辑记忆建议',
            createElement(Candidate, {
              item: c,
              async save(f, live) {
                try {
                  const result = await api<{ reviewed: boolean }>(
                    '/sessions/' + sid + '/memory-candidates/' + c.id,
                    'PUT',
                    {
                      ...Object.fromEntries(f),
                      expectedCandidateRevision: c.revision,
                    },
                  );
                  if (session.current.id === sid && live()) {
                    edit.close();
                    await showMemoryCandidates();
                    if (result.reviewed === false) toast('已保存建议，语义核对暂不可用，请手动核对。');
                  }
                } catch (error) {
                  if (error instanceof Error && error.message === 'MEMORY_CANDIDATE_CONFLICT')
                    throw Error('另一端已修改或处理此建议。草稿保留，请关闭后重新查看。');
                  throw error;
                }
              },
            }),
          );

          edit.dataset.memoryCandidates = sid;
        },
        async decide(c, scope) {
          if (session.current.id !== sid) return;
          const body = d.querySelector('.modal-content');
          const previous = scope === 'user' ? c.existingUser : c.existingSession;
          if (
            scope !== 'dismiss' &&
            c.related.length &&
            !confirm('请核对已有偏好。保存会替换目标范围内的同名记忆，其他记忆保留。是否继续？')
          )
            return;

          await api(
            `/sessions/${sid}/memory-candidates/${c.id}`,
            'POST',
            scope === 'dismiss'
              ? { decision: 'dismiss', expectedCandidateRevision: c.revision }
              : {
                  decision: 'accept',
                  scope,
                  reviewRevision: c.reviewRevision,
                  expectedRevision: previous?.revision ?? null,
                  expectedCandidateRevision: c.revision,
                },
          );

          if (sid === session.current.id && d.open && body?.isConnected) await showMemoryCandidates();
        },
      }),
    );
    d.dataset.memoryCandidates = sid;
  }

  async function refreshConnectors() {
    const sid = session.current.id;
    const items = await api<Results['connectors']>(`/sessions/${sid}/connectors`);
    if (session.current.id === sid) {
      eco.connectors = items;
      const target = document.querySelector<HTMLElement>('#eco-results')!;
      if (target && eco.filter === 'connectors') updateCatalog(ecoResults());
    }
  }
  function syncFavorites() {
    if (
      (eco.account || eco.cachedAt) &&
      !document.hidden &&
      ['workbench', 'skills'].includes(state.page) &&
      !eco.loading &&
      eco.items.length <= 100 &&
      !eco.query
    )
      void refreshCatalog().catch(() => {});
  }
  window.addEventListener('focus', syncFavorites);
  setInterval(syncFavorites, 30000);

  return {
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
  };
}
