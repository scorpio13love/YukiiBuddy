import { ListTree } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';

type Chapter = { heading: HTMLElement; title: string; level: number };

export function ReaderOutline({ html }: { html: string }) {
  const control = useRef<HTMLLabelElement>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);

  useLayoutEffect(() => {
    // Use rendered headings so code blocks and Markdown formatting need no second parser.
    // 直接按渲染顺序定位，重名标题也能分别跳转。
    const reader = control.current?.closest('#workspace-files')?.querySelector('.file-reader');
    const headings = reader?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6') ?? [];
    setChapters(
      Array.from(headings, (heading) => ({
        heading,
        title: heading.textContent?.trim() ?? '',
        level: Number(heading.tagName[1]),
      })).filter((chapter) => chapter.title),
    );
  }, [html]);

  function jump(value: string) {
    const panel = control.current?.closest('.panel-content');
    const toolbar = control.current?.closest('.reader-toolbar');
    if (!panel || !toolbar || !value) return;
    if (value === 'top') {
      panel.scrollTop = 0;
      return;
    }
    const chapter = chapters[Number(value)];
    if (!chapter?.heading.isConnected) return;
    const top = panel.getBoundingClientRect().top + toolbar.getBoundingClientRect().height;
    panel.scrollTop += chapter.heading.getBoundingClientRect().top - top - 12;
  }

  return (
    <label ref={control} className="reader-outline" title="章节目录">
      {chapters.length > 1 && (
        <>
          <ListTree size={17} aria-hidden="true" />
          <select aria-label="章节目录" value="" onChange={(event) => jump(event.target.value)}>
            <option value="" disabled>
              章节目录
            </option>
            <option value="top">回到开头</option>
            {chapters.map(({ title, level }, index) => (
              <option key={index} value={index}>
                {'　'.repeat(level - 1)}
                {index + 1}. {title}
              </option>
            ))}
          </select>
        </>
      )}
    </label>
  );
}
