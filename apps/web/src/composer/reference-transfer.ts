import type { ComposerNode } from './composer-document';
type Link = { at?: number; href: string; label: string };
type PastedNode = Exclude<ComposerNode, { type: 'goal' }>;
// 剪贴板只带引用标识，不带资料正文。Only public identity crosses the clipboard.
const prefix = 'yukiibuddy://ref/v1/';
const mime = 'application/x-yukiibuddy-references';
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export function encodeTransfer(nodes: readonly ComposerNode[]) {
  let plain = '',
    html = '';
  const links: Link[] = [];
  for (const node of nodes) {
    if (node.type !== 'reference') {
      const text = node.type === 'goal' ? '【目标】' : node.text;
      plain += text;
      html += escape(text).replace(/\r?\n/g, '<br>');
      continue;
    }
    const r = node.ref,
      doc = r.kind === 'document';
    const label = '【' + (doc ? r.source : r.title) + '】';
    const key = doc ? [r.scope, r.revision] : ['skill', r.id, r.version];
    const href = prefix + encodeURIComponent(JSON.stringify(key));
    links.push({ at: plain.length, href, label });
    plain += label;
    html += '<a href="' + href + '">' + escape(label) + '</a>';
  }
  return { plain, html, links };
}
export function writeTransfer(data: DataTransfer | null, nodes: readonly ComposerNode[]) {
  if (!data) return false;
  const { plain, html, links } = encodeTransfer(nodes);
  if (!links.length) return false;
  data.setData('text/plain', plain);
  data.setData('text/html', '<span style="white-space:pre-wrap">' + html + '</span>');
  try {
    data.setData(mime, JSON.stringify(links));
  } catch {
    /* Native apps may only accept standard formats. */
  }
  return true;
}
export function decodeLinks(plain: string, links: unknown) {
  if (!Array.isArray(links) || !links.length || links.length > 256) throw Error('引用格式无效');
  const nodes: PastedNode[] = [];
  let cursor = 0;
  for (const entry of links as unknown[]) {
    if (!entry || typeof entry !== 'object' || !('href' in entry) || !('label' in entry))
      throw Error('引用格式无效');
    const { href, label } = entry;
    const at = 'at' in entry ? entry.at : undefined;
    if (
      typeof href !== 'string' ||
      !href.startsWith(prefix) ||
      typeof label !== 'string' ||
      !/^【[\s\S]{1,256}】$/.test(label)
    )
      throw Error('引用格式无效');
    const start = at ?? plain.indexOf(label, cursor);
    if (
      typeof start !== 'number' ||
      !Number.isSafeInteger(start) ||
      start < cursor ||
      !plain.startsWith(label, start)
    )
      throw Error('引用名称已修改');
    const key: unknown = JSON.parse(decodeURIComponent(href.slice(prefix.length)));
    if (!Array.isArray(key) || !key.every((k) => typeof k === 'string')) throw Error('引用格式无效');
    const [scope, id, version] = key,
      title = label.slice(1, -1);
    if (start > cursor) nodes.push({ type: 'text', text: plain.slice(cursor, start) });
    if (scope === 'skill') {
      if (key.length !== 3) throw Error('引用格式无效');
      nodes.push({ type: 'reference', ref: { id, version, title } });
    } else {
      if (
        (scope !== 'session' && scope !== 'user' && scope !== 'attachment') ||
        key.length !== 2 ||
        !/^[a-f0-9]{64}$/.test(id)
      )
        throw Error('引用格式无效');
      nodes.push({ type: 'reference', ref: { kind: 'document', scope, source: title, title, revision: id } });
    }
    cursor = start + label.length;
  }
  if (cursor < plain.length) nodes.push({ type: 'text', text: plain.slice(cursor) });
  return nodes;
}
export function readTransfer(data: DataTransfer, plain: string) {
  const custom = data.getData(mime);
  if (custom && custom.length <= 262144) return decodeLinks(plain, JSON.parse(custom));
  const html = data.getData('text/html');
  if (!html.includes(prefix) || html.length > 524288) return null;
  // 仅从惰性模板提取标识。Paste text/plain, never third-party markup.
  const t = document.createElement('template');
  t.innerHTML = html;
  // Prefer exact text positions when the editor retained our line breaks. This
  // distinguishes a typed label from an actual link bearing the same name.
  for (const br of t.content.querySelectorAll('br')) br.replaceWith('\n');
  const links: Link[] = [];
  let offset = 0;
  const walker = document.createTreeWalker(t.content, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n instanceof Text) offset += n.data.length;
    else if (n instanceof HTMLAnchorElement && n.matches('a[href^="' + prefix + '"]'))
      links.push({ href: n.getAttribute('href')!, label: n.textContent ?? '', at: offset });
  }
  if (t.content.textContent !== plain) {
    for (const link of links) {
      if (plain.indexOf(link.label) !== plain.lastIndexOf(link.label)) throw Error('引用位置不明确');
      delete link.at;
    }
  }
  return links.length ? decodeLinks(plain, links) : null;
}

export function selectedRange(root: HTMLElement) {
  const s = window.getSelection();
  if (!s?.rangeCount || s.isCollapsed || !root.contains(s.anchorNode) || !root.contains(s.focusNode)) return;
  const r = s.getRangeAt(0).cloneRange();
  // 复制时将选区扩到完整标签。Expand partial selections to whole reference chips.
  for (const side of ['start', 'end'] as const) {
    const token = (side === 'start' ? r.startContainer : r.endContainer).parentElement?.closest(
      '.inline-reference,.sent-skill',
    );
    if (token && root.contains(token)) side === 'start' ? r.setStartBefore(token) : r.setEndAfter(token);
  }
  return r;
}
