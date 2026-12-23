import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  KIT_VERSION,
  UNAVAILABLE_TOOL_DEFINITIONS,
  normalizeIncomingRpcText,
} from '../server/joy-media-mcp.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const installBin = join(repoRoot, 'bin', 'install-kit.mjs');
const launcherBin = join(repoRoot, 'server', 'joy-media-mcp.mjs');

const EXPECTED_SKILLS = {
  'joy-media-desktop': ['SKILL.md', 'TOOLS.md'],
  'joy-media-cli': ['SKILL.md', 'RECIPES.md'],
  'joy-film-craft': ['SKILL.md', 'NOTICE.md'],
  'joy-media-assets': ['SKILL.md', 'TAXONOMY.md'],
};

const CORE_CLI_TOOL_NAMES = [
  'joy_capabilities',
  'joy_project_open',
  'joy_project_inspect',
  'joy_targets_discover',
  'joy_edit',
  'joy_undo',
  'joy_render',
  'joy_job_cancel',
  'joy_list_operations',
];

const ALL_V122_TOOL_NAMES = [
  ...CORE_CLI_TOOL_NAMES,
  'joy_scene_write_html',
  'joy_scene_inspect_frame',
];

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function sendNdjsonSession(env, requests) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [launcherBin], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const responses = [];
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const lines = stdout.split('\n');
      stdout = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) responses.push(JSON.parse(line));
      }
      const expectedResponses = requests.filter((r) => r.id !== undefined).length;
      if (responses.length >= expectedResponses) {
        child.stdin.end();
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', rejectPromise);
    child.on('close', () => resolvePromise({ responses, stderr }));

    for (const req of requests) {
      child.stdin.write(`${JSON.stringify(req)}\n`);
    }
  });
}

function listTrackedFiles(dir, prefix = '') {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...listTrackedFiles(full, rel));
    } else if (entry.isFile()) {
      results.push({ full, rel });
    }
  }
  return results;
}

test('ships all 4 skills (8 files), plugin manifests, MIT license, and Apache-2.0 NOTICE', () => {
  assert.equal(KIT_VERSION, '1.2.2');
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.2.2');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.dependencies, undefined);

  const expected = [
    ['skills/joy-media-desktop/SKILL.md', 'name: joy-media-desktop'],
    ['skills/joy-media-desktop/TOOLS.md', 'joy_capabilities'],
    ['skills/joy-media-cli/SKILL.md', 'name: joy-media-cli'],
    ['skills/joy-media-cli/RECIPES.md', 'JOY Media CLI Recipes'],
    ['skills/joy-film-craft/SKILL.md', 'name: joy-film-craft'],
    ['skills/joy-film-craft/NOTICE.md', 'Apache License, Version 2.0'],
    ['skills/joy-media-assets/SKILL.md', 'name: joy-media-assets'],
    ['skills/joy-media-assets/TAXONOMY.md', '37,134'],
    ['.codex-plugin/plugin.json', '"version": "1.2.2"'],
    ['.claude-plugin/plugin.json', '"version": "1.2.2"'],
    ['LICENSE', 'MIT License'],
    ['THIRD_PARTY_NOTICES.md', 'make-the-film'],
    ['docs/compatibility.md', 'v1.2.2'],
    ['README.md', 'https://github.com/hadimoti/joy-media/releases/tag/v1.2.2'],
    ['README.md', 'https://joyst.ir'],
  ];

  for (const [relPath, needle] of expected) {
    const full = join(repoRoot, relPath);
    assert.ok(existsSync(full), `Missing ${relPath}`);
    assert.ok(
      readFileSync(full, 'utf8').includes(needle),
      `${relPath} missing expected marker "${needle}"`,
    );
  }

  const craftLines = readFileSync(join(repoRoot, 'skills/joy-film-craft/SKILL.md'), 'utf8')
    .trimEnd()
    .split(/\r?\n/);
  assert.ok(
    craftLines.length <= 60,
    `joy-film-craft/SKILL.md must stay <= 60 lines (got ${craftLines.length})`,
  );
});

