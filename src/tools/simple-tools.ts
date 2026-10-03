import { z } from 'zod';
import { UnifiedTool } from './registry.js';

export const pingTool: UnifiedTool = {
  name: 'ping',
  description: 'Health check — echoes back an optional message.',
  zodSchema: z.object({ message: z.string().optional() }),
  annotations: {
    title: 'Ping',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'Optional message to echo back.' },
    },
  },
  execute: async (args) => {
    const message = args.message as string | undefined;
    return message ? `pong: ${message}` : 'pong';
  },
};

export const helpTool: UnifiedTool = {
  name: 'help',
  description: 'List the tools this server exposes and how to use them.',
  zodSchema: z.object({}),
  annotations: {
    title: 'Help',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: { type: 'object', properties: {} },
  execute: async () => {
    return [
      'Grok Build MCP Server — available tools:',
      '',
      '• grok        — Query Grok (xAI). Args: prompt (required), model, effort.',
      '• web-search  — Web search incl. X/Twitter, Grok-synthesized. Args: query (required), summarize, model, effort.',
      '• grok-start  — Start a grok query or search in the background; returns a job_id. Args: prompt (required), mode (ask|search), model, effort.',
      '• grok-result — Collect a grok-start job, waiting up to 50s per call. Args: job_id (required), wait_seconds.',
      '• grok-cancel — Cancel a running grok-start job. Args: job_id (required).',
      '• ping        — Health check. Args: message (optional).',
      '• help        — This message.',
      '',
      'If your client cancels tool calls at ~60s (e.g. the Claude desktop app), use grok-start + grok-result.',
      'Auth: uses your local grok login. Override the binary with GROK_CLI_PATH.',
    ].join('\n');
  },
};
