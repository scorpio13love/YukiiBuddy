import type { ComposerNode, ComposerRef } from './composer/composer-document';
import type { Run } from './model';
type Sent = Pick<Run, 'references' | 'input' | 'layout'> & {
  materials?: import('../../../packages/contracts/src/index').MaterialRef[];
};

// 旧消息没有布局，显示与再次编辑必须采用同一顺序。
// Legacy messages lack layout metadata. Display and editing must agree on ordering.
export function sentLayout({ input, references = [], materials = [], layout = [] }: Sent) {
  const parts: NonNullable<Sent['layout']> = layout.length
    ? layout
    : [
        ...references.map((_, index) => ({ type: 'skill' as const, index })),
        ...materials.map((_, index) => ({ type: 'material' as const, index })),
        { type: 'text', text: input },
      ];
  return parts;
}

export function sentDocument(message: Sent): ComposerNode[] {
  const { references = [], materials = [] } = message;
  return sentLayout(message).map((part) => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    const item = part.type === 'skill' ? references[part.index] : materials[part.index];
    if (!item) throw Error('引用不完整，请重新选择。');
    const ref: ComposerRef =
      'id' in item
        ? { id: item.id, version: item.version, title: item.title }
        : {
            kind: 'document',
            scope: item.scope,
            source: item.source,
            title: item.source,
            revision: item.revision,
          };
    return { type: 'reference', ref };
  });
}
