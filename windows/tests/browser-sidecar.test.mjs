import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { BROWSER_TOOLS, validatePublicUrl } from '../sidecars/coucou-browser-mcp/cdp-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(HERE, '..', 'sidecars', 'coucou-browser-mcp', 'cdp-server.mjs');

test('validatePublicUrl blocks loopback, metadata, file scheme, credentials, and disallowed domains', async () => {
  await assert.rejects(() => validatePublicUrl('http://127.0.0.1:8080'), /non-public/i);
  await assert.rejects(() => validatePublicUrl('http://localhost:3000'), /SSRF/i);
  await assert.rejects(() => validatePublicUrl('http://169.254.169.254/latest/meta-data'), /SSRF/i);
  await assert.rejects(() => validatePublicUrl('file:///C:/Windows/System32/drivers/etc/hosts'), /scheme/i);
  await assert.rejects(() => validatePublicUrl('https://alice:secret@example.com'), /Credentials/i);
  await assert.rejects(() => validatePublicUrl('https://evil.org', ['youtube.com', '*.react.dev']), /allowed domains/i);

  const yt = await validatePublicUrl('www.youtube.com');
  assert.equal(yt, 'https://www.youtube.com/');

  const allowed = await validatePublicUrl('https://react.dev/learn', ['youtube.com', '*.react.dev']);
  assert.equal(allowed, 'https://react.dev/learn');
});

test('cdp-server exports expected MCP browser tool definitions', () => {
  const names = BROWSER_TOOLS.map((t) => t.name);
  assert.deepEqual(names, [
    'browser_open',
    'browser_state',
    'browser_act',
    'browser_tabs',
    'browser_extract',
    'browser_screenshot',
    'browser_login_pause',
  ]);
});

test('cdp-server speaks newline JSON-RPC 2.0 MCP initialize and tools/list over stdio', async () => {
  const child = spawn(process.execPath, [SERVER_PATH], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    const rl = readline.createInterface({ input: child.stdout });
    const responses = [];
    const waitFor = (id) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timeout waiting for rpc id ${id}`)), 8000);
        const check = () => {
          const idx = responses.findIndex((r) => r.id === id);
          if (idx >= 0) {
            clearTimeout(timer);
            resolve(responses[idx]);
          }
        };
        rl.on('line', (line) => {
          if (!line.trim()) return;
          responses.push(JSON.parse(line));
          check();
        });
        check();
      });

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
      })}\n`,
    );
    const init = await waitFor(1);
    assert.equal(init.result.serverInfo.name, 'coucou-browser-mcp');

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`);
    const list = await waitFor(2);
    assert.ok(Array.isArray(list.result.tools));
    assert.equal(list.result.tools.length, 7);
    assert.equal(list.result.tools[0].name, 'browser_open');
  } finally {
    child.stdin.end();
    child.kill();
  }
});
