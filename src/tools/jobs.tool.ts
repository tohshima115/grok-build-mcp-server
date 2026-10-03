import { z } from 'zod';
import { UnifiedTool } from './registry.js';
import {
  executeGrokCLI,
  resolveAskOptions,
  resolveSearchOptions,
} from '../utils/grokExecutor.js';
import {
  Job,
  cancelJob,
  elapsedSeconds,
  getJob,
  startJob,
  waitForJob,
} from '../utils/jobManager.js';
import { buildSearchPrompt } from './search.tool.js';
import {
  EFFORT_LEVELS,
  ERROR_MESSAGES,
  JOBS,
  STATUS_MESSAGES,
} from '../constants.js';

const PROMPT_DESC =
  "The question or task for Grok (mode 'ask'), or the search query (mode 'search'). REQUIRED. Use @ prefix to include files.";
const MODE_DESC =
  "'ask' (default) works like the grok tool; 'search' works like the web-search tool, including its faster model/effort defaults.";
const MODEL_DESC = 'Grok model id (optional). Same defaults as grok / web-search.';
const EFFORT_DESC =
  'Reasoning effort (optional): low | medium | high | xhigh | max. Same defaults as grok / web-search.';
const JOB_ID_DESC = 'The job_id returned by grok-start. REQUIRED.';
const WAIT_DESC = `Seconds to wait for the job to finish before returning (0-${JOBS.MAX_WAIT_SECONDS}, default ${JOBS.DEFAULT_WAIT_SECONDS}).`;

const UNKNOWN_JOB =
  'Unknown job_id. Jobs are kept for 30 minutes after they finish and are lost when the MCP server restarts.';

function requireJob(id: string): Job {
  const job = getJob(id);
  if (!job) throw new Error(UNKNOWN_JOB);
  return job;
}

/** Render a job's state, or throw if it failed so the call is marked isError. */
function formatJob(job: Job): string {
  const secs = elapsedSeconds(job);
  switch (job.status) {
    case 'running':
      return `Job ${job.id} is still running (${secs}s elapsed). Call grok-result again with the same job_id.`;
    case 'completed':
      return `Job ${job.id} completed in ${secs}s.\n${STATUS_MESSAGES.GROK_RESPONSE}\n${job.result}`;
    case 'cancelled':
      throw new Error(`Job ${job.id} was cancelled after ${secs}s.`);
    case 'failed':
      throw new Error(`Job ${job.id} failed after ${secs}s: ${job.error}`);
  }
}

const startArgsSchema = z.object({
  prompt: z.string().min(1).describe(PROMPT_DESC),
  mode: z.enum(['ask', 'search']).default('ask').describe(MODE_DESC),
  model: z.string().optional().describe(MODEL_DESC),
  effort: z.enum(EFFORT_LEVELS).optional().describe(EFFORT_DESC),
});

export const grokStartTool: UnifiedTool = {
  name: 'grok-start',
  description:
    'Start a Grok query or web search in the background and return a job_id immediately. Then call grok-result to collect the answer. Use this instead of grok / web-search when your client cancels tool calls after ~60s (e.g. the Claude desktop app) or for slow, high-effort queries.',
  zodSchema: startArgsSchema,
  annotations: {
    title: 'Start Grok Job',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: PROMPT_DESC },
      mode: {
        type: 'string',
        enum: ['ask', 'search'],
        default: 'ask',
        description: MODE_DESC,
      },
      model: { type: 'string', description: MODEL_DESC },
      effort: {
        type: 'string',
        enum: [...EFFORT_LEVELS],
        description: EFFORT_DESC,
      },
    },
    required: ['prompt'],
  },
  execute: async (args) => {
    const prompt = (args.prompt as string)?.trim();
    if (!prompt) {
      throw new Error(ERROR_MESSAGES.NO_PROMPT_PROVIDED);
    }
    const model = args.model as string | undefined;
    const effort = args.effort as string | undefined;
    const isSearch = args.mode === 'search';

    const grokPrompt = isSearch ? buildSearchPrompt(prompt) : prompt;
    const opts = isSearch
      ? resolveSearchOptions(model, effort)
      : resolveAskOptions(model, effort);

    const job = startJob(`${args.mode}: ${prompt.slice(0, 80)}`, (signal) =>
      executeGrokCLI(grokPrompt, { ...opts, signal })
    );

    return [
      `Started job ${job.id} (${isSearch ? 'web search' : 'grok query'}).`,
      `Call grok-result with job_id "${job.id}" to collect the answer; each call waits up to ${JOBS.MAX_WAIT_SECONDS}s.`,
    ].join('\n');
  },
};

const resultArgsSchema = z.object({
  job_id: z.string().min(1).describe(JOB_ID_DESC),
  wait_seconds: z
    .number()
    .min(0)
    .max(JOBS.MAX_WAIT_SECONDS)
    .default(JOBS.DEFAULT_WAIT_SECONDS)
    .describe(WAIT_DESC),
});

export const grokResultTool: UnifiedTool = {
  name: 'grok-result',
  description:
    'Get the result of a job started with grok-start. Waits up to wait_seconds for it to finish; if it is still running, call again with the same job_id.',
  zodSchema: resultArgsSchema,
  annotations: {
    title: 'Get Grok Job Result',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    type: 'object',
    properties: {
      job_id: { type: 'string', description: JOB_ID_DESC },
      wait_seconds: {
        type: 'number',
        minimum: 0,
        maximum: JOBS.MAX_WAIT_SECONDS,
        default: JOBS.DEFAULT_WAIT_SECONDS,
        description: WAIT_DESC,
      },
    },
    required: ['job_id'],
  },
  execute: async (args, _onProgress, signal) => {
    const job = requireJob(args.job_id as string);
    const waitMs = (args.wait_seconds as number) * 1000;
    return formatJob(await waitForJob(job, waitMs, signal));
  },
};

const cancelArgsSchema = z.object({
  job_id: z.string().min(1).describe(JOB_ID_DESC),
});

export const grokCancelTool: UnifiedTool = {
  name: 'grok-cancel',
  description: 'Cancel a running grok-start job and stop its grok process.',
  zodSchema: cancelArgsSchema,
  annotations: {
    title: 'Cancel Grok Job',
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  inputSchema: {
    type: 'object',
    properties: {
      job_id: { type: 'string', description: JOB_ID_DESC },
    },
    required: ['job_id'],
  },
  execute: async (args) => {
    const job = requireJob(args.job_id as string);
    if (job.status !== 'running') {
      return `Job ${job.id} already ${job.status}.`;
    }
    cancelJob(job);
    await waitForJob(job, 5000);
    return `Job ${job.id} ${job.status === 'running' ? 'is being cancelled' : job.status}.`;
  },
};
