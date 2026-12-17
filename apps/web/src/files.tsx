import { NodeDownload } from './node-download';
import { readTabs, saveTabs } from './workspace-tabs';
import { ScanTextPanel } from './scan-text';
import { api } from './api';
import { PdfReader, type PdfPage } from './pdf-reader';
import { useEffect, useState } from 'react';
import { Diagnostics } from './transcript';
import { deliveries } from './deliverable';
import type { Run } from './model';
import { useSession } from './session-store';
import { ReaderOutline } from './reader-outline';
import { ReaderFind } from './reader-find';
import {
  Expand,
  Shrink,
  Quote,
  FileImage,
  FileText,
  File,
  Presentation,
  FileSpreadsheet,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Action, Icon } from './controls';

export type Directory = {
  remote?: boolean;
  revision: number;
  root: string;
  bound: boolean;
  unavailable: boolean;
  picker: boolean;
  total: number;
  more: boolean;
  limited: boolean;
  entries: { path: string; size: number }[];
};
export type Reader = {
  remote?: boolean;
  body?: string;
  version?: string;
  canScan?: boolean;
  canLayout?: boolean;
  pdf?: PdfPage;
  reply?: boolean;
  office?: {
    key: string;
    label: string;
    text: string;
    images?: string[];
    style?: {
      bold?: boolean;
      italic?: boolean;
      title?: boolean;
      align?: 'center' | 'left' | 'right';
      color?: string;
      fill?: string;
      display?: string;
    };
  }[];
  title?: string;
  path: string;
  raw: boolean;
  image?: string;
  truncated?: boolean;
};
export type Panel =
  | {
      kind: 'reader';
      item: Reader;
      openLocal?: () => void;
      html: string;
      quote: (text: string) => void;
    }
  | {
      kind: 'files';
      files: Directory;
      query: string;
      sort: string;
      offset: number;
      desktop: boolean;
    };

type Cell = NonNullable<Reader['office']>[number];

