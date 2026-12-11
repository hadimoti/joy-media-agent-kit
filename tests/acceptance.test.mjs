import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const installBin = join(repoRoot, 'bin', 'install-kit.mjs');
const launcherBin = join(repoRoot, 'server', 'joy-media-mcp.mjs');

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

test('ships all 3 skills, companions, MIT license, and Apache-2.0 NOTICE', () => {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.1.4');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.dependencies, undefined);

  const expected = [
    ['skills/joy-media-desktop/SKILL.md', 'name: joy-media-desktop'],
    ['skills/joy-media-desktop/TOOLS.md', 'joy_capabilities'],
    ['skills/joy-media-cli/SKILL.md', 'name: joy-media-cli'],
    ['skills/joy-media-cli/RECIPES.md', 'JOY Media CLI Recipes'],
    ['skills/joy-film-craft/SKILL.md', 'name: joy-film-craft'],
    ['skills/joy-film-craft/NOTICE.md', 'Apache License, Version 2.0'],
    ['LICENSE', 'MIT License'],
    ['THIRD_PARTY_NOTICES.md', 'make-the-film'],
    ['docs/compatibility.md', 'v1.1.4'],
  ];

  for (const [relPath, needle] of expected) {
    const full = join(repoRoot, relPath);
    assert.ok(existsSync(full), `Missing ${relPath}`);
    assert.ok(readFileSync(full, 'utf8').includes(needle), `${relPath} missing expected marker "${needle}"`);
  }

  const craftLines = readFileSync(join(repoRoot, 'skills/joy-film-craft/SKILL.md'), 'utf8')
    .trimEnd()
    .split(/\r?\n/);
  assert.ok(craftLines.length <= 60, `joy-film-craft/SKILL.md must stay <= 60 lines (got ${craftLines.length})`);
});

test('installs and cleanly uninstalls across codex, claude, and cursor while preserving user files', () => {
  const target = mkdtempSync(join(tmpdir(), 'joy-agent-kit-test-'));
  try {
    mkdirSync(join(target, 'skills', 'user-custom'), { recursive: true });
    writeFileSync(join(target, 'user-note.md'), 'keep\n', 'utf8');
    writeFileSync(join(target, 'skills', 'user-custom', 'SKILL.md'), '---\nname: user-custom\n---\n', 'utf8');
    writeFileSync(
      join(target, '.mcp.json'),
      JSON.stringify({ mcpServers: { 'existing-mcp': { command: 'node', args: ['custom.mjs'] } } }),
      'utf8',
    );

    const installRes = spawnSync(process.execPath, [installBin, 'install', target, '--json'], {
      encoding: 'utf8',
    });
    assert.equal(installRes.status, 0, installRes.stderr);
    const receipt = JSON.parse(installRes.stdout);
    assert.equal(receipt.ok, true);
    assert.equal(receipt.version, '1.1.4');
    assert.deepEqual(receipt.skills, ['joy-media-desktop', 'joy-media-cli', 'joy-film-craft']);

    const mergedMcp = JSON.parse(readFileSync(join(target, '.mcp.json'), 'utf8'));
    assert.ok(mergedMcp.mcpServers['existing-mcp']);
    assert.ok(mergedMcp.mcpServers['joy-media-local']);
    assert.ok(existsSync(join(target, '.codex-plugin', 'plugin.json')));
    assert.ok(existsSync(join(target, '.claude-plugin', 'plugin.json')));
    assert.ok(existsSync(join(target, '.cursor', 'mcp.json')));

    // Path traversal & remote URL refusal
    const traversal = spawnSync(process.execPath, [installBin, 'install', '../escape', '--json'], {
      encoding: 'utf8',
    });
    assert.notEqual(traversal.status, 0);
    assert.match(traversal.stderr, /PATH_TRAVERSAL_REJECTED/);

    const remote = spawnSync(process.execPath, [installBin, 'install', 'https://example.com/kit', '--json'], {
      encoding: 'utf8',
    });
    assert.notEqual(remote.status, 0);
    assert.match(remote.stderr, /LOCAL_ONLY_REQUIRED/);

    // Clean uninstall preserves existing-mcp and user-custom skill
    const uninstallRes = spawnSync(process.execPath, [installBin, 'uninstall', target, '--json'], {
      encoding: 'utf8',
    });
    assert.equal(uninstallRes.status, 0, uninstallRes.stderr);
    const afterMcp = JSON.parse(readFileSync(join(target, '.mcp.json'), 'utf8'));
    assert.ok(afterMcp.mcpServers['existing-mcp']);
    assert.equal(afterMcp.mcpServers['joy-media-local'], undefined);
    assert.ok(existsSync(join(target, 'user-note.md')));
    assert.ok(existsSync(join(target, 'skills', 'user-custom', 'SKILL.md')));
    assert.ok(!existsSync(join(target, '.codex-plugin')));
    assert.ok(!existsSync(join(target, '.joy-media-kit')));
  } finally {
    rmSync(target, { recursive: true, force: true });
  }
});

test('returns structured JOY_HOST_UNAVAILABLE over stdio MCP when JOY Media is not installed', async () => {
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
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'kit-acceptance', version: '1.1.4' },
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
  assert.equal(responses[1].result.tools.length, 1);
  assert.equal(responses[2].result.isError, true);
  const payload = JSON.parse(responses[2].result.content[0].text);
  assert.equal(payload.code, 'JOY_HOST_UNAVAILABLE');
  assert.equal(payload.requiredHostVersion, '1.1.4');
});

test(
  'delegates stdio MCP cleanly to installed joy-media v1.1.4 and enumerates all 9 tools when JOY_MEDIA_CLI_BUNDLE is provided',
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
              clientInfo: { name: 'kit-live-acceptance', version: '1.1.4' },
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
      assert.equal(responses[1].result.tools.length, 9);
      const caps = JSON.parse(responses[2].result.content[0].text);
      assert.equal(caps.ok, true);
      assert.equal(caps.joyVersion, '1.1.4');

      // Also verify newer 2025-11-25 client handshake + _meta negotiates down to 2025-03-26 cleanly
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
      assert.equal(newer.responses[1].result.tools.length, 9);
      const newerCaps = JSON.parse(newer.responses[2].result.content[0].text);
      assert.equal(newerCaps.ok, true);
      assert.equal(newerCaps.joyVersion, '1.1.4');
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  },
);
