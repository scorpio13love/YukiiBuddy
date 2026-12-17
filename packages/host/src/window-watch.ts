// One watch per model request. A cached frame is a candidate, never permission to click.
import type { WindowControls } from './window-controls.ts';

export type FrameIdentity = {context?: string; window: number; bounds: [number,number,number,number]; thumbnail: string; state?: {modal?: boolean; edited?: boolean}};
export type WindowFrame = FrameIdentity & {jpeg: string; controls?: Parameters<WindowControls["inspect"]>[0]["controls"]; launch?: number};

export class WindowWatch {
  private controller?: AbortController;
  private latest?: {frame: WindowFrame; at: number};
  private changed = false;

  start(
    initial: FrameIdentity,
    parent: AbortSignal,
    matches: (frame: FrameIdentity, signal: AbortSignal) => Promise<boolean>,
    capture: (signal: AbortSignal) => Promise<WindowFrame>,
    interval = 650,
  ) {
    this.clear();
    const controller = this.controller = new AbortController();
    const signal = AbortSignal.any([parent, controller.signal]);
    let baseline = initial;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (signal.aborted) return;
      try {
        const same = await matches(baseline, signal);
        if (signal.aborted) return;
        if (!same) {
          // Even a return to the old pixels does not undo an intervening navigation.
          this.changed = true;
          this.latest = undefined;
          const frame = await capture(signal);
          if (signal.aborted) return;
          this.latest = {frame, at: performance.now()};
          baseline = frame;
        }
        timer = setTimeout(poll, interval);
        timer.unref();
      } catch {
        if (!signal.aborted) {
          this.changed = true;
          this.latest = undefined;
        }
      }
    };
    timer = setTimeout(poll, interval);
    timer.unref();
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      if (parent.aborted && this.controller === controller) this.latest = undefined;
    }, {once:true});
    return () => controller.abort();
  }

  consume() {
    const result = {
      changed: this.changed,
      frame: this.latest && performance.now() - this.latest.at < 1500 ? this.latest.frame : undefined,
    };
    this.clear();
    return result;
  }

  clear() {
    this.controller?.abort();
    this.controller = undefined;
    this.latest = undefined;
    this.changed = false;
  }
}