// Sparse sheet coordinates must never allocate a grid up to the last row.
function SheetGrid({ cells, quote }: { cells: Cell[]; quote: (text: string) => void }) {
  const [selected, select] = useState('');
  const sheets = new Map<string, Map<number, Map<string, Cell>>>();
  for (const cell of cells) {
    const match = /^s\d+:([A-Z]+)(\d+)$/.exec(cell.key);
    if (!match) continue;
    const title = cell.label.slice(0, cell.label.lastIndexOf(' · '));
    const rows = sheets.get(title) ?? new Map<number, Map<string, Cell>>();
    const row = rows.get(+match[2]) ?? new Map<string, Cell>();
    row.set(match[1], cell);
    rows.set(+match[2], row);
    sheets.set(title, rows);
  }
  const active = sheets.has(selected) ? selected : sheets.keys().next().value;
  return (
    <>
      {sheets.size > 1 && (
        <nav className="sheet-tabs" aria-label="工作表">
          {[...sheets.keys()].map((title) => (
            <button key={title} aria-pressed={title === active} onClick={() => select(title)}>
              {title}
            </button>
          ))}
        </nav>
      )}
      {[...sheets].map(([title, rows]) => {
        const columns = [...new Set([...rows.values()].flatMap((row) => [...row.keys()]))].sort(
          (a, b) => a.length - b.length || a.localeCompare(b),
        );
        return (
          <section className="sheet-preview" key={title} data-active={title === active}>
            <h4>
              <FileSpreadsheet size={16} />
              {title}
              <small>
                预览 {rows.size} 行 · {columns.length} 列
              </small>
            </h4>
            <div className="sheet-scroll">
              <table>
                <thead>
                  <tr>
                    <th />
                    {columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...rows].map(([number, row]) => (
                    <tr key={number}>
                      <th>{number}</th>
                      {columns.map((c) => {
                        const cell = row.get(c);
                        return (
                          <td
                            key={c}
                            style={{ backgroundColor: cell?.style?.fill, color: cell?.style?.color }}
                          >
                            {cell && (
                              <button
                                type="button"
                                aria-label={'引用' + cell.label}
                                title={cell.style?.display ? '引用原值 · ' + cell.text : '引用到对话'}
                                style={{
                                  fontWeight: cell.style?.bold ? 650 : undefined,
                                  fontStyle: cell.style?.italic ? 'italic' : undefined,
                                  textAlign: cell.style?.align,
                                }}
                                onClick={() => quote(cell.label + ' [' + cell.key + ']\n' + cell.text)}
                              >
                                {cell.style?.display ?? cell.text}
                              </button>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </>
  );
}

function OfficePages({ cells, quote }: { cells: Cell[]; quote: (text: string) => void }) {
  const pages = new Map<string, Cell[]>();
  for (const cell of cells) {
    const page = /^slide(\d+):/.exec(cell.key)?.[1] ?? '';
    const paragraphs = pages.get(page) ?? [];
    paragraphs.push(cell);
    pages.set(page, paragraphs);
  }
  return (
    <>
      {[...pages].map(([page, paragraphs]) => (
        <section key={page} className="office-page" data-slide={!!page}>
          {page && <h4>第 {page} 页</h4>}
          {paragraphs.map((row) => (
            <section className="office-selection" key={row.key}>
              {row.text && (
                <button
                  type="button"
                  aria-label={'引用' + row.label}
                  title="引用到对话"
                  onClick={() => quote(row.label + ' [' + row.key + ']\n' + row.text)}
                >
                  {row.label}
                  <Quote size={14} aria-hidden />
                </button>
              )}
              <div
                className={row.style?.title ? 'office-title' : undefined}
                style={{ fontWeight: row.style?.bold ? 650 : undefined, textAlign: row.style?.align }}
              >
                {row.text}
              </div>
              {row.images?.map((src, i) => (
                <img key={i} alt={row.label + ' 插图 ' + (i + 1)} src={src} />
              ))}
            </section>
          ))}
        </section>
      ))}
    </>
  );
}

function ReaderView({ item, html, quote, openLocal }: Extract<Panel, { kind: 'reader' }>) {
  const { id, permissionRevision } = useSession();
  const [layout, setLayout] = useState<PdfPage>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function toggleLayout() {
    if (layout) return setLayout(undefined);
    const params = new URLSearchParams({
      preview: '1',
      layout: '1',
      path: item.path,
      revision: String(permissionRevision),
      version: item.version!,
    });
    setLoading(true);
    setFailed(false);
    try {
      setLayout(await api<PdfPage>('/sessions/' + id + '/files?' + params));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <div className="reader-toolbar">
        <strong title={item.title || item.path}>{item.title || item.path}</strong>
        {item.remote && <NodeDownload key={JSON.stringify([id, item.path, permissionRevision])}
          sid={id} path={item.path} revision={permissionRevision} />}
        {openLocal && (
          <button className="secondary" onClick={openLocal}>
            本机打开
          </button>
        )}
        {item.canLayout && !item.raw && (
          <button className="secondary" disabled={loading} onClick={toggleLayout}>
            {loading ? '排版中…' : layout ? '内容' : '版式'}
          </button>
        )}
        {!layout && !loading && !item.image && (!item.pdf || item.body) && (
          <Action id="reader-toggle" style="secondary">
            {item.pdf ? (item.raw ? '原页' : '文本') : item.raw ? '阅读' : '原文'}
          </Action>
        )}
        {!item.raw && !item.image && !item.pdf && !item.office && <ReaderOutline html={html} />}
        {!layout && !item.image && (!item.pdf || item.raw) && (
          <ReaderFind key={JSON.stringify([item.path, item.raw])} />
        )}
      </div>
      {item.office && !layout && !item.office.length && <p>没有可引用的正文，请切换到版式查看。</p>}
      {failed && <p role="alert">无法加载版式，请重新打开文件或检查 LibreOffice。</p>}
      {layout && <PdfReader layout first={layout} path={item.path} hidden={false} />}
      {!layout && !item.raw && !item.image && !item.pdf && /\.(pdf|pptx|docx|xlsx)$/i.test(item.path) && (
        <small className="preview-note">
          {/\.xlsx$/i.test(item.path) && item.office
            ? '数据预览 · 点击单元格引用'
            : '内容预览 · 部分排版可能与原稿不同'}
        </small>
      )}
      {!layout && item.truncated && (
        <p className="muted">{item.image ? '节点缩略图' : item.office || item.remote ? '仅展示部分内容' : '仅预览前 16,000 个字符'}</p>
      )}
      {item.pdf && !item.body && <small>仅提供原页预览，未能提取可搜索文本。</small>}
      {item.pdf && (
        <PdfReader
          key={item.path + item.pdf.version}
          first={item.pdf}
          scan={item.canScan ? quote : undefined}
          path={item.path}
          hidden={item.raw}
        />
      )}
      {layout || (item.pdf && !item.raw) ? null : item.office && !item.raw ? (
        <article className="file-reader">
          {/\.xlsx$/i.test(item.path) ? (
            <SheetGrid key={item.path} cells={item.office} quote={quote} />
          ) : (
            <OfficePages cells={item.office} quote={quote} />
          )}
        </article>
      ) : item.image ? (
        <article className="prose file-reader">
          {item.canScan && item.version && (
            <ScanTextPanel path={item.path} version={item.version} quote={quote} />
          )}
          <img src={item.image} alt={item.path} />
        </article>
      ) : (
        <article className="prose file-reader" dangerouslySetInnerHTML={{ __html: html }} />
      )}
    </>
  );
}

function fileIcon(path: string) {
  if (/\.(xlsx?|csv|tsv)$/i.test(path)) return FileSpreadsheet;
  if (/\.pptx?$/i.test(path)) return Presentation;
  if (/\.(png|jpe?g|gif|webp)$/i.test(path)) return FileImage;
  if (/\.(md|txt|pdf|docx?)$/i.test(path)) return FileText;
  return File;
}

function fileSize(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return Number(bytes.toFixed(1)) + ' ' + units[index];
}

function DirectoryView({ files, desktop, query, sort, offset }: Extract<Panel, { kind: 'files' }>) {
  if (files.remote) desktop = false;
  return (
    <>
      <section className="project-root">
        <strong title={files.root}>{files.remote ? '执行节点 · 本对话交付' : files.bound ? '项目文件夹' : '会话文件夹'}</strong>
        {files.unavailable && <small>目录已移动、被替换或不可访问，请重新选择。</small>}
        <div>
          {files.picker && (
            <button data-project="choose">{files.bound ? '更换文件夹' : '选择项目文件夹'}</button>
          )}
          {files.bound && <button data-project="reset">解除绑定</button>}
          {desktop && !files.unavailable && <button data-local-open="">在访达打开</button>}
          <button data-refresh="">
            <RefreshCw size={14} aria-hidden="true" />
            刷新
          </button>
        </div>
        <div className="directory-search">
          <input
            data-file-search=""
            type="search"
            placeholder="搜索文件路径"
            aria-label="搜索文件路径"
            defaultValue={query}
          />
          <select aria-label="文件排序" data-file-sort="" defaultValue={sort}>
            <option value="name">名称</option>
            <option value="mtime">最近修改</option>
            <option value="size">大小降序</option>
          </select>
        </div>
        <div>
          {offset > 0 && <button data-step="-50">上一页</button>}
          <small>
            {files.total ?? 0} 个文件 · 第 {offset / 50 + 1} 页
          </small>
          {files.more && <button data-step="50">下一页</button>}
        </div>
      </section>
      {files.entries.map((file, i) => {
        const Graphic = fileIcon(file.path);
        return (
          <div className="workspace-entry" key={file.path}>
            <button className="nav-item" data-file-index={i}>
              <Graphic aria-hidden="true" size={17} />
              <span title={file.path}>{file.path}</span> <small>{fileSize(file.size)}</small>
            </button>
            {desktop && (
              <button className="text-button" data-local-open={file.path}>
                打开
              </button>
            )}
          </div>
        );
      })}
      {files.limited ? (
        <p>部分目录无法读取或超出扫描范围</p>
      ) : (
        !files.entries.length &&
        !files.unavailable && (
          <p className="directory-empty" role="status">
            {query ? (
              <>
                <Search size={20} />
                没有找到匹配的文件，请换个关键词。
              </>
            ) : (
              <>
                <Icon name="folder" />
                还没有文件。可以直接让助手创建文档。
              </>
            )}
          </p>
        )
      )}
    </>
  );
}

export function FilePanel(props: Parameters<typeof SessionPanel>[0]) {
  const { id, permissionRevision } = useSession();
  return <SessionPanel key={id + ':' + permissionRevision} {...props} />;
}

function SessionPanel({
  content,
  runs,
  diagnostic,
}: {
  content?: Panel;
  runs: Run[];
  diagnostic?: string;
}) {
  const { id, permissionRevision } = useSession();
  const current = content?.kind === 'reader' ? content.item : undefined;
  const path = current && !current.reply ? current.path : undefined;
  const run = diagnostic ? runs.find((r) => r.id === diagnostic) : undefined;
  const latest = deliveries(runs.at(-1)?.blocks ?? []);
  const [expanded, expand] = useState(false);
  const scope = { id, permissionRevision };
  const [tabs, setTabs] = useState(() => readTabs(scope).files);
  useEffect(() => {
    if (!path) return;
    setTabs(old => old.includes(path) ? old : [...old.slice(-23), path]);
  }, [path, id, permissionRevision]);
  useEffect(() => {
    if (content && (!path || tabs.includes(path))) saveTabs({ id, permissionRevision }, tabs, path);
  }, [content, path, tabs, id, permissionRevision]);
  return (
    <aside className="file-panel" data-expanded={expanded}>
      <div className="panel-tabs">
        <div className="tab-strip">
          <button aria-pressed={!run && !current} data-action={current ? 'back-files' : 'resume-panel'}>
            文件
          </button>
          {tabs.map((file) => (
            <span key={file}>
              <button
                title={file}
                aria-pressed={!run && path === file}
                data-action={path === file ? 'resume-panel' : 'result-file:' + file}
              >
                {file.split('/').pop()}
              </button>
              <button
                aria-label={'关闭 ' + file}
                data-action={path === file ? 'close-preview' : undefined}
                onClick={() => {
                  const next = tabs.filter(t => t !== file);
                  saveTabs(scope, next, path === file ? undefined : path);
                  setTabs(next);
                }}
              >
                <Icon name="close" />
              </button>
            </span>
          ))}
          {current?.reply && (
            <button aria-pressed={!run} data-action="resume-panel">
              回复正文
            </button>
          )}
          {run && (
            <button aria-pressed="true" data-action="resume-panel" title="返回工作区">
              执行诊断 <Icon name="close" />
            </button>
          )}
        </div>
        <button
          className="icon-button panel-expand"
          aria-label={expanded ? '恢复分栏' : '展开工作区'}
          title={expanded ? '恢复分栏' : '展开工作区'}
          onClick={() => expand(!expanded)}
        >
          {expanded ? <Shrink /> : <Expand />}
        </button>
        <Action
          id="files"
          style="icon-button"
          label={current && !run ? '关闭阅读' : '关闭工作区'}
          icon="close"
        />
      </div>
      {run && (
        <div className="diagnostic-pane" key={run.id}>
          <Diagnostics run={run} />
        </div>
      )}
      <div className="panel-content" hidden={!!run}>
        {content?.kind === 'files' && !content.files.remote && !content.query && !content.offset && latest.length > 0 && (
          <section className="recent-output">
            <small>本轮生成与修改</small>
            {latest.map((file) => (
              <button key={file.path} data-action={'result-file:' + file.path}>
                <FileText />
                {file.path}
              </button>
            ))}
          </section>
        )}
        <div id="workspace-files">
          {!content ? (
            <p className="muted">正在读取会话目录…</p>
          ) : content.kind === 'reader' ? (
            <ReaderView
              key={JSON.stringify([id, permissionRevision, content.item.path, content.item.version])}
              {...content}
            />
          ) : (
            <DirectoryView {...content} />
          )}
        </div>
      </div>
    </aside>
  );
}
