import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { ToolError } from '../../harness/src/index.ts';

function start(binary: string) {
  const child = spawn(binary, ['--session'], {
    env: { PATH: '/usr/bin:/bin' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    // EOF lets the native dispatcher unwind and release modifiers before forced exit.
    lines.close();
    child.stdin.end();
    if (child.pid && child.exitCode === null && !child.signalCode) {
      const timeout = setTimeout(() => child.kill('SIGKILL'), 1000);
      timeout.unref();
      child.once('exit', () => clearTimeout(timeout));
    }
  }
  child.once('exit', close);
  child.on('error', close);
  child.stdin.on('error', close);
  child.stdout.on('error', close);
  lines.on('error', close);
  return { child, replies, close, get closed() { return closed; } };
}

// One worker per /computer run. Never replay a request after an ambiguous write.
export class NativeSession {
  private readonly kind: 'input' | 'ax' | 'probe';

  constructor(kind: 'input' | 'ax' | 'probe') {
    this.kind = kind;
  }

  private worker?: ReturnType<typeof start>;
  private busy = false;
  private stopped = false;
  private sequence = 0;

  close() {
    this.stopped = true;
    this.worker?.close();
  }

  async send(binary: string, body: object, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const ax = this.kind === 'ax';
    const probe = this.kind === 'probe';
    if (probe && (!('name' in body) || body.name !== 'capabilities' || Object.keys(body).length !== 1))
      throw new ToolError('DEVICE_BAD_INPUT');
    if (ax && (
      !('controlsOnly' in body) || body.controlsOnly !== true ||
      !('includeText' in body) || body.includeText !== false ||
      'edit' in body || 'visual' in body || 'open' in body
    )) throw new ToolError('DEVICE_BAD_INPUT');
    // A cancelled poll can still be unwinding when the next action requests a fresh frame.
    if (this.stopped || (this.busy && !this.worker?.closed)) throw new ToolError('DEVICE_STOPPED');
    if (!this.worker || this.worker.closed) this.worker = start(binary);
    const worker = this.worker;
    const id = ++this.sequence;
    const key = 'name' in body && body.name === 'computer_key';
    this.busy = true;
    signal?.addEventListener('abort', worker.close, { once: true });
    const timer = setTimeout(worker.close, probe || ax || key ? 3500 : 30000);
    try {
      worker.child.stdin.write(JSON.stringify({ ...body, id }) + '\n');
      const line = await worker.replies.next();
      if (line.done || worker.closed) throw Error();
      const reply = JSON.parse(line.value);
      if (reply.id !== id) throw Error();
      if (probe) {
        const value = reply.value;
        if (reply.ok !== true || typeof value?.accessibility !== 'boolean' ||
            !Number.isInteger(value.target_pid) || typeof value.bundle_id !== 'string') throw Error();
        const { accessibility, target_pid, bundle_id } = value;
        return { accessibility, target_pid, bundle_id };
      }
      if (ax) {
        const frame = reply.value;
        if (reply.ok !== true || !Number.isInteger(frame?.window) || !Number.isFinite(frame.launch) ||
            !Array.isArray(frame.controls) || !Array.isArray(frame.bounds)) throw Error();
        // AX reads never transport screenshots or OCR lines.
        const { window, launch, controls, bounds, state } = frame;
        return { window, launch, controls, bounds, state, lines: [] };
      }
      if (reply.ok === true && reply.value?.executed === true) return { executed: true };
      if (key && ['DEVICE_KEY_UNSUPPORTED', 'DEVICE_INVALID_KEY_COMBINATION'].includes(reply.error))
        throw new ToolError(reply.error);
      throw Error();
    } catch (error) {
      if (error instanceof ToolError) throw error;
      worker.close();
      signal?.throwIfAborted();
      throw new ToolError('DEVICE_ACTION_FAILED');
    } finally {
      if (this.worker === worker) this.busy = false;
      clearTimeout(timer);
      signal?.removeEventListener('abort', worker.close);
    }
  }
}
