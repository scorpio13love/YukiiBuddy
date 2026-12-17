// A mention is a temporary query; selecting it replaces only that query range.
export function mentionAt(text: string, start: number, end = start) {
  if (start !== end) return null;
  const match = text.slice(0, start).match(/(?:^|\s)@([^@\n]{0,64})$/);
  return match ? { start: start - match[1].length - 1, end: start, query: match[1] } : null;
}
export function replaceMention(text: string, mention: { start: number; end: number }) {
  return text.slice(0, mention.start) + text.slice(mention.end);
}
export function filterMaterials<T extends { source: string }>(items: T[], query: string) {
  const q = query.trim().toLocaleLowerCase();
  return items.filter((m) => m.source.toLocaleLowerCase().includes(q)).slice(0, 12);
}
