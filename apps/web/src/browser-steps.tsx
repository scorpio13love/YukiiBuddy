import { useState, useEffect, useRef } from 'react';
import { Globe, ChevronDown, ChevronUp, Expand, Minimize2, LoaderCircle } from 'lucide-react';
import type { Block } from './model';

type Step = Extract<Block, { kind: 'tool' }>;
function info(step: Step) {
  try {
    const result = JSON.parse(step.result ?? '{}');
    return result.ok ? result.value : undefined;
  } catch {
    return undefined;
  }
}
function LiveFrame({ url }: { url: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      const el = canvas.current;
      if (!el || controller.signal.aborted) return;
      try {
        const bounds = el.parentElement!.getBoundingClientRect();
        if (document.hidden || bounds.bottom < 0 || bounds.top > innerHeight) {
          setLive(false);
          return;
        }
        const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
        if (response.status !== 200) {
          setLive(false);
          return;
        }
        const bitmap = await createImageBitmap(await response.blob());
        try {
          if (!controller.signal.aborted) {
            el.getContext('2d')!.drawImage(bitmap, 0, 0, 1080, 660);
            setLive(true);
          }
        } finally {
          bitmap.close();
        }
      } catch {
        if (!controller.signal.aborted) setLive(false);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 300);
      }
    }
    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [url]);
  return (
    <>
      <canvas ref={canvas} hidden={!live} width={1080} height={660} aria-label="浏览器实时预览" />
      {live && <span className="live-label">实时</span>}
    </>
  );
}
export function BrowserSteps({
  steps,
  session,
  run,
  active,
}: {
  steps: Step[];
  session: string;
  run: string;
  active: boolean;
}) {
  const [selected, select] = useState<number>();
  const [open, toggle] = useState(true);
  const [large, resize] = useState(false);
  const last = steps.length - 1;
  const index = selected !== undefined && selected <= last ? selected : last;
  const current = steps[index];
  const data = info(current);
  const previous = steps
    .slice(0, index + 1)
    .reverse()
    .find((s) => s.files?.length);
  const file = previous?.files?.[0];
  const busy = steps[last].status === 'running';
  return (
    <section className={'browser-steps' + (large ? ' expanded' : '')} aria-label="浏览器操作">
      <header>
        <Globe size={16} />
        <strong>{data?.host || info(previous ?? current)?.host || '隔离浏览器'}</strong>
        {busy && <LoaderCircle className="browser-spin" size={14} />}
        <span>{steps.length} 步</span>
        {active && (
          <button className="browser-stop" data-action={'cancel:' + run}>
            停止
          </button>
        )}
        {file && open && (
          <button aria-label={large ? '缩小预览' : '放大预览'} onClick={() => resize(!large)}>
            {large ? <Minimize2 size={15} /> : <Expand size={15} />}
          </button>
        )}
        <button
          aria-label={open ? '收起浏览器' : '展开浏览器'}
          aria-expanded={open}
          onClick={() => toggle(!open)}
        >
          {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      </header>
      {open && (
        <>
          {file && (
            <div className="browser-frame">
              <img
                src={'/api/sessions/' + encodeURIComponent(session) + '/media/' + encodeURIComponent(file.id)}
                alt={data?.title || '上一步页面截图'}
              />
              {active && selected === undefined && (
                <LiveFrame
                  url={
                    '/api/sessions/' +
                    encodeURIComponent(session) +
                    '/browser/' +
                    encodeURIComponent(run) +
                    '/frame'
                  }
                />
              )}
            </div>
          )}
          <div className="browser-timeline">
            {steps.map((step, i) => {
              const value = info(step);
              const label =
                value?.label ??
                (step.status === 'running'
                  ? '等待操作完成'
                  : step.status === 'failed'
                    ? '操作未完成'
                    : '已中断');
              return (
                <button key={i} aria-pressed={index === i} onClick={() => select(i === last ? undefined : i)}>
                  <span>{i + 1}</span>
                  {label}
                  <small>{value?.target || value?.title}</small>
                </button>
              );
            })}
          </div>
          {current.status === 'failed' && <p>浏览器操作失败或被拒绝。{file ? '保留上次截图。' : ''}</p>}
          {selected !== undefined && (
            <button className="browser-follow" onClick={() => select(undefined)}>
              跟随最新步骤
            </button>
          )}
        </>
      )}
    </section>
  );
}
