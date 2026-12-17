import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import type { WindowControls } from './window-controls.ts';

export type AXFrame = Parameters<WindowControls['inspect']>[0] & {
  state?: { modal?: boolean; edited?: boolean };
};

export function windowKey(frame: AXFrame) {
  return JSON.stringify([frame.launch, frame.window, frame.bounds, frame.state?.modal === true]);
}

// Compare fresh AX samples without retaining OCR, images or generated element IDs.
// A timeout only describes the visible UI, never the success of a previous action.
export async function waitForAXChange(
  baseline: AXFrame | undefined,
  waitMs: number,
  signal: AbortSignal,
  read: (signal: AbortSignal) => Promise<AXFrame>,
) {
  const deadline = performance.now() + waitMs;
  const fingerprint = (frame: AXFrame) => JSON.stringify([windowKey(frame), frame.state?.edited, frame.controls]);
  signal.throwIfAborted();
  let initial = baseline && fingerprint(baseline);
  for (;;) {
    signal.throwIfAborted();
    const frame = await read(signal);
    signal.throwIfAborted();
    const current = fingerprint(frame);
    initial ??= current;
    if (current !== initial) return { frame, changed: true };
    const remaining = deadline - performance.now();
    if (remaining <= 0) return { frame, changed: false };
    await delay(Math.min(250, remaining), undefined, { signal });
  }
}

// Keep evidence across model requests, not raw OCR or a claim of disk persistence.
// Observations in a batch can include edits that disappear before its final frame.
export class AXEvidence {
  private window?: string;
  private edited?: boolean;
  private transition?: 'dirty' | 'cleared';
  private inspections = new Map<boolean, string>();
  private inputLines?: string[];

  // Keep only digests of the last dispatched input for this observed window.
  // OCR is bounded to 40 lines. Longer inputs cannot be verified in one frame.
  rememberInput(text: string) {
    // A previous clean transition cannot verify a later write.
    this.transition = undefined;
    this.inspections.clear();
    const lines = text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
    this.inputLines = this.window && lines.length && lines.length <= 40
      ? lines.map(line => createHash('sha256').update(line).digest('hex'))
      : undefined;
  }

  compareInput(frame: AXFrame) {
    if (!this.inputLines || this.window !== windowKey(frame)) return [];
    const expected = this.inputLines;
    let matched = 0;
    for (const row of frame.lines) {
      if (!row || typeof row !== 'object' || !('text' in row) || typeof row.text !== 'string') continue;
      const digest = createHash('sha256').update(row.text.trim()).digest('hex');
      if (expected[matched] === digest) matched++;
    }
    return [{ lastInputOCR: { matchedInOrder: matched, nonEmptyLines: expected.length } }];
  }

  reset() {
    this.window = this.edited = this.transition = undefined;
    this.inputLines = undefined;
    this.inspections.clear();
  }

  observe(frame: AXFrame) {
    const key = windowKey(frame);
    if (key !== this.window) this.reset();
    this.window = key;
    const edited = frame.state?.edited;
    if (typeof edited !== 'boolean') {
      this.edited = this.transition = undefined;
    } else {
      if (this.edited !== undefined && this.edited !== edited) this.transition = edited ? 'dirty' : 'cleared';
      this.edited = edited;
    }
    return this.transition ? [{ editTransition: this.transition }] : [];
  }

  repeated(frame: AXFrame, includeText: boolean) {
    // OCR coordinates can drift by a pixel even when the text remains identical.
    const text = frame.lines.map((line) =>
      line && typeof line === 'object' && 'text' in line ? line.text : line,
    );
    const hash = createHash('sha256')
      .update(JSON.stringify([windowKey(frame), frame.state?.edited, frame.controls, includeText, text]))
      .digest('hex');
    const repeated = this.inspections.get(includeText) === hash;
    this.inspections.set(includeText, hash);
    return repeated;
  }
}

// Diff only the visible, unambiguous controls. A model request doesn't inherit
// earlier private observations, so unchanged controls still need a compact index.
export class AXDiff {
  private window = '';
  private previous = new Map<string, { id: number; state: string }>();

  update(frame: AXFrame, rows: unknown[]): unknown[] {
    const window = windowKey(frame);
    const prior = window === this.window ? this.previous : new Map();
    const current = new Map<string, { id: number; state: string }>();
    const changes: unknown[] = [],
      unchanged: unknown[] = [],
      other: unknown[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object' || !('element' in row)) {
        other.push(row);
        continue;
      }
      const item = row as AXFrame['controls'][number] & { element: number };
      const key = JSON.stringify([item.role, item.name, item.bounds]);
      const state = JSON.stringify([item.focused, item.selected, item.actions]);
      const old = prior.get(key);
      current.set(key, { id: item.element, state });
      const { bounds, ...visible } = item;
      if (old?.state === state) {
        unchanged.push({
          element: item.element,
          ...(item.actions && { actions: item.actions }),
          same: [item.role, item.name, !!item.focused, item.selected],
        });
      } else {
        changes.push({ ...visible, change: old ? '~' : '+' });
      }
    }
    this.previous = current;
    this.window = window;
    const full = rows.map((row) => {
      if (!row || typeof row !== 'object' || !('bounds' in row)) return row;
      const { bounds, ...visible } = row;
      return visible;
    });
    if (!prior.size) return full;
    const removed = [...prior].filter(([key]) => !current.has(key)).map(([, old]) => old.id);
    return [...changes, ...(removed.length ? [{ removed }] : []), ...unchanged, ...other];
  }
}

// One non-overlapping AX poll at a time. Discard samples after cancellation.
// A transition back to the old window must not erase an intervening change.
export class AXWatch {
  private stop?: () => void;
  private changed = false;

  start(initial: AXFrame, parent: AbortSignal, read: (s: AbortSignal) => Promise<AXFrame>, interval = 650) {
    this.stop?.();
    const controller = new AbortController();
    const signal = AbortSignal.any([parent, controller.signal]);
    const fingerprint = (frame: AXFrame) => JSON.stringify([windowKey(frame), frame.controls]);
    const initialKey = fingerprint(initial);
    const poll = async () => {
      if (signal.aborted) return;
      try {
        const frame = await read(signal);
        if (signal.aborted) return;
        if (fingerprint(frame) !== initialKey) {
          this.changed = true;
          return;
        }
        timer = setTimeout(poll, interval).unref();
      } catch {
        if (!signal.aborted) this.changed = true;
      }
    };
    let timer = setTimeout(poll, interval).unref();
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    return (this.stop = () => controller.abort());
  }

  consume() {
    this.stop?.();
    const changed = this.changed;
    this.changed = false;
    return changed;
  }
}
