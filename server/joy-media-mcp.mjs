#!/usr/bin/env node
/**
 * JOY Media Agent Kit v1.2.2 — Thin Zero-Dependency Stdio MCP Launcher & Protocol Negotiator.
 *
 * Delegates directly to an installed JOY Media v1.2.2 CLI (`joy-media mcp`) without forking
 * editing/rendering logic or storing credentials:
 * - Transparently negotiates newer MCP client protocol versions (e.g. `2025-06-18`, `2025-11-25`)
 *   down to JOY Media v1.2.2's `2025-03-26` per the MCP version-negotiation specification, and
 *   strips non-core `initialize.params` / `tools/call.params` metadata (such as `_meta`) that
 *   strict schemas reject, while filling `arguments: {}` on zero-arg `tools/call` requests.
 * - When JOY Media is not yet installed on the host, speaks valid stdio MCP (`2025-03-26` NDJSON
 *   and `2024-11-05` Content-Length), advertises the full 11-tool v1.2.2 MCP schema catalog
 *   (9 core CLI tools + 2 Desktop live-bridge HTML scene tools), and returns a structured
 *   `JOY_HOST_UNAVAILABLE` diagnostic on `tools/call`.
 */
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KIT_VERSION = '1.2.2';
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const HOST_PROTOCOLS = new Set(['2024-11-05', '2025-03-26']);
const ALLOWED_INIT_PARAM_KEYS = new Set([
  'protocolVersion',
  'capabilities',
  'clientInfo',
  'joyHostVersion',
  'joyMinVersion',
]);

/**
 * Full JOY Media v1.2.2 MCP tool schema catalog (9 core CLI/Desktop tools + 2 Desktop
 * live-bridge HTML scene tools = 11 total), mirrored verbatim from `@joy-media/agent-tools`.
 * Used strictly in `JOY_HOST_UNAVAILABLE` fallback mode; live delegated sessions always
 * return the exact tool list reported by the connected JOY Media host.
 */
