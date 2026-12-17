import { useEffect, useRef, useState } from 'react';
import { toast } from './feedback';
import { api } from './api';

type Part = { chunk: string; version: string; size: number };

// Never expose a partial file to the browser download manager.
async function original(sid: string, path: string, revision: number, signal: AbortSignal, progress: (n:number)=>void) {
  if (!crypto.subtle) throw Error('SECURE_CONTEXT_REQUIRED');
  let data: Uint8Array<ArrayBuffer> | undefined;
  let version = '', offset = 0;
  do {
    signal.throwIfAborted();
    const part = await api<Part>(`/sessions/${sid}/files/original`, 'POST', {path, revision, offset, version}, signal);
    if (!Number.isSafeInteger(part.size) || part.size <= 0 || part.size > 32 * 1024 * 1024)
      throw Error('INVALID_SIZE');
    if (!data) {
      data = new Uint8Array(part.size);
      version = part.version;
    }
    const bytes = atob(part.chunk);
    if (version !== part.version || data.length !== part.size || !bytes.length || offset + bytes.length > data.length)
      throw Error('FILE_CHANGED');
    for (let i = 0; i < bytes.length; i++) data[offset++] = bytes.charCodeAt(i);
    progress(Math.floor(offset * 100 / data.length));
  } while (offset < data.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !== version) throw Error('FILE_CHANGED');
  return new Blob([data], { type: 'application/octet-stream' });
}

export function NodeDownload({sid, path, revision}: {sid:string; path:string; revision:number}) {
  const current = useRef<AbortController | null>(null);
  const [percent, setPercent] = useState<number>();
  useEffect(() => () => current.current?.abort(), []);
  async function download() {
    if (current.current) return current.current.abort();
    const controller = new AbortController();
    current.current = controller;
    setPercent(0);
    try {
      const file = await original(sid, path, revision, controller.signal, setPercent);
      controller.signal.throwIfAborted();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = path.split('/').at(-1)!;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      if (!controller.signal.aborted) toast(crypto.subtle
        ? '未能获取原件，请检查节点连接、文件版本和权限后重试。'
        : '校验原件需要 HTTPS 或本机连接。');
    } finally {
      current.current = null;
      setPercent(undefined);
    }
  }
  return <button type="button" className="secondary" onClick={download}>
    {percent === undefined ? '下载原件' : `取消 · ${percent}%`}
  </button>;
}
