import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// 只用于无运行时依赖的入口。Standalone browser scripts must use type-only imports.
export function browserScript(url = new URL('./session-stream.ts', import.meta.url)) {
  return Buffer.from(stripTypeScriptTypes(readFileSync(url, 'utf8')));
}