export const UNAVAILABLE_TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'joy_capabilities',
    description:
      'List JOY Media host version, MCP protocol support, active filesystem confinement roots, and schema-validated editor operations.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'joy_project_open',
    description:
      'Open a saved JOY Media project by catalog projectId or confined projectPath and return its current revision and summary.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, maxLength: 256 },
        projectPath: { type: 'string', minLength: 1, maxLength: 4096 },
      },
      oneOf: [{ required: ['projectId'] }, { required: ['projectPath'] }],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'joy_project_inspect',
    description:
      'Inspect a saved JOY Media project structure including revision, tracks, clips, visual objects, captions, scenes, and assets.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, maxLength: 256 },
        projectPath: { type: 'string', minLength: 1, maxLength: 4096 },
      },
      oneOf: [{ required: ['projectId'] }, { required: ['projectPath'] }],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'joy_targets_discover',
    description:
      'Discover addressable timeline clips, tracks, visual objects, markers, captions, 3D scene nodes, project assets, or online stock media (kind="stock").',
    inputSchema: {
      type: 'object',
      oneOf: [
        {
          type: 'object',
          properties: {
            kind: { const: 'stock' },
            query: { type: 'string', minLength: 1, maxLength: 256 },
            mediaKind: { enum: ['all', 'image', 'video'] },
            provider: { enum: ['all', 'pexels', 'pixabay', 'unsplash', 'coverr'] },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
            page: { type: 'integer', minimum: 1 },
            projectId: { type: 'string', minLength: 1, maxLength: 256 },
            projectPath: { type: 'string', minLength: 1, maxLength: 4096 },
          },
          required: ['kind', 'query'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: {
            projectId: { type: 'string', minLength: 1, maxLength: 256 },
            projectPath: { type: 'string', minLength: 1, maxLength: 4096 },
            kind: {
              enum: [
                'all',
                'clips',
                'tracks',
                'markers',
                'captions',
                'scenes',
                'objects',
                'assets',
              ],
            },
            offset: { type: 'integer', minimum: 0 },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
          },
          oneOf: [{ required: ['projectId'] }, { required: ['projectPath'] }],
          additionalProperties: false,
        },
      ],
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'joy_edit',
    description:
      'Apply one schema-validated JOY editor operation under CAS expectedRevision and durable idempotencyKey.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, maxLength: 256 },
        expectedRevision: { type: 'string', minLength: 1, maxLength: 256 },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 },
        operation: {
          type: 'object',
          properties: { kind: { type: 'string', minLength: 1, maxLength: 128 } },
          required: ['kind'],
        },
      },
      required: ['projectId', 'expectedRevision', 'idempotencyKey', 'operation'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'joy_undo',
    description:
      'Undo the latest committed edit on a saved project under CAS expectedRevision and durable idempotencyKey.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, maxLength: 256 },
        expectedRevision: { type: 'string', minLength: 1, maxLength: 256 },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 },
      },
      required: ['projectId', 'expectedRevision', 'idempotencyKey'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'joy_render',
    description:
      'Render deterministic media (including zero-poll workprint QC bundle, async master, and bounded master delivery) from a saved project revision into a confined outputPath with CAS revision check and idempotency.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, maxLength: 256 },
        expectedRevision: { type: 'string', minLength: 1, maxLength: 256 },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 },
        preset: {
          enum: [
            'png',
            'rgba',
            'mp4',
            'prores',
            'headless-png',
            'headless-mp4',
            'workprint',
            'master',
          ],
        },
        format: { enum: ['png', 'rgba', 'mp4', 'prores'] },
        outputPath: { type: 'string', minLength: 1, maxLength: 4096 },
        timeUs: { type: 'integer', minimum: 0 },
        async: { type: 'boolean' },
        startUs: { type: 'integer', minimum: 0 },
        endUs: { type: 'integer', minimum: 1 },
        width: { type: 'integer', minimum: 2, maximum: 7680 },
        height: { type: 'integer', minimum: 2, maximum: 7680 },
        quality: { enum: ['standard', '960x540', 'high'] },
        rate: { type: 'string', minLength: 1, maxLength: 32 },
        proofFrameIndex: { type: 'integer', minimum: 0 },
        strictRange: { type: 'boolean' },
        deliver: { type: 'boolean' },
        jobId: { type: 'string', minLength: 1, maxLength: 256 },
        maxWaitMs: { type: 'integer', minimum: 1, maximum: 600000 },
      },
      required: ['projectId', 'expectedRevision', 'idempotencyKey'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'joy_job_cancel',
    description:
      'Cancel an in-flight render job by jobId, ensuring terminal canceled state and zero partial published file.',
    inputSchema: {
      type: 'object',
      properties: {
        jobId: { type: 'string', minLength: 1, maxLength: 128 },
      },
      required: ['jobId'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'joy_list_operations',
    description:
      'List static editor and CLI/Studio operation metadata (compatibility view; use joy_capabilities and joy_edit for typed MCP tools).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'joy_scene_write_html',
    description:
      'Create or update an offline openfilm-0.1 freeform HTML scene record, bind it to a timeline clip under CAS expectedRevision and idempotencyKey, run a 1-frame smoke seek, and report consoleErrors, missingAssets, and orphanedOverrideSelectors.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, maxLength: 256 },
        expectedRevision: { type: 'string', minLength: 1, maxLength: 256 },
        idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 },
        sceneId: { type: 'string', minLength: 1, maxLength: 256 },
        title: { type: 'string', minLength: 1, maxLength: 200 },
        entryPath: { type: 'string', minLength: 1, maxLength: 256 },
        html: { type: 'string', minLength: 1 },
        files: { type: 'object' },
        width: { type: 'integer', minimum: 2, maximum: 7680 },
        height: { type: 'integer', minimum: 2, maximum: 7680 },
        fps: { type: 'number', minimum: 1, maximum: 240 },
        startUs: { type: 'integer', minimum: 0 },
        durationUs: { type: 'integer', minimum: 1 },
        trackId: { type: 'string', minLength: 1, maxLength: 256 },
        transparentBackground: { type: 'boolean' },
      },
      required: ['projectId', 'expectedRevision', 'idempotencyKey', 'title', 'html', 'durationUs'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'joy_scene_inspect_frame',
    description:
      'Render a deterministic frame of an openfilm-0.1 HTML scene at timeUs (with active domOverrides applied) and return pngBase64, width, height, consoleErrors, and orphanedOverrideSelectors for visual self-verification.',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', minLength: 1, maxLength: 256 },
        sceneId: { type: 'string', minLength: 1, maxLength: 256 },
        timeUs: { type: 'integer', minimum: 0 },
        width: { type: 'integer', minimum: 2, maximum: 7680 },
        height: { type: 'integer', minimum: 2, maximum: 7680 },
        visualObjectId: { type: 'string', minLength: 1, maxLength: 256 },
        includeDomOverrides: { type: 'boolean' },
        mode: { enum: ['scrub', 'render'] },
      },
      required: ['projectId', 'sceneId', 'timeUs'],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
]);

