import type { ReactNode } from 'react';
import {
  MessageSquare,
  Pin,
  PinOff,
  Archive,
  ArchiveRestore,
  GitBranch,
  RotateCcw,
  HardDrive,
  CalendarClock,
  Search,
  Trash2,
  Compass,
  Plus,
  Folder,
  LayoutGrid,
  Layers,
  Library,
  Monitor,
  Menu,
  ArrowUp,
  SquarePen,
  Copy,
  Expand,
  X,
  Ellipsis,
  ChevronLeft,
  BookOpen,
  Plug,
  Blocks,
  Brain,
  FileText,
  FileSpreadsheet,
  Presentation,
  Sparkles,
  Package,
  File,
  History,
  SlidersHorizontal,
} from 'lucide-react';
const icons = {
  schedules: CalendarClock,
  chat: MessageSquare,
  pin: Pin,
  unpin: PinOff,
  archive: Archive,
  restore: ArchiveRestore,
  search: Search,
  trash: Trash2,
  discover: Compass,
  plus: Plus,
  folder: Folder,
  workbench: LayoutGrid,
  skills: Layers,
  library: Library,
  storage: HardDrive,
  device: Monitor,
  menu: Menu,
  arrow: ArrowUp,
  edit: SquarePen,
  branch: GitBranch,
  regenerate: RotateCcw,
  copy: Copy,
  read: Expand,
  close: X,
  more: Ellipsis,
  back: ChevronLeft,
  book: BookOpen,
  plug: Plug,
  plugin: Blocks,
  memory: Brain,
  document: FileText,
  spreadsheet: FileSpreadsheet,
  slides: Presentation,
  skill: Sparkles,
  bundle: Package,
  file: File,
  history: History,
  options: SlidersHorizontal,
};
export function Icon({ name }: { name: keyof typeof icons }) {
  const Graphic = icons[name];
  return <Graphic strokeWidth={1.75} aria-hidden="true" />;
}
export function Portrait() {
  return <img alt="" className="portrait" src="/brand.png" />;
}
export function Action({
  id,
  children,
  icon,
  label,
  style = 'text-button',
}: {
  id: string;
  children?: ReactNode;
  icon?: keyof typeof icons;
  label?: string;
  style?: string;
}) {
  return (
    <button type="button" data-action={id} className={style} aria-label={label} title={label}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}
