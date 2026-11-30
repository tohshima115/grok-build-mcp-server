/**
 * Streamable HTTP mode.
 *
 * Runs the MCP Streamable HTTP transport statelessly: every POST /mcp gets a
 * fresh Server + transport, and no Mcp-Session-Id is issued. Nothing is lost
 * by that, because the only state that matters — background grok jobs — lives
 * in jobManager for the whole process, so a grok-result call on any later
 * request (even after the original connection dropped) finds its job.
 *
 * Endpoints:
 *   POST /mcp     MCP JSON-RPC (responses stream as SSE)
 *   GET  /health  liveness check, no auth, no details
 *
 * Auth: Cloudflare Access JWT only, and only when CF_ACCESS_TEAM_DOMAIN and
 * CF_ACCESS_AUD are set (see utils/cfAccess.ts). No app-specific API key.
 */

import { createServer, IncomingMessage, ServerResponse } from 'http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createMcpServer } from './server.js';
import { HTTP, CF_ACCESS } from './constants.js';
import { ServerConfig } from './types.js';
import { Logger } from './utils/logger.js';
import { cancelAllJobs } from './utils/jobManager.js';
import {
  AccessConfig,
  loadAccessConfig,
  verifyAccessToken,
} from './utils/cfAccess.js';

export interface HttpSettings {
  host: string;
  port: number;
}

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

export function resolveHttpSettings(): HttpSettings {
  const host = process.env.GROK_MCP_HOST?.trim() || HTTP.DEFAULT_HOST;
  const rawPort = (process.env.GROK_MCP_PORT ?? '').trim();
  const port = rawPort === '' ? HTTP.DEFAULT_PORT : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`GROK_MCP_PORT is not a valid port: ${rawPort}`);
  }
  return { host, port };
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function sendRpcError(
  res: ServerResponse,
  status: number,
  code: number,
  message: string,
  headers: Record<string, string> = {}
): void {
  sendJson(res, status, { jsonrpc: '2.0', error: { code, message }, id: null }, headers);
}

class BodyError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: number,
    message: string
  ) {
    super(message);
  }
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > HTTP.MAX_BODY_BYTES) {
      throw new BodyError(413, -32000, 'Request body too large');
    }
    chunks.push(buf);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BodyError(400, -32700, 'Parse error: Invalid JSON');
  }
}

async function handleMcpPost(
  req: IncomingMessage,
  res: ServerResponse,
  config: ServerConfig
): Promise<void> {
  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch (error) {
    if (error instanceof BodyError) {
      sendRpcError(res, error.status, error.code, error.message);
      return;
    }
    throw error;
  }

  const server = createMcpServer(config, {
    keepaliveWithoutProgressToken: true,
  });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  // Closing the transport aborts the request's handler signal. If that
  // happens while grok / web-search are still in their first wait, the job
  // is cancelled (the client never received its job_id). Jobs already handed
  // out keep running and stay collectable with grok-result.
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: ServerConfig,
  access: AccessConfig | null
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');

  if (url.pathname === HTTP.HEALTH_PATH) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      sendJson(res, 200, { status: 'ok' });
    } else {
      sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, HEAD' });
    }
    return;
  }

  if (url.pathname !== HTTP.MCP_PATH) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  if (access) {
    const header = req.headers[CF_ACCESS.JWT_HEADER];
    const token = Array.isArray(header) ? header[0] : header;
    const result = await verifyAccessToken(access, token);
    if (!result.ok) {
      Logger.warn(`Access denied: ${result.reason}`);
      sendRpcError(res, 403, -32001, 'Forbidden');
      return;
    }
    Logger.debug(`Access granted: ${result.email}`);
  }

  if (req.method !== 'POST') {
    // Stateless server: no standalone SSE stream (GET) and no sessions to
    // end (DELETE). The spec allows answering 405 here.
    sendRpcError(res, 405, -32000, 'Method not allowed', { Allow: 'POST' });
    return;
  }

  await handleMcpPost(req, res, config);
}

export async function startHttpServer(
  config: ServerConfig,
  settings: HttpSettings
): Promise<void> {
  const access = loadAccessConfig();

  const httpServer = createServer((req, res) => {
    handleRequest(req, res, config, access).catch((error) => {
      Logger.error('Unhandled HTTP error:', error);
      sendRpcError(res, 500, -32603, 'Internal server error');
    });
  });

  const shutdown = () => {
    Logger.debug('Shutting down HTTP server');
    cancelAllJobs();
    httpServer.close();
    // Open SSE responses would hold close() forever; jobs are already gone.
    httpServer.closeAllConnections();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(settings.port, settings.host, () => {
      httpServer.off('error', reject);
      resolve();
    });
  });

  const where = `http://${settings.host}:${settings.port}${HTTP.MCP_PATH}`;
  Logger.log(
    `${config.name} v${config.version} listening on ${where} (Cloudflare Access JWT check: ${access ? 'on' : 'off'})`
  );
  if (!access && !['127.0.0.1', 'localhost', '::1'].includes(settings.host)) {
    Logger.warn(
      `Listening on ${settings.host} without the Cloudflare Access check. Set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD, or bind to 127.0.0.1.`
    );
  }
}
