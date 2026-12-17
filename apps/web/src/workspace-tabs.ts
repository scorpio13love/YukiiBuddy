type Scope = { id: string; permissionRevision: number };
const key = (scope: Scope) => 'workspace.tabs:' + scope.id + ':' + scope.permissionRevision;

export function relativeFile(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 4096 && !/[\\:\x00-\x1f]/.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..');
}

// Per browser tab, never sync preview contents or local navigation over SSE.
export function readTabs(scope: Scope): { files: string[]; active?: string } {
  try {
    const data = JSON.parse(sessionStorage.getItem(key(scope)) ?? 'null');
    if (Array.isArray(data?.files)) {
      const files = (data.files as unknown[]).filter(relativeFile).slice(-24);
      return { files, active: files.includes(data.active) ? data.active : undefined };
    }
  } catch { /* Storage can be disabled. */ }
  return { files: [] };
}

export function saveTabs(scope: Scope, files: string[], active?: string) {
  try {
    sessionStorage.setItem(key(scope), JSON.stringify({ files: files.filter(relativeFile), active }));
  } catch { /* Keep the live panel usable. */ }
}
