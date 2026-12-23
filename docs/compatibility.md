# Compatibility Matrix

| Agent Kit Version | Compatible JOY Media Host | MCP Protocol Versions | Node.js Runtime | Supported Platforms |
| --- | --- | --- | --- | --- |
| `v1.2.2` | [`JOY Media v1.2.2`](https://github.com/hadimoti/joy-media/releases/tag/v1.2.2) ([joyst.ir](https://joyst.ir)) | `2025-03-26` (NDJSON), `2024-11-05` (`Content-Length`); negotiates `2025-06-18`/`2025-11-25`+ clients down to `2025-03-26` | `>= 22.0.0` | Windows x64 (Desktop + CLI + MCP), Linux x64 (headless CLI + MCP) |

## `v1.2.2` MCP Tool Surface (`11` Total Tools)

| Scope | Count | Tools |
| --- | --- | --- |
| **Core Headless CLI & Desktop** (`joy-media mcp`) | `9` | `joy_capabilities`, `joy_project_open`, `joy_project_inspect`, `joy_targets_discover`, `joy_edit`, `joy_undo`, `joy_render`, `joy_job_cancel`, `joy_list_operations` |
| **Desktop Live-Bridge HTML Scenes** (`joy-live-mcp-bridge.js` / `@joy-media/agent-tools`) | `2` | `joy_scene_write_html`, `joy_scene_inspect_frame` |

- Live delegated CLI `joy-media mcp` sessions return the **9** core tools that headless CLI actually executes (never advertising unexecutable handlers).
- Offline `JOY_HOST_UNAVAILABLE` fallback mode advertises all **11** `v1.2.2` tool definitions so agents can inspect the full schema catalog and receive structured remediation pointing to [`JOY Media v1.2.2`](https://github.com/hadimoti/joy-media/releases/tag/v1.2.2) / [`joyst.ir/download`](https://joyst.ir/download).

## Architecture & Single Source of Truth

`joy-media-agent-kit` intentionally ships **zero third-party npm dependencies** and **never duplicates editing or rendering logic**:

1. **Skills (`skills/`):** Byte-exact version-locked copies of all 4 shipped `v1.2.2` skills (`8` files total): `joy-media-desktop`, `joy-media-cli`, `joy-film-craft` (`Apache-2.0` adaptation of `make-the-film` with accompanying `NOTICE.md`), and `joy-media-assets` (37,134-asset local offline library & license index). Upstream text inside `skills/` is preserved unmodified for SHA-256 parity with `resources/app/skills/`.
2. **Thin Stdio MCP Launcher (`server/joy-media-mcp.mjs`):** Discovers the local JOY Media `v1.2.2` installation (`JOY_MEDIA_CLI_BUNDLE`, `JOY_MEDIA_CLI_PATH`, `%LOCALAPPDATA%\Programs\JOY Media`, or `joy-media` on `PATH`), normalizes newer protocol handshakes and Codex zero-arg / `_meta` `tools/call` payloads, and delegates stdio JSON-RPC directly to `joy-media mcp`.
3. **Graceful Missing-Host Diagnostics:** If JOY Media `v1.2.2` is not yet installed on the machine, `server/joy-media-mcp.mjs` completes the MCP `initialize` handshake cleanly, exposes all 11 `v1.2.2` tool schemas, and returns a structured `JOY_HOST_UNAVAILABLE` diagnostic on `tools/call` instead of crashing the host IDE.
4. **Zero Network / Zero Secrets:** Neither the installer nor the MCP launcher makes network requests, collects telemetry, or stores provider API keys.
