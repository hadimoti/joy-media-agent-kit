# Compatibility Matrix

| Agent Kit Version | Compatible JOY Media Host | MCP Protocol Versions | Node.js Runtime | Supported Platforms |
| --- | --- | --- | --- | --- |
| `v1.1.4` | [`JOY Media v1.1.4`](https://github.com/hadimoti/joy-media/releases/tag/v1.1.4) | `2025-03-26` (NDJSON), `2024-11-05` (`Content-Length`) | `>= 22.0.0` | Windows x64 (Desktop + CLI + MCP), Linux x64 (headless CLI + MCP) |

## Architecture & Single Source of Truth

`joy-media-agent-kit` intentionally ships **zero third-party npm dependencies** and **never duplicates editing or rendering logic**:

1. **Skills (`skills/`):** Exact version-locked copies of `joy-media-desktop`, `joy-media-cli`, and `joy-film-craft` (`Apache-2.0` adaptation of `make-the-film` with accompanying `NOTICE.md`).
2. **Thin Stdio MCP Launcher (`server/joy-media-mcp.mjs`):** Discovers the local JOY Media v1.1.4 installation (`JOY_MEDIA_CLI_BUNDLE`, `JOY_MEDIA_CLI_PATH`, `%LOCALAPPDATA%\Programs\JOY Media`, or `joy-media` on `PATH`) and delegates stdio JSON-RPC directly to `joy-media mcp` (9 parity-locked tools).
3. **Graceful Missing-Host Diagnostics:** If JOY Media v1.1.4 is not yet installed on the machine, `server/joy-media-mcp.mjs` completes the MCP `initialize` handshake cleanly and returns a structured `JOY_HOST_UNAVAILABLE` diagnostic with download and configuration instructions instead of crashing the host IDE.
4. **Zero Network / Zero Secrets:** Neither the installer nor the MCP launcher makes network requests, collects telemetry, or stores provider API keys.
