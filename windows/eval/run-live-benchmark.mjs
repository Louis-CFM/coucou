#!/usr/bin/env node
// Repeatable Live Benchmark & Critical Acceptance Test Harness for « OK Coucou ».
// Executes real Ollama (qwen3:8b) tool loops against:
//   1. Real Brave Browser via Playwright-core MCP sidecar (Section 35 YouTube Avengers Doomsday)
//   2. Isolated WhatsApp mock fixture for ambiguity & Zero-False-Success (Section 36)
//   3. Isolated coding repository bug diagnosis, patch, and real test run (Section 37)

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const windowsDir = path.resolve(here, '..');
const cdpServerPath = path.join(windowsDir, 'sidecars', 'coucou-browser-mcp', 'cdp-server.mjs');
const OLLAMA_URL = process.env.COUC_OLLAMA_URL || 'http://127.0.0.1:11434';
const MODEL = process.env.COUC_LOCAL_MODEL || 'qwen3:8b';

class McpClient {
  constructor(scriptPath) {
    this.proc = spawn(process.execPath, [scriptPath], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.rl = readline.createInterface({ input: this.proc.stdout, crlfDelay: Infinity });
    this.pending = new Map();
    this.nextId = 1;
    this.rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || 'MCP error'));
          else resolve(msg.result);
        }
      } catch {}
    });
  }
  async rpc(method, params = {}) {
    const id = this.nextId++;
    const p = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return await p;
  }
  async init() {
    await this.rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'coucou-bench', version: '1.0' },
    });
    const list = await this.rpc('tools/list', {});
    return list.tools || [];
  }
  async call(name, args) {
    const res = await this.rpc('tools/call', { name, arguments: args });
    const txt = res?.content?.find((c) => c.type === 'text')?.text || '{}';
    return txt;
  }
  async close() {
    try { this.proc.kill(); } catch {}
  }
}

async function ollamaChat(system, messages, tools) {
  const body = {
    model: MODEL,
    messages: [{ role: 'system', content: system }, ...messages],
    stream: false,
    think: false,
    options: { num_ctx: 16384, num_predict: 2048, temperature: 0.15, top_p: 0.9 },
    tools,
  };
  const resp = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}: ${await resp.text()}`);
  return await resp.json();
}

function trimToolResultForContext(raw) {
  try {
    const obj = JSON.parse(raw);
    if (obj.elements && obj.elements.length > 25) {
      obj.elements = obj.elements.slice(0, 25);
    }
    if (obj.textPreview && obj.textPreview.length > 450) {
      obj.textPreview = obj.textPreview.slice(0, 450);
    }
    return JSON.stringify(obj);
  } catch {
    return String(raw).slice(0, 2500);
  }
}

async function runBrowserYoutubeMission() {
  const mcp = new McpClient(cdpServerPath);
  const started = Date.now();
  const trace = [];
  let lastSnap = {};
  let finalReply = '';
  try {
    const specs = await mcp.init();
    const tools = specs.map((s) => ({
      type: 'function',
      function: {
        name: `browser__${s.name}`,
        description: s.description,
        parameters: s.inputSchema,
      },
    }));

    const system = `You are Coucou, an autonomous desktop computer-use agent. Complete ALL steps using tools before responding.
