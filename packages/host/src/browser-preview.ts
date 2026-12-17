import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

// Only the supervisor and its own Host share this bridge. Frames never enter the event log.
const runtimes = new Map<string, ChildProcess>();
const waiting = new Map<string, Promise<Buffer | undefined>>();
export function connectPreview(db: string, child: ChildProcess) {
  runtimes.set(db, child);
  child.once('exit', () => {
    if (runtimes.get(db) === child) runtimes.delete(db);
  });
}
export async function previewFrame(db: string, run: string) {
  const child = runtimes.get(db);
  if (!child?.connected) return;
  const key = JSON.stringify([db, run]);
  const pending = waiting.get(key);
  if (pending) return pending;
  const id = randomUUID();
  const result = new Promise<Buffer | undefined>((resolve) => {
    function finish(bytes?: Buffer) {
      clearTimeout(timer);
      child!.off('message', receive);
      resolve(bytes);
    }
    function receive(m: any) {
      if (m?.type !== 'preview.result' || m.id !== id) return;
      finish(
        typeof m.frame === 'string' && m.frame.length <= 2000000 ? Buffer.from(m.frame, 'base64') : undefined,
      );
    }
    const timer = setTimeout(() => finish(), 1800);
    child.on('message', receive);
    child.send({ type: 'preview.request', run, id }, (err) => {
      if (err) finish();
    });
  });
  waiting.set(key, result);
  try {
    return await result;
  } finally {
    waiting.delete(key);
  }
}
