import { z } from 'zod';
import { UnifiedTool } from './registry.js';
import { executeGrokCLI, resolveAskOptions } from '../utils/grokExecutor.js';
import {
  EFFORT_LEVELS,
  ERROR_MESSAGES,
  STATUS_MESSAGES,
} from '../constants.js';

const PROMPT_DESC =
  "The question or task for Grok. REQUIRED. Use @ prefix to include files (e.g. '@src/app.ts explain the auth flow'). Grok is especially strong at web research, direct critique / red-teaming, and code + analysis.";
const MODEL_DESC =
  'Grok model id to use (optional). Defaults to GROK_MODEL, else the CLI default.';
const EFFORT_DESC =
  'Reasoning effort level (optional): low | medium | high | xhigh | max. Defaults to GROK_EFFORT, else the CLI default. Higher effort is noticeably slower (high often exceeds 60s).';

const askGrokArgsSchema = z.object({
  prompt: z.string().min(1).describe(PROMPT_DESC),
  model: z.string().optional().describe(MODEL_DESC),
  effort: z.enum(EFFORT_LEVELS).optional().describe(EFFORT_DESC),
});

export const askGrokTool: UnifiedTool = {
  name: 'grok',
  description:
    'Query xAI Grok (the Grok Build CLI) — strong at web research, direct critique / red-teaming, and code + analysis. Use @path to include files in the prompt. Answers can take over a minute; if your client cancels tool calls at 60s, use grok-start / grok-result instead.',
  zodSchema: askGrokArgsSchema,
  annotations: {
    title: 'Query Grok (xAI)',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: PROMPT_DESC },
      model: { type: 'string', description: MODEL_DESC },
      effort: {
        type: 'string',
        enum: [...EFFORT_LEVELS],
        description: EFFORT_DESC,
      },
    },
    required: ['prompt'],
  },
  prompt: { description: 'Query Grok AI with optional model and effort level.' },
  execute: async (args, onProgress, signal) => {
    const prompt = (args.prompt as string)?.trim();
    if (!prompt) {
      throw new Error(ERROR_MESSAGES.NO_PROMPT_PROVIDED);
    }
    const opts = resolveAskOptions(
      args.model as string | undefined,
      args.effort as string | undefined
    );
    const result = await executeGrokCLI(
      prompt,
      { ...opts, signal },
      onProgress
    );
    return `${STATUS_MESSAGES.GROK_RESPONSE}\n${result}`;
  },
};
