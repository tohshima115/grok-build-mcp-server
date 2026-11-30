/**
 * Grok Build MCP Server implementation.
 *
 * createMcpServer() builds one MCP Server with all handlers. stdio mode uses a
 * single instance for the process; HTTP mode (see http.ts) builds one per
 * request, since it runs the Streamable HTTP transport statelessly. Background
 * jobs live in jobManager, outside any Server, so they survive the request
 * that started them.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ServerNotification,
  Tool,
  Prompt,
} from '@modelcontextprotocol/sdk/types.js';
import { Logger } from './utils/logger.js';
import { PROTOCOL } from './constants.js';
import { ServerConfig, ToolArguments } from './types.js';
import { handleError } from './errors.js';
import { cancelAllJobs } from './utils/jobManager.js';
import {
  getToolDefinitions,
  getPromptDefinitions,
  executeTool,
  toolExists,
  getPromptMessage,
} from './tools/index.js';

type ProgressToken = string | number;
type SendNotification = (notification: ServerNotification) => Promise<void>;

export interface McpServerOptions {
  /**
   * When the client sent no progressToken, still send a logging notification
   * every KEEPALIVE_INTERVAL so a proxy (Cloudflare) never sees an idle
   * response stream. Used in HTTP mode.
   */
  keepaliveWithoutProgressToken?: boolean;
}

/** Keepalive state for one in-flight tool call. */
interface ProgressState {
  operationName: string;
  progressToken?: ProgressToken;
  latestOutput: string;
  startedAt: number;
  interval?: NodeJS.Timeout;
  send: SendNotification;
}

/**
 * Notifications go through the request's own sendNotification, which tags
 * them with the request id: over Streamable HTTP that puts them on the same
 * response stream as the result (a stateless server has no other stream).
 */
async function notify(
  state: ProgressState,
  notification: ServerNotification
): Promise<void> {
  try {
    await state.send(notification);
  } catch (error) {
    Logger.debug('Failed to send notification:', error);
  }
}

function sendProgress(
  state: ProgressState,
  progress: number,
  total?: number,
  message?: string
): Promise<void> {
  if (state.progressToken === undefined) return Promise.resolve();
  const params: {
    progressToken: ProgressToken;
    progress: number;
    total?: number;
    message?: string;
  } = { progressToken: state.progressToken, progress };
  if (total !== undefined) params.total = total;
  if (message) params.message = message;
  return notify(state, {
    method: PROTOCOL.NOTIFICATIONS.PROGRESS,
    params,
  } as ServerNotification);
}

function startProgressUpdates(
  operationName: string,
  progressToken: ProgressToken | undefined,
  send: SendNotification,
  keepaliveWithoutToken: boolean
): ProgressState {
  const state: ProgressState = {
    operationName,
    progressToken,
    latestOutput: '',
    startedAt: Date.now(),
    send,
  };

  if (progressToken !== undefined) {
    let progress = 0;
    void sendProgress(state, 0, undefined, `Starting ${operationName}`);
    state.interval = setInterval(() => {
      progress += 1;
      const preview = state.latestOutput.slice(-150).trim();
      const message = preview
        ? `Grok is working on ${operationName}...\nOutput: ...${preview}`
        : `Grok is working on ${operationName}...`;
      void sendProgress(state, progress, undefined, message);
    }, PROTOCOL.KEEPALIVE_INTERVAL);
  } else if (keepaliveWithoutToken) {
    state.interval = setInterval(() => {
      const secs = Math.round((Date.now() - state.startedAt) / 1000);
      void notify(state, {
        method: PROTOCOL.NOTIFICATIONS.MESSAGE,
        params: {
          level: 'info',
          logger: 'grok-build',
          data: `${operationName} still running (${secs}s)`,
        },
      } as ServerNotification);
    }, PROTOCOL.KEEPALIVE_INTERVAL);
  }

  return state;
}

/** Stop the keepalive; the final progress is sent before the result. */
async function stopProgressUpdates(
  state: ProgressState,
  success: boolean
): Promise<void> {
  if (state.interval) clearInterval(state.interval);
  await sendProgress(
    state,
    100,
    100,
    success
      ? `${state.operationName} completed successfully`
      : `${state.operationName} failed`
  );
}

export function createMcpServer(
  config: ServerConfig,
  options: McpServerOptions = {}
): Server {
  const server = new Server(
    { name: config.name, version: config.version },
    { capabilities: { tools: {}, prompts: {}, logging: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: getToolDefinitions() as unknown as Tool[] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const toolName = request.params.name;

    if (!toolExists(toolName)) {
      throw new Error(`Unknown tool: ${toolName}`);
    }

    const progressToken = (
      request.params as { _meta?: { progressToken?: ProgressToken } }
    )._meta?.progressToken;
    const progress = startProgressUpdates(
      toolName,
      progressToken,
      extra.sendNotification,
      options.keepaliveWithoutProgressToken ?? false
    );

    try {
      const args: ToolArguments =
        (request.params.arguments as ToolArguments) || {};
      Logger.toolInvocation(toolName, request.params.arguments);

      // extra.signal aborts when the client cancels or times out the
      // request; tools use it to stop the grok process instead of
      // leaving it running in the background.
      const result = await executeTool(
        toolName,
        args,
        (newOutput) => {
          progress.latestOutput = newOutput;
        },
        extra.signal
      );

      await stopProgressUpdates(progress, true);
      return { content: [{ type: 'text', text: result }], isError: false };
    } catch (error) {
      await stopProgressUpdates(progress, false);
      Logger.error(`Error in tool '${toolName}':`, error);
      return {
        content: [{ type: 'text', text: handleError(error, toolName) }],
        isError: true,
      };
    }
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => {
    return { prompts: getPromptDefinitions() as unknown as Prompt[] };
  });

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const promptName = request.params.name;
    const args = request.params.arguments || {};
    const promptMessage = getPromptMessage(promptName, args);

    if (!promptMessage) {
      throw new Error(`Unknown prompt: ${promptName}`);
    }

    return {
      messages: [
        {
          role: 'user' as const,
          content: { type: 'text' as const, text: promptMessage },
        },
      ],
    };
  });

  return server;
}

/** stdio mode: one Server for the life of the process. */
export class GrokMcpServer {
  private readonly server: Server;
  private readonly config: ServerConfig;

  constructor(config: ServerConfig) {
    this.config = config;
    this.server = createMcpServer(config);
  }

  async start(): Promise<void> {
    Logger.debug(`Starting ${this.config.name} v${this.config.version}`);
    const transport = new StdioServerTransport();
    // Background jobs outlive the request that started them; make sure their
    // grok processes do not outlive the server (children are not killed with
    // their parent on Windows).
    this.server.onclose = () => {
      cancelAllJobs();
      process.exit(0);
    };
    process.stdin.on('end', () => this.server.close());
    await this.server.connect(transport);
    Logger.debug(`${this.config.name} listening on stdio`);
  }
}
