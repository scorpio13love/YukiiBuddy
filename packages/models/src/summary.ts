import { ModelError } from './deepseek.ts';

const retryable = new Set([
  'MODEL_CONNECTION_FAILED',
  'MODEL_STREAM_INTERRUPTED',
  'MODEL_STREAM_INCOMPLETE',
  'MODEL_STREAM_ERROR',
  'MODEL_HTTP_502',
  'MODEL_HTTP_503',
  'MODEL_HTTP_504',
  'MODEL_OUTPUT_LIMIT',
]);

// Retry only the tool-free summary, never the enclosing turn.
// 仅重试无工具的摘要请求，不回放整轮或写入操作。
export async function requestSummary(signal: AbortSignal, generate: () => Promise<string>) {
  signal.throwIfAborted();
  try {
    const body = await generate();
    if (body.trim() && body.length <= 4000) return body;
  } catch (error) {
    if (!(error instanceof ModelError) || !retryable.has(error.code)) throw error;
  }
  signal.throwIfAborted();
  return generate();
}
