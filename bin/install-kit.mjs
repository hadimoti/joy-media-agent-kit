#!/usr/bin/env node
/**
 * JOY Media Agent Kit v1.2.2 — Offline Installer & Uninstaller for Codex, Antigravity/Gemini,
 * Qwen Code, Grok CLI, Claude Code, and Cursor.
 *
 * Enforces strict local-only path validation (refuses URLs, UNC/device paths, `..` traversal,
 * and symlinks/junctions), preserves unrelated user skills and MCP servers, and records SHA-256 receipts.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const KIT_VERSION = '1.2.2';
export const BUNDLE_SKILLS = Object.freeze({
  'joy-media-desktop': ['SKILL.md', 'TOOLS.md'],
  'joy-media-cli': ['SKILL.md', 'RECIPES.md'],
  'joy-film-craft': ['SKILL.md', 'NOTICE.md'],
  'joy-media-assets': ['SKILL.md', 'TAXONOMY.md'],
});
export const SUPPORTED_CLIENTS = Object.freeze([
  'codex',
  'claude',
  'cursor',
  'gemini',
  'qwen',
  'grok',
]);
const CLIENT_ALIASES = Object.freeze({
  antigravity: 'gemini',
});
const GROK_BLOCK_BEGIN = '# joy-media-agent-kit:begin';
const GROK_BLOCK_END = '# joy-media-agent-kit:end';
const USAGE_CLIENT_LIST = 'all|codex|claude|cursor|gemini|antigravity|qwen|grok';
const URL_SCHEME_RE = /(?:https?|wss?|ftp|file):\/\/|^(?:data|javascript):/iu;

class KitCliError extends Error {
  constructor(code, message, exitCode = 2) {
    super(message);
    this.name = 'KitCliError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

function normalizeForCompare(target) {
  const normalized = resolve(target);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function assertSafePathSyntax(rawPath, label) {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0 || rawPath.length > 4096) {
    throw new KitCliError('INVALID_TARGET_DIR', `${label} must be a non-empty path.`, 2);
  }
  if (rawPath.includes('\0') || /[\r\n]/u.test(rawPath)) {
    throw new KitCliError('INVALID_TARGET_DIR', `${label} contains forbidden control characters.`, 2);
  }
  if (
    rawPath.startsWith('\\\\') ||
    rawPath.startsWith('//') ||
    /^\\\\[?.][\\/]/u.test(rawPath) ||
    /^\/\/[?.]\//u.test(rawPath)
  ) {
    throw new KitCliError('INVALID_TARGET_DIR', `UNC and device paths are not permitted for ${label}.`, 2);
  }
  if (/^[A-Za-z]:(?![\\/])/u.test(rawPath)) {
    throw new KitCliError('INVALID_TARGET_DIR', `Drive-relative paths are not permitted for ${label}.`, 2);
  }
  if (
    URL_SCHEME_RE.test(rawPath) ||
    (/^[A-Za-z][A-Za-z0-9+.-]{1,}:/u.test(rawPath) && !/^[A-Za-z]:[\\/]/u.test(rawPath))
  ) {
    throw new KitCliError('LOCAL_ONLY_REQUIRED', 'Remote or URI paths are rejected; local paths only.', 2);
  }
  if (rawPath.split(/[\\/]+/u).some((segment) => segment === '..')) {
    throw new KitCliError('PATH_TRAVERSAL_REJECTED', `Path traversal ("..") is not permitted in ${label}.`, 2);
  }
}

function assertNoSymlinksAlongPath(targetPath) {
  const resolved = resolve(targetPath);
  const parsed = parse(resolved);
  const tail = resolved.slice(parsed.root.length);
  const segments = tail.split(/[\\/]+/u).filter(Boolean);
  let cursor = parsed.root;
  let deepestExisting = existsSync(cursor) ? cursor : undefined;

  for (const segment of segments) {
    cursor = join(cursor, segment);
    try {
      const st = lstatSync(cursor);
      if (st.isSymbolicLink()) {
        throw new KitCliError('SYMLINK_NOT_ALLOWED', `Symlink or junction refused in path: "${cursor}".`, 1);
      }
      deepestExisting = cursor;
    } catch (error) {
      if (error instanceof KitCliError) throw error;
      const code = error?.code;
      if (code === 'ENOENT') break;
      throw new KitCliError('DESTINATION_IO_ERROR', `Cannot inspect path "${cursor}": ${code ?? 'IO'}.`, 1);
    }
  }

  if (deepestExisting !== undefined) {
    const real = realpathSync.native(deepestExisting);
    if (normalizeForCompare(real) !== normalizeForCompare(deepestExisting)) {
      throw new KitCliError(
        'SYMLINK_NOT_ALLOWED',
        `Path resolves through a symlink or junction: "${deepestExisting}".`,
        1,
      );
    }
  }
}

function ensureConfinedDirectory(dirPath) {
  assertNoSymlinksAlongPath(dirPath);
  if (existsSync(dirPath)) {
    const st = lstatSync(dirPath);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new KitCliError('SYMLINK_NOT_ALLOWED', `Expected regular directory at "${dirPath}".`, 1);
    }
    return;
  }
  const parent = dirname(dirPath);
  if (parent !== dirPath) ensureConfinedDirectory(parent);
  mkdirSync(dirPath);
}

function readRegularFileChecked(filePath) {
  assertNoSymlinksAlongPath(filePath);
  if (!existsSync(filePath)) {
    throw new KitCliError('KIT_SOURCE_MISSING', `Missing regular file "${filePath}".`, 1);
  }
  const st = lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new KitCliError('SYMLINK_NOT_ALLOWED', `Expected regular non-symlink file at "${filePath}".`, 1);
  }
  return readFileSync(filePath);
}

function writeAtomicConfinedFile(destPath, bytes) {
  const dir = dirname(destPath);
  ensureConfinedDirectory(dir);
  if (existsSync(destPath)) {
    const st = lstatSync(destPath);
    if (st.isSymbolicLink() || st.isDirectory() || !st.isFile()) {
      throw new KitCliError('SYMLINK_NOT_ALLOWED', `Refusing to overwrite non-regular entry "${destPath}".`, 1);
    }
  }

  const tempPath = join(dir, `.joy-agent-kit-${randomBytes(8).toString('hex')}.tmp`);
  const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
  let fd;
  try {
    fd = openSync(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow, 0o644);
    let offset = 0;
    while (offset < bytes.length) {
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
    }
    closeSync(fd);
    fd = undefined;
    renameSync(tempPath, destPath);
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // ignore
    }
    if (error instanceof KitCliError) throw error;
    throw new KitCliError(
      'KIT_WRITE_FAILED',
      `Failed writing "${destPath}": ${error instanceof Error ? error.message : String(error)}`,
      1,
    );
  }
}

function parseKitArgs(argv, usageText) {
  let targetDir;
  let clientArg = 'all';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') continue;
    if (arg === '--dir') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--') || targetDir !== undefined) {
        throw new KitCliError('USAGE_ERROR', usageText, 2);
      }
      targetDir = value;
      i += 1;
      continue;
    }
    if (arg === '--client') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new KitCliError('USAGE_ERROR', usageText, 2);
      clientArg = value;
      i += 1;
      continue;
    }
    if (arg.startsWith('--') || targetDir !== undefined) {
      throw new KitCliError('USAGE_ERROR', usageText, 2);
    }
    targetDir = arg;
  }

  if (!targetDir) throw new KitCliError('USAGE_ERROR', usageText, 2);
  const rawClients =
    clientArg === 'all'
      ? [...SUPPORTED_CLIENTS]
      : clientArg
          .split(',')
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean)
          .map((c) => CLIENT_ALIASES[c] ?? c);
  if (rawClients.length === 0 || rawClients.some((c) => !SUPPORTED_CLIENTS.includes(c))) {
    throw new KitCliError(
      'USAGE_ERROR',
      `Unsupported --client "${clientArg}". Allowed: all, ${SUPPORTED_CLIENTS.join(', ')}, antigravity.`,
      2,
    );
  }

  assertSafePathSyntax(targetDir, '<targetDir>');
  const resolvedTarget = isAbsolute(targetDir) ? resolve(targetDir) : resolve(process.cwd(), targetDir);
  return { targetDir: resolvedTarget, clients: [...new Set(rawClients)] };
}

function buildMergedMcpPayload(mcpPath, serverSpec) {
  let doc = {};
  if (existsSync(mcpPath)) {
    const parsed = JSON.parse(readRegularFileChecked(mcpPath).toString('utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new KitCliError('INVALID_MCP_CONFIG', `Existing "${mcpPath}" is not a JSON object.`, 1);
    }
    doc = { ...parsed };
  }
  const existingServers =
    doc.mcpServers !== null && typeof doc.mcpServers === 'object' && !Array.isArray(doc.mcpServers)
      ? { ...doc.mcpServers }
      : {};
  existingServers['joy-media-local'] = serverSpec;
  return Buffer.from(`${JSON.stringify({ ...doc, mcpServers: existingServers }, null, 2)}\n`, 'utf8');
}

function uninstallMcpEntry(mcpPath, relPath, removedFiles, updatedFiles) {
  if (!existsSync(mcpPath)) return;
  const parsed = JSON.parse(readRegularFileChecked(mcpPath).toString('utf8'));
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new KitCliError('INVALID_MCP_CONFIG', `Existing "${mcpPath}" is not a JSON object.`, 1);
  }
  const servers =
    parsed.mcpServers !== null && typeof parsed.mcpServers === 'object' && !Array.isArray(parsed.mcpServers)
      ? { ...parsed.mcpServers }
      : {};
  if (!Object.prototype.hasOwnProperty.call(servers, 'joy-media-local')) return;
  delete servers['joy-media-local'];
  if (Object.keys(servers).length === 0 && Object.keys(parsed).every((k) => k === 'mcpServers')) {
    unlinkSync(mcpPath);
    removedFiles.push(relPath);
    return;
  }
  const nextDoc =
    Object.keys(servers).length === 0
      ? Object.fromEntries(Object.entries(parsed).filter(([k]) => k !== 'mcpServers'))
      : { ...parsed, mcpServers: servers };
  writeAtomicConfinedFile(mcpPath, Buffer.from(`${JSON.stringify(nextDoc, null, 2)}\n`, 'utf8'));
  updatedFiles.push(relPath);
}

function buildGrokConfigPayload(tomlPath, serverSpec) {
  const block = [
    GROK_BLOCK_BEGIN,
    '[mcp_servers.joy-media-local]',
    `command = ${JSON.stringify(serverSpec.command)}`,
    `args = [${serverSpec.args.map((a) => JSON.stringify(a)).join(', ')}]`,
    GROK_BLOCK_END,
  ].join('\n');

  if (!existsSync(tomlPath)) {
    return Buffer.from(`${block}\n`, 'utf8');
  }
  const existing = readRegularFileChecked(tomlPath).toString('utf8');
  const beginIdx = existing.indexOf(GROK_BLOCK_BEGIN);
  const endIdx = beginIdx === -1 ? -1 : existing.indexOf(GROK_BLOCK_END, beginIdx);
  if (beginIdx !== -1 && endIdx !== -1) {
    const afterEnd = endIdx + GROK_BLOCK_END.length;
    const updated = `${existing.slice(0, beginIdx)}${block}${existing.slice(afterEnd)}`;
    return Buffer.from(updated.endsWith('\n') ? updated : `${updated}\n`, 'utf8');
  }
  if (/^\s*\[mcp_servers\.joy-media-local\]\s*$/mu.test(existing)) {
    throw new KitCliError(
      'EXISTING_GROK_SERVER',
      `Existing "${tomlPath}" already defines [mcp_servers.joy-media-local] outside kit markers; refusing to overwrite.`,
      1,
    );
  }
  const trimmed = existing.replace(/\s+$/u, '');
  const next = trimmed.length === 0 ? `${block}\n` : `${trimmed}\n\n${block}\n`;
  return Buffer.from(next, 'utf8');
}

function uninstallGrokEntry(tomlPath, relPath, removedFiles, updatedFiles) {
  if (!existsSync(tomlPath)) return;
  const existing = readRegularFileChecked(tomlPath).toString('utf8');
  const beginIdx = existing.indexOf(GROK_BLOCK_BEGIN);
  const endIdx = beginIdx === -1 ? -1 : existing.indexOf(GROK_BLOCK_END, beginIdx);
  if (beginIdx === -1 || endIdx === -1) return;

  const before = existing.slice(0, beginIdx).replace(/[ \t\r\n]+$/u, '');
  const after = existing.slice(endIdx + GROK_BLOCK_END.length).replace(/^[ \t\r\n]+/u, '');
  const remaining =
    before.length === 0
      ? after
      : after.length === 0
        ? before
        : `${before}\n\n${after}`;
  if (remaining.trim().length === 0) {
    unlinkSync(tomlPath);
    removedFiles.push(relPath);
    return;
  }
  writeAtomicConfinedFile(tomlPath, Buffer.from(remaining.endsWith('\n') ? remaining : `${remaining}\n`, 'utf8'));
  updatedFiles.push(relPath);
}

function removeEmptyDirs(targetRoot, relDirs, removedDirs) {
  for (const relDir of relDirs) {
    const absDir = join(targetRoot, relDir);
    if (!existsSync(absDir)) continue;
    assertNoSymlinksAlongPath(absDir);
    const st = lstatSync(absDir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new KitCliError('SYMLINK_NOT_ALLOWED', `Refusing non-regular directory "${absDir}".`, 1);
    }
    if (readdirSync(absDir).length === 0) {
      rmdirSync(absDir);
      removedDirs.push(relDir.replace(/\\/g, '/'));
    }
  }
}

function runInstall(argv) {
  const usage = `usage: install-kit.mjs install <targetDir> [--client ${USAGE_CLIENT_LIST}] [--json]`;
  const { targetDir, clients } = parseKitArgs(argv, usage);
  const kitRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));
  assertNoSymlinksAlongPath(kitRoot);
  ensureConfinedDirectory(targetDir);

  const pluginManifest = JSON.parse(
    readRegularFileChecked(join(kitRoot, '.codex-plugin', 'plugin.json')).toString('utf8'),
  );
  const launcherBytes = readRegularFileChecked(join(kitRoot, 'server', 'joy-media-mcp.mjs'));

  const files = [];
  const writeTracked = (relPath, bytes) => {
    const dest = join(targetDir, relPath);
    writeAtomicConfinedFile(dest, bytes);
    const written = readFileSync(dest);
    files.push({
      relativePath: relPath.replace(/\\/g, '/'),
      bytes: written.byteLength,
      sha256: createHash('sha256').update(written).digest('hex'),
    });
  };

  for (const [skillName, docNames] of Object.entries(BUNDLE_SKILLS)) {
    for (const docName of docNames) {
      const src = join(kitRoot, 'skills', skillName, docName);
      writeTracked(join('skills', skillName, docName), readRegularFileChecked(src));
    }
  }

  // Copy self-contained MCP launcher into targetDir/.joy-media-kit/ so targetDir remains working even if the downloaded zip is deleted.
  const installedLauncherRel = join('.joy-media-kit', 'joy-media-mcp.mjs');
  writeTracked(installedLauncherRel, launcherBytes);
  const pinnedLauncherPath = realpathSync.native(join(targetDir, installedLauncherRel));

  const serverSpec = {
    command: 'node',
    args: [pinnedLauncherPath],
  };

  const manifestPayload = Buffer.from(
    `${JSON.stringify(
      {
        name: 'joy-media-local',
        version: KIT_VERSION,
        description: pluginManifest.description,
        skills: './skills/',
        mcpServers: './.mcp.json',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  writeTracked('.mcp.json', buildMergedMcpPayload(join(targetDir, '.mcp.json'), serverSpec));
  const manifests = { mcp: '.mcp.json' };

  if (clients.includes('codex')) {
    writeTracked(join('.codex-plugin', 'plugin.json'), manifestPayload);
    manifests.codex = '.codex-plugin/plugin.json';
  }
  if (clients.includes('claude')) {
    writeTracked(join('.claude-plugin', 'plugin.json'), manifestPayload);
    manifests.claude = '.claude-plugin/plugin.json';
  }
  if (clients.includes('cursor')) {
    writeTracked(
      join('.cursor', 'mcp.json'),
      buildMergedMcpPayload(join(targetDir, '.cursor', 'mcp.json'), serverSpec),
    );
    manifests.cursor = '.cursor/mcp.json';
  }
  if (clients.includes('gemini')) {
    writeTracked(
      join('.gemini', 'settings.json'),
      buildMergedMcpPayload(join(targetDir, '.gemini', 'settings.json'), serverSpec),
    );
    manifests.gemini = '.gemini/settings.json';
  }
  if (clients.includes('qwen')) {
    writeTracked(
      join('.qwen', 'settings.json'),
      buildMergedMcpPayload(join(targetDir, '.qwen', 'settings.json'), serverSpec),
    );
    manifests.qwen = '.qwen/settings.json';
  }
  if (clients.includes('grok')) {
    writeTracked(
      join('.grok', 'config.toml'),
      buildGrokConfigPayload(join(targetDir, '.grok', 'config.toml'), serverSpec),
    );
    manifests.grok = '.grok/config.toml';
  }

  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      action: 'install',
      version: KIT_VERSION,
      targetDir,
      clients,
      skills: Object.keys(BUNDLE_SKILLS),
      skillDocs: BUNDLE_SKILLS,
      mcpServer: {
        name: 'joy-media-local',
        command: serverSpec.command,
        args: serverSpec.args,
      },
      manifests,
      files,
    })}\n`,
  );
}

function runUninstall(argv) {
  const usage = `usage: install-kit.mjs uninstall <targetDir> [--client ${USAGE_CLIENT_LIST}] [--json]`;
  const { targetDir, clients } = parseKitArgs(argv, usage);
  assertNoSymlinksAlongPath(targetDir);

  const removedFiles = [];
  const updatedFiles = [];
  const removedDirs = [];

  if (existsSync(targetDir)) {
    const rootStat = lstatSync(targetDir);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new KitCliError('SYMLINK_NOT_ALLOWED', `Refusing non-regular target directory "${targetDir}".`, 1);
    }

    for (const [skillName, docNames] of Object.entries(BUNDLE_SKILLS)) {
      for (const docName of docNames) {
        const relPath = join('skills', skillName, docName);
        const absPath = join(targetDir, relPath);
        if (!existsSync(absPath)) continue;
        readRegularFileChecked(absPath);
        unlinkSync(absPath);
        removedFiles.push(relPath.replace(/\\/g, '/'));
      }
    }

    const installedLauncher = join(targetDir, '.joy-media-kit', 'joy-media-mcp.mjs');
    if (existsSync(installedLauncher)) {
      readRegularFileChecked(installedLauncher);
      unlinkSync(installedLauncher);
      removedFiles.push('.joy-media-kit/joy-media-mcp.mjs');
    }

    if (clients.includes('codex')) {
      const codexManifest = join(targetDir, '.codex-plugin', 'plugin.json');
      if (existsSync(codexManifest)) {
        readRegularFileChecked(codexManifest);
        unlinkSync(codexManifest);
        removedFiles.push('.codex-plugin/plugin.json');
      }
    }
    if (clients.includes('claude')) {
      const claudeManifest = join(targetDir, '.claude-plugin', 'plugin.json');
      if (existsSync(claudeManifest)) {
        readRegularFileChecked(claudeManifest);
        unlinkSync(claudeManifest);
        removedFiles.push('.claude-plugin/plugin.json');
      }
    }
    if (clients.includes('cursor')) {
      uninstallMcpEntry(join(targetDir, '.cursor', 'mcp.json'), '.cursor/mcp.json', removedFiles, updatedFiles);
    }
    if (clients.includes('gemini')) {
      uninstallMcpEntry(
        join(targetDir, '.gemini', 'settings.json'),
        '.gemini/settings.json',
        removedFiles,
        updatedFiles,
      );
    }
    if (clients.includes('qwen')) {
      uninstallMcpEntry(join(targetDir, '.qwen', 'settings.json'), '.qwen/settings.json', removedFiles, updatedFiles);
    }
    if (clients.includes('grok')) {
      uninstallGrokEntry(join(targetDir, '.grok', 'config.toml'), '.grok/config.toml', removedFiles, updatedFiles);
    }
    uninstallMcpEntry(join(targetDir, '.mcp.json'), '.mcp.json', removedFiles, updatedFiles);

    removeEmptyDirs(
      targetDir,
      [
        join('skills', 'joy-media-desktop'),
        join('skills', 'joy-media-cli'),
        join('skills', 'joy-film-craft'),
        join('skills', 'joy-media-assets'),
        'skills',
        '.joy-media-kit',
        '.codex-plugin',
        '.claude-plugin',
        '.cursor',
        '.gemini',
        '.qwen',
        '.grok',
      ],
      removedDirs,
    );
  }

  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      action: 'uninstall',
      version: KIT_VERSION,
      targetDir,
      clients,
      removedSkills: Object.keys(BUNDLE_SKILLS),
      removedFiles,
      updatedFiles,
      removedDirs,
      preservedUnrelatedFiles: true,
    })}\n`,
  );
}

const args = process.argv.slice(2);
const command = args[0];

try {
  if (command === 'install') {
    runInstall(args.slice(1));
  } else if (command === 'uninstall') {
    runUninstall(args.slice(1));
  } else {
    throw new KitCliError(
      'USAGE_ERROR',
      `usage: install-kit.mjs <install|uninstall> <targetDir> [--client ${USAGE_CLIENT_LIST}] [--json]`,
      2,
    );
  }
} catch (error) {
  if (error instanceof KitCliError) {
    process.stderr.write(`${JSON.stringify({ ok: false, code: error.code, error: error.message })}\n`);
    process.exitCode = error.exitCode;
  } else {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${JSON.stringify({ ok: false, code: 'KIT_CLI_FAILED', error: message })}\n`);
    process.exitCode = 1;
  }
}
