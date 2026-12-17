import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: false, breaks: true, linkify: false });
const escape = md.utils.escapeHtml;
// Opening an article must not contact remote image servers or navigate the local gateway.
md.validateLink = (href) => /^https?:\/\//i.test(href);
md.renderer.rules.image = (tokens, i) => escape(tokens[i].content || '图片');
md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
  tokens[i].attrSet('target', '_blank');
  tokens[i].attrSet('rel', 'noopener noreferrer');
  return self.renderToken(tokens, i, options);
};
md.renderer.rules.table_open = () => '<div class="table-scroll"><table>';
md.renderer.rules.table_close = () => '</table></div>';
export const markdown = (text: string) => md.renderInline(text);
export const article = (text: string) => md.render(text);

function grid(text: string, separator: string) {
  const rows = [];
  let row = [],
    cell = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && quoted && text[i + 1] === '"') {
      cell += '"';
      i++;
      continue;
    }
    if (c === '"' && (quoted || !cell)) {
      quoted = !quoted;
      continue;
    }
    if (!quoted && (c === separator || c === '\n')) {
      row.push(cell);
      cell = '';
      if (c === '\n') {
        rows.push(row);
        row = [];
      }
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  if (quoted || !rows.length) return '';
  return (
    '<div class="table-scroll"><table>' +
    rows
      .map((r, i) => {
        const tag = i ? 'td' : 'th';
        return '<tr>' + r.map((v) => '<' + tag + '>' + escape(v) + '</' + tag + '>').join('') + '</tr>';
      })
      .join('') +
    '</table></div>'
  );
}
export function preview(path: string, body: string, raw = false) {
  const ext = path.split('.').pop()!.toLowerCase();
  if (!raw) {
    if (['md', 'markdown', 'mdown'].includes(ext)) return article(body);
    if (['tsv', 'csv'].includes(ext)) {
      const html = grid(body.replace(/\r\n?/g, '\n'), ext === 'csv' ? ',' : '\t');
      if (html) return html;
    }
    if (ext === 'pdf' && /^【第 \d+ 页】/.test(body)) {
      return body
        .split(/\n(?=【第 \d+ 页】)/)
        .map((page) => {
          const [title, ...lines] = page.split('\n');
          return (
            '<section class="office-page"><h4>' +
            escape(title.slice(1, -1)) +
            '</h4><div>' +
            escape(lines.join('\n')) +
            '</div></section>'
          );
        })
        .join('');
    }
    if (ext === 'json')
      try {
        body = JSON.stringify(JSON.parse(body), null, 2);
      } catch {}
  }
  return '<pre class="plain-source">' + escape(body) + '</pre>';
}
