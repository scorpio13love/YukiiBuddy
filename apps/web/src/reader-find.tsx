import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';

// Match across inline Markdown without joining separate cells or paragraphs.
// 跨加粗、链接等行内标记匹配，但不拼接不同单元格和段落。
function findMatches(root: Element, query: string) {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const matches: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let parts: { node: Text; start: number }[] = [];
  let text = '';
  function flush() {
    let cursor = 0;
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      while (parts[cursor + 1]?.start <= start) cursor++;
      const range = new Range();
      range.setStart(parts[cursor].node, start - parts[cursor].start);
      while (parts[cursor + 1]?.start < end) cursor++;
      range.setEnd(parts[cursor].node, end - parts[cursor].start);
      matches.push(range);
    }
    parts = [];
    text = '';
  }
  let block: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof HTMLBRElement) flush();
    if (!(node instanceof Text) || !node.length) continue;
    const parent = node.parentElement!.closest('p,li,h1,h2,h3,h4,h5,h6,pre,td,th,button,div,article');
    if (parent !== block) flush();
    block = parent;
    parts.push({ node, start: text.length });
    text += node.data;
  }
  flush();
  return matches;
}

export function ReaderFind() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [hits, setHits] = useState<Range[]>([]);
  const [index, setIndex] = useState(0);
  const close = () => {
    setQuery(null);
    trigger.current?.focus();
  };
  const move = (step: number) => {
    if (hits.length) setIndex((i) => (i + step + hits.length) % hits.length);
  };
  useLayoutEffect(() => {
    const root = trigger.current?.closest('#workspace-files')?.querySelector('.file-reader');
    setHits(query && root ? findMatches(root, query) : []);
    setIndex(0);
  }, [query]);
  useLayoutEffect(() => {
    const range = hits[index];
    const panel = trigger.current?.closest('.panel-content');
    if (!range || !panel) return;
    // CSS highlights leave the user's selection intact. 高亮不占用引用选区。
    CSS.highlights.set('reader-match', new Highlight(range));
    // Reveal a matched cell inside both axes before positioning the outer reader.
    const sheet = range.startContainer.parentElement?.closest('.sheet-scroll');
    if (sheet) {
      const cell = range.getBoundingClientRect();
      const viewport = sheet.getBoundingClientRect();
      sheet.scrollTop += cell.top - viewport.top - sheet.clientHeight / 2;
      sheet.scrollLeft += cell.left - viewport.left - sheet.clientWidth / 2;
    }
    const rect = range.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    panel.scrollTop += rect.top - bounds.top - Math.max(110, bounds.height / 2);
    const row = range.startContainer.parentElement?.closest('.table-scroll,pre');
    if (row) row.scrollLeft += rect.left - row.getBoundingClientRect().left - row.clientWidth / 2;
    return () => {
      CSS.highlights.delete('reader-match');
    };
  }, [hits, index]);
  if (!CSS.highlights || typeof Highlight === 'undefined') return null;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="icon-button"
        title="在预览中查找"
        aria-label="在预览中查找"
        aria-expanded={query !== null}
        onClick={() => (query === null ? setQuery('') : close())}
      >
        <Search />
      </button>
      {query !== null && (
        <div className="reader-find" role="search">
          <input
            autoFocus
            aria-label="查找预览文字"
            placeholder="查找预览文字"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Escape') close();
              if (e.key === 'Enter') {
                e.preventDefault();
                move(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <small role="status">{query && (hits.length ? index + 1 + ' / ' + hits.length : '无匹配')}</small>
          <button
            type="button"
            className="icon-button"
            disabled={!hits.length}
            aria-label="上一处"
            onClick={() => move(-1)}
          >
            <ChevronUp />
          </button>
          <button
            type="button"
            className="icon-button"
            disabled={!hits.length}
            aria-label="下一处"
            onClick={() => move(1)}
          >
            <ChevronDown />
          </button>
          <button type="button" className="icon-button" aria-label="关闭查找" onClick={close}>
            <X />
          </button>
        </div>
      )}
    </>
  );
}