test(
  'matches installed JOY Media v1.2.2 skills byte-for-byte when JOY_MEDIA_SKILLS_DIR is provided',
  { skip: !process.env.JOY_MEDIA_SKILLS_DIR },
  () => {
    const sourceRoot = resolve(process.env.JOY_MEDIA_SKILLS_DIR);
    for (const [skillName, docs] of Object.entries(EXPECTED_SKILLS)) {
      for (const docName of docs) {
        const repoFile = join(repoRoot, 'skills', skillName, docName);
        const srcFile = join(sourceRoot, skillName, docName);
        assert.ok(existsSync(srcFile), `Missing source skill file ${srcFile}`);
        assert.equal(
          sha256File(repoFile),
          sha256File(srcFile),
          `SHA-256 mismatch for skills/${skillName}/${docName}`,
        );
      }
    }
  },
);

test('contains zero personal Windows/POSIX home paths or obvious secret tokens', () => {
  const winUserRe = /[A-Za-z]:[\\/]+Users[\\/]+[A-Za-z0-9._-]+/iu;
  const posixHomeRe = /(?:^|[\s"'`])\/(?:home|Users)\/[A-Za-z0-9._-]+/u;
  const secretRe = /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{30,})\b/u;

  for (const { full, rel } of listTrackedFiles(repoRoot)) {
    const content = readFileSync(full, 'utf8');
    assert.equal(winUserRe.test(content), false, `Personal Windows path detected in ${rel}`);
    assert.equal(posixHomeRe.test(content), false, `Personal POSIX home path detected in ${rel}`);
    assert.equal(secretRe.test(content), false, `Secret-like token detected in ${rel}`);
  }
});

test('normalizes newer protocol versions, _meta fields, and zero-arg tools/call payloads', () => {
  const initRaw = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'codex', version: '1.0.0' },
      _meta: { progressToken: 'abc' },
    },
  });
  const initNorm = JSON.parse(normalizeIncomingRpcText(initRaw));
  assert.equal(initNorm.params.protocolVersion, '2025-03-26');
  assert.equal(initNorm.params._meta, undefined);

  const legacyInit = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'legacy', version: '1.0.0' },
    },
  });
  assert.equal(normalizeIncomingRpcText(legacyInit), legacyInit);

  const zeroArgCall = JSON.stringify({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'joy_capabilities', _meta: { trace: '1' } },
  });
  const zeroArgNorm = JSON.parse(normalizeIncomingRpcText(zeroArgCall));
  assert.deepEqual(zeroArgNorm.params, { name: 'joy_capabilities', arguments: {} });
});

