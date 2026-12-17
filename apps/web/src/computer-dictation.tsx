import { Mic, Square, Check, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { EditorHandle } from './editor';
import { compileDocument } from './composer/composer-document';

const errors: Record<string, string> = {
  microphone: '请在系统设置中允许麦克风访问，并检查输入设备。',
  speech: '请在系统设置中允许语音识别。',
  unavailable: '本机中文听写不可用，请检查系统语言和离线听写资源。',
};

export function ComputerDictation({ sid, editor }: { sid: string; editor: () => EditorHandle | null }) {
  const bridge = window.buddyDesktop!;
  const current = useRef('');
  const [active, setActive] = useState(false);
  const [notice, setNotice] = useState('');
  const [text, setText] = useState('');
  function stop() {
    const id = current.current;
    current.current = '';
    if (id) void bridge.computer('dictate-stop', sid, id);
  }
  useEffect(() => {
    const unsubscribe = bridge.onDictation!((event) => {
      if (event.id !== current.current) return;
      if (event.status === 'listening') setNotice('正在本机听写…');
      if (event.text) setText(event.text);
      if (event.ended) {
        current.current = '';
        setActive(false);
        setNotice(event.error ? errors[event.error] || errors.unavailable : '');
      }
    });
    return () => {
      unsubscribe();
      stop();
    };
  }, [sid]);
  function dismiss() {
    stop();
    setActive(false);
    setText('');
    setNotice('');
  }
  async function begin() {
    if (current.current) return;
    const id = (current.current = crypto.randomUUID());
    setNotice('正在准备本机听写…');
    setActive(true);
    const started = await bridge.computer('dictate', sid, id).catch(() => false);
    if (!started && current.current === id) {
      dismiss();
      setNotice('暂时无法听写，请结束电脑控制或检查桌面组件。');
    }
  }
  function apply() {
    const field = editor();
    if (!field || !text.trim()) return;
    const nodes = field.read();
    const body = compileDocument(nodes).text;
    field.setNodes([
      ...(body.startsWith('/computer ') ? [] : [{ type: 'text' as const, text: '/computer ' }]),
      ...nodes,
      { type: 'text', text: (body && !body.endsWith(' ') ? ' ' : '') + text.trim() },
    ]);
    dismiss();
  }
  return (
    <>
      <button
        type="button"
        className="icon-button"
        aria-label={active ? '停止听写' : '听写电脑指令'}
        title="本机中文听写，确认后放入草稿"
        onClick={
          active
            ? () => {
                stop();
                setActive(false);
                setNotice('');
              }
            : begin
        }
      >
        {active ? <Square size={15} /> : <Mic size={16} />}
      </button>
      {(active || notice || text) && (
        <div className="computer-dictation">
          <span role="status">{text || notice}</span>
          {text && notice && !active && <small>{notice}</small>}
          {text && (
            <button type="button" onClick={apply}>
              <Check size={15} />
              放入草稿
            </button>
          )}
          <button type="button" aria-label="取消听写" onClick={dismiss}>
            <X size={16} />
          </button>
        </div>
      )}
    </>
  );
}
