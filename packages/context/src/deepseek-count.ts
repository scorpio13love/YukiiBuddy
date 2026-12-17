import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { ChatMessage } from '../../contracts/src/index.ts';
import type { Tool } from '../../harness/src/index.ts';

const root = fileURLToPath(new URL('../../../.local/dsv41/', import.meta.url));
export type TokenCounter = ReturnType<typeof startCounter>;
export function deepSeekCounter(config: {
  provider?: string;
  model: string;
  baseUrl: string;
  prefix?: string;
  windowImage?: string;
}) {
  if (
    (config.provider ?? 'deepseek') !== 'deepseek' ||
    config.prefix ||
    config.windowImage ||
    !/^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/.test(config.baseUrl) ||
    !['deepseek-flash', 'deepseek-v4-flash'].includes(config.model) ||
    !existsSync(root + 'tokenizer.json') ||
    !existsSync(root + 'encoding.py')
  )
    return;
  return startCounter;
}

// One short-lived process per fit. Reuse the loaded vocabulary for all trim candidates.
function startCounter(tools: Tool[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  const python = process.env.pythonLocation
    ? process.env.pythonLocation + '/bin/python3'
    : existsSync('/opt/homebrew/bin/python3')
      ? '/opt/homebrew/bin/python3'
      : 'python3';
  const child = spawn(
    python,
    ['-E', '-P', '-B', fileURLToPath(new URL('./deepseek-count.py', import.meta.url)), root],
    {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TOKENIZERS_PARALLELISM: 'false' },
    },
  );
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const kill = () => {
    child.kill('SIGKILL');
  };
  const timeout = setTimeout(kill, 5000);
  signal?.addEventListener('abort', kill, { once: true });
  child.on('error', () => child.stdout.destroy());
  child.stdin.on('error', kill);
  const schemas = tools.map(({ name, description, parameters }) => ({
    type: 'function',
    function: { name, description, parameters },
  }));
  return {
    async count(messages: ChatMessage[]) {
      signal?.throwIfAborted();
      const input = JSON.stringify([messages, schemas]);
      if (input.length > 4000000) throw Error('COUNT_LIMIT');
      child.stdin.write(input + '\n');
      const { value, done } = await lines.next();
      signal?.throwIfAborted();
      if (done) throw Error('COUNT_UNAVAILABLE');
      const [inputTokens, toolTokens] = JSON.parse(value);
      if (
        !Number.isSafeInteger(inputTokens) ||
        inputTokens < 1 ||
        !Number.isSafeInteger(toolTokens) ||
        toolTokens < 0 ||
        toolTokens > inputTokens
      )
        throw Error('COUNT_INVALID');
      return { inputTokens, toolTokens };
    },
    close() {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', kill);
      kill();
    },
  };
}
