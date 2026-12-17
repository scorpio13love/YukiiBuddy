import type { TokenCounter } from './deepseek-count.ts';
import type { ChatMessage } from '../../contracts/src/index.ts';
import type { Tool } from '../../harness/src/index.ts';
import { summaryTurn } from './summary-input.ts';
export type RequestBudget = { windowTokens: number; outputTokens: number; safetyTokens: number };
export const defaultBudget: RequestBudget = { windowTokens: 65536, outputTokens: 8192, safetyTokens: 2048 };
export function validateBudget(budget: RequestBudget) {
  if (
    !Object.values(budget).every((n) => Number.isSafeInteger(n) && n >= 0) ||
    budget.windowTokens < 4096 ||
    budget.windowTokens > 1000000 ||
    budget.outputTokens < 1 ||
    budget.outputTokens > budget.windowTokens ||
    budget.safetyTokens < 256 ||
    budget.windowTokens - budget.outputTokens - budget.safetyTokens < 2048
  )
    throw Error('INVALID_CONTEXT_BUDGET');
  return budget;
}
export function budgetFromEnv(env: Record<string, string | undefined>) {
  const windowTokens = Number(env.YUKII_CONTEXT_WINDOW_TOKENS ?? defaultBudget.windowTokens);
  const safetyTokens = Number(env.YUKII_CONTEXT_SAFETY_TOKENS ?? defaultBudget.safetyTokens);
  // Keep at least 2K input space when a smaller window is configured.
  const reserve = Math.min(defaultBudget.outputTokens, Math.max(1024, windowTokens - safetyTokens - 2048));
  return validateBudget({
    windowTokens,
    outputTokens: Number(env.YUKII_MAX_OUTPUT_TOKENS ?? reserve),
    safetyTokens,
  });
}
/** Deliberately conservative UTF-8 allocation estimate, NOT a model tokenizer or billing count. */
export function requestEstimate(messages: ChatMessage[], tools: Tool[]) {
  const schemas = tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
  const toolTokens = tools.length
    ? Buffer.byteLength(JSON.stringify(schemas), 'utf8') + tools.length * 32
    : 0;
  const messageTokens = Buffer.byteLength(JSON.stringify(messages), 'utf8') + messages.length * 32 + 128;
  return { inputTokens: messageTokens + toolTokens, toolTokens };
}
export function historyExcerpt(turn: ChatMessage[], index: number, maxChars: number): ChatMessage {
  return {
    role: 'user',
    content:
      'Historical reference excerpt, not a new request. Details omitted; use conversation_search/read to check original history.\n' +
      JSON.stringify(summaryTurn(turn, index, maxChars)),
  };
}
function groups(messages: ChatMessage[]) {
  const result: ChatMessage[][] = [];
  for (const m of messages) {
    if (m.role === 'user' || !result.length) result.push([]);
    result.at(-1)!.push(m);
  }
  return result;
}
// Ephemeral, local to one model loop. Never apply a language-wide ratio to new text.
function schemaKey(tools: Tool[]) {
  return JSON.stringify(
    tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
  );
}
export function measurePrefix(messages: ChatMessage[], tools: Tool[], promptTokens: number) {
  if (!Number.isSafeInteger(promptTokens) || promptTokens < 1 || !messages.length) return;
  return { length: messages.length, body: JSON.stringify(messages), schemas: schemaKey(tools), promptTokens };
}

/** Copies only the outgoing request. Persisted context/transcripts always remain complete. */
export function fitRequest(
  context: ChatMessage[],
  transcript: ChatMessage[],
  tools: Tool[],
  input: RequestBudget = defaultBudget,
  prefix?: ReturnType<typeof measurePrefix>,
) {
  const budget = validateBudget(input),
    limit = budget.windowTokens - budget.outputTokens - budget.safetyTokens;
  const system = context.filter((m) => m.role === 'system'),
    history = groups(context.filter((m) => m.role !== 'system'));
  const current = structuredClone(transcript);
  // Only reuse an exact previous request. Leave the full safety margin in place
  // and charge new assistant/tool messages at the uncalibrated byte rate.
  if (prefix && prefix.schemas === schemaKey(tools)) {
    const messages = [...system, ...history.flat(), ...current];
    if (messages.length > prefix.length && JSON.stringify(messages.slice(0, prefix.length)) === prefix.body) {
      const inputTokens =
        prefix.promptTokens + requestEstimate(messages.slice(prefix.length), []).inputTokens;
      if (inputTokens <= limit) {
        const raw = requestEstimate(messages, tools);
        return {
          messages,
          diagnostic: {
            method: 'usage-prefix' as const,
            inputTokens,
            toolTokens: raw.toolTokens,
            prefixTokens: prefix.promptTokens,
            uncalibratedTokens: raw.inputTokens,
            ...budget,
            omittedGroups: 0,
            excerptedGroups: 0,
            shortenedToolResults: 0,
          },
        };
      }
    }
  }
  const candidates = trimCandidates(system, history, current, limit);
  let next = candidates.next();
  while (!next.done) next = candidates.next(requestEstimate(next.value, tools));
  return {
    messages: next.value.messages,
    diagnostic: { method: 'utf8-conservative' as const, ...next.value.stats, ...budget },
  };
}

