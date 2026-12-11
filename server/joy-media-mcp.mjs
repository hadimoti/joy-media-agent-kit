#!/usr/bin/env node
/**
 * JOY Media Agent Kit v1.1.4 — Thin Zero-Dependency Stdio MCP Launcher & Protocol Negotiator.
 *
 * Delegates directly to an installed JOY Media v1.1.4 CLI (`joy-media mcp`) without forking
 * editing/rendering logic or storing credentials:
 * - Transparently negotiates newer MCP client protocol versions (e.g. `2025-06-18`, `2025-11-25`)
 *   down to JOY Media v1.1.4's `2025-03-26` per the MCP version-negotiation specification, and
 *   strips non-core `initialize.params` metadata (such as `_meta`) that strict schemas reject.
 * - When JOY Media is not yet installed on the host, speaks valid stdio MCP (`2025-03-26` NDJSON
 *   and `2024-11-05` Content-Length) and returns a structured `JOY_HOST_UNAVAILABLE` diagnostic.
 */
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { delimiter, dirname, extname, join, resolve } from 'node:path';

export const KIT_VERSION = '1.1.4';
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const HOST_PROTOCOLS = new Set(['2024-11-05', '2025-03-26']);
const ALLOWED_INIT_PARAM_KEYS = new Set([
  'protocolVersion',
  'capabilities',
  'clientInfo',
  'joyHostVersion',
  'joyMinVersion',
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
 * with JOY Media v1.1.4's strict `2025-03-26` / `2024-11-05` schema checks.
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
            'JOY Media v1.1.4 CLI was not found on this machine. Install JOY Media v1.1.4 from https://github.com/hadimoti/joy-media/releases/tag/v1.1.4 or set JOY_MEDIA_CLI_BUNDLE to joy-media-bundle.mjs.',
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
          tools: [
            {
              name: 'joy_capabilities',
              description:
                'Check local JOY Media v1.1.4 host availability, MCP protocol support, and confinement roots.',
              inputSchema: {
                type: 'object',
                properties: {},
                additionalProperties: false,
              },
            },
          ],
        },
      });
      return;
    }

    if (method === 'tools/call') {
      const diagnostic = {
        ok: false,
        code: 'JOY_HOST_UNAVAILABLE',
        kitVersion: KIT_VERSION,
        requiredHostVersion: '1.1.4',
        error:
          'JOY Media v1.1.4 is not installed or not discoverable on PATH / %LOCALAPPDATA%\\Programs\\JOY Media.',
        remediation:
          'Install JOY Media v1.1.4 from https://github.com/hadimoti/joy-media/releases/tag/v1.1.4 (or https://joyst.ir/download), or set JOY_MEDIA_CLI_BUNDLE=/path/to/joy-media-bundle.mjs.',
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

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` ||
  resolve(process.argv[1] ?? '') ===
    resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
) {
  main();
}
