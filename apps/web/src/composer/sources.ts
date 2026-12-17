import { api } from '../api';
import type { Capability } from '../cards';
import type { Directory } from '../files';
import type { MaterialRef } from '../../../../packages/contracts/src/index';
import { capabilityEntry, type DocumentRef, type ComposerRef } from './composer-document';
import type { ImportedFile } from './file-import';

type Attachment = MaterialRef & { chars: number };
type HistoryItem = { id: string; title: string; archived?: boolean; sessionTitle?: string };
export type SourceItem =
  | ImportedFile
  | { type: 'history' | 'artifacts'; id: string }
  | { type: 'workspace'; path: string; revision: number };
type Page = { scope: string; offset: number; selected: DocumentRef[] };
export type MaterialRow = { ref: DocumentRef; title: string; description: string; matched: boolean };
export type LibraryPage = { items: MaterialRow[]; checked: MaterialRow[]; more: boolean };
export type Entry = {
  title: string;
  description: string;
  icon?: string;
  prompt?: string;
  disabled?: boolean;
  reason?: string;
  matched?: boolean;
  id?: string;
  category?: boolean;
  mode?: string;
  goal?: boolean;
  pick?: 'file' | 'folder';
  sourceItem?: SourceItem;
  ref?: ComposerRef;
};
// 所有子查询沿用打开编辑器时的会话。Pin the session across async imports and nested searches.
const attachmentRef = (m: Attachment): DocumentRef => ({
  ...m,
  kind: 'document',
  scope: 'attachment',
  title: m.source,
});
export async function saveSources(sid: string, items: SourceItem[]) {
  const data = await Promise.all(
    items.map(async (item) => {
      if (item.type !== 'workspace') return item;
      const file = await api<{ truncated: boolean; body: string }>(
        `/sessions/${sid}/files?revision=${item.revision}&path=${encodeURIComponent(item.path)}`,
      );
      if (file.truncated) throw Error('请先将文件缩减到 16,000 字符以内。');
      return { type: 'file', name: item.path.split('/').at(-1), body: file.body };
    }),
  );
  return (await api<Attachment[]>('/sessions/' + sid + '/sources', 'POST', { items: data })).map(
    attachmentRef,
  );
}
export function loadEntries(sid: string, group: string, q: string, page: Page): Promise<LibraryPage>;
export function loadEntries(sid: string, group: string, q?: string): Promise<Entry[]>;
export async function loadEntries(
  sid: string,
  group: string,
  q = '',
  page?: Page,
): Promise<Entry[] | LibraryPage> {
  const lookup = <T>(group: string) =>
    api<T[]>(`/sessions/${sid}/sources?group=${group}&q=${encodeURIComponent(q)}`);
  if (group === 'history' || group === 'artifacts') {
    const rows: Entry[] = (await lookup<HistoryItem>(group)).map((m) => ({
      title: m.title,
      icon: group,
      matched: true,
      description:
        group === 'history'
          ? (m.archived ? '已归档 · ' : '') + '最近最多 20 轮 · 仅问答正文'
          : '回复作品 · ' + (m.sessionTitle || '已完成的回复'),
      sourceItem: { type: group, id: m.id },
    }));
    if (group === 'artifacts') {
      const files = await api<Directory>(
        '/sessions/' + sid + '/files?documents=1&limit=50&q=' + encodeURIComponent(q),
      ).catch(() => null);
      if (!files) return rows;
      const work = files.entries;
      rows.unshift(
        ...work.slice(0, 50).map((f) => ({
          title: f.path,
          description: '当前工作目录 · ' + f.size + ' B',
          icon: 'files',
          sourceItem: { type: 'workspace' as const, path: f.path, revision: files.revision },
        })),
      );
    }
    return rows;
  }
  if (group === 'files' || group === 'imports') {
    const rows: Entry[] = (await lookup<Attachment>('imports')).map((m) => ({
      title: m.source,
      icon: 'files',
      description: '本会话附件 · ' + m.chars + ' 字符 · ' + m.revision.slice(0, 6),
      ref: attachmentRef(m),
    }));
    if (group === 'files')
      rows.unshift(
        {
          title: '选择本地文件',
          description: '支持多选 · PDF、DOCX、XLSX、PPTX、文本',
          pick: 'file',
          icon: 'files',
        },
        { title: '选择文件夹', description: '合并可读文档，保留相对路径', pick: 'folder', icon: 'files' },
      );
    return rows;
  }

  if (group === 'modes' || group === 'commands') {
    const modes = [
      { title: '计划 Plan', description: '/plan · 读取资料，先制定方案', mode: 'plan' },
      { title: '仅问答 Ask', description: '/ask · 不调用工具', mode: 'ask' },
      { title: '默认模式', description: '/plan off · 允许实际执行', mode: 'default' },
    ];
    return group === 'commands'
      ? [
          { title: '持续目标 Goal', description: '/goal · 插入目标标签，描述希望达成的结果', goal: true },
          ...modes,
          ...(await loadEntries(sid, 'shortcuts')),
        ]
      : modes;
  }

  if (group === 'all')
    return (
      await Promise.all(
        ['materials', 'skills', 'plugins', 'history', 'artifacts', 'imports'].map((k) =>
          loadEntries(sid, k, q),
        ),
      )
    ).flat();
  if (group === 'materials') {
    const label = (m: MaterialRef): MaterialRow => ({
      title: m.source,
      matched: true,
      description: m.scope === 'user' ? '我的资料' : '当前对话',
      ref: { kind: 'document', scope: m.scope, source: m.source, revision: m.revision, title: m.source },
    });
    const params = new URLSearchParams({
      scope: page?.scope ?? 'all',
      offset: String(page?.offset ?? 0),
      limit: '30',
      q,
      labels: '1',
    });
    const result = await api<{ items: MaterialRef[]; more: boolean }>(
      '/sessions/' + sid + '/knowledge?' + params,
    );
    const items = result.items.map(label);
    if (!page) return items;
    const checked = await Promise.all(
      page.selected.map(async (ref) => {
        const [m] = await api<MaterialRef[]>(
          '/sessions/' + sid + '/knowledge?' + new URLSearchParams({ scope: ref.scope, source: ref.source }),
        );
        return m && label({ ...m, scope: ref.scope });
      }),
    );
    return { items, more: result.more, checked: checked.filter(Boolean) };
  }
  const catalog = await api<{ items: Capability[] }>('/catalog?limit=100');
  if (group === 'shortcuts')
    return catalog.items.flatMap((p: Capability) => {
      if (p.kind !== 'plugin') return ['skill', 'bundle'].includes(p.kind) ? [capabilityEntry(p)] : [];
      return (p.commands ?? []).map((c) => ({
        ...capabilityEntry(p),
        title: '/' + c.name + ' · ' + c.title,
        description: p.title + ' v' + p.version + ' · ' + c.prompt,
        prompt: c.prompt,
        icon: 'plugins',
      }));
    });
  return catalog.items
    .filter((p: Capability) =>
      group === 'plugins' ? p.kind === 'plugin' : ['skill', 'bundle'].includes(p.kind),
    )
    .map(capabilityEntry);
}
