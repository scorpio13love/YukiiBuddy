import '../packages/host/src/private-logs.cjs';

// Restrict new verification fixtures and reports, including their SQLite sidecars.
process.umask(process.umask() | 0o077);

// Build a new object before stringification. Never invoke a payload's toJSON.
const counters = [
  'turn',
  'turns',
  'tokens',
  'totalTokens',
  'reportedTokens',
  'promptTokens',
  'completionTokens',
  'eventCount',
  'reconnectedAfter',
  'elapsedMs',
  'summaryThrough',
  'throughTurn',
  'retainedMessages',
  'restartCount',
  'externalCalls',
  'excerptedTurns',
  'inputChars',
  'fullInstructionsChars',
  'originalChars',
  'readRequiredErrors',
  'calls',
  'inputTokens',
  'windowTokens',
  'toolTokens',
  'outputTokens',
  'safetyTokens',
  'actual',
  'estimated',
  'summaryRequests',
  'correct',
  'total',
];
const checks = [
  'passed',
  'dualSSE',
  'dualSubscriberEqual',
  'dualSubscribersEqual',
  'usageMayBeIncomplete',
  'noDuplicateSideEffect',
  'referenceVisible',
  'modelReceivedSkillGuidance',
  'modelReceivedMaterialSnapshot',
  'toolExecuted',
  'sessionConfigUnchanged',
];
export function metrics(value: unknown, depth = 0): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (!value || typeof value !== 'object' || depth > 3) return result;
  const row = value as Record<string, unknown>;
  for (const key of counters) {
    const n = row[key];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) result[key] = n;
  }
  for (const key of checks) if (typeof row[key] === 'boolean') result[key] = row[key];
  const status = row.status;
  if (
    typeof status === 'string' &&
    ['completed', 'failed', 'cancelled', 'blocked', 'complete'].includes(status)
  )
    result.status = status;
  for (const key of ['tools', 'toolResults', 'calls'])
    if (Array.isArray(row[key])) result[key + 'Count'] = row[key].length;
  for (const key of ['usage', 'reports', 'turns', 'requests']) {
    const data = row[key];
    if (Array.isArray(data)) result[key] = data.map((item) => metrics(item, depth + 1));
    else if (key === 'usage' && data && typeof data === 'object') result[key] = metrics(data, depth + 1);
  }
  return result;
}
export function reportJSON(value: unknown) {
  return JSON.stringify(metrics(value), null, 2);
}
