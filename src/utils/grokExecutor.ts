import { statSync } from 'fs';
import { resolve } from 'path';
import { executeCommand } from './commandExecutor.js';
import { CLI, DEFAULTS } from '../constants.js';

// Fixed when the module loads, i.e. at server start: later process.chdir()
// calls do not move where grok runs.
const STARTUP_CWD = process.cwd();

export interface GrokOptions {
  model?: string;
  effort?: string;
  signal?: AbortSignal;
}

/**
 * Resolve the grok binary. Defaults to `grok` on PATH; override with
 * GROK_CLI_PATH for non-standard installs (e.g. ~/.grok/bin/grok not on PATH).
 */
function grokCommand(): string {
  return process.env.GROK_CLI_PATH || CLI.COMMANDS.GROK;
}

function timeoutMs(): number {
  const raw = process.env.GROK_TIMEOUT_MS;
  if (raw === undefined || raw === '') return DEFAULTS.TIMEOUT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULTS.TIMEOUT_MS;
}

/** Comma-separated built-in grok tools to remove; empty string allows all. */
function disallowedTools(): string {
  return process.env.GROK_DISALLOWED_TOOLS ?? DEFAULTS.DISALLOWED_TOOLS;
}

/** Sandbox profile passed to grok; empty string omits --sandbox. */
export function sandboxProfile(): string {
  return process.env.GROK_SANDBOX ?? DEFAULTS.SANDBOX;
}

/**
 * Directory grok runs in: GROK_WORKDIR if set, else the cwd the server was
 * started in. On the VM this is an empty scratch folder.
 */
export function grokWorkdir(): string {
  const configured = process.env.GROK_WORKDIR;
  return configured ? resolve(configured) : STARTUP_CWD;
}

/**
 * Fail at startup, with a clear message, when GROK_WORKDIR does not point at
 * a directory — otherwise every call would fail with a confusing spawn error.
 */
export function assertWorkdir(): void {
  const dir = grokWorkdir();
  let isDir = false;
  try {
    isDir = statSync(dir).isDirectory();
  } catch {
    /* reported below */
  }
  if (!isDir) {
    throw new Error(`GROK_WORKDIR is not a directory: ${dir}`);
  }
}

/**
 * Model / effort for a general `grok` query: explicit args win, then
 * GROK_MODEL / GROK_EFFORT, then the grok CLI's own configuration.
 */
export function resolveAskOptions(model?: string, effort?: string) {
  return {
    model: model || process.env.GROK_MODEL || undefined,
    effort: effort || process.env.GROK_EFFORT || undefined,
  };
}

/**
 * Model / effort for a web search: explicit args win, then
 * GROK_SEARCH_MODEL / GROK_SEARCH_EFFORT, then GROK_MODEL, and effort
 * falls back to `low` — deeper reasoning mostly makes searches slower.
 */
export function resolveSearchOptions(model?: string, effort?: string) {
  return {
    model:
      model ||
      process.env.GROK_SEARCH_MODEL ||
      process.env.GROK_MODEL ||
      undefined,
    effort: effort || process.env.GROK_SEARCH_EFFORT || DEFAULTS.SEARCH_EFFORT,
  };
}

/**
 * Extract the response text from grok's `--output-format json` payload.
 * Falls back gracefully to the raw output if it is not the expected shape.
 */
interface GrokOutput {
  text: string;
  stopReason?: string;
}

function parseOutput(raw: string): GrokOutput {
  const trimmed = raw.trim();
  if (!trimmed) return { text: trimmed };

  const fromJson = (p: unknown): GrokOutput | undefined => {
    const o = p as { text?: unknown; stopReason?: unknown } | null;
    if (!o || typeof o.text !== 'string') return undefined;
    return {
      text: o.text,
      stopReason: typeof o.stopReason === 'string' ? o.stopReason : undefined,
    };
  };

  // Primary: a single JSON object { text, stopReason, ... }
  try {
    const parsed = fromJson(JSON.parse(trimmed));
    if (parsed) return parsed;
  } catch {
    // Secondary: streaming-json — scan lines from the end for the final {text}
    const lines = trimmed.split('\n').filter((l) => l.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const parsed = fromJson(JSON.parse(lines[i]));
        if (parsed) return parsed;
      } catch {
        /* not JSON, keep scanning */
      }
    }
  }
  return { text: trimmed };
}

/**
 * grok exits 0 even when the turn did not finish. The usual cause here: in
 * plan mode a headless run refuses any tool call that needs approval (e.g. a
 * shell command not on grok's read-only list), and the turn ends as
 * `cancelled` with only a partial answer. Report that as an error instead of
 * passing the fragment off as the answer.
 */
function checkFinished(output: GrokOutput, stderr: string): string {
  const reason = output.stopReason;
  if (!reason || reason === 'end_turn') return output.text;

  const refused = stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('permission required:'));
  const parts = [`Grok stopped before finishing (stopReason: ${reason}).`];
  if (refused.length) {
    parts.push(
      `${refused.join(' ')} — this server runs grok read-only (plan mode), so tools that need approval are refused. Ask again in a way that does not need them (e.g. "answer without running shell commands").`
    );
  }
  if (output.text.trim()) {
    parts.push(`Partial answer: ${output.text.trim()}`);
  }
  throw new Error(parts.join('\n'));
}

/**
 * Run a single-turn grok prompt headlessly and return the response text.
 * Uses `grok -p "<prompt>" --output-format json` for robust parsing.
 */
export async function executeGrokCLI(
  prompt: string,
  opts: GrokOptions = {},
  onProgress?: (newOutput: string) => void
): Promise<string> {
  const args: string[] = [];

  if (opts.model) {
    args.push(CLI.FLAGS.MODEL, opts.model);
  }
  if (opts.effort) {
    args.push(CLI.FLAGS.EFFORT, opts.effort);
  }
  // Read-only by design: plan mode plus the read-only sandbox profile.
  args.push(CLI.FLAGS.PERMISSION_MODE, CLI.PERMISSION_MODE_PLAN);
  const sandbox = sandboxProfile();
  if (sandbox) {
    args.push(CLI.FLAGS.SANDBOX, sandbox);
  }
  const disallowed = disallowedTools();
  if (disallowed) {
    args.push(CLI.FLAGS.DISALLOWED_TOOLS, disallowed);
  }
  args.push(CLI.FLAGS.OUTPUT_FORMAT, CLI.OUTPUT_JSON);

  // -p must come last; its value is the prompt.
  args.push(CLI.FLAGS.PRINT, prompt);

  let stderr = '';
  const raw = await executeCommand(grokCommand(), args, onProgress, {
    signal: opts.signal,
    timeoutMs: timeoutMs(),
    cwd: grokWorkdir(),
    onStderr: (chunk) => {
      stderr += chunk;
    },
  });
  return checkFinished(parseOutput(raw), stderr);
}
