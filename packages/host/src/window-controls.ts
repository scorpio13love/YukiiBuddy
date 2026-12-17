import { randomInt } from 'node:crypto';
import { ToolError } from '../../harness/src/index.ts';

type Rect = [number, number, number, number];
type Control = {
  role: string;
  name: string;
  bounds: Rect;
  focused: boolean;
  selected?: boolean;
  actions?: string[];
};
type Frame = { window: number; launch: number; bounds: Rect; controls: Control[]; lines: unknown[] };
type Target = { frame: Frame; control: Control };
const rect = (v: Rect) => Array.isArray(v) && v.length === 4 && v.every(Number.isFinite) && v[2] > 0 && v[3] > 0;
const same = (a: Rect, b: Rect) => a.every((v, i) => v === b[i]);

function match(frame: Frame, target: Target) {
  const { frame: before, control: c } = target;
  if (
    !frame ||
    frame.window !== before.window ||
    frame.launch !== before.launch ||
    !rect(frame.bounds) ||
    !same(before.bounds, frame.bounds)
  )
    return;
  const matches = frame.controls.filter((x) => x.role === c.role && x.name === c.name && same(c.bounds, x.bounds));
  return matches.length === 1 ? matches[0] : undefined;
}

// One observation grants no persistent handles. Re-resolve even after a short delay.
export class WindowControls {
  private refs = new Map<number, Target>();
  private next = randomInt(1000, 9000);
  inspect(frame: Frame, geometry = false) {
    this.refs.clear();
    if (
      !Number.isInteger(frame?.window) ||
      !Number.isFinite(frame.launch) ||
      !rect(frame.bounds) ||
      !Array.isArray(frame.controls) ||
      !Array.isArray(frame.lines)
    )
      throw new ToolError('DEVICE_WINDOW_UNAVAILABLE');
    const controls = [];
    for (const c of frame.controls.slice(0, 40)) {
      if (!rect(c.bounds) || !c.name || !match(frame, { frame, control: c })) continue;
      const element = this.next++;
      this.refs.set(element, { frame, control: c });
      controls.push({
        ...(geometry && { bounds: c.bounds }),
        element,
        ...(c.actions && { actions: c.actions }),
        role: c.role,
        name: c.name,
        focused: c.focused,
        selected: c.selected,
      });
    }
    return [...controls, ...frame.lines];
  }
  consume(element?: number) {
    const target = element === undefined ? undefined : this.refs.get(element);
    this.refs.clear();
    if (element !== undefined && !target) throw new ToolError('DEVICE_REINSPECT_REQUIRED');
    return target;
  }
  center(frame: Frame, target: Target) {
    const current = match(frame, target);
    if (!current || current.selected !== target.control.selected || current.focused !== target.control.focused)
      throw new ToolError('DEVICE_REINSPECT_REQUIRED');
    const [x, y, w, h] = current.bounds;
    return { x: Math.floor(x + w / 2), y: Math.floor(y + h / 2) };
  }
  feedback(frame: Frame, target: Target) {
    const now = match(frame, target);
    if (now?.selected !== undefined && now.selected !== target.control.selected)
      return now.selected ? '已选中' : '已取消选中';
    if (now?.focused && !target.control.focused) return '已聚焦';
    return '结果待核实';
  }
}
