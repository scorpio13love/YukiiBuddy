import type { Tool } from './index.ts';
import { modeInstructions, type Mode } from './modes.ts';

export const validDocument = (v: unknown): v is string =>
  typeof v === 'string' && !!v.trim() && v.length <= 64000;
const short = (v: unknown): v is string => validDocument(v) && v.length <= 500;
const text = { type: 'string', maxLength: 500 };
export function planningTools(mode: Mode, enter: () => void): Tool[] {
  if (mode === 'default')
    return [
      {
        name: 'enter_plan_mode',
        exclusive: true,
        description:
          'Switch this conversation to read-only planning when the user wants a proposal before changes or significant decisions need approval. Call alone before editing. Skip for clear execution requests. Continue investigating or clarifying after entry.',
        parameters: {
          type: 'object',
          properties: { reason: text },
          required: ['reason'],
          additionalProperties: false,
        },
        validate: (v: any) => short(v?.reason) && Object.keys(v).length === 1,
        execute: async (_, signal) => {
          signal.throwIfAborted();
          enter();
          return { mode: 'plan', instructions: modeInstructions('plan') };
        },
      },
    ];
  if (mode !== 'plan') return [];
  return [
    {
      name: 'request_user_input',
      exclusive: true,
      description:
        'Ask the user about a decision you cannot resolve from available evidence. Offer optional short choices. Ends this turn, call alone.',
      parameters: {
        type: 'object',
        properties: { question: text, options: { type: 'array', items: text, maxItems: 8 } },
        required: ['question'],
        additionalProperties: false,
      },
      validate: (v: any) =>
        short(v?.question) &&
        Object.keys(v).every((k) => ['question', 'options'].includes(k)) &&
        (v.options === undefined ||
          (Array.isArray(v.options) &&
            v.options.length <= 8 &&
            v.options.every(short) &&
            new Set(v.options).size === v.options.length)),
      execute: async (v) => ({ question: v.question, options: v.options ?? [] }),
      finish: (v) => v.question,
    },
    {
      name: 'submit_plan',
      exclusive: true,
      description:
        'Submit the full Markdown proposal for user review. Revisions replace the complete document. Ends this turn without executing. Call alone.',
      parameters: {
        type: 'object',
        properties: { title: text, markdown: { type: 'string', maxLength: 64000 } },
        required: ['title', 'markdown'],
        additionalProperties: false,
      },
      validate: (v: any) => short(v?.title) && validDocument(v.markdown) && Object.keys(v).length === 2,
      execute: async (v) => ({ title: v.title }),
      finish: (_, args) => args.markdown,
    },
  ];
}
