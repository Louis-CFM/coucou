#!/usr/bin/env node
// Apache-2.0 Playwright-core Browser Automation MCP Sidecar for « OK Coucou ».
// Launches real installed Brave / Chrome / Edge browsers over CDP, enforces URL/SSRF
// and allowed-domain rules, indexes interactive DOM elements for deterministic LLM control,
// and exposes newline-delimited JSON-RPC 2.0 MCP tools over stdio.

import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

let cachedChromium = null;
async function loadChromium() {
  if (cachedChromium) return cachedChromium;
  try {
    const mod = await import('playwright-core');
    cachedChromium = mod.chromium;
    return cachedChromium;
  } catch (err) {
    throw new Error(
      `playwright-core is not installed (${err?.message || err}). Run "npm install" inside windows/sidecars/coucou-browser-mcp.`,
    );
  }
}

const PROTOCOL_VERSION = '2025-11-25';
const SERVER_INFO = { name: 'coucou-browser-mcp', version: '1.0.0' };

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  '169.254.169.254',
]);

function parseCliArgs(argv) {
  const allowDomains = [];
  let checkOnly = false;
  let preferredBrowser = 'auto';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--allow-domain' && i + 1 < argv.length) {
      allowDomains.push(String(argv[++i]).trim().toLowerCase());
    } else if (arg === '--browser' && i + 1 < argv.length) {
      preferredBrowser = String(argv[++i]).trim().toLowerCase() || 'auto';
    } else if (arg === '--check') {
      checkOnly = true;
    }
  }
  return { allowDomains: allowDomains.filter(Boolean), checkOnly, preferredBrowser };
}

