export type ImportedFile = { type: 'file'; folder?: boolean; name: string; body: string };
const binary = /\.(pdf|docx|xlsx|pptx)$/i;
async function extract(file: File) {
  const url = await new Promise<string>((ok, fail) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string' ? ok(reader.result) : fail(Error('无法读取文件'));
    reader.onerror = () => fail(Error('无法读取文件'));
    reader.readAsDataURL(file);
  });
  return { name: file.name, data: url.split(',')[1] };
}
const formats = /\.(txt|md|markdown|mdown|csv|tsv|json|pdf|docx|xlsx|pptx)$/i;
const allowed = (path: string) =>
  formats.test(path) &&
  !path
    .split('/')
    .some(
      (p) =>
        !p ||
        p.startsWith('.') ||
        /^(node_modules|credentials?|secrets?|passwords?|tokens?|auth)(\.|$)/i.test(p),
    );
export function pickFiles(folder: boolean) {
  return new Promise<File[]>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    if (folder) input.webkitdirectory = true;
    else input.accept = '.txt,.md,.markdown,.mdown,.csv,.tsv,.json,.pdf,.docx,.xlsx,.pptx';
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}
export async function importFiles(
  files: readonly File[],
  confirmFolder = (message: string) => window.confirm(message),
  parse?: (file: { name: string; data: string }) => Promise<string>,
): Promise<ImportedFile[]> {
  if (!files.length) return [];
  const folder = !!files[0].webkitRelativePath;
  const path = (f: File) => f.webkitRelativePath || f.name;
  const selected = files.filter((f) => allowed(path(f)) && f.size > 0);
  if (!selected.length || (!folder && selected.length !== files.length))
    throw Error(
      '请选择非空的 UTF-8 文本、Markdown、CSV、TSV、JSON 或 PDF、DOCX、XLSX、PPTX 文件。隐藏文件及常见凭据文件不会导入。',
    );
  if (selected.length > (folder ? 40 : 8) || selected.reduce((n, f) => n + f.size, 0) > 8 * 1024 * 1024)
    throw Error('请选择更少的文件。每次最多 8 个文件或一个包含 40 份文档的文件夹，总计不超过 8 MiB。');
  if (folder) {
    selected.sort((a, b) => path(a).localeCompare(path(b)));
    if (
      !confirmFolder(
        `将以下 ${selected.length} 份文档保存为本会话附件，跳过 ${files.length - selected.length} 项。发送后模型可以读取，请确认没有敏感资料。\n\n` +
          selected.map(path).join('\n'),
      )
    )
      return [];
  }
  const entries: ImportedFile[] = [];
  for (const file of selected) {
    let body;
    if (binary.test(file.name)) {
      if (!parse) throw Error('当前环境未启用文档解析。');
      try {
        body = await parse(await extract(file));
      } catch (e) {
        throw Error(file.name + ' · ' + (e instanceof Error ? e.message : '文件解析失败'));
      }
    } else
      try {
        body = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      } catch {
        throw Error(file.name + ' 无法按 UTF-8 读取。');
      }
    if (!body.trim() || body.includes('\0')) throw Error(file.name + ' 不是有效文本。');
    if (body.length > 16000) throw Error(file.name + ' 超过 16,000 字符，请拆分后导入。');
    entries.push({ type: 'file', name: path(file), body });
  }
  // 文件夹标题和分隔符也占用附件额度。Count folder labels and separators in the final payload.
  if (entries.reduce((n, item) => n + item.body.length, 0) > 32000)
    throw Error('引用总计超过 32,000 字符，请分批导入。');
  if (!folder) return entries;
  const body = entries.map((e) => '【' + e.name + '】\n' + e.body).join('\n\n');
  if (body.length > 32000) throw Error('文件夹内容连同文件名超过 32,000 字符，请分批导入。');
  return [{ type: 'file', folder: true, name: path(selected[0]).split('/')[0], body }];
}
