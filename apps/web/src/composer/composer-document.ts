import type { MaterialRef } from '../../../../packages/contracts/src/index';
import type { Capability } from '../cards';

type SkillKey = Pick<Capability, 'id' | 'version'>;
export type DocumentRef = MaterialRef & { kind: 'document'; title: string };
export type ComposerRef = DocumentRef | (SkillKey & { title: string; kind?: 'skill' });
export type ComposerNode =
  | { type: 'text'; text: string }
  | { type: 'goal'; goalId?: string | null; expectedRevision?: number }
  | { type: 'reference'; ref: ComposerRef };
type Layout = import('../../../../packages/contracts/src/index').MessagePart;

// 同一引用只提交一次，正文中每个位置都保留。Deduplicate payloads, never their inline positions.
export function compileDocument(nodes: readonly ComposerNode[]) {
  const references: SkillKey[] = [],
    materials: MaterialRef[] = [],
    layout: Layout[] = [];
  let text = '';
  let goal: { goalId: string | null; expectedRevision: number } | undefined;
  for (const node of nodes) {
    if (node.type === 'text') {
      text += node.text;
      layout.push({ type: 'text', text: node.text });
      continue;
    }
    if (node.type === 'goal') {
      if (goal) throw Error('只能选择一个目标标签');
      goal = { goalId: node.goalId ?? null, expectedRevision: node.expectedRevision ?? 0 };
      continue;
    }
    const ref = node.ref;
    if (!ref) throw Error('无效引用');
    if (ref.kind === 'document') {
      const { scope, source, revision } = ref;
      let index = materials.findIndex((m) => m.scope === scope && m.source === source);
      if (index < 0) index = materials.push({ scope, source, revision }) - 1;
      else if (materials[index].revision !== revision)
        throw Error('同名资料只能引用一个版本，请先移除旧标签。');
      layout.push({ type: 'material', index });
    } else {
      const { id, version } = ref;
      let index = references.findIndex((r) => r.id === id && r.version === version);
      if (index < 0) index = references.push({ id, version }) - 1;
      layout.push({ type: 'skill', index });
    }
  }
  if (text.length > 4096 || materials.length > 8 || references.length > 16)
    throw Error('消息或引用数量超出限制');
  return { text, references, materials, layout, ...(goal ? { goal } : {}) };
}
export const categories = [
  { id: 'materials', title: '资料库', description: '引用当前对话和我的资料' },
  { id: 'skills', title: '技能与技能包', description: '选择已安装的工作能力' },
  { id: 'plugins', title: '插件与连接器', description: '引用本机插件，服务连接请在侧栏管理' },
  { id: 'files', title: '文件或文件夹', description: '从本机导入文本，或选取会话附件' },
  { id: 'history', title: '历史对话', description: '引用其他会话最近的完整问答' },
  { id: 'artifacts', title: '我的作品', description: '引用已生成的回复或当前工作目录中的文本' },
  { id: 'screen', title: '屏幕、应用与截图', description: '当前项目尚未接入屏幕采集', unavailable: true },
  { id: 'goal', goal: true, title: '目标', description: '描述想达成的结果，持续推进' },
  { id: 'modes', title: '对话模式', description: '默认执行、计划 Plan、仅问答 Ask' },
  { id: 'device', title: '执行电脑', description: '当前为本机 Host；设备切换尚未实现', unavailable: true },
];
export function capabilityEntry(p: Capability) {
  return {
    title: p.title ?? p.id,
    description: [p.version && 'v' + p.version, p.description ?? p.outcome].filter(Boolean).join(' · '),
    disabled:
      !!p.scriptUnavailable ||
      (p.kind === 'plugin' && !p.scripted && !p.extended) ||
      p.availability !== 'ready',
    reason:
      p.availability === 'incomplete'
        ? '请恢复所需的配套能力版本'
        : p.availability === 'conflict'
          ? '本机版本与目录内容冲突'
          : p.scriptUnavailable
            ? '当前电脑不支持脚本隔离'
            : p.kind === 'plugin' && !p.scripted && !p.extended
              ? '此插件没有可执行的工具'
              : p.availability !== 'ready'
                ? '请先在侧栏安装此能力'
                : '',
    ref: { id: p.id, version: p.version, title: p.title ?? p.id },
  };
}