function isRegularFile(candidate) {
  if (!candidate || typeof candidate !== 'string') return false;
  try {
    return existsSync(candidate) && statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * Normalizes incoming JSON-RPC messages so newer MCP clients
 * (sending e.g. `2025-06-18` or `2025-11-25`, `_meta` on `initialize`/`tools/call`,
 * or omitting `arguments` on zero-parameter `tools/call` requests) work seamlessly
 * with JOY Media v1.2.2's strict `2025-03-26` / `2024-11-05` schema checks.
 */
export function normalizeIncomingRpcText(rawJson) {
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return rawJson;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return rawJson;
  }

  if (
    parsed.method === 'tools/call' &&
    parsed.params &&
    typeof parsed.params === 'object' &&
    !Array.isArray(parsed.params) &&
    typeof parsed.params.name === 'string'
  ) {
    const hasExtraKeys = Object.keys(parsed.params).some(
      (k) => k !== 'name' && k !== 'arguments',
    );
    const missingArgs =
      parsed.params.arguments === undefined || parsed.params.arguments === null;
    if (!hasExtraKeys && !missingArgs) {
      return rawJson;
    }
    return JSON.stringify({
      ...parsed,
      params: {
        name: parsed.params.name,
        arguments: missingArgs ? {} : parsed.params.arguments,
      },
    });
  }

  if (
    parsed.method !== 'initialize' ||
    !parsed.params ||
    typeof parsed.params !== 'object' ||
    Array.isArray(parsed.params)
  ) {
    return rawJson;
  }

  let changed = false;
  const nextParams = {};
  for (const [k, v] of Object.entries(parsed.params)) {
    if (ALLOWED_INIT_PARAM_KEYS.has(k)) {
      nextParams[k] = v;
    } else {
      changed = true;
    }
  }

  const reqVer = nextParams.protocolVersion;
  if (typeof reqVer === 'string' && !HOST_PROTOCOLS.has(reqVer) && /^202[5-9]-\d{2}-\d{2}$/u.test(reqVer)) {
    nextParams.protocolVersion = '2025-03-26';
    changed = true;
  }

  if (!changed) return rawJson;
  return JSON.stringify({ ...parsed, params: nextParams });
}

/**
 * Resolves the local JOY Media CLI entrypoint without relying on cmd.exe wrappers
 * when the underlying bundle (`joy-media-bundle.mjs` / `joy-media.mjs`) is present.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ command: string; prefixArgs: string[]; source: string } | null}
 */
export function resolveJoyMediaMcpTarget(env = process.env) {
  if (env.JOY_MEDIA_DISABLE_HOST_DISCOVERY === '1') {
    return null;
  }

  const explicitBundle = env.JOY_MEDIA_CLI_BUNDLE?.trim();
  if (explicitBundle) {
    const abs = resolve(explicitBundle);
    if (isRegularFile(abs)) {
      return { command: process.execPath, prefixArgs: [abs, 'mcp'], source: 'JOY_MEDIA_CLI_BUNDLE' };
    }
    return null;
  }

  const explicitCli = env.JOY_MEDIA_CLI_PATH?.trim();
  if (explicitCli) {
    const abs = resolve(explicitCli);
    if (isRegularFile(abs)) {
      const ext = extname(abs).toLowerCase();
      if (ext === '.mjs' || ext === '.js' || ext === '.cjs') {
        return { command: process.execPath, prefixArgs: [abs, 'mcp'], source: 'JOY_MEDIA_CLI_PATH' };
      }
      const siblingBundle = resolve(dirname(abs), '..', 'resources', 'app', 'cli', 'joy-media-bundle.mjs');
      const rootBundle = resolve(dirname(abs), 'resources', 'app', 'cli', 'joy-media-bundle.mjs');
      const siblingNode = resolve(dirname(abs), 'joy-cli-node.exe');
      const rootNode = resolve(dirname(abs), 'bin', 'joy-cli-node.exe');
      if (isRegularFile(siblingBundle)) {
        return {
          command: isRegularFile(siblingNode) ? siblingNode : process.execPath,
          prefixArgs: [siblingBundle, 'mcp'],
          source: 'JOY_MEDIA_CLI_PATH(bundle)',
        };
      }
      if (isRegularFile(rootBundle)) {
        return {
          command: isRegularFile(rootNode) ? rootNode : process.execPath,
          prefixArgs: [rootBundle, 'mcp'],
          source: 'JOY_MEDIA_CLI_PATH(install-root)',
        };
      }
      return { command: abs, prefixArgs: ['mcp'], source: 'JOY_MEDIA_CLI_PATH(bin)' };
    }
    return null;
  }

  // Windows per-user installer default (%LOCALAPPDATA%\Programs\JOY Media)
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    const installRoot = join(env.LOCALAPPDATA, 'Programs', 'JOY Media');
    const installedBundle = join(installRoot, 'resources', 'app', 'cli', 'joy-media-bundle.mjs');
    const installedNode = join(installRoot, 'bin', 'joy-cli-node.exe');
    if (isRegularFile(installedBundle)) {
      return {
        command: isRegularFile(installedNode) ? installedNode : process.execPath,
        prefixArgs: [installedBundle, 'mcp'],
        source: 'win32-default-install',
      };
    }
  }

  // Scan PATH for joy-media / joy-media.cmd
  const pathVar = env.PATH ?? env.Path ?? '';
  const candidates =
    process.platform === 'win32'
      ? ['joy-media.cmd', 'joy-media.exe', 'joy-media']
      : ['joy-media'];

  for (const dir of pathVar.split(delimiter).filter(Boolean)) {
    for (const name of candidates) {
      const full = join(dir, name);
      if (!isRegularFile(full)) continue;
      if (name.toLowerCase() === 'joy-media.exe') {
        const guiSiblingBundle = join(dir, 'resources', 'app', 'cli', 'joy-media-bundle.mjs');
        const guiSiblingNode = join(dir, 'bin', 'joy-cli-node.exe');
        if (isRegularFile(guiSiblingBundle)) {
          return {
            command: isRegularFile(guiSiblingNode) ? guiSiblingNode : process.execPath,
            prefixArgs: [guiSiblingBundle, 'mcp'],
            source: 'path-install-root-bundle',
          };
        }
        continue;
      }
      const portableBundle = resolve(dir, '..', 'resources', 'app', 'cli', 'joy-media-bundle.mjs');
      const portableNode = join(dir, 'joy-cli-node.exe');
      if (isRegularFile(portableBundle)) {
        return {
          command: isRegularFile(portableNode) ? portableNode : process.execPath,
          prefixArgs: [portableBundle, 'mcp'],
          source: 'path-portable-bundle',
        };
      }
      const ext = extname(full).toLowerCase();
      if (ext === '.mjs' || ext === '.js') {
        return { command: process.execPath, prefixArgs: [full, 'mcp'], source: 'path-script' };
      }
      return { command: full, prefixArgs: ['mcp'], source: 'path-binary' };
    }
  }

  return null;
}

