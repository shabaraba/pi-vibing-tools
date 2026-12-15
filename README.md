# pi-vibing-tools

A [Pi](https://pi.dev) package with the tools vibing.nvim used to bundle in its own Pi extension: `web_fetch`, `web_search`, `todo_write` and `task`.

Pi 1.9.0 is the version this package is checked against. Pi loads the TypeScript sources directly, so there is no build step and nothing to compile after install. The package has no runtime dependencies.

## Install

```bash
pi install git:github.com/shabaraba/pi-vibing-tools@v0.1.0
```

Or add a pinned entry to the `packages` array in `~/.pi/agent/settings.json`:

```json
{
  "packages": ["git:github.com/shabaraba/pi-vibing-tools@v0.1.0"]
}
```

Pin a tag (`@v0.1.0`) rather than a branch. A git tag is not moved by `pi update`, while a branch would be re-fetched.

## Tools

| Tool | What it does |
| --- | --- |
| `web_fetch` | Fetches a URL and returns readable text. HTML is converted to text; other content types are returned as-is. HTTP is upgraded to HTTPS except on loopback, cross-host redirects are reported instead of followed, results are truncated and cached for 15 minutes. |
| `web_search` | Searches the web through Brave, Tavily or a self-hosted SearXNG instance. Returns ranked titles, URLs and snippets, and applies `allowed_domains` / `blocked_domains` locally. Registered only when a provider is configured. |
| `todo_write` | Replaces the session task list with a complete list of items. Each item has `content`, `status` (`pending`, `in_progress`, `completed`) and `activeForm`. |
| `task` | Runs a child `pi` process in a separate context and returns its final answer. Subagent types are `general` (full tool set) and `explore` (read-only tools plus the web tools). |

## Configuration

### Web fetch

| Variable | Default | Meaning |
| --- | --- | --- |
| `PI_VIBING_WEB_FETCH_MAX_CHARS` | `51200` | Maximum characters returned from a page. |
| `PI_VIBING_WEB_FETCH_TIMEOUT_MS` | `30000` | Deadline for the whole fetch, including same-host redirects. |

### Web search

`PI_VIBING_WEB_SEARCH` chooses the backend: `auto`, `off`, `brave`, `tavily` or `searxng`. The default is `auto`, which uses the first configured credential in this order: Brave, Tavily, SearXNG.

Credentials stay in the environment:

| Provider | Credential | Notes |
| --- | --- | --- |
| `brave` | `BRAVE_SEARCH_API_KEY` | Free tier; a plain web index. |
| `tavily` | `TAVILY_API_KEY` | Free tier; summarisation-oriented. |
| `searxng` | `SEARXNG_URL` | Self-hosted; requires `format=json` to be enabled. |

With no credential and `auto`, `web_search` is not registered at all. A named provider without its credential is also not registered, and `off` keeps it unregistered even when a credential exists. An absent tool is a fact the model can plan around; a tool that fails on every call gets retried.

### Legacy names

When a package-owned variable is unset or empty, the vibing.nvim name is used instead:

| Package-owned | Fallback |
| --- | --- |
| `PI_VIBING_WEB_SEARCH` | `VIBING_PI_WEB_SEARCH` |
| `PI_VIBING_WEB_FETCH_MAX_CHARS` | `VIBING_PI_WEB_FETCH_MAX_CHARS` |
| `PI_VIBING_WEB_FETCH_TIMEOUT_MS` | `VIBING_PI_WEB_FETCH_TIMEOUT_MS` |

This lets a vibing.nvim version that still sets the old names keep working.

## The vibing.nvim contract

The tools vibing.nvim's permission rules apply to are `web_fetch`, `web_search`, `todo_write` and `task`. When this package runs inside vibing.nvim, Pi's `tool_call` hook covers these names like any other tool, so the existing rules keep working even though the tools now come from a separate extension.

Every tool is registered only if `getAllTools()` does not already contain its name. Registration runs on `session_start`, which is the first point at which Pi exposes `getAllTools()`; calling it while the extension module loads throws. vibing.nvim's own extension is loaded with `--extension`, which runs before installed packages, so during the transition vibing.nvim registers the overlapping names first and this package stays out of the way. Once vibing.nvim stops registering them, this package provides them instead.

### Task variables

| Variable | Set by | Meaning |
| --- | --- | --- |
| `VIBING_PI_BRIDGE` | vibing.nvim | When set, `task` starts the child with `--extension "$VIBING_PI_BRIDGE"`, so the child stays behind vibing.nvim's permission gate. |
| `VIBING_PI_BIN` | user | The child binary. Defaults to `pi`. |
| `VIBING_PI_SUBAGENT` | this package | Set to `1` in the child. This package then skips `todo_write` and `task`, so a subagent cannot nest further subagents. The child also gets an empty `VIBING_PI_MCP_SERVERS`. |

`explore` children run with `read,grep,find,ls,web_fetch,web_search`. `general` children keep the full tool set.

A child `pi` started **without** `VIBING_PI_BRIDGE` runs outside vibing.nvim's gate. That is intentional: in a plain terminal there is no vibing.nvim to gate the call, so the child follows that Pi installation's own permission configuration.

## Development

```bash
pnpm install
pnpm run typecheck
pnpm run test
pnpm run check
```

Node.js `>=22.19.0` is required, matching Pi's own `engines` field. Tests use Node's built-in test runner and import the TypeScript sources directly.

## License

MIT
