// Leave room for metadata inside the Harness's 32768-unit JSON result ceiling.
export function textPage(
  file: { body: string; path: string; revision: string },
  offset: number,
  limit: number,
) {
  const { body } = file;
  const budget = 32000 - JSON.stringify(file.path).length;
  let end = Math.min(body.length, offset + limit);
  while (JSON.stringify(body.slice(offset, end)).length > budget) {
    if (end - offset <= 1) throw Error('FILE_TOO_LARGE');
    end = offset + Math.floor((end - offset) / 2);
  }
  if (end < body.length && end > offset + 1 && /[\uD800-\uDBFF]/.test(body[end - 1])) end--;
  return {
    ...file,
    body: body.slice(offset, end),
    offset,
    totalChars: body.length,
    nextOffset: end < body.length ? end : null,
    truncated: offset > 0 || end < body.length,
  };
}

// Preserve the original array shape. A final cursor object indicates more hits.
export async function searchPage(items: Iterable<object> | AsyncIterable<object>, offset: number, limit: number) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('INVALID_READ_RANGE');
  const page: object[] = [];
  let index = 0,
    size = 0;
  for await (const item of items) {
    if (index++ < offset) continue;
    size += JSON.stringify(item).length + 1;
    if (page.length === limit || size > 32000) {
      if (!page.length) throw Error('FILE_TOO_LARGE');
      page.push({ nextOffset: offset + page.length });
      break;
    }
    page.push(item);
  }
  return page;
}
export function excerpt(line: string, query: string) {
  const location = line.indexOf(query);
  if (location < 0) return;
  const start = Math.max(0, location - 60);
  return {
    text: line.slice(start, start + 300),
    column: location + 1,
    truncated: start > 0 || line.length > 300,
  };
}