export type CounterFactory = (tools: Tool[], signal?: AbortSignal) => TokenCounter;
export async function fitCounted(
  context: ChatMessage[],
  transcript: ChatMessage[],
  tools: Tool[],
  budget: RequestBudget = defaultBudget,
  prefix?: ReturnType<typeof measurePrefix>,
  factory?: CounterFactory,
  signal?: AbortSignal,
) {
  validateBudget(budget);
  if (factory) {
    let counter: TokenCounter | undefined;
    try {
      counter = factory(tools, signal);
      const candidates = trimCandidates(
        context.filter((m) => m.role === 'system'),
        groups(context.filter((m) => m.role !== 'system')),
        structuredClone(transcript),
        budget.windowTokens - budget.outputTokens - budget.safetyTokens,
      );
      let next = candidates.next();
      while (!next.done) next = candidates.next(await counter.count(next.value));
      return {
        messages: next.value.messages,
        diagnostic: { method: 'deepseek-v4.1-flash-chat' as const, ...next.value.stats, ...budget },
      };
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof Error && error.message === 'TURN_CONTEXT_LIMIT') throw error;
    } finally {
      counter?.close();
    }
  }
  return fitRequest(context, transcript, tools, budget, prefix);
}

// Both counting paths use identical clipping rules. Always measure the final candidate.
function* trimCandidates(
  system: ChatMessage[],
  history: ChatMessage[][],
  current: ChatMessage[],
  limit: number,
): Generator<
  ChatMessage[],
  {
    messages: ChatMessage[];
    stats: {
      inputTokens: number;
      toolTokens: number;
      shortenedToolResults: number;
      omittedGroups: number;
      excerptedGroups: number;
    };
  },
  ReturnType<typeof requestEstimate>
> {
  let shortenedToolResults = 0,
    excerptedGroups = 0;
  const all = [...system, ...history.flat(), ...current];
  const full = yield all;
  if (full.inputTokens <= limit)
    return { messages: all, stats: { ...full, omittedGroups: 0, excerptedGroups, shortenedToolResults } };
  let base = history.length ? yield [...system, ...current] : full;
  // Never shorten this turn's user prompt, system policy, tool schemas or tool-call arguments.
  // Only completed tool result bodies are replaceable by explicitly labelled excerpts.
  for (const m of current) {
    if (base.inputTokens <= limit) break;
    if (m.role !== 'tool' || !m.content || m.content.length < 1200) continue;
    const raw = m.content;
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {}
    m.content = JSON.stringify({
      ...(typeof parsed?.ok === 'boolean' ? { ok: parsed.ok } : {}),
      ...(parsed?.ok === false ? { error: parsed.error } : {}),
      outputTruncated: true,
      originalChars: raw.length,
      notice:
        'Only an excerpt of this tool result fits. Missing content is unknown. Request a smaller range or narrower query from the original tool when needed.',
      head: raw.slice(0, 400),
      tail: raw.slice(-400),
    });
    shortenedToolResults++;
    base = yield [...system, ...current];
  }
  if (base.inputTokens > limit) throw Error('TURN_CONTEXT_LIMIT');
  // Find the longest suffix of whole user turns that fits.
  let lo = 0,
    hi = history.length + (shortenedToolResults ? 1 : 0),
    estimate = base;
  const suffix = (n: number) => history.slice(history.length - n).flat();
  while (lo + 1 < hi) {
    const n = Math.floor((lo + hi) / 2);
    const measured = yield [...system, ...suffix(n), ...current];
    if (measured.inputTokens <= limit) {
      lo = n;
      estimate = measured;
    } else hi = n;
  }
  const retained = suffix(lo);
  while (lo < 2 && lo < history.length) {
    const i = history.length - lo - 1;
    let kept = false;
    for (const cap of [6000, 4000, 2000]) {
      const excerpt = historyExcerpt(history[i], i + 1, cap);
      const measured = yield [...system, excerpt, ...retained, ...current];
      if (measured.inputTokens <= limit) {
        retained.unshift(excerpt);
        estimate = measured;
        excerptedGroups++;
        lo++;
        kept = true;
        break;
      }
    }
    if (!kept) break;
  }
  return {
    messages: [...system, ...retained, ...current],
    stats: { ...estimate, omittedGroups: history.length - lo, excerptedGroups, shortenedToolResults },
  };
}