/**
 * Streams stdin frames (NDJSON or Content-Length) to `onFrame(rawJson, mode)`.
 */
function attachFrameReader(stream, onFrame, onOversize) {
  let buffer = Buffer.alloc(0);
  stream.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    if (buffer.length > MAX_FRAME_BYTES) {
      onOversize();
      return;
    }

    while (buffer.length > 0) {
      const headerWindow = buffer.subarray(0, Math.min(buffer.length, 256)).toString('utf8');
      if (/^\s*Content-Length:/iu.test(headerWindow)) {
        const sepIdx = buffer.indexOf('\r\n\r\n');
        const lfSepIdx = sepIdx === -1 ? buffer.indexOf('\n\n') : -1;
        if (sepIdx === -1 && lfSepIdx === -1) break;
        const headerEnd = sepIdx !== -1 ? sepIdx : lfSepIdx;
        const sepLen = sepIdx !== -1 ? 4 : 2;
        const headerStr = buffer.subarray(0, headerEnd).toString('utf8');
        const m = /Content-Length:\s*(\d+)/iu.exec(headerStr);
        if (!m) {
          onOversize();
          return;
        }
        const bodyBytes = Number(m[1]);
        if (bodyBytes > MAX_FRAME_BYTES) {
          onOversize();
          return;
        }
        if (buffer.length < headerEnd + sepLen + bodyBytes) break;
        const rawJson = buffer.subarray(headerEnd + sepLen, headerEnd + sepLen + bodyBytes).toString('utf8');
        buffer = buffer.subarray(headerEnd + sepLen + bodyBytes);
        onFrame(rawJson, 'content-length');
        continue;
      }

      const nlIndex = buffer.indexOf(0x0a);
      if (nlIndex === -1) break;
      const line = buffer.subarray(0, nlIndex).toString('utf8').replace(/\r$/u, '');
      buffer = buffer.subarray(nlIndex + 1);
      if (!line.trim()) continue;
      onFrame(line, 'ndjson');
    }
  });
}

