import type { ComposerNode, ComposerRef } from './composer/composer-document';
import type { LibraryRequest } from './composer/library-dialog';
import { loadEntries, saveSources, type SourceItem, type Entry } from './composer/sources';
import type { PickerState } from './composer/picker';
export type EditorHandle = ReturnType<typeof bindComposer>;
export type EditorConfig = Omit<
  EditorOptions,
  'field' | 'panel' | 'showPicker' | 'showLibrary' | 'refreshLibrary'
> & { register: (handle: EditorHandle | null) => void };
type EditorOptions = {
  showLibrary: (request: LibraryRequest) => void;
  refreshLibrary: () => void;
  showPicker: (model: PickerState | null) => void;
  field: HTMLElement;
  panel: HTMLElement;
  nodes: ComposerNode[];
  sessionId: string;
  checkReferences: (nodes: ComposerNode[]) => Promise<void>;
  parseDocument: (data: unknown) => Promise<string>;
  onChange: (nodes: ComposerNode[]) => void;
  onSubmit: () => void;
  onPreview: (ref: ComposerRef) => void;
  onError: (err: Error) => void;
  onManage: (page: string) => void;
  onMode: (mode: string) => void;
  onGoal: () => void;
};
import { writeTransfer, readTransfer, selectedRange } from './composer/reference-transfer';
import { pickFiles, importFiles } from './composer/file-import';
import { materialIdentity } from './composer/library-selection';
import { categories, compileDocument } from './composer/composer-document';
import { iconPaths } from './composer/icons';
function menuIcon(name: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', iconPaths[name] ?? iconPaths.skills);
  svg.append(path);
  return svg;
}
export function bindComposer({
  field,
  panel,
  showPicker,
  showLibrary,
  refreshLibrary,
  nodes,
  sessionId,
  checkReferences,
  parseDocument,
  onChange,
  onSubmit,
  onPreview,
  onError,
  onManage,
  onMode,
  onGoal,
}: EditorOptions) {
  let saved: Range | null = null,
    trigger: Range | null = null,
    group = '',
    query = '',
    items: Entry[] = [],
    selected = 0,
    epoch = 0,
    disposed = false,
    loadError = false,
    undo: ComposerNode[][] = [],
    redo: ComposerNode[][] = [];
  let checking = false;
  const refs = new Map<string, ComposerRef>();
  function read(root: Node = field) {
    const out: ComposerNode[] = [];
    function walk(n: Node) {
      if (n.nodeType === 3) {
        if (n.textContent) out.push({ type: 'text', text: n.textContent });
        return;
      }
      if (!(n instanceof HTMLElement)) {
        for (const child of n.childNodes) walk(child);
        return;
      }
      if (n.dataset?.goal) {
        out.push(JSON.parse(n.dataset.goal));
        return;
      }
      if (n.dataset?.ref) {
        const ref = refs.get(n.dataset.ref);
        if (ref) out.push({ type: 'reference' as const, ref });
        return;
      }
      if (n.tagName === 'BR') {
        out.push({ type: 'text', text: '\n' });
        return;
      }
      if (n !== field && ['DIV', 'P'].includes(n.tagName) && out.length)
        out.push({ type: 'text', text: '\n' });
      for (const c of n.childNodes) walk(c);
    }
    walk(root);
    return out;
  }
  function token(ref: ComposerRef) {
    const n = document.createElement('span'),
      id = crypto.randomUUID();
    refs.set(id, ref);
    n.dataset.ref = id;
    n.draggable = true;
    n.contentEditable = 'false';
    n.className = 'inline-reference';
    const label = document.createElement('button');
    label.type = 'button';
    if (ref.kind !== 'document' && ref.version) label.title = ref.title + ' · v' + ref.version;
    label.append(
      menuIcon(ref.kind === 'document' ? 'materials' : 'skills'),
      document.createTextNode(ref.title),
    );
    label.onclick = () => onPreview(ref);
    const del = document.createElement('button');
    del.type = 'button';
    del.append(menuIcon('close'));
    del.setAttribute('aria-label', '移除 ' + ref.title);
    del.onclick = () => {
      checkpoint();
      n.remove();
      changed();
      field.focus();
    };
    n.append(label, del);
    return n;
  }
  function goalToken(value: Extract<ComposerNode, { type: 'goal' }>) {
    const n = document.createElement('span');
    n.dataset.goal = JSON.stringify(value);
    n.contentEditable = 'false';
    n.className = 'inline-reference inline-goal';
    const label = document.createElement('span');
    label.textContent = '◎ 目标';
    const del = document.createElement('button');
    del.type = 'button';
    del.append(menuIcon('close'));
    del.setAttribute('aria-label', '移除目标标签');
    del.onclick = () => {
      checkpoint();
      n.remove();
      changed();
      field.focus();
    };
    n.append(label, del);
    return n;
  }
  function draw(value: ComposerNode[]) {
    saved = null;
    trigger = null;
    field.replaceChildren();
    refs.clear();
    for (const n of value)
      field.append(
        n.type === 'text' ? document.createTextNode(n.text) : n.type === 'goal' ? goalToken(n) : token(n.ref),
      );
  }
  function checkpoint() {
    undo.push(read());
    if (undo.length > 100) undo.shift();
    redo = [];
  }
  function changed() {
    onChange(read());
  }
  function selection() {
    const s = window.getSelection()!;
    return s?.rangeCount && field.contains(s.anchorNode) ? s.getRangeAt(0).cloneRange() : null;
  }
  function remember() {
    const r = selection();
    if (r) saved = r;
  }
  function hide() {
    epoch++;
    showPicker(null);
    trigger = null;
    field.setAttribute('aria-expanded', 'false');
  }
  function insertMany(values: ComposerRef[], range = trigger ?? saved, prompt = '') {
    const candidate = [...read(), ...values.map((ref) => ({ type: 'reference' as const, ref }))];
    compileDocument(candidate);
    if (!values.length) return;
    checkpoint();
    const r = range && field.contains(range.startContainer) ? range : document.createRange();
    if (r !== range) {
      r.selectNodeContents(field);
      r.collapse(false);
    }
    r.deleteContents();
    const fragment = document.createDocumentFragment();
    for (const ref of values) fragment.append(token(ref));
    if (prompt) fragment.append(document.createTextNode(prompt));
    const last = fragment.lastChild!;
    r.insertNode(fragment);
    r.setStartAfter(last);
    r.collapse(true);
    const s = window.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
    saved = r.cloneRange();
    hide();
    field.focus();
    changed();
  }
  function insert(ref: ComposerRef) {
    insertMany([ref]);
  }
  function openLibrary() {
    const target = (trigger ?? saved)?.cloneRange();
    hide();
    showLibrary({
      sessionId,
      attached: read().flatMap((n) => (n.type === 'reference' && n.ref.kind === 'document' ? [n.ref] : [])),
      cancel() {
        if (disposed) return;
        field.focus();
        if (target && field.contains(target.startContainer)) {
          const caret = target.cloneRange();
          caret.collapse(false);
          const selection = window.getSelection()!;
          selection.removeAllRanges();
          selection.addRange(caret);
          saved = caret.cloneRange();
        }
      },
      insert(values) {
        try {
          insertMany(values, target);
          return true;
        } catch (e) {
          onError(e instanceof Error ? e : Error(String(e)));
          return false;
        }
      },
    });
  }
  function paint() {
    field.setAttribute('aria-expanded', 'true');
    showPicker({
      items,
      group,
      query,
      selected,
      loadError,
      choose,
      hide,
      retry: () => refresh(),
      back: () => {
        group = '';
        query = '';
        refresh();
      },
      search: (text) => {
        query = text;
        refresh();
      },
      manage: () => {
        hide();
        onManage(group === 'skills' ? 'skills' : 'library');
      },
    });
  }
  async function refresh() {
    const ticket = ++epoch;
    loadError = false;
    let rows: Entry[];
    try {
      if (!group) {
        rows = categories.map((c) => ({
          ...c,
          category: true,
          disabled: !!c.unavailable,
          reason: c.unavailable ? c.description : '',
        }));
        if (query) rows.push(...(await loadEntries(sessionId, 'all', query)));
      } else rows = await loadEntries(sessionId, group, query);
      if (ticket !== epoch || disposed) return;
      items = rows.filter(
        (r) =>
          r.matched || (r.title + ' ' + (r.description ?? '')).toLowerCase().includes(query.toLowerCase()),
      );
      selected = 0;
      paint();
    } catch (e) {
      if (!disposed && ticket === epoch) {
        loadError = true;
        items = [];
        paint();
        onError(e instanceof Error ? e : Error(String(e)));
      }
    }
  }
  async function attach(
    input: Promise<SourceItem[]> | SourceItem[],
    range: Range | null | undefined = (trigger ?? saved)?.cloneRange(),
  ) {
    hide();
    try {
      const entries = await input;
      if (disposed || !entries.length) return;
      const values = await saveSources(sessionId, entries);
      if (disposed) return;
      const current = read().flatMap((n) =>
        n.type === 'reference' && n.ref.kind === 'document' ? [n.ref] : [],
      );
      if (values.some((r) => current.some((c) => materialIdentity(c) === materialIdentity(r))))
        throw Error('存在同名引用，请先移除旧标签。');
      insertMany(values, range);
    } catch (e) {
      if (!disposed) onError(e instanceof Error ? e : Error(String(e)));
    }
  }
  function choose(i: number) {
    const item = items[i];
    if (!item) return;
    if (item.disabled) {
      onError(Error(item.reason));
      return;
    }
    if (item.pick) {
      attach(pickFiles(item.pick === 'folder').then((files) => importFiles(files, undefined, parseDocument)));
      return;
    }
    if (item.sourceItem) {
      attach([item.sourceItem]);
      return;
    }
    if (item.goal) {
      checkpoint();
      if (trigger && field.contains(trigger.startContainer)) trigger.deleteContents();
      hide();
      changed();
      onGoal?.();
      return;
    }
    if (item.mode) {
      checkpoint();
      if (trigger && field.contains(trigger.startContainer)) trigger.deleteContents();
      hide();
      changed();
      onMode?.(item.mode);
      field.focus();
      return;
    }
    if (item.category && item.id) {
      if (item.id === 'materials') {
        openLibrary();
        return;
      }
      group = item.id;
      query = '';
      refresh();
      return;
    }
    try {
      if (!item.ref) throw Error('引用信息不完整');
      insertMany([item.ref], trigger ?? saved, item.prompt);
    } catch (e) {
      onError(e instanceof Error ? e : Error(String(e)));
    }
  }
  function open(mode = '+') {
    remember();
    trigger = null;
    group = mode === '/' ? 'commands' : mode === 'skills' || mode === 'plugins' ? mode : '';
    query = '';
    refresh();
  }
  function detect() {
    const r = selection();
    if (!r || !r.collapsed || r.startContainer.nodeType !== 3) {
      hide();
      return;
    }
    const m = r.startContainer.textContent!.slice(0, r.startOffset).match(/(?:^|\s)([@/])([^@/\n]{0,64})$/);
    if (!m) {
      hide();
      return;
    }
    trigger = r.cloneRange();
    trigger.setStart(r.startContainer, r.startOffset - m[2].length - 1);
    saved = r;
    group = m[1] === '/' ? 'commands' : '';
    query = m[2];
    // Typed search spans concrete providers; empty trigger shows categories.
    // Keep functional categories searchable alongside concrete providers.
    refresh();
  }
  draw(nodes);
  field.setAttribute('aria-expanded', 'false');
  // React 重挂载时一起释放监听。Remove every native listener when the editor unmounts.
  const lifetime = new AbortController();
  function listen<K extends keyof HTMLElementEventMap>(
    type: K,
    handler: (event: HTMLElementEventMap[K]) => void,
  ) {
    field.addEventListener(type, handler, { signal: lifetime.signal });
  }
  listen('beforeinput', (e) => {
    if (e.inputType !== 'historyUndo' && e.inputType !== 'historyRedo') checkpoint();
  });
  listen('input', (e) => {
    changed();
    remember();
    if (!(e as InputEvent).isComposing) detect();
  });
  listen('compositionend', () => {
    changed();
    detect();
  });
  listen('keyup', remember);
  listen('mouseup', remember);
  function copy(e: ClipboardEvent) {
    const range = selectedRange(field);
    if (!range || !writeTransfer(e.clipboardData, read(range.cloneContents()))) return;
    e.preventDefault();
    if (e.type === 'cut') {
      checkpoint();
      range.deleteContents();
      changed();
      remember();
      hide();
    }
  }
  listen('copy', copy);
  listen('cut', copy);
  listen('dragstart', (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-ref]'),
      range = selectedRange(field);
    const picked = range && (!chip || range.intersectsNode(chip)) ? read(range.cloneContents()) : [];
    const ref = chip && refs.get(chip.dataset.ref!);
    if (ref && !picked.some((n) => n.type === 'reference')) picked.push({ type: 'reference', ref });
    if (writeTransfer(e.dataTransfer, picked)) e.dataTransfer!.effectAllowed = 'copy';
  });
  function dropRange(e: DragEvent) {
    const pos = document.caretPositionFromPoint?.(e.clientX, e.clientY);
    let r;
    if (pos) {
      r = document.createRange();
      r.setStart(pos.offsetNode, pos.offset);
      r.collapse(true);
    } else r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (!r || !field.contains(r.startContainer)) {
      r = document.createRange();
      r.selectNodeContents(field);
      r.collapse(false);
    }
    const chip = r.startContainer.parentElement?.closest('.inline-reference');
    if (chip) {
      r.setStartAfter(chip);
      r.collapse(true);
    }
    return r;
  }
  // Office may put a screenshot and text on the clipboard together. Never import
  // that image, workbook metadata or HTML when quoting a text selection.
  function officeQuote(data: DataTransfer) {
    const header = data.getData('text/html').slice(0, 8192);
    const source =
      /urn:schemas-microsoft-com:office:(excel|word|powerpoint)\b|<meta\b[^>]*generator[^>]*Microsoft (Excel|Word|PowerPoint)\b/i.exec(
        header,
      );
    if (!source) return;
    const text = data.getData('text/plain');
    if (!text.trim()) return;
    const app = (source[1] || source[2]).toLowerCase();
    const label = app === 'excel' ? 'Excel' : app === 'word' ? 'Word' : 'PowerPoint';
    return '> ' + label + ' 选区\n> ' + text.replace(/\r\n?|\n/g, '\n> ') + '\n\n';
  }
  async function receive(data: DataTransfer, range: Range, quote?: string) {
    if (!range || !field.contains(range.commonAncestorContainer)) return;
    const plain = data.getData('text/plain');
    if (!plain) return;
    if (checking) throw Error('正在检查引用，请稍后重试。');
    const before = field.innerHTML;
    let parts: ReturnType<typeof readTransfer>;
    try {
      parts = readTransfer(data, plain);
      if (parts) {
        checking = true;
        await checkReferences(parts);
      }
    } catch {
      parts = null;
      if (!disposed) onError(Error('引用已失效、版本不符或当前会话不可用，仅粘贴文字。'));
    } finally {
      checking = false;
    }
    if (disposed) return;
    if (before !== field.innerHTML) {
      onError(Error('消息已编辑，请重新粘贴。'));
      return;
    }
    parts ??= [{ type: 'text', text: quote ?? plain }];
    const prefix = document.createRange(),
      suffix = document.createRange();
    prefix.selectNodeContents(field);
    prefix.setEnd(range.startContainer, range.startOffset);
    suffix.selectNodeContents(field);
    suffix.setStart(range.endContainer, range.endOffset);
    compileDocument([...read(prefix.cloneContents()), ...parts, ...read(suffix.cloneContents())]);
    checkpoint();
    hide();
    range.deleteContents();
    const fragment = document.createDocumentFragment();
    for (const n of parts)
      fragment.append(n.type === 'reference' ? token(n.ref) : document.createTextNode(n.text));
    const last = fragment.lastChild!;
    range.insertNode(fragment);
    range.setStartAfter(last);
    range.collapse(true);
    field.focus();
    const s = window.getSelection()!;
    s.removeAllRanges();
    s.addRange(range);
    remember();
    changed();
  }
  listen('dragover', (e) => {
    if (e.dataTransfer?.types.some((t) => t === 'Files' || t === 'text/plain')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  listen('drop', (e) => {
    e.preventDefault();
    if (!e.dataTransfer) return;
    if ([...e.dataTransfer.items].some((i) => i.webkitGetAsEntry?.()?.isDirectory)) {
      onError(Error('文件夹请从 + 菜单选择导入。'));
      return;
    }
    const r = dropRange(e);
    if (e.dataTransfer.files.length)
      attach(importFiles([...e.dataTransfer.files], undefined, parseDocument), r);
    else receive(e.dataTransfer, r).catch(onError);
  });
  listen('paste', (e) => {
    e.preventDefault();
    const r = selectedRange(field) ?? selection() ?? saved;
    if (!e.clipboardData || !r) return;
    const quote = officeQuote(e.clipboardData);
    if (quote) receive(e.clipboardData, r, quote).catch(onError);
    else if (e.clipboardData.files.length)
      attach(importFiles([...e.clipboardData.files], undefined, parseDocument), r);
    else receive(e.clipboardData, r).catch(onError);
  });
  function keys(e: KeyboardEvent) {
    if (e.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      const from = e.shiftKey ? redo : undo,
        to = e.shiftKey ? undo : redo;
      if (from.length) {
        to.push(read());
        draw(from.pop()!);
        changed();
        hide();
      }
      return;
    }
    if (!panel.hidden && ['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'Escape') {
        hide();
        field.focus();
        return;
      }
      if (e.key === 'Enter') {
        choose(selected);
        return;
      }
      if (items.length) {
        selected = (selected + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        paint();
      }
      return;
    }
    if (e.target === field && ['Backspace', 'Delete'].includes(e.key)) {
      const r = selection();
      if (r?.collapsed) {
        const n = r.startContainer,
          o = r.startOffset,
          back = e.key === 'Backspace';
        const adjacent =
          n === field
            ? field.childNodes[back ? o - 1 : o]
            : n.nodeType === 3 && (back ? o === 0 : o === n.textContent!.length)
              ? back
                ? n.previousSibling
                : n.nextSibling
              : null;
        if (adjacent instanceof HTMLElement && (adjacent.dataset.ref || adjacent.dataset.goal)) {
          e.preventDefault();
          checkpoint();
          adjacent.remove();
          changed();
          return;
        }
      }
    }
    if (e.target === field && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      hide();
      onSubmit();
    }
  }
  listen('keydown', keys);
  panel.addEventListener('keydown', keys, { signal: lifetime.signal });
  const outside = (e: PointerEvent) => {
    if (
      !field.contains(e.target as Node) &&
      !panel.contains(e.target as Node) &&
      !(e.target as HTMLElement).closest('[data-action="attach"]')
    )
      hide();
  };
  document.addEventListener('pointerdown', outside);
  return {
    isChecking: () => checking,
    read,
    open,
    insert,
    refreshMaterials: refreshLibrary,
    setNodes: (value: ComposerNode[]) => {
      checkpoint();
      draw(value);
      changed();
      hide();
      field.focus();
      const r = document.createRange();
      r.selectNodeContents(field);
      r.collapse(false);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(r);
    },
    clear: () => {
      draw([]);
      saved = null;
      changed();
      hide();
    },
    dispose: () => {
      lifetime.abort();
      disposed = true;
      epoch++;

      document.removeEventListener('pointerdown', outside);
    },
  };
}
