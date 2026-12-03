import { z } from 'zod';
import { UnifiedTool } from './registry.js';
import { JOBS } from '../constants.js';
import { syncWaitNote } from '../utils/waitConfig.js';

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
      `• grok-result — Collect an answer that was still running, waiting ${JOBS.DEFAULT_WAIT_SECONDS}s per call by default (at most ${JOBS.MAX_WAIT_SECONDS}s). Args: job_id (required), wait_seconds.`,
      '• grok-cancel — Cancel a still-running job. Args: job_id (required).',
      '• ping        — Health check. Args: message (optional).',
      '• help        — This message.',
      '',
      `grok and web-search: ${syncWaitNote()}`,
      'The default waits stay under the 60s tool-call limit of the Cloudflare MCP portal and of many MCP clients.',
      'Grok runs read-only: --permission-mode plan and the read-only sandbox profile (GROK_SANDBOX). It is for research and advice, not for editing files.',
      'Auth: uses the grok login of the machine running this server. Override the binary with GROK_CLI_PATH.',
    ].join('\n');
  },
};
