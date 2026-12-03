# grok-build-mcp-server

An [MCP](https://modelcontextprotocol.io) server that wraps the **xAI Grok Build CLI (`grok`)** so any MCP client (Claude Code, Claude Desktop, Codex, etc.) can query Grok through your local `grok` install.

Grok is particularly strong at **web research (incl. X/Twitter), direct critique / red-teaming, and code + analysis** — a useful counter-voice alongside other models.

## Why

`grok` runs headlessly (`grok -p "<prompt>" --output-format json`) and authenticates with your existing Grok login. This server exposes that headless mode as MCP tools — no extra API keys, it rides your existing Grok access. Responses are parsed from Grok's structured JSON output for robustness.

## Install

Requires [Grok Build](https://x.ai) (`grok`) installed and logged in:

```bash
grok -p "say pong"   # should print a response
```

### Register with Claude Code

```bash
claude mcp add grok-build -- npx -y @talabisaac/grok-build-mcp-server
```

Or add it manually:

```json
{
  "mcpServers": {
    "grok-build": {
      "command": "npx",
      "args": ["-y", "@talabisaac/grok-build-mcp-server"]
    }
  }
}
```

If `grok` is not on the spawned process's `PATH`, set its absolute path:

```json
{
  "mcpServers": {
    "grok-build": {
      "command": "npx",
      "args": ["-y", "@talabisaac/grok-build-mcp-server"],
      "env": { "GROK_CLI_PATH": "/home/you/.grok/bin/grok" }
    }
  }
}
```

## Tools

| Tool | Description | Args |
|------|-------------|------|
| `grok` | Query Grok (xAI) | `prompt` (required), `model`, `effort` |
| `web-search` | Web search incl. X/Twitter, Grok-synthesized | `query` (required), `summarize`, `model`, `effort` |
| `grok-result` | Collect an answer that was still running, waiting up to 50s per call | `job_id` (required), `wait_seconds` |
| `grok-cancel` | Cancel a still-running job and stop its `grok` process | `job_id` (required) |
| `ping` | Health check | `message` (optional) |
| `help` | List tools | — |

`effort` accepts: `low`, `medium`, `high`, `xhigh`, `max`. Include files in a prompt with the `@` prefix.

### Long-running queries and proxy / client timeouts

Grok answers often take 20–90 seconds, and higher `effort` takes longer. The Cloudflare MCP portal fails any upstream tool call after 60 seconds (not configurable), and some MCP clients cancel at about the same point (the Claude desktop app ignores `MCP_TOOL_TIMEOUT`, [anthropics/claude-code#63379](https://github.com/anthropics/claude-code/issues/63379)).

So `grok` and `web-search` run Grok as a background job and wait only a short time for it. If the answer is ready, it is returned directly. If not, the call returns a `job_id`; call `grok-result` with it, repeatedly, until the answer is ready. The default waits all stay under 60 seconds:

| Wait | HTTP mode | stdio mode |
|------|-----------|------------|
| First `grok` / `web-search` call (`GROK_SYNC_WAIT_SECONDS`) | 20s | 45s |
| `grok-result` default (`wait_seconds`) | 40s | 40s |
| `grok-result` maximum | 50s | 50s |

Jobs live in the server process, so a later `grok-result` finds the job even if an earlier `grok-result` request dropped. If the first call is cut off before it returns a `job_id`, the job is stopped, which is why the HTTP first wait is so short.

While a call waits, the server sends a progress notification (or, in HTTP mode without a progress token, a logging notification) every 25 seconds so the stream does not look idle. These do not extend the portal's 60-second limit.

Keep `GROK_SYNC_WAIT_SECONDS` well under 60 behind the portal. `GROK_SYNC_WAIT_SECONDS=0` always waits for the answer in one call; do not use it behind a proxy.

When a client cancels a call, the server stops the `grok` process instead of leaving it running.

### Read-only

This server is for research and advice, not for editing. Every call runs `grok -p` with `--permission-mode plan` and `--sandbox read-only` (override the profile with `GROK_SANDBOX`, empty string omits it). The sandbox is enforced on Linux (Landlock) and macOS; on Windows grok only prints a warning. In plan mode a headless run refuses any tool call that needs approval (for example a shell command outside grok's read-only list) and the turn stops; the server then returns an error naming the refused call instead of a partial answer.

grok runs in `GROK_WORKDIR`, or the directory the server was started in.

### HTTP mode

By default the server speaks stdio. Set `GROK_MCP_HTTP=1` or `GROK_MCP_PORT` to serve Streamable HTTP instead:

```bash
GROK_MCP_PORT=8791 GROK_WORKDIR=/srv/grok-scratch node dist/index.js
# MCP endpoint: http://127.0.0.1:8791/mcp   health: GET /health
```

The HTTP server is stateless (no `Mcp-Session-Id`). It asks for no API key of its own. When `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are both set, every `/mcp` request must carry a valid Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`) whose email is in `CF_ACCESS_ALLOWED_EMAILS`; otherwise it gets `403`. Without those two variables there is no check, so keep the default `127.0.0.1` binding.

### Background workflows are disabled

For research-style prompts ("research thoroughly ...") grok may start its `workflow` tool, which runs the research in the background and reports back later. A one-shot `grok -p` never receives that report: in our tests the call either returned only a "research in progress" note, or grok finished its answer and then kept the process alive waiting for the workflow. The server therefore passes `--disallowed-tools workflow`; grok then does the research inline and exits with the full answer (about 5 minutes for a deep `effort: high` question). Override with `GROK_DISALLOWED_TOOLS`.

### Speed

Measured on the same search prompt (3 runs each):

| effort | time |
|--------|------|
| low | 29–35s |
| medium | 45–91s |
| high | 53–64s |

`web-search` therefore defaults to `effort: low`. Override it per call with `effort` or globally with `GROK_SEARCH_EFFORT`.

## Environment

| Variable | Purpose |
|----------|---------|
| `GROK_CLI_PATH` | Absolute path to the `grok` binary (default: `grok` on PATH) |
| `GROK_MODEL` | Default model for all calls (default: the CLI's default) |
| `GROK_EFFORT` | Default effort for `grok` (default: the CLI's default) |
| `GROK_SEARCH_MODEL` | Default model for searches (default: `GROK_MODEL`) |
| `GROK_SEARCH_EFFORT` | Default effort for searches (default: `low`) |
| `GROK_SYNC_WAIT_SECONDS` | How long `grok` / `web-search` wait before returning a `job_id` (default: `20` in HTTP mode, `45` in stdio mode; `0` always waits for the answer) |
| `GROK_DISALLOWED_TOOLS` | Built-in grok tools to remove, comma-separated (default: `workflow`, see below; empty string allows all) |
| `GROK_SANDBOX` | grok sandbox profile (default: `read-only`; empty string omits `--sandbox`) |
| `GROK_WORKDIR` | Directory grok runs in (default: the server's startup directory) |
| `GROK_TIMEOUT_MS` | Kill a `grok` process after this many ms (default: `600000`, `0` disables) |
| `GROK_MCP_HTTP` | `1` serves Streamable HTTP instead of stdio |
| `GROK_MCP_HOST` | HTTP bind address (default: `127.0.0.1`) |
| `GROK_MCP_PORT` | HTTP port (default: `8791`); setting it also turns on HTTP mode |
| `CF_ACCESS_TEAM_DOMAIN` | Cloudflare Access team domain, e.g. `<team>.cloudflareaccess.com` (with `CF_ACCESS_AUD`, turns on the JWT check) |
| `CF_ACCESS_AUD` | Access application audience (AUD) tag |
| `CF_ACCESS_ALLOWED_EMAILS` | Comma-separated emails allowed through the JWT check (empty refuses everyone) |
| `GROK_MCP_DEBUG` | Set to any value to enable debug logging on stderr |

## License

MIT © Isaac Yoon / TripleA Lab
