import { useState, useRef, useEffect } from 'react';
import {
  Monitor,
  AppWindow,
  ChevronDown,
  Hand,
  OctagonX,
  ScanSearch,
  MousePointer2,
  Keyboard,
  CircleDashed,
  RefreshCw,
} from 'lucide-react';
import type { Run } from './model';

function DesktopPreview({ session, run }: { session: string; run: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [hint, setHint] = useState('正在连接本机屏幕…');
  useEffect(() => {
    let stopped = false,
      stream: MediaStream | undefined;
    function close() {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
      if (ref.current) ref.current.srcObject = null;
    }
    async function start() {
      try {
        if (!(await window.buddyDesktop?.computer('preview', session, run)) || stopped) throw Error();
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 12, max: 20 } },
          audio: false,
        });
        if (stopped || !ref.current) return close();
        stream.getVideoTracks()[0].onended = () => {
          close();
          setHint('预览已停止');
        };
        ref.current.srcObject = stream;
        await ref.current.play();
        setHint('');
      } catch {
        close();
        setHint('无法预览，请检查本轮授权和屏幕录制权限。');
      }
    }
    window.addEventListener('computer-ended', close);
    start();
    return () => {
      window.removeEventListener('computer-ended', close);
      close();
    };
  }, [session, run]);
  return (
    <>
      {hint && <p>{hint}</p>}
      <video muted playsInline ref={ref} hidden={!!hint} aria-label="本机桌面实时预览" />
    </>
  );
}
export function ComputerSteps({ run, session }: { run: Run; session: string }) {
  const [show, toggle] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const actions = run.blocks.filter((b) => b.kind === 'tool' && b.name === 'computer');
  const hidden = Math.max(0, actions.length - 5);
  const local = !!window.buddyDesktop?.computer;
  const active = ['running', 'waiting_approval'].includes(run.status);
  return (
    <section className="browser-steps computer-steps" aria-label="电脑控制">
      <header>
        <Monitor size={16} />
        <strong>本机电脑</strong>
        <span>{active ? (run.status === 'waiting_approval' ? '等待确认' : '控制中') : '控制已结束'}</span>
      </header>
      {local && active && show && <DesktopPreview session={session} run={run.id} />}
      <div className="computer-actions">
        {hidden > 0 && (
          <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <ChevronDown size={14} />
            {expanded ? '收起早期操作' : `查看之前的 ${hidden} 次操作`}
          </button>
        )}
        {actions.map((b, i) => {
          if (!expanded && i < hidden) return null;
          if (b.kind !== 'tool' || b.name !== 'computer') return null;
          let result;
          try {
            result = JSON.parse(b.result ?? '{}');
          } catch {
            // Older sessions may have plain-text errors.
          }
          const value = result?.value;
          const partial = /^DEVICE_[A-Z_]+_AFTER_(\d+)_DISPATCHED$/.exec(result?.error?.code ?? '');
          const stale = result?.error?.code === 'DEVICE_REINSPECT_REQUIRED';
          const unstable = result?.error?.code === 'DEVICE_FRAME_UNSTABLE';
          const label = partial
            ? `连续操作中断 · 已发送 ${partial[1]} 步，请核实当前状态`
            : unstable
              ? '画面持续变化，未发送截图'
              : stale
                ? '目标已变化，请重新观察'
                : (value?.label ?? (b.status === 'running' ? '正在准备操作' : '操作未完成'));
          const Icon =
            stale || unstable
              ? RefreshCw
              : !value
                ? CircleDashed
                : !value.dispatched
                  ? ScanSearch
                  : label.startsWith('打开')
                    ? AppWindow
                    : ['输入文字', '输入文档正文', '按键'].includes(label)
                      ? Keyboard
                      : MousePointer2;
          return (
            <div
              key={i}
              className="computer-step"
              aria-current={active && i === actions.length - 1 ? 'step' : undefined}
            >
              <Icon size={15} aria-hidden="true" />
              {label}
              <small>{value?.count ? `${value.count} 步` : value?.app}</small>
            </div>
          );
        })}
      </div>
      {active && (
        <>
          <footer>
            {local && (
              <>
                <button onClick={() => toggle(!show)}>{show ? '收起画面' : '预览主屏幕'}</button>
                <button onClick={() => window.buddyDesktop?.computer('takeover', session, run.id)}>
                  <Hand size={14} />
                  我来接管
                </button>
              </>
            )}
            <button className="browser-stop" data-action={'cancel:' + run.id}>
              <OctagonX size={14} />
              停止
            </button>
          </footer>
          <p>{local ? '接管会结束本轮 · ⌃⌥X 紧急停止' : '画面仅在控制电脑上可见'}</p>
        </>
      )}
    </section>
  );
}