function runUnavailableHostDiagnosticServer() {
  let framing = 'ndjson';

  function send(payload) {
    const json = JSON.stringify(payload);
    if (framing === 'content-length') {
      const byteLength = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    const { id, method, params } = msg;
    if (id === undefined) return;

    if (method === 'initialize') {
      const requested =
        params && typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
      const negotiated = requested === '2024-11-05' ? '2024-11-05' : '2025-03-26';
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiated,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'joy-media-agent-kit',
            version: KIT_VERSION,
          },
          instructions:
            'JOY Media v1.2.2 CLI was not found on this machine. Install JOY Media v1.2.2 from https://github.com/hadimoti/joy-media/releases/tag/v1.2.2 (or https://joyst.ir/download) or set JOY_MEDIA_CLI_BUNDLE to joy-media-bundle.mjs.',
        },
      });
      return;
    }

    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          tools: UNAVAILABLE_TOOL_DEFINITIONS,
        },
      });
      return;
    }

    if (method === 'tools/call') {
      const requestedTool = params && typeof params.name === 'string' ? params.name : undefined;
      const diagnostic = {
        ok: false,
        code: 'JOY_HOST_UNAVAILABLE',
        kitVersion: KIT_VERSION,
        requiredHostVersion: '1.2.2',
        ...(requestedTool ? { tool: requestedTool } : {}),
        error:
          'JOY Media v1.2.2 is not installed or not discoverable on PATH / %LOCALAPPDATA%\\Programs\\JOY Media.',
        remediation:
          'Install JOY Media v1.2.2 from https://github.com/hadimoti/joy-media/releases/tag/v1.2.2 (or https://joyst.ir/download), or set JOY_MEDIA_CLI_BUNDLE=/path/to/joy-media-bundle.mjs.',
      };
      send({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify(diagnostic) }],
        },
      });
      return;
    }

    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${String(method)}` },
    });
  }

  attachFrameReader(
    process.stdin,
    (rawJson, mode) => {
      framing = mode;
      try {
        handleMessage(JSON.parse(rawJson));
      } catch {
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
    },
    () => {
      process.stderr.write('joy-media-agent-kit: frame exceeded 4 MiB limit\n');
      process.exit(1);
    },
  );
}

function main() {
  const passthroughArgs = process.argv.slice(2);
  if (passthroughArgs.includes('--kit-version')) {
    process.stdout.write(`${JSON.stringify({ name: 'joy-media-agent-kit', version: KIT_VERSION })}\n`);
    return;
  }

  const target = resolveJoyMediaMcpTarget(process.env);
  if (!target) {
    runUnavailableHostDiagnosticServer();
    return;
  }

  const useShell = process.platform === 'win32' && /\.(cmd|bat)$/iu.test(target.command);
  const child = spawn(target.command, [...target.prefixArgs, ...passthroughArgs], {
    stdio: ['pipe', 'inherit', 'inherit'],
    shell: useShell,
    windowsHide: true,
  });

  attachFrameReader(
    process.stdin,
    (rawJson, mode) => {
      const normalized = normalizeIncomingRpcText(rawJson);
      if (!child.stdin.writable) return;
      if (mode === 'content-length') {
        const len = Buffer.byteLength(normalized, 'utf8');
        child.stdin.write(`Content-Length: ${len}\r\n\r\n${normalized}`);
      } else {
        child.stdin.write(`${normalized}\n`);
      }
    },
    () => {
      process.stderr.write('joy-media-agent-kit: frame exceeded 4 MiB limit\n');
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      process.exit(1);
    },
  );

  process.stdin.on('end', () => {
    if (child.stdin.writable) child.stdin.end();
  });

  const forwardSignal = (sig) => {
    if (!child.killed) {
      try {
        child.kill(sig);
      } catch {
        // ignore child termination race
      }
    }
  };
  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));

  child.on('error', (err) => {
    process.stderr.write(`joy-media-agent-kit failed to launch ${target.command}: ${err.message}\n`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    if (signal) {
      process.exit(signal === 'SIGINT' ? 130 : 143);
    }
    process.exit(code ?? 0);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main();
}