test('installs and cleanly uninstalls across all 6 clients (including antigravity alias) while preserving user files', () => {
  const target = mkdtempSync(join(tmpdir(), 'joy-agent-kit-test-'));
  const isoHome = mkdtempSync(join(tmpdir(), 'joy-agent-kit-home-'));
  const isoEnv = {
    ...process.env,
    HOME: isoHome,
    USERPROFILE: isoHome,
    APPDATA: join(isoHome, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(isoHome, 'AppData', 'Local'),
  };
  try {
    mkdirSync(join(target, 'skills', 'user-custom'), { recursive: true });
    mkdirSync(join(target, '.gemini'), { recursive: true });
    mkdirSync(join(target, '.qwen'), { recursive: true });
    mkdirSync(join(target, '.grok'), { recursive: true });
    writeFileSync(join(target, 'user-note.md'), 'keep\n', 'utf8');
    writeFileSync(
      join(target, 'skills', 'user-custom', 'SKILL.md'),
      '---\nname: user-custom\n---\n',
      'utf8',
    );
    writeFileSync(
      join(target, '.mcp.json'),
      JSON.stringify({ mcpServers: { 'existing-mcp': { command: 'node', args: ['custom.mjs'] } } }),
      'utf8',
    );
    writeFileSync(
      join(target, '.gemini', 'settings.json'),
      JSON.stringify({ theme: 'dark', mcpServers: { 'keep-gemini': { command: 'node', args: ['g.mjs'] } } }),
      'utf8',
    );
    writeFileSync(
      join(target, '.qwen', 'settings.json'),
      JSON.stringify({ model: { name: 'test' }, mcpServers: { 'keep-qwen': { command: 'node', args: ['q.mjs'] } } }),
      'utf8',
    );
    writeFileSync(
      join(target, '.grok', 'config.toml'),
      '[mcp_servers.keep-grok]\ncommand = "node"\nargs = ["grok.mjs"]\n',
      'utf8',
    );

    const installRes = spawnSync(
      process.execPath,
      [installBin, 'install', target, '--client', 'all', '--json'],
      { encoding: 'utf8', env: isoEnv },
    );
    assert.equal(installRes.status, 0, installRes.stderr);
    const receipt = JSON.parse(installRes.stdout);
    assert.equal(receipt.ok, true);
    assert.equal(receipt.version, '1.2.2');
    assert.deepEqual(receipt.skills, [
      'joy-media-desktop',
      'joy-media-cli',
      'joy-film-craft',
      'joy-media-assets',
    ]);
    assert.deepEqual(receipt.clients, ['codex', 'claude', 'cursor', 'gemini', 'qwen', 'grok']);

    // Verify all 8 skill files copied with matching SHA-256 receipts
    for (const [skillName, docs] of Object.entries(EXPECTED_SKILLS)) {
      for (const docName of docs) {
        const dst = join(target, 'skills', skillName, docName);
        assert.ok(existsSync(dst), `Missing installed ${skillName}/${docName}`);
        assert.equal(sha256File(dst), sha256File(join(repoRoot, 'skills', skillName, docName)));
      }
    }

    // Re-running install is idempotent (no duplicate Grok block)
    const reinstallRes = spawnSync(
      process.execPath,
      [installBin, 'install', target, '--client', 'antigravity,grok', '--json'],
      { encoding: 'utf8', env: isoEnv },
    );
    assert.equal(reinstallRes.status, 0, reinstallRes.stderr);
    assert.deepEqual(JSON.parse(reinstallRes.stdout).clients, ['gemini', 'grok']);

    const mergedMcp = JSON.parse(readFileSync(join(target, '.mcp.json'), 'utf8'));
    assert.ok(mergedMcp.mcpServers['existing-mcp']);
    assert.ok(mergedMcp.mcpServers['joy-media-local']);
    assert.ok(existsSync(join(target, '.codex-plugin', 'plugin.json')));
    assert.ok(existsSync(join(target, '.claude-plugin', 'plugin.json')));
    assert.ok(existsSync(join(target, '.cursor', 'mcp.json')));

    const geminiSettings = JSON.parse(readFileSync(join(target, '.gemini', 'settings.json'), 'utf8'));
    assert.equal(geminiSettings.theme, 'dark');
    assert.ok(geminiSettings.mcpServers['keep-gemini']);
    assert.ok(geminiSettings.mcpServers['joy-media-local']);

    const qwenSettings = JSON.parse(readFileSync(join(target, '.qwen', 'settings.json'), 'utf8'));
    assert.equal(qwenSettings.model.name, 'test');
    assert.ok(qwenSettings.mcpServers['keep-qwen']);
    assert.ok(qwenSettings.mcpServers['joy-media-local']);

    const grokToml = readFileSync(join(target, '.grok', 'config.toml'), 'utf8');
    assert.equal(grokToml.split('[mcp_servers.joy-media-local]').length - 1, 1);
    assert.ok(grokToml.includes('[mcp_servers.keep-grok]'));

    // Path safety rejections
    const traversal = spawnSync(process.execPath, [installBin, 'install', '../escape', '--json'], {
      encoding: 'utf8',
      env: isoEnv,
    });
    assert.notEqual(traversal.status, 0);
    assert.match(traversal.stderr, /PATH_TRAVERSAL_REJECTED/);

    const remote = spawnSync(
      process.execPath,
      [installBin, 'install', 'https://example.com/kit', '--json'],
      { encoding: 'utf8', env: isoEnv },
    );
    assert.notEqual(remote.status, 0);
    assert.match(remote.stderr, /LOCAL_ONLY_REQUIRED/);

    const unc = spawnSync(
      process.execPath,
      [installBin, 'install', '\\\\server\\share\\kit', '--json'],
      { encoding: 'utf8', env: isoEnv },
    );
    assert.notEqual(unc.status, 0);
    assert.match(unc.stderr, /INVALID_TARGET_DIR/);

    // Clean uninstall preserves unrelated user configs and skills
    const uninstallRes = spawnSync(
      process.execPath,
      [installBin, 'uninstall', target, '--client', 'all', '--json'],
      { encoding: 'utf8', env: isoEnv },
    );
    assert.equal(uninstallRes.status, 0, uninstallRes.stderr);

    const afterMcp = JSON.parse(readFileSync(join(target, '.mcp.json'), 'utf8'));
    assert.ok(afterMcp.mcpServers['existing-mcp']);
    assert.equal(afterMcp.mcpServers['joy-media-local'], undefined);

    const afterGemini = JSON.parse(readFileSync(join(target, '.gemini', 'settings.json'), 'utf8'));
    assert.equal(afterGemini.theme, 'dark');
    assert.ok(afterGemini.mcpServers['keep-gemini']);
    assert.equal(afterGemini.mcpServers['joy-media-local'], undefined);

    const afterQwen = JSON.parse(readFileSync(join(target, '.qwen', 'settings.json'), 'utf8'));
    assert.equal(afterQwen.model.name, 'test');
    assert.ok(afterQwen.mcpServers['keep-qwen']);
    assert.equal(afterQwen.mcpServers['joy-media-local'], undefined);

    const afterGrok = readFileSync(join(target, '.grok', 'config.toml'), 'utf8');
    assert.ok(afterGrok.includes('[mcp_servers.keep-grok]'));
    assert.equal(afterGrok.includes('joy-media-local'), false);

    assert.ok(existsSync(join(target, 'user-note.md')));
    assert.ok(existsSync(join(target, 'skills', 'user-custom', 'SKILL.md')));
    assert.ok(!existsSync(join(target, '.codex-plugin')));
    assert.ok(!existsSync(join(target, '.claude-plugin')));
    assert.ok(!existsSync(join(target, '.cursor')));
    assert.ok(!existsSync(join(target, '.joy-media-kit')));
    assert.ok(!existsSync(join(target, 'skills', 'joy-media-assets')));
    // Real/isolated home was never mutated outside target
    assert.deepEqual(readdirSync(isoHome), []);
  } finally {
    rmSync(target, { recursive: true, force: true });
    rmSync(isoHome, { recursive: true, force: true });
  }
});

test('returns all 11 v1.2.2 tool schemas and structured JOY_HOST_UNAVAILABLE when JOY Media is not installed', async () => {
  assert.deepEqual(
    UNAVAILABLE_TOOL_DEFINITIONS.map((t) => t.name),
    ALL_V122_TOOL_NAMES,
  );

  const { responses } = await sendNdjsonSession(
    {
      ...process.env,
      JOY_MEDIA_DISABLE_HOST_DISCOVERY: '1',
    },
    [
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'kit-acceptance', version: '1.2.2' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'joy_capabilities', _meta: { progressToken: 't1' } },
      },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'joy_scene_write_html',
          arguments: {
            projectId: 'p1',
            expectedRevision: 'r1',
            idempotencyKey: 'k1',
            title: 'Title',
            html: '<h1>Hi</h1>',
            durationUs: 1000000,
          },
        },
      },
    ],
  );

  assert.equal(responses.length, 4);
  assert.equal(responses[0].result.protocolVersion, '2025-03-26');
  assert.equal(responses[1].result.tools.length, 11);
  assert.deepEqual(
    responses[1].result.tools.map((t) => t.name),
    ALL_V122_TOOL_NAMES,
  );

  assert.equal(responses[2].result.isError, true);
  const capPayload = JSON.parse(responses[2].result.content[0].text);
  assert.equal(capPayload.code, 'JOY_HOST_UNAVAILABLE');
  assert.equal(capPayload.kitVersion, '1.2.2');
  assert.equal(capPayload.requiredHostVersion, '1.2.2');
  assert.equal(capPayload.tool, 'joy_capabilities');

  assert.equal(responses[3].result.isError, true);
  const scenePayload = JSON.parse(responses[3].result.content[0].text);
  assert.equal(scenePayload.code, 'JOY_HOST_UNAVAILABLE');
  assert.equal(scenePayload.tool, 'joy_scene_write_html');
});

