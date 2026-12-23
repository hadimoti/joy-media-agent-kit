# JOY Media Agent Kit (`v1.2.2`)

Official public skills and local stdio MCP configuration for driving [**JOY Media v1.2.2**](https://github.com/hadimoti/joy-media/releases/tag/v1.2.2) from **Codex**, **Antigravity / Gemini**, **Qwen Code**, **Grok CLI**, **Claude Code**, **Cursor**, and any MCP-compatible coding agent.

- **Zero npm dependencies** — uses only built-in Node.js `>= 22` modules.
- **100% local & offline** — delegates directly to your installed `joy-media mcp` server (`9` core headless CLI tools + `2` Desktop live-bridge HTML scene tools = `11` total `v1.2.2` MCP tools) with no cloud relay, telemetry, or stored credentials.
- **Preserves existing workspace configs** — safely merges `joy-media-local` into `.mcp.json`, `.cursor/mcp.json`, `.gemini/settings.json`, `.qwen/settings.json`, and a marked block in `.grok/config.toml`, and uninstalls cleanly without touching unrelated skills or MCP servers.

## What's Included

| Component | Path | Purpose |
| --- | --- | --- |
| **Desktop & MCP Skill** | `skills/joy-media-desktop/{SKILL.md,TOOLS.md}` | Window/workspace verification, CAS revision safety, MCP schema reference, bilingual EN/FA RTL rules, and export verification. |
| **Headless CLI Skill** | `skills/joy-media-cli/{SKILL.md,RECIPES.md}` | Windows PowerShell & Linux POSIX headless discovery, timeline/title/caption/3D commands, JSON/NDJSON machine envelopes, and recipes. |
| **3D & Film Craft Skill** | `skills/joy-film-craft/{SKILL.md,NOTICE.md}` | Zero-poll 3-turn + 1-repair filmmaking workflow (`inspect` -> `scene.importAndPlace` -> `render workprint` -> `render master`). Adapted from `make-the-film` (`Apache-2.0`). |
| **Offline Asset Library Skill** | `skills/joy-media-assets/{SKILL.md,TAXONOMY.md}` | Local SQLite FTS5 search, taxonomy, PBR/HDRI/LUT/VFX/audio filtering, and mandatory license/attribution checks across 37,134 assets before cloud stock. |
| **Stdio MCP Launcher** | `server/joy-media-mcp.mjs` | Portable stdio MCP entrypoint delegating to installed `joy-media mcp`, negotiating `2025-06-18`/`2025-11-25`+ down to `2025-03-26`, normalizing zero-arg / `_meta` `tools/call` payloads, and serving structured `JOY_HOST_UNAVAILABLE` diagnostics covering all `11` `v1.2.2` tool schemas when JOY Media is absent. |
| **Plugin Manifests** | `.codex-plugin/plugin.json`, `.claude-plugin/plugin.json`, `.mcp.json` | Ready-to-load plugin and MCP manifests for Codex, Claude Code, and MCP clients. |

> **Byte-exact skill parity:** All 8 files under `skills/` are copied byte-for-byte from the shipped JOY Media `v1.2.2` release (`resources/app/skills/`).

## Prerequisites

1. **Node.js `>= 22`** (`node --version`).
2. **JOY Media `v1.2.2`** installed on your machine:
   - Windows x64 downloads: [GitHub Release `v1.2.2`](https://github.com/hadimoti/joy-media/releases/tag/v1.2.2) or [joyst.ir/download](https://joyst.ir/download) ([joyst.ir](https://joyst.ir); verify `SHA256SUMS.txt` before running; Windows binaries are unsigned).

## Quickstart

### 1. Install into a Workspace (All Supported Agents)

Clone or download the [`v1.2.2` release archive](https://github.com/hadimoti/joy-media-agent-kit/releases/tag/v1.2.2), verify `SHA256SUMS.txt`, and run:

```sh
node ./bin/install-kit.mjs install /path/to/your-workspace --client all --json
```

Target one or more clients explicitly with `--client`:
- `codex` — `.codex-plugin/plugin.json`
- `claude` — `.claude-plugin/plugin.json`
- `cursor` — `.cursor/mcp.json`
- `gemini` (alias `antigravity`) — `.gemini/settings.json`
- `qwen` — `.qwen/settings.json`
- `grok` — `.grok/config.toml` (managed `# joy-media-agent-kit:begin` / `# joy-media-agent-kit:end` block)

Every install also writes `skills/{joy-media-desktop,joy-media-cli,joy-film-craft,joy-media-assets}/`, `.joy-media-kit/joy-media-mcp.mjs`, and merges `joy-media-local` into `.mcp.json`. Symlinks, junctions, `..` traversal, UNC/device paths, and remote URLs are rejected.

### 2. Manual MCP Registration (Alternative)

If you prefer global CLI registration without copying files into a workspace:

```sh
# Codex CLI
codex mcp add joy-media-local -- node /path/to/joy-media-agent-kit/server/joy-media-mcp.mjs

# Or directly against an installed joy-media binary on PATH with explicit path confinement:
codex mcp add joy-media-local -- joy-media mcp --projects-root /path/to/projects --output-root /path/to/renders
```

### 3. Confinement & Environment Variables

`server/joy-media-mcp.mjs` forwards CLI flags and environment variables straight to `joy-media mcp`:

- `--projects-root <dir>` / `JOY_MCP_PROJECTS_ROOT` — confine `.joyproj` access to specific directories.
- `--output-root <dir>` / `JOY_MCP_OUTPUT_ROOT` — confine `joy_render` outputs outside `.joyproj` folders.
- `--sqlite-path <file>` / `JOY_MEDIA_SQLITE_PATH` — isolate catalog and MCP receipts to a disposable SQLite file.
- `JOY_MEDIA_CLI_BUNDLE` — optional explicit path to `joy-media-bundle.mjs` (useful for portable ZIP extractions not added to `PATH`).
- `JOY_MEDIA_CLI_PATH` — optional explicit path to a `joy-media` executable or script.

## Upgrade & Uninstall

Re-running `install` overwrites kit-owned files atomically with `v1.2.2` while keeping your other skills and MCP entries intact. To remove all kit-installed files and MCP entries cleanly:

```sh
node ./bin/install-kit.mjs uninstall /path/to/your-workspace --client all --json
```

## Verification & Compatibility

Run the offline acceptance test suite:

```sh
node --test tests/acceptance.test.mjs
```

To also verify live delegation against an installed JOY Media `v1.2.2` CLI and byte-parity against its shipped skills:

```sh
JOY_MEDIA_CLI_BUNDLE="/path/to/joy-media-bundle.mjs" \
JOY_MEDIA_SKILLS_DIR="/path/to/resources/app/skills" \
node --test tests/acceptance.test.mjs
```

See [docs/compatibility.md](docs/compatibility.md) for version compatibility and MCP tool surface details, and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) / [LICENSE](LICENSE) for licensing.
