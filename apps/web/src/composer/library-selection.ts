import type { MaterialRef } from '../../../../packages/contracts/src/index';
export const materialIdentity = (ref: MaterialRef) => JSON.stringify([ref.scope, ref.source]);
export const materialVersion = (ref: MaterialRef) => JSON.stringify([ref.scope, ref.source, ref.revision]);

// 只提示版本变化，不能自动换成新正文。Never silently replace a selected snapshot.
export function staleMaterials(
  chosen: ReadonlyMap<string, MaterialRef>,
  rows: readonly { ref: MaterialRef }[],
) {
  const current = new Map(rows.map((row) => [materialIdentity(row.ref), row.ref]));
  const stale = new Map<string, string>();
  for (const [key, ref] of chosen) {
    const latest = current.get(materialIdentity(ref));
    if (!latest) stale.set(key, '已删除');
    else if (latest.revision !== ref.revision) stale.set(key, '已更新，请重新选择');
  }
  return stale;
}