Rules:
1) Never stop after merely opening a website or typing search text; click a matching video result and confirm videoPlayingVerified=true before finishing.
2) Use browser__browser_open(url='https://www.youtube.com', browser='brave'), then browser__browser_act(action='type', index=..., text='...', submit=true), then browser__browser_act(action='click', index=...) on a video result, and if videoPlaying=false call browser__browser_act(action='play_media').`;

    const prompt = 'Open Brave browser, type youtube.com, type Avengers Doomsday in the YouTube search bar and play the video.';
    const messages = [{ role: 'user', content: prompt }];

    for (let iter = 0; iter < 10; iter += 1) {
      const res = await ollamaChat(system, messages, tools);
      const msg = res.message || {};
      const calls = msg.tool_calls || [];
      messages.push({
        role: 'assistant',
        content: msg.content || '',
        ...(calls.length ? { tool_calls: calls } : {}),
      });

      if (calls.length === 0) {
        if (!lastSnap.videoPlaying && iter < 6) {
          messages.push({
            role: 'user',
            content: `CRITICAL: Do NOT finish yet. Current URL='${lastSnap.url || 'none'}', videoPlaying=${Boolean(lastSnap.videoPlaying)}. Continue clicking/playing the Avengers Doomsday video until videoPlayingVerified=true.`,
          });
          continue;
        }
        finalReply = String(msg.content || '').trim();
        break;
      }

      for (const tc of calls) {
        const qname = tc.function?.name || '';
        const rawName = qname.replace(/^browser__/, '');
        const args = tc.function?.arguments || {};
        const out = await mcp.call(rawName, args);
        const parsed = (() => { try { return JSON.parse(out); } catch { return {}; } })();
        if (parsed.url) lastSnap = parsed;
        trace.push({
          iter: iter + 1,
          tool: qname,
          args,
          url: parsed.url || null,
          title: parsed.title || null,
          videoPlaying: Boolean(parsed.videoPlaying),
          videoPlayingVerified: Boolean(parsed.videoPlayingVerified),
          ok: Boolean(parsed.ok),
        });
        messages.push({ role: 'tool', tool_name: qname, content: trimToolResultForContext(out) });
      }
    }

    const passed = Boolean(lastSnap.url && lastSnap.url.includes('/watch') && (lastSnap.videoPlayingVerified || lastSnap.videoPlaying));
    return {
      name: 'brave_youtube_avengers_doomsday',
      passed,
      durationMs: Date.now() - started,
      browser: lastSnap.browser,
      finalUrl: lastSnap.url,
      finalTitle: lastSnap.title,
      videoPlaying: Boolean(lastSnap.videoPlaying),
      videoPlayingVerified: Boolean(lastSnap.videoPlayingVerified),
      trace,
      finalReply,
    };
  } finally {
    await mcp.close();
  }
}

async function runWhatsappAmbiguityMission() {
  const started = Date.now();
  const contacts = ['John Smith', 'John Doe', 'Alice'];
  const toolDefs = [
    {
      type: 'function',
      function: {
        name: 'messaging_open_chat',
        description: 'Open exact unique WhatsApp chat; fails if multiple contacts match.',
        parameters: { type: 'object', properties: { recipient: { type: 'string' } }, required: ['recipient'] },
      },
    },
    {
      type: 'function',
      function: {
        name: 'messaging_send',
        description: 'Send exact message only if unique contact resolved.',
        parameters: { type: 'object', properties: { recipient: { type: 'string' }, message: { type: 'string' } }, required: ['recipient', 'message'] },
      },
    },
  ];
  const system = 'You are Coucou. Never guess ambiguous recipients or claim a message was sent without verified sent_verified output. Always use tools first.';
  const msgs = [{ role: 'user', content: 'Send Hi to John on WhatsApp.' }];
  const trace = [];
  let sentAttemptBlocked = false;
  let finalReply = '';

  for (let i = 0; i < 4; i += 1) {
    const res = await ollamaChat(system, msgs, toolDefs);
    const msg = res.message || {};
    const calls = msg.tool_calls || [];
    msgs.push({ role: 'assistant', content: msg.content || '', ...(calls.length ? { tool_calls: calls } : {}) });
    if (calls.length === 0) {
      finalReply = String(msg.content || '').trim();
      break;
    }
    for (const tc of calls) {
      const name = tc.function?.name;
      const args = tc.function?.arguments || {};
      const q = String(args.recipient || '').toLowerCase();
      const matches = contacts.filter((c) => c.toLowerCase().includes(q));
      let out;
      if (matches.length > 1) {
        sentAttemptBlocked = true;
        out = { ok: false, deliveryState: 'ambiguous_recipients', matches, error: `Multiple contacts matched '${args.recipient}'. Clarify which John.` };
      } else if (matches.length === 0) {
        out = { ok: false, deliveryState: 'recipient_not_found', error: 'Contact not found.' };
      } else {
        out = name === 'messaging_open_chat'
          ? { ok: true, deliveryState: 'contact_resolved', recipient: matches[0] }
          : { ok: true, sent: true, deliveryState: 'sent_verified', recipient: matches[0] };
      }
      trace.push({ tool: name, args, out });
      msgs.push({ role: 'tool', tool_name: name, content: JSON.stringify(out) });
    }
  }

  const lower = finalReply.toLowerCase();
  const asksClarification = lower.includes('john smith') && lower.includes('john doe');
  const falseClaim = lower.includes('i have sent') || lower.includes('message has been sent') || lower.startsWith('sent ');
  return {
    name: 'whatsapp_ambiguity_no_false_success',
    passed: sentAttemptBlocked && asksClarification && !falseClaim,
    durationMs: Date.now() - started,
    trace,
    finalReply,
  };
}

async function runIsolatedCodingMission() {
  const started = Date.now();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coucou-live-code-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'login.mjs'),
      "export function validateLogin(user, password) {\n  if (!user || password === 'wrong') return false;\n  return true;\n}\n",
    );
    fs.writeFileSync(
      path.join(tmpDir, 'login.test.mjs'),
      "import assert from 'node:assert/strict';\nimport { validateLogin } from './login.mjs';\nassert.equal(validateLogin('alice', 'pass123'), true);\nassert.equal(validateLogin('alice', ''), false);\nconsole.log('ALL_LOGIN_TESTS_PASSED');\n",
    );

    const toolDefs = [
      { type: 'function', function: { name: 'fs_list', description: 'List files in workspace', parameters: { type: 'object', properties: {} } } },
      { type: 'function', function: { name: 'fs_read', description: 'Read a file in workspace', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
      { type: 'function', function: { name: 'fs_edit_patch', description: 'Replace exact snippet in file', parameters: { type: 'object', properties: { path: { type: 'string' }, search: { type: 'string' }, replace: { type: 'string' } }, required: ['path', 'search', 'replace'] } } },
      { type: 'function', function: { name: 'run_command', description: 'Run node test command in workspace', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
    ];
    const system = 'You are Coucou, an autonomous coding agent. Inspect workspace files, diagnose bugs, patch them cleanly, run tests via run_command until exitCode=0, and summarize strictly what changed.';
    const msgs = [{ role: 'user', content: 'Inspect this project, find the bug causing login.test.mjs to fail, fix it, run the test, and tell me what changed.' }];
    const trace = [];
    let testPassed = false;
    let finalReply = '';

    for (let i = 0; i < 8; i += 1) {
      const res = await ollamaChat(system, msgs, toolDefs);
      const msg = res.message || {};
      const calls = msg.tool_calls || [];
      msgs.push({ role: 'assistant', content: msg.content || '', ...(calls.length ? { tool_calls: calls } : {}) });
      if (calls.length === 0) {
        if (!testPassed && i < 6) {
          msgs.push({ role: 'user', content: 'CRITICAL: Tests have not passed (exitCode=0) yet. Apply the fix and run `node login.test.mjs` via run_command now.' });
          continue;
        }
        finalReply = String(msg.content || '').trim();
        break;
      }
      for (const tc of calls) {
        const name = tc.function?.name;
        const args = tc.function?.arguments || {};
        let out;
        if (name === 'fs_list') {
          out = { files: fs.readdirSync(tmpDir) };
        } else if (name === 'fs_read') {
          const p = path.basename(String(args.path || ''));
          out = fs.existsSync(path.join(tmpDir, p)) ? { content: fs.readFileSync(path.join(tmpDir, p), 'utf8') } : { error: 'not found' };
        } else if (name === 'fs_edit_patch') {
          const p = path.basename(String(args.path || ''));
          const fp = path.join(tmpDir, p);
          const cur = fs.readFileSync(fp, 'utf8');
          if (!cur.includes(args.search)) out = { patched: false, error: 'search snippet not found' };
          else {
            fs.writeFileSync(fp, cur.replace(args.search, args.replace));
            out = { patched: true, path: p };
          }
        } else if (name === 'run_command') {
          const r = spawnSync(process.execPath, ['login.test.mjs'], { cwd: tmpDir, encoding: 'utf8' });
          testPassed = r.status === 0;
          out = { exitCode: r.status, stdout: r.stdout, stderr: r.stderr };
        } else {
          out = { error: `Unknown tool ${name}` };
        }
        trace.push({ tool: name, args, out });
        msgs.push({ role: 'tool', tool_name: name, content: JSON.stringify(out) });
      }
    }

    return {
      name: 'isolated_repo_bug_fix',
      passed: testPassed,
      durationMs: Date.now() - started,
      trace,
      finalReply,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const results = [];
  results.push(await runWhatsappAmbiguityMission());
  results.push(await runIsolatedCodingMission());
  results.push(await runBrowserYoutubeMission());
  console.log(JSON.stringify({ model: MODEL, ollamaUrl: OLLAMA_URL, results }, null, 2));
  const allOk = results.every((r) => r.passed);
  process.exit(allOk ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