function browserCandidates(preferred = 'auto') {
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';

  const brave = process.platform === 'win32'
    ? [
        path.join(localAppData, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        path.join(programFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
        path.join(programFilesX86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser']
      : ['/usr/bin/brave-browser', '/usr/bin/brave'];

  const chrome = process.platform === 'win32'
    ? [
        path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];

  const edge = process.platform === 'win32'
    ? [
        path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/microsoft-edge'];

  const groups = {
    brave: brave.map((p) => ({ kind: 'brave', path: p })),
    chrome: chrome.map((p) => ({ kind: 'chrome', path: p })),
    edge: edge.map((p) => ({ kind: 'edge', path: p })),
  };

  let ordered;
  if (preferred === 'chrome') {
    ordered = [...groups.chrome, ...groups.brave, ...groups.edge];
  } else if (preferred === 'edge') {
    ordered = [...groups.edge, ...groups.brave, ...groups.chrome];
  } else {
    ordered = [...groups.brave, ...groups.chrome, ...groups.edge];
  }
  return ordered.filter((c) => c.path && fs.existsSync(c.path));
}

function isNonPublicIp(rawIp) {
  const ip = rawIp.trim().toLowerCase();
  if (ip.startsWith('::ffff:')) {
    return isNonPublicIp(ip.slice(7));
  }
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true;
    if (ip.startsWith('ff')) return true;
    return false;
  }
  return true;
}

function hostMatchesPattern(host, pattern) {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p.startsWith('*.')) {
    const sub = p.slice(2);
    return host === sub || host.endsWith(`.${sub}`);
  }
  return host === p || host.endsWith(`.${p}`);
}

export async function validatePublicUrl(rawUrl, allowDomains = []) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) throw new Error('URL cannot be empty.');
  const normalized = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`Invalid URL '${trimmed}'.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Blocked URL scheme '${parsed.protocol}'. Only http/https allowed.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Credentials embedded in URL are forbidden.');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new Error('URL is missing a host.');
  if (
    BLOCKED_HOSTS.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(`Blocked internal/private host '${host}' (SSRF guard).`);
  }
  if (net.isIP(host)) {
    if (isNonPublicIp(host)) {
      throw new Error(`Blocked non-public IP address '${host}' (SSRF guard).`);
    }
  } else {
    try {
      const resolved = await dns.lookup(host, { all: true });
      for (const entry of resolved) {
        if (isNonPublicIp(entry.address)) {
          throw new Error(`Host '${host}' resolves to non-public IP '${entry.address}' (SSRF guard).`);
        }
      }
    } catch (err) {
      if (err && String(err.message || '').includes('SSRF guard')) throw err;
      // Allow DNS lookup errors to surface during browser navigation with clear message
    }
  }
  if (allowDomains.length > 0 && !allowDomains.some((pat) => hostMatchesPattern(host, pat))) {
    throw new Error(`Domain '${host}' is outside configured allowed domains.`);
  }
  return parsed.toString();
}

export class BrowserSessionController {
  constructor(allowDomains = [], defaultBrowser = 'auto') {
    this.allowDomains = allowDomains;
    this.defaultBrowser = defaultBrowser;
    this.context = null;
    this.page = null;
    this.activeBrowserKind = null;
    this.activeBrowserPath = null;
  }

  profileDir(kind) {
    const base =
      process.env.LOCALAPPDATA ||
      path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'Coucou', `browser-profile-${kind}`);
  }

  async ensureBrowser(requestedBrowser = 'auto') {
    const desired = (requestedBrowser || this.defaultBrowser || 'auto').toLowerCase();
    const candidates = browserCandidates(desired);
    const picked = candidates[0] || null;
    if (!picked) {
      throw new Error(
        'No compatible Chromium browser (Brave, Chrome, or Edge) found on this system.',
      );
    }

    // Switch browser binary if user specifically asked for another browser kind than open context.
    if (
      this.context &&
      desired !== 'auto' &&
      this.activeBrowserKind &&
      this.activeBrowserKind !== picked.kind
    ) {
      await this.close();
    }

    if (this.context) {
      const pages = this.context.pages().filter((p) => !p.isClosed());
      if (!this.page || this.page.isClosed()) {
        this.page = pages[0] || (await this.context.newPage());
      }
      return this.page;
    }

    const userDataDir = this.profileDir(picked.kind);
    fs.mkdirSync(userDataDir, { recursive: true });

    const chromium = await loadChromium();
    this.context = await chromium.launchPersistentContext(userDataDir, {
      executablePath: picked.path,
      headless: false,
      viewport: null,
      args: [
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-popup-blocking',
        '--start-maximized',
      ],
    });
    this.activeBrowserKind = picked.kind;
    this.activeBrowserPath = picked.path;

    const pages = this.context.pages().filter((p) => !p.isClosed());
    this.page = pages[0] || (await this.context.newPage());
    this.page.setDefaultTimeout(15000);
    return this.page;
  }

  currentPageOrThrow() {
    if (!this.context || !this.page || this.page.isClosed()) {
      throw new Error('No browser tab is open yet. Call browser_open first.');
    }
    return this.page;
  }

  async assertCurrentUrlAllowed(page) {
    const current = page.url();
    if (!current || current === 'about:blank') return;
    try {
      await validatePublicUrl(current, this.allowDomains);
    } catch (err) {
      await page.goto('about:blank').catch(() => {});
      throw new Error(`Navigation blocked after redirect to '${current}': ${err.message}`);
    }
  }

  async settle(page, waitMs = 450) {
    await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
    if (waitMs > 0) {
      await page.waitForTimeout(waitMs);
    }
    await this.assertCurrentUrlAllowed(page);
  }

  async snapshotState(page, includeText = true) {
    const title = await page.title().catch(() => '');
    const url = page.url();
    const pages = this.context ? this.context.pages().filter((p) => !p.isClosed()) : [];
    const tabIndex = Math.max(0, pages.indexOf(page));

    const dom = await page
      .evaluate((needText) => {
        document.querySelectorAll('[data-coucou-idx]').forEach((el) => {
          el.removeAttribute('data-coucou-idx');
        });

        const vh = window.innerHeight || 900;
        const selector = [
          'input:not([type="hidden"])',
          'textarea',
          'select',
          'button',
          'a[href]',
          '[role="button"]',
          '[role="link"]',
          '[role="option"]',
          '[role="listitem"] a',
          '[role="textbox"]',
          '[role="searchbox"]',
          '[role="combobox"]',
          '[role="tab"]',
          '[role="menuitem"]',
          '[contenteditable="true"]',
          'video',
        ].join(',');

        const candidates = [];
        const seen = new Set();
        for (const el of document.querySelectorAll(selector)) {
          if (seen.has(el)) continue;
          seen.add(el);
          const style = window.getComputedStyle(el);
          if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            Number(style.opacity || '1') === 0
          ) {
            continue;
          }
          const rect = el.getBoundingClientRect();
          if (rect.width < 6 || rect.height < 6) continue;
          if (rect.bottom < -80 || rect.top > vh * 2.2) continue;

          const tag = el.tagName.toLowerCase();
          const role = (el.getAttribute('role') || '').toLowerCase();
          const aria = (el.getAttribute('aria-label') || '').trim();
          const placeholder = (el.getAttribute('placeholder') || '').trim();
          const name = (el.getAttribute('name') || '').trim();
          const titleAttr = (el.getAttribute('title') || '').trim();
          const rawText = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
          const href = tag === 'a' ? (el.getAttribute('href') || '').trim() : '';

          const label = aria || placeholder || titleAttr || rawText || name;
          if (tag === 'a' && !label && !href.includes('/watch')) continue;

          const inViewport = rect.top >= 0 && rect.bottom <= vh;
          let priority = inViewport ? 10 : 0;
          if (
            tag === 'input' ||
            tag === 'textarea' ||
            role === 'searchbox' ||
            role === 'textbox' ||
            role === 'combobox'
          ) {
            priority += 30;
          }
          if (el.id === 'video-title' || href.startsWith('/watch')) {
            priority += 15;
          }
          if (tag === 'button' || role === 'button') {
            priority += 10;
          }
          if (tag === 'video') {
            priority += 12;
          }

          candidates.push({
            el,
            priority,
            top: rect.top,
            tag,
            role,
            name,
            type: (el.getAttribute('type') || '').toLowerCase(),
            label: label.slice(0, 90),
            value:
              tag === 'input' || tag === 'textarea' || tag === 'select'
                ? String(el.value || '').slice(0, 60)
                : '',
            href: href.slice(0, 80),
          });
        }

        candidates.sort((a, b) => b.priority - a.priority || a.top - b.top);
        const picked = candidates.slice(0, 80);
        picked.sort((a, b) => a.top - b.top);

        const elements = [];
        picked.forEach((item, idx) => {
          item.el.setAttribute('data-coucou-idx', String(idx));
          const kind =
            item.role ||
            (item.tag === 'a'
              ? 'link'
              : item.tag === 'input'
                ? item.type || 'input'
                : item.tag);
          const parts = [`[${idx}]`, kind];
          if (item.name) parts.push(`name=${item.name}`);
          if (item.label) parts.push(`"${item.label}"`);
          if (item.value) parts.push(`val="${item.value}"`);
          if (item.href && item.href.startsWith('/watch')) parts.push(`(${item.href})`);
          elements.push(parts.join(' '));
        });

        const videos = Array.from(document.querySelectorAll('video')).map((v) => ({
          paused: Boolean(v.paused),
          ended: Boolean(v.ended),
          readyState: Number(v.readyState || 0),
          currentTime: Number((v.currentTime || 0).toFixed(2)),
          duration: Number.isFinite(v.duration) ? Number(v.duration.toFixed(1)) : 0,
          muted: Boolean(v.muted),
        }));

        const textPreview = needText
          ? String(document.body?.innerText || '')
              .replace(/\n{3,}/g, '\n\n')
              .replace(/[ \t]{2,}/g, ' ')
              .trim()
              .slice(0, 1200)
          : '';

        return {
          elements,
          videos,
          videoPlaying: videos.some((v) => !v.paused && !v.ended),
          textPreview,
        };
      }, includeText)
      .catch(() => ({ elements: [], videos: [], videoPlaying: false, textPreview: '' }));

    // Independent temporal verification of media playback advancement when a video is present
    let videoPlayingVerified = dom.videoPlaying;
    if (dom.videos.length > 0 && dom.videoPlaying) {
      await page.waitForTimeout(350);
      const sampled = await page
        .evaluate(() =>
          Array.from(document.querySelectorAll('video')).map((v) => ({
            paused: Boolean(v.paused),
            ended: Boolean(v.ended),
            currentTime: Number(v.currentTime || 0),
            readyState: Number(v.readyState || 0),
          })),
        )
        .catch(() => []);
      if (sampled.length > 0) {
        videoPlayingVerified = sampled.some((s, i) => {
          const prev = dom.videos[i];
          const advanced = prev ? s.currentTime > prev.currentTime : false;
          return !s.paused && !s.ended && (advanced || s.readyState >= 3);
        });
      }
    }

    return {
      ok: true,
      browser: this.activeBrowserKind || 'chromium',
      tabIndex,
      tabCount: pages.length || 1,
      url,
      title,
      videoPlaying: dom.videoPlaying,
      videoPlayingVerified,
      videos: dom.videos,
      elementCount: dom.elements.length,
      elements: dom.elements,
      textPreview: dom.textPreview,
    };
  }

  async browserOpen({ url, browser = 'auto' }) {
    const safeUrl = await validatePublicUrl(url, this.allowDomains);
    const page = await this.ensureBrowser(browser);
    await page.bringToFront().catch(() => {});
    await page.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
    await this.settle(page, 600);
    return await this.snapshotState(page, true);
  }

  async browserState({ includeText = true } = {}) {
    const page = this.currentPageOrThrow();
    await this.assertCurrentUrlAllowed(page);
    return await this.snapshotState(page, Boolean(includeText));
  }

  async browserAct({ action, index, text, value, key, submit, direction = 'down', ms = 1200 }) {
    const page = this.currentPageOrThrow();
    const act = String(action || '').trim().toLowerCase();
    const prevUrl = page.url();
    await page.bringToFront().catch(() => {});

    const locatorForIndex = (idx) => page.locator(`[data-coucou-idx="${idx}"]`).first();

    switch (act) {
      case 'click': {
        if (typeof index === 'number' && Number.isFinite(index)) {
          const loc = locatorForIndex(index);
          await loc.scrollIntoViewIfNeeded().catch(() => {});
          await loc.click({ timeout: 8000 });
        } else if (text) {
          const target = page
            .getByRole('link', { name: String(text), exact: false })
            .or(page.getByRole('button', { name: String(text), exact: false }))
            .or(page.getByText(String(text), { exact: false }))
            .first();
          await target.scrollIntoViewIfNeeded().catch(() => {});
          await target.click({ timeout: 8000 });
        } else {
          return { ok: false, error: 'click requires element index or text label.' };
        }
        await this.settle(page, 1100);
        break;
      }
      case 'type': {
        const typed = String(text ?? value ?? '');
        if (!typed) {
          return { ok: false, error: 'type requires non-empty text.' };
        }
        const editableSel =
          'input[name="search_query"], input[type="search"], input[role="combobox"], input[type="text"], textarea, [role="searchbox"], [role="textbox"], [contenteditable="true"]';
        let loc;
        if (typeof index === 'number' && Number.isFinite(index)) {
          loc = locatorForIndex(index);
          const isDirectEditable = await loc
            .evaluate((el) => {
              const t = el.tagName;
              const r = (el.getAttribute('role') || '').toLowerCase();
              return (
                t === 'INPUT' ||
                t === 'TEXTAREA' ||
                el.isContentEditable ||
                r === 'searchbox' ||
                r === 'textbox' ||
                r === 'combobox'
              );
            })
            .catch(() => false);
          if (!isDirectEditable) {
            await loc.scrollIntoViewIfNeeded().catch(() => {});
            await loc.click({ timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(180);
            const activeFocused = await page
              .evaluate(() => {
                const a = document.activeElement;
                return Boolean(a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable));
              })
              .catch(() => false);
            loc = activeFocused ? page.locator(':focus').first() : page.locator(editableSel).first();
          }
        } else {
          loc = page.locator(editableSel).first();
        }
        await loc.scrollIntoViewIfNeeded().catch(() => {});
        await loc.click({ timeout: 6000 });
        try {
          await loc.fill(typed, { timeout: 6000 });
        } catch {
          await page.keyboard.press('Control+A').catch(() => {});
          await page.keyboard.type(typed, { delay: 16 });
        }
        if (submit === true) {
          const beforeSubmitUrl = page.url();
          await page.waitForTimeout(150);
          await loc.press('Enter').catch(async () => {
            await page.keyboard.press('Enter');
          });
          await this.settle(page, 900);
          if (page.url() === beforeSubmitUrl) {
            const searchBtn = page
              .locator('button[aria-label*="Search" i], button#search-icon-legacy, button[type="submit"]')
              .first();
            if ((await searchBtn.count().catch(() => 0)) > 0) {
              await searchBtn.click({ timeout: 3000 }).catch(() => {});
              await this.settle(page, 900);
            }
          }
        } else {
          await this.settle(page, 300);
        }
        break;
      }
      case 'press_key': {
        const k = String(key || text || 'Enter').trim();
        await page.keyboard.press(k);
        await this.settle(page, 600);
        break;
      }
      case 'select': {
        if (typeof index !== 'number' || !Number.isFinite(index)) {
          return { ok: false, error: 'select requires element index.' };
        }
        const loc = locatorForIndex(index);
        await loc.selectOption(String(value ?? text ?? ''));
        await this.settle(page, 350);
        break;
      }
      case 'scroll': {
        const dir = String(direction || 'down').toLowerCase();
        await page.evaluate((d) => {
          const step = Math.round((window.innerHeight || 800) * 0.78);
          if (d === 'up') window.scrollBy(0, -step);
          else if (d === 'top') window.scrollTo(0, 0);
          else if (d === 'bottom') window.scrollTo(0, document.body.scrollHeight);
          else window.scrollBy(0, step);
        }, dir);
        await this.settle(page, 250);
        break;
      }
      case 'back': {
        await page.goBack({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
        await this.settle(page, 450);
        break;
      }
      case 'forward': {
        await page.goForward({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
        await this.settle(page, 450);
        break;
      }
      case 'wait': {
        const clamped = Math.max(100, Math.min(Number(ms) || 1200, 8000));
        await page.waitForTimeout(clamped);
        await this.assertCurrentUrlAllowed(page);
        break;
      }
      case 'play_media': {
        await page.evaluate(async () => {
          const v = document.querySelector('video, audio');
          if (v) {
            try {
              await v.play();
            } catch {
              const btn = document.querySelector('.ytp-play-button, button[aria-label*="Play" i]');
              if (btn) btn.click();
            }
          }
        });
        await this.settle(page, 450);
        break;
      }
      case 'pause_media': {
        await page.evaluate(() => {
          const v = document.querySelector('video, audio');
          if (v) v.pause();
        });
        await this.settle(page, 250);
        break;
      }
      default:
        return {
          ok: false,
          error: `Unsupported browser_act action '${action}'. Supported: click, type, press_key, select, scroll, back, forward, wait, play_media, pause_media.`,
        };
    }

    const snap = await this.snapshotState(page, true);
    return {
      ...snap,
      action: act,
      previousUrl: prevUrl,
    };
  }

  async browserTabs({ action = 'list', index = 0, url }) {
    if (!this.context) {
      if (action === 'new' && url) {
        return await this.browserOpen({ url });
      }
      return { ok: true, tabCount: 0, tabs: [] };
    }
    const act = String(action || 'list').toLowerCase();
    let pages = this.context.pages().filter((p) => !p.isClosed());

    if (act === 'new') {
      const p = await this.context.newPage();
      p.setDefaultTimeout(15000);
      this.page = p;
      await p.bringToFront().catch(() => {});
      if (url) {
        const safeUrl = await validatePublicUrl(url, this.allowDomains);
        await p.goto(safeUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
        await this.settle(p, 500);
      }
      return await this.snapshotState(p, true);
    }

    if (act === 'switch') {
      if (index < 0 || index >= pages.length) {
        return { ok: false, error: `Tab index ${index} out of range (0..${Math.max(0, pages.length - 1)}).` };
      }
      this.page = pages[index];
      await this.page.bringToFront().catch(() => {});
      return await this.snapshotState(this.page, true);
    }

    if (act === 'close') {
      if (pages.length <= 1) {
        return { ok: false, error: 'Cannot close the last open browser tab.' };
      }
      const target = pages[index] || this.page;
      await target.close();
      pages = this.context.pages().filter((p) => !p.isClosed());
      this.page = pages[0];
      if (this.page) await this.page.bringToFront().catch(() => {});
    }

    const list = [];
    for (let i = 0; i < pages.length; i += 1) {
      list.push({
        index: i,
        active: pages[i] === this.page,
        title: await pages[i].title().catch(() => ''),
        url: pages[i].url(),
      });
    }
    return { ok: true, tabCount: list.length, tabs: list };
  }

  async browserExtract({ selector, maxChars = 4000 } = {}) {
    const page = this.currentPageOrThrow();
    await this.assertCurrentUrlAllowed(page);
    const limit = Math.max(200, Math.min(Number(maxChars) || 4000, 12000));
    const data = await page.evaluate(
      ({ sel, lim }) => {
        const root = sel ? document.querySelector(sel) : document.body;
        const text = String(root?.innerText || '')
          .replace(/\n{3,}/g, '\n\n')
          .replace(/[ \t]{2,}/g, ' ')
          .trim()
          .slice(0, lim);
        const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
          .slice(0, 15)
          .map((h) => (h.innerText || '').trim())
          .filter(Boolean);
        return { text, headings };
      },
      { sel: selector || null, lim: limit },
    );
    return {
      ok: true,
      url: page.url(),
      title: await page.title().catch(() => ''),
      headings: data.headings,
      text: data.text,
    };
  }

  async browserScreenshot({ fullPage = false } = {}) {
    const page = this.currentPageOrThrow();
    await this.assertCurrentUrlAllowed(page);
    const buf = await page.screenshot({
      type: 'jpeg',
      quality: 68,
      fullPage: Boolean(fullPage),
    });
    const viewport = page.viewportSize() || { width: 1280, height: 800 };
    return {
      ok: true,
      mimeType: 'image/jpeg',
      width: viewport.width,
      height: viewport.height,
      bytes: buf.length,
      url: page.url(),
      title: await page.title().catch(() => ''),
      imageBase64: buf.toString('base64'),
    };
  }

  async browserLoginPause({ reason = 'User login or MFA needed before continuing.' } = {}) {
    const page = this.currentPageOrThrow();
    await page.bringToFront().catch(() => {});
    return {
      ok: true,
      awaitingUserLogin: true,
      url: page.url(),
      title: await page.title().catch(() => ''),
      reason,
    };
  }

  async close() {
    if (this.context) {
      await this.context.close().catch(() => {});
      this.context = null;
      this.page = null;
      this.activeBrowserKind = null;
      this.activeBrowserPath = null;
    }
  }
}

export const BROWSER_TOOLS = [
  {
    name: 'browser_open',
    description:
      'Open a public http/https URL in Brave, Chrome, or Edge and return indexed interactive page elements ([idx]) plus visible text.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public http/https URL (e.g. https://www.youtube.com).' },
        browser: {
          type: 'string',
          enum: ['auto', 'brave', 'chrome', 'edge'],
          description: 'Preferred browser binary (defaults to Brave if installed).',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_state',
    description: 'Inspect current browser tab URL, title, video playback status, and indexed interactive elements ([idx]).',
    inputSchema: {
      type: 'object',
      properties: {
        includeText: { type: 'boolean' },
      },
    },
  },
  {
    name: 'browser_act',
    description:
      'Interact with the open browser page: click an element [idx] or text, type into an input [idx] (set submit=true for search boxes), press_key, select, scroll, back, forward, wait, or play_media.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['click', 'type', 'press_key', 'select', 'scroll', 'back', 'forward', 'wait', 'play_media', 'pause_media'],
        },
        index: { type: 'integer', description: 'Element [idx] from browser_open / browser_state.' },
        text: { type: 'string', description: 'Text to type, or visible label fallback for click.' },
        value: { type: 'string', description: 'Option value for select.' },
        key: { type: 'string', description: 'Key name for press_key (e.g. Enter, Space, PageDown).' },
        submit: { type: 'boolean', description: 'Press Enter immediately after typing.' },
        direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'] },
        ms: { type: 'integer', description: 'Wait duration in milliseconds (max 8000).' },
      },
      required: ['action'],
    },
  },
  {
    name: 'browser_tabs',
    description: 'Manage browser tabs: list, open a new tab, switch tab index, or close a tab.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'new', 'switch', 'close'] },
        index: { type: 'integer' },
        url: { type: 'string' },
      },
      required: ['action'],
    },
  },
  {
    name: 'browser_extract',
    description: 'Extract readable headings and body text from the active browser page.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        maxChars: { type: 'integer' },
      },
    },
  },
  {
    name: 'browser_screenshot',
    description: 'Capture a screenshot of the active browser page for visual inspection.',
    inputSchema: {
      type: 'object',
      properties: {
        fullPage: { type: 'boolean' },
      },
    },
  },
  {
    name: 'browser_login_pause',
    description: 'Pause autonomous actions so the user can sign in or complete CAPTCHA/MFA safely.',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string' },
      },
    },
  },
];

function writeRpc(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function runStdioServer(allowDomains, preferredBrowser) {
  const ctrl = new BrowserSessionController(allowDomains, preferredBrowser);

  const shutdown = async () => {
    await ctrl.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('close', () => {
    void shutdown();
  });

  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    const { id, method, params = {} } = msg;
    if (method === 'notifications/initialized' || id === undefined || id === null) {
      continue;
    }

    try {
      if (method === 'initialize') {
        writeRpc({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          },
        });
      } else if (method === 'ping') {
        writeRpc({ jsonrpc: '2.0', id, result: {} });
      } else if (method === 'tools/list') {
        writeRpc({ jsonrpc: '2.0', id, result: { tools: BROWSER_TOOLS } });
      } else if (method === 'tools/call') {
        const name = String(params.name || '');
        const args = params.arguments || {};
        let out;
        switch (name) {
          case 'browser_open':
            out = await ctrl.browserOpen(args);
            break;
          case 'browser_state':
            out = await ctrl.browserState(args);
            break;
          case 'browser_act':
            out = await ctrl.browserAct(args);
            break;
          case 'browser_tabs':
            out = await ctrl.browserTabs(args);
            break;
          case 'browser_extract':
            out = await ctrl.browserExtract(args);
            break;
          case 'browser_screenshot':
            out = await ctrl.browserScreenshot(args);
            break;
          case 'browser_login_pause':
            out = await ctrl.browserLoginPause(args);
            break;
          default:
            out = { ok: false, error: `Unknown browser tool '${name}'.` };
        }
        writeRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(out) }],
          },
        });
      } else {
        writeRpc({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
    } catch (err) {
      if (method === 'tools/call') {
        writeRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                }),
              },
            ],
          },
        });
      } else {
        writeRpc({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
        });
      }
    }
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.checkOnly) {
    const browsers = browserCandidates(parsed.preferredBrowser);
    process.stdout.write(
      JSON.stringify({
        ok: browsers.length > 0,
        playwrightCore: true,
        browsers,
      }) + '\n',
    );
    process.exit(browsers.length > 0 ? 0 : 1);
  }
  await runStdioServer(parsed.allowDomains, parsed.preferredBrowser);
}
