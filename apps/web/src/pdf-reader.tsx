import { ScanTextPanel } from './scan-text';
import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus, Maximize } from 'lucide-react';
import { api } from './api';
import { useSession } from './session-store';

export type PdfPage = { page: number; count: number; src: string; version: string };

export function PdfReader({
  first,
  path,
  hidden,
  layout,
  scan,
}: {
  first: PdfPage;
  path: string;
  hidden: boolean;
  layout?: boolean;
  scan?: (text: string) => void;
}) {
  const { id, permissionRevision } = useSession();
  const [number, go] = useState(1);
  const [page, show] = useState(first);
  const [zoom, scale] = useState(100);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let current = true;
    fail(false);
    if (number === 1) show(first);
    else {
      const params = new URLSearchParams({
        path,
        preview: '1',
        revision: String(permissionRevision),
        page: String(number),
        version: first.version,
      });
      if (layout) params.set('layout', '1');
      api<Omit<PdfPage, 'version'>>('/sessions/' + id + '/files?' + params)
        .then((next) => {
          if (current) show({ ...next, version: first.version });
        })
        .catch(() => {
          if (current) fail(true);
        });
    }
    return () => {
      current = false;
    };
  }, [first, number, id, path, permissionRevision, layout]);
  return (
    <article hidden={hidden} className={hidden ? undefined : 'file-reader pdf-reader'}>
      <div className="pdf-controls">
        <button aria-label="上一页" disabled={number === 1} onClick={() => go(number - 1)}>
          <ChevronLeft />
        </button>
        <span aria-live="polite">
          {number} / {first.count}
        </span>
        <button aria-label="下一页" disabled={number === first.count} onClick={() => go(number + 1)}>
          <ChevronRight />
        </button>
        <button aria-label="缩小" disabled={zoom <= 50} onClick={() => scale(zoom - 25)}>
          <Minus />
        </button>
        <button aria-label="适合宽度" title="适合宽度" onClick={() => scale(100)}>
          <Maximize />
          {zoom}%
        </button>
        <button aria-label="放大" disabled={zoom >= 250} onClick={() => scale(zoom + 25)}>
          <Plus />
        </button>
      </div>
      {scan && !failed && number === page.page && (
        <ScanTextPanel key={number} path={path} version={first.version} page={number} quote={scan} />
      )}
      {failed ? (
        <p role="alert">页面不可用，文件可能已更新，请重新打开。</p>
      ) : page.page !== number ? (
        <p role="status">正在渲染页面…</p>
      ) : (
        <div className="pdf-canvas" key={number}>
          <img style={{ width: zoom + '%' }} src={page.src} alt={'PDF 第 ' + number + ' 页'} />
        </div>
      )}
    </article>
  );
}
