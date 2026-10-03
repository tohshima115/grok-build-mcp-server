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
| `grok-start` | Start a query or search in the background, returns a `job_id` | `prompt` (required), `mode` (`ask` \| `search`), `model`, `effort` |
| `grok-result` | Collect a `grok-start` job, waiting up to 50s per call | `job_id` (required), `wait_seconds` |
| `grok-cancel` | Cancel a running job and stop its `grok` process | `job_id` (required) |
| `ping` | Health check | `message` (optional) |
| `help` | List tools | — |

`effort` accepts: `low`, `medium`, `high`, `xhigh`, `max`. Include files in a prompt with the `@` prefix.

### Long-running queries and 60-second client timeouts

Grok answers often take 20–90 seconds, and higher `effort` takes longer. Some MCP clients cancel any tool call after about 60 seconds no matter what; the Claude desktop app does this and ignores `MCP_TOOL_TIMEOUT` ([anthropics/claude-code#63379](https://github.com/anthropics/claude-code/issues/63379)).

For those clients use the job tools: `grok-start` returns immediately, and `grok-result` waits at most 50 seconds per call, so no single request hits the limit. Call `grok-result` again while it reports the job as still running.

When a client cancels a call, the server now stops the `grok` process instead of leaving it running.

### Speed

Measured on the same search prompt (3 runs each):

| effort | time |
|--------|------|
| low | 29–35s |
| medium | 45–91s |
| high | 53–64s |

`web-search` and `grok-start` with `mode: "search"` therefore default to `effort: low`. A fast model such as `grok-4.7-build-fast` cuts search time further (about 21s vs 31–40s in our tests); set it with `GROK_SEARCH_MODEL`.

## Environment

| Variable | Purpose |
|----------|---------|
| `GROK_CLI_PATH` | Absolute path to the `grok` binary (default: `grok` on PATH) |
| `GROK_MODEL` | Default model for all calls (default: the CLI's default) |
| `GROK_EFFORT` | Default effort for `grok` / `grok-start` in `ask` mode (default: the CLI's default) |
| `GROK_SEARCH_MODEL` | Default model for searches (default: `GROK_MODEL`) |
| `GROK_SEARCH_EFFORT` | Default effort for searches (default: `low`) |
| `GROK_TIMEOUT_MS` | Kill a `grok` process after this many ms (default: `600000`, `0` disables) |
| `GROK_MCP_DEBUG` | Set to any value to enable debug logging on stderr |

## License

MIT © Isaac Yoon / TripleA Lab
