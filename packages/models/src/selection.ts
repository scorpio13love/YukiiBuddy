import type { ModelConfig } from './deepseek.ts';

let selected: ModelConfig | null = null;
export function setModel(config: ModelConfig | null) { selected = config; }
export function currentModel(): ModelConfig | null {
  if (process.env.YUKII_DESKTOP_MODELS === '1') return selected;
  const apiKey = process.env.DEEPSEEK_API_KEY;
  return apiKey ? { apiKey, model: process.env.DEEPSEEK_MODEL || 'deepseek-flash',
    baseUrl: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com' } : null;
}
