import { useEffect, useState } from 'react';
import { Quote } from 'lucide-react';

function selected() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  const start = range.startContainer;
  const root = (start instanceof Element ? start : start.parentElement)?.closest('.file-reader, .reply-text');
  if (!root || !root.contains(range.endContainer)) return;
  const text = selection.toString().trim();
  if (!text) return;
  return { root, text, rect: range.getBoundingClientRect() };
}

export function SelectionQuote({ onQuote }: { onQuote: (text: string, reader: boolean) => void }) {
  const [pick, setPick] = useState<ReturnType<typeof selected>>();
  useEffect(() => {
    const clear = () => setPick(undefined);
    const update = () => setPick(selected());
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clear();
    };
    document.addEventListener('selectionchange', update);
    document.addEventListener('keydown', escape);
    document.addEventListener('scroll', clear, true);
    window.addEventListener('resize', clear);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('scroll', clear, true);
      window.removeEventListener('resize', clear);
    };
  }, []);
  if (!pick) return null;
  const { rect } = pick;
  const left = Math.max(8, Math.min(innerWidth - 132, rect.left));
  const top = rect.top >= 48 ? rect.top - 44 : Math.min(innerHeight - 44, rect.bottom + 8);
  return (
    <button
      type="button"
      className="selection-quote"
      style={{ left, top }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        const current = selected();
        setPick(undefined);
        if (current?.root === pick.root && current.text === pick.text)
          onQuote(pick.text, pick.root.matches('.file-reader'));
      }}
    >
      <Quote size={15} aria-hidden="true" />
      引用到对话
    </button>
  );
}
