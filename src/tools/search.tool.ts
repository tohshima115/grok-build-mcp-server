import { z } from 'zod';
import { UnifiedTool } from './registry.js';
import {
  executeGrokCLI,
  resolveSearchOptions,
} from '../utils/grokExecutor.js';
import { EFFORT_LEVELS } from '../constants.js';

const QUERY_DESC =
  'Search query for web search. REQUIRED. Natural language or keywords. Grok searches the web (including X / Twitter) and synthesizes results.';
const SUMMARIZE_DESC =
  'Return a synthesized summary (default true) vs raw results.';
const MODEL_DESC =
  'Grok model id (optional). Defaults to GROK_SEARCH_MODEL, then GROK_MODEL, then the CLI default. A fast model such as grok-4.7-build-fast cuts search time noticeably.';
const EFFORT_DESC =
  'Reasoning effort (optional): low | medium | high | xhigh | max. Defaults to GROK_SEARCH_EFFORT, else low — higher effort mostly makes searches slower.';

/**
 * Turn a search query into the prompt grok receives. Shared with the async
 * `grok-start` tool so both paths search the same way.
 */
export function buildSearchPrompt(query: string, summarize = true): string {
  return summarize
    ? `Search the web for: "${query}". Summarize the findings concisely, with key facts, dates, and sources.`
    : `Search the web for: "${query}". Return the raw search results with sources.`;
}

const searchArgsSchema = z.object({
  query: z.string().min(1).describe(QUERY_DESC),
  summarize: z.boolean().default(true).describe(SUMMARIZE_DESC),
  model: z.string().optional().describe(MODEL_DESC),
  effort: z.enum(EFFORT_LEVELS).optional().describe(EFFORT_DESC),
});

export const searchTool: UnifiedTool = {
  name: 'web-search',
  description:
    'Search the web (including X / Twitter) via Grok and synthesize results. Usually finishes in 15-40s; if your client cancels tool calls at 60s, use grok-start with mode "search" instead.',
  zodSchema: searchArgsSchema,
  annotations: {
    title: 'Web Search (Grok)',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: QUERY_DESC },
      summarize: { type: 'boolean', default: true, description: SUMMARIZE_DESC },
      model: { type: 'string', description: MODEL_DESC },
      effort: {
        type: 'string',
        enum: [...EFFORT_LEVELS],
        description: EFFORT_DESC,
      },
    },
    required: ['query'],
  },
  prompt: { description: 'Search the web (incl. X) for real-time info via Grok.' },
  execute: async (args, onProgress, signal) => {
    const query = (args.query as string)?.trim();
    if (!query) {
      throw new Error('Please provide a search query');
    }
    const searchPrompt = buildSearchPrompt(query, args.summarize !== false);
    const opts = resolveSearchOptions(
      args.model as string | undefined,
      args.effort as string | undefined
    );

    const result = await executeGrokCLI(
      searchPrompt,
      { ...opts, signal },
      onProgress
    );
    return `Search results for "${query}":\n\n${result}`;
  },
};
