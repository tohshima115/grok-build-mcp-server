/**
 * Constants for the Grok Build MCP Server
 */

export { ToolArguments } from './types.js';

// Logging prefix (stderr only — stdout is the MCP JSON-RPC channel)
export const LOG_PREFIX = '[GROK]';

export const ERROR_MESSAGES = {
  NO_PROMPT_PROVIDED:
    "Please provide a prompt. Use @path to include files (e.g. '@src/app.ts explain the auth flow') or just ask a question.",
  CLI_NOT_FOUND:
    "Grok CLI ('grok') not found on PATH. Install Grok Build (https://x.ai) or set the GROK_CLI_PATH environment variable to its absolute path.",
} as const;

export const STATUS_MESSAGES = {
  GROK_RESPONSE: 'Grok response:',
} as const;

export const PROTOCOL = {
  NOTIFICATIONS: {
    PROGRESS: 'notifications/progress',
    MESSAGE: 'notifications/message',
  },
  // Progress / keepalive cadence while a tool call waits. Keeps the stream
  // from looking idle; it does not extend the Cloudflare MCP portal's hard
  // 60s limit per tool call, which the waits in JOBS have to fit under.
  KEEPALIVE_INTERVAL: 25000,
} as const;

// CLI constants — grok headless one-shot interface
export const CLI = {
  COMMANDS: {
    GROK: 'grok',
  },
  FLAGS: {
    PRINT: '-p',
    OUTPUT_FORMAT: '--output-format',
    MODEL: '-m',
    EFFORT: '--effort',
    DISALLOWED_TOOLS: '--disallowed-tools',
    PERMISSION_MODE: '--permission-mode',
    SANDBOX: '--sandbox',
  },
  OUTPUT_JSON: 'json',
  // This server is for research and advice, never for editing files: grok
  // runs in plan mode, so it does not change anything on its own.
  PERMISSION_MODE_PLAN: 'plan',
} as const;

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

// Defaults, each overridable via the environment variable named in the comment.
export const DEFAULTS = {
  // GROK_TIMEOUT_MS — hard limit for one grok process (0 disables)
  TIMEOUT_MS: 10 * 60 * 1000,
  // GROK_SEARCH_EFFORT — web search needs fast lookups more than deep reasoning
  SEARCH_EFFORT: 'low',
  // GROK_DISALLOWED_TOOLS — grok's `workflow` tool starts research in the
  // background and reports back later, which a one-shot `grok -p` never
  // receives: the call either returns only an "in progress" note or the
  // process lingers until the workflow ends. Without it grok researches
  // inline and exits with the full answer.
  DISALLOWED_TOOLS: 'workflow',
  // GROK_SANDBOX — grok's OS-level sandbox profile (read everywhere, write
  // only ~/.grok and temp dirs, no child-process network on Linux). Empty
  // string omits the flag. Not enforced on Windows (grok only warns).
  SANDBOX: 'read-only',
} as const;

// Background jobs behind grok / web-search, collected with grok-result.
export const JOBS = {
  // The Cloudflare MCP portal fails any upstream tool call after 60s (not
  // configurable, not extended by progress notifications), and several MCP
  // clients use the same limit. Every default wait stays below it; longer
  // answers hand back a job_id instead.
  // GROK_SYNC_WAIT_SECONDS — how long grok / web-search wait before handing
  // back a job_id (0 waits until grok finishes; never use that behind a proxy).
  // HTTP is shorter: if the portal cuts the first call, the job is killed and
  // the client never learns its job_id.
  HTTP_SYNC_WAIT_SECONDS: 20,
  STDIO_SYNC_WAIT_SECONDS: 45,
  // grok-result wait_seconds, both modes
  DEFAULT_WAIT_SECONDS: 40,
  MAX_WAIT_SECONDS: 50,
  // Finished jobs are dropped after this long
  RETENTION_MS: 30 * 60 * 1000,
} as const;

// Streamable HTTP mode (GROK_MCP_HTTP=1 or GROK_MCP_PORT set).
export const HTTP = {
  // GROK_MCP_HOST
  DEFAULT_HOST: '127.0.0.1',
  // GROK_MCP_PORT
  DEFAULT_PORT: 8791,
  MCP_PATH: '/mcp',
  HEALTH_PATH: '/health',
  MAX_BODY_BYTES: 4 * 1024 * 1024,
} as const;

// Cloudflare Access JWT check (only when CF_ACCESS_TEAM_DOMAIN and
// CF_ACCESS_AUD are both set).
export const CF_ACCESS = {
  JWT_HEADER: 'cf-access-jwt-assertion',
  CERTS_PATH: '/cdn-cgi/access/certs',
  CERTS_TTL_MS: 60 * 60 * 1000,
  // Minimum gap between refetches triggered by an unknown key id
  CERTS_REFETCH_MIN_MS: 60 * 1000,
  CERTS_FETCH_TIMEOUT_MS: 10 * 1000,
  CLOCK_SKEW_SECONDS: 60,
} as const;
