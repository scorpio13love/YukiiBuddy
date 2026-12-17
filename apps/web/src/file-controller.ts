import type { WorkspaceState, Preview } from './workspace-state';
import type { Directory } from './files';
import type { SessionAccess } from '../../../packages/contracts/src/index';
import { updatePanel } from './workspace';
import { session } from './session-store';
import { api } from './api';
import { safe, toast } from './feedback';
import { preview } from './reader';
type FileActions = {
  state: Pick<WorkspaceState, 'view' | 'panel' | 'reader'>;
  render: () => void;
  capture: () => void;
  quoteSelection: (text: string, reader: boolean) => void;
  permissions: Record<string, string>;
  applyPermission: (id: string, value: SessionAccess) => void;
};
export function createFileController({
  state,
  render,
  capture,
  quoteSelection,
  permissions,
  applyPermission,
}: FileActions) {
  // 只恢复同一目录的阅读起点。Restore the list position only for the same workspace revision.
  let bookmark: { sid: string; revision: number; top: number } | undefined;
  function showReader() {
    const panel = document.querySelector<HTMLElement>('#workspace-files')!,
      item = state.reader;
    if (!panel || !item) return;
    const scroll = panel.closest('.panel-content')!;
    const top = scroll.scrollTop;
    const { id, permissionRevision } = session.current;
    updatePanel({
      kind: 'reader',
      openLocal:
        window.buddyDesktop && !item.reply && !item.remote
          ? () =>
              safe(async () => {
                if (!(await window.buddyDesktop!.open(id, permissionRevision, item.path)))
                  toast('无法打开文件，请检查工作目录。');
              })
          : undefined,
      quote: (text: string) => quoteSelection(text, true),
      item: { ...item, path: item.path, raw: !!item.raw },
      html: item.image ? '' : preview(item.path, item.body, item.pdf ? false : item.raw),
    });
    scroll.scrollTop = top;
  }
  let opening = -1;
  async function openFile(sid: string, path: string, revision: number) {
    const request = ++fileRequest;
    opening = request;
    const file = await api<Preview>(
      `/sessions/${sid}/files?preview=1&revision=${revision}&path=${encodeURIComponent(path)}`,
    ).finally(() => { if (opening === request) opening = -1; });
    if (sid !== session.current.id || request !== fileRequest || !state.panel) return;
    const same = state.reader?.path === path && !state.reader?.reply;
    if (!state.reader)
      bookmark = { sid, revision, top: document.querySelector('.panel-content')?.scrollTop ?? 0 };
    state.reader = { ...file, raw: same && state.reader!.raw && (!file.pdf || !!file.body) };
    if (!same) document.querySelector<HTMLElement>('.panel-content')!?.scrollTo(0, 0);
    showReader();
  }
  function readArticle(id: string) {
    const run = state.view!.runs.find((r) => r.id === id);
    if (!run) return;
    capture();
    fileRequest++;
    state.panel = true;
    const body = run.blocks
      .filter((b) => b.kind === 'text')
      .map((b) => b.text)
      .join('\n\n');
    state.reader = {
      path: 'article.md',
      title: body.match(/^#{1,2} +(.+)$/m)?.[1] || '回复正文',
      body,
      reply: true,
    };
    render();
  }
  let fileRequest = 0,
    fileSearchTimer: number | undefined;
  let browse = { sid: '', q: '', sort: 'name', offset: 0 };

  async function refreshFiles() {
    const sid = session.current.id;
    // SSE directory refreshes must not supersede a pending preview.
    if (!sid || !state.panel || opening === fileRequest) return;
    if (state.reader) {
      if (!document.querySelector<HTMLElement>('.file-reader')!) showReader();
      return;
    }
    const request = ++fileRequest;
    if (browse.sid !== sid) browse = { sid, q: '', sort: 'name', offset: 0 };
    const files = await api<Directory>(
      '/sessions/' +
        sid +
        '/files?' +
        new URLSearchParams({ ...browse, offset: String(browse.offset), limit: '50' }),
    );
    if (request === fileRequest && browse.offset && !files.entries.length) {
      browse.offset = 0;
      return refreshFiles();
    }
    if (request !== fileRequest || sid !== session.current.id) return;
    const panel = document.querySelector<HTMLElement>('#workspace-files')!;
    if (!panel) return;
    updatePanel({
      kind: 'files',
      files,
      desktop: !!window.buddyDesktop,
      query: browse.q,
      offset: browse.offset,
      sort: browse.sort,
    });
    if (bookmark) {
      if (bookmark.sid === sid && bookmark.revision === files.revision)
        panel.closest('.panel-content')?.scrollTo(0, bookmark.top);
      bookmark = undefined;
    }
    const search = panel.querySelector<HTMLInputElement>('[data-file-search]')!,
      sort = panel.querySelector<HTMLSelectElement>('[data-file-sort]')!;
    sort.value = browse.sort;
    search.oninput = () => {
      fileRequest++;
      browse.q = search.value;
      browse.offset = 0;
      clearTimeout(fileSearchTimer);
      fileSearchTimer = setTimeout(() => safe(refreshFiles), 220);
    };
    sort.onchange = () => {
      browse.sort = sort.value;
      browse.offset = 0;
      safe(refreshFiles);
    };
    panel.querySelectorAll<HTMLButtonElement>('[data-step]').forEach(
      (el) =>
        (el.onclick = () => {
          browse.offset = Math.max(0, browse.offset + Number(el.dataset.step));
          safe(refreshFiles);
        }),
    );
    panel.querySelectorAll<HTMLButtonElement>('[data-local-open]').forEach(
      (b) =>
        (b.onclick = () =>
          safe(async () => {
            if (!(await window.buddyDesktop!.open(sid, files.revision, b.dataset.localOpen!)))
              toast('无法打开该文件或目录，请刷新后重试。仅支持常用文档和图片。');
          })),
    );
    panel.querySelector<HTMLButtonElement>('[data-refresh]')!.onclick = () => safe(refreshFiles);
    panel.querySelectorAll<HTMLButtonElement>('[data-project]').forEach(
      (b) =>
        (b.onclick = () =>
          safe(async () => {
            const action = b.dataset.project;
            if (action === 'reset' && !confirm('恢复会话文件夹？项目文件和对话记录均会保留。')) return;
            b.disabled = true;
            try {
              const result = await api<SessionAccess & { cancelled?: boolean }>(
                `/sessions/${sid}/project`,
                'PUT',
                {
                  action,
                  expectedRevision: files.revision,
                },
              );
              if (result.cancelled || session.current.id !== sid) return;
              applyPermission(sid, result);
              toast('工作目录已更新 · ' + permissions[result.permission]);
            } finally {
              b.disabled = false;
              if (session.current.id === sid) await refreshFiles();
            }
          })),
    );
    panel
      .querySelectorAll<HTMLButtonElement>('[data-file-index]')
      .forEach(
        (b) =>
          (b.onclick = () =>
            safe(() => openFile(sid, files.entries[Number(b.dataset.fileIndex)].path, files.revision))),
      );
  }

  function invalidateFiles() {
    bookmark = undefined;
    fileRequest++;
    clearTimeout(fileSearchTimer);
  }
  return { refreshFiles, openFile, readArticle, showReader, invalidateFiles };
}