test(
  'delegates stdio MCP cleanly to installed joy-media v1.2.2 CLI when JOY_MEDIA_CLI_BUNDLE is provided',
  { skip: !process.env.JOY_MEDIA_CLI_BUNDLE },
  async () => {
    const tempHome = mkdtempSync(join(tmpdir(), 'joy-kit-live-mcp-'));
    try {
      const { responses } = await sendNdjsonSession(
        {
          ...process.env,
          JOY_MEDIA_HOME: tempHome,
          JOY_MEDIA_SQLITE_PATH: join(tempHome, 'profile.sqlite'),
          JOY_MCP_PROJECTS_ROOT: join(tempHome, 'projects'),
          JOY_MCP_OUTPUT_ROOT: join(tempHome, 'outputs'),
        },
        [
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'kit-live-acceptance', version: '1.2.2' },
            },
          },
          { jsonrpc: '2.0', method: 'notifications/initialized' },
          { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'joy_capabilities', arguments: {} },
          },
        ],
      );

      assert.equal(responses.length, 3);
      assert.equal(responses[0].result.protocolVersion, '2025-03-26');
      assert.deepEqual(
        responses[1].result.tools.map((t) => t.name),
        CORE_CLI_TOOL_NAMES,
      );
      // Verify live CLI schemas match the fallback core tool schemas identically
      for (const liveTool of responses[1].result.tools) {
        const fallback = UNAVAILABLE_TOOL_DEFINITIONS.find((t) => t.name === liveTool.name);
        assert.deepEqual(fallback.inputSchema, liveTool.inputSchema, `Schema drift on ${liveTool.name}`);
      }
      const caps = JSON.parse(responses[2].result.content[0].text);
      assert.equal(caps.ok, true);
      assert.equal(caps.joyVersion, '1.2.2');
      assert.equal(caps.capabilities.supports3dScenes, true);
      assert.equal(caps.capabilities.supportsHtmlScenes, true);

      // Verify newer 2025-11-25 client handshake + _meta negotiates down to 2025-03-26 cleanly
      const newer = await sendNdjsonSession(
        {
          ...process.env,
          JOY_MEDIA_HOME: tempHome,
          JOY_MEDIA_SQLITE_PATH: join(tempHome, 'profile.sqlite'),
          JOY_MCP_PROJECTS_ROOT: join(tempHome, 'projects'),
          JOY_MCP_OUTPUT_ROOT: join(tempHome, 'outputs'),
        },
        [
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-11-25',
              capabilities: {},
              clientInfo: { name: 'qwen-codex-sdk-client', version: '1.0.0' },
              _meta: { progressToken: 'init-1' },
            },
          },
          { jsonrpc: '2.0', method: 'notifications/initialized' },
          { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
          {
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'joy_capabilities', _meta: { progressToken: 'call-1' } },
          },
        ],
      );
      assert.equal(newer.responses.length, 3);
      assert.equal(newer.responses[0].result.protocolVersion, '2025-03-26');
      assert.deepEqual(
        newer.responses[1].result.tools.map((t) => t.name),
        CORE_CLI_TOOL_NAMES,
      );
      const newerCaps = JSON.parse(newer.responses[2].result.content[0].text);
      assert.equal(newerCaps.ok, true);
      assert.equal(newerCaps.joyVersion, '1.2.2');
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  },
);
