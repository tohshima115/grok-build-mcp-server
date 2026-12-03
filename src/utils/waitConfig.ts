/**
 * Transport mode and first-wait settings, read from the environment.
 *
 * Kept apart from http.ts so the tools can use them without an import cycle
 * (http.ts -> server.ts -> tools).
 */

import { JOBS } from '../constants.js';

function isTruthy(value: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test((value ?? '').trim());
}

/** HTTP mode when GROK_MCP_HTTP is truthy or GROK_MCP_PORT is set. */
export function httpModeRequested(): boolean {
  return (
    isTruthy(process.env.GROK_MCP_HTTP) ||
    (process.env.GROK_MCP_PORT ?? '').trim() !== ''
  );
}

/**
 * Seconds grok / web-search wait before handing back a job_id.
 * 0 (explicit opt-in only) means wait until grok finishes.
 */
export function syncWaitSeconds(): number {
  const raw = (process.env.GROK_SYNC_WAIT_SECONDS ?? '').trim();
  const n = raw === '' ? NaN : Number(raw);
  if (Number.isFinite(n) && n >= 0) return n;
  return httpModeRequested()
    ? JOBS.HTTP_SYNC_WAIT_SECONDS
    : JOBS.STDIO_SYNC_WAIT_SECONDS;
}

/** Sentence for tool descriptions, matching the wait actually in effect. */
export function syncWaitNote(): string {
  const secs = syncWaitSeconds();
  return secs === 0
    ? 'This server waits until the answer is ready (GROK_SYNC_WAIT_SECONDS=0).'
    : `If the answer takes longer than ~${secs}s (GROK_SYNC_WAIT_SECONDS), this returns a job_id instead; collect the answer with grok-result, calling it again until the job is done.`;
}
