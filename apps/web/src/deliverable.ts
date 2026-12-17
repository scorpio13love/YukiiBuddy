import type { Block } from '../../../packages/client/src/session-stream';
import { relativeFile } from './workspace-tabs';

function outputs(block: Block): { path: string; dimensions: string; remote?: boolean }[] {
  if (block.kind !== 'tool' || block.status !== 'completed' || !block.result) return [];
  const script = ['bash', 'job_output'].includes(block.name);
  if (!script && !['office_create_xlsx', 'office_save_version', 'write', 'edit'].includes(block.name))
    return [];
  try {
    const { ok, value } = JSON.parse(block.result);
    if (!ok || !value) return [];
    if (script && (value.status !== 'completed' || value.exitCode !== 0 || !Array.isArray(value.artifacts)))
      return [];
    const paths: unknown[] = script ? value.artifacts : [value.path];
    return paths.filter(relativeFile)
      .filter(path => /\.(xlsx|pptx|docx|pdf|md|csv|txt|tsv|png|jpe?g)$/i.test(path))
      .map(path => ({
        path,
        ...(value.location === 'node' ? { remote: true } : {}),
        dimensions: block.name === 'office_create_xlsx' ? value.rows + ' 行数据 · ' + value.columns + ' 列' : '',
      }));
  } catch {
    return [];
  }
}

export function deliverable(block: Block) {
  return outputs(block)[0];
}

export function deliveries(blocks: Block[]) {
  const files = new Map<string, ReturnType<typeof deliverable>>();
  for (const block of blocks) {
    for (const file of outputs(block)) files.set(file.path, file);
  }
  return [...files.values()];
}
