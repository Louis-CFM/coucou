"""Hardened stdio MCP sidecar wrapping `browser-use` for OK Coucou.

Adapted from browser-use/browser-use (MIT License, Copyright (c) 2024 Gregor Zunic):
- Enforces `ANONYMIZED_TELEMETRY=false` before importing `browser_use`
- Exposes typed structured browser tools (`browser_open`, `browser_state`, `browser_act`,
  `browser_screenshot`, `browser_login_pause`) instead of arbitrary Python `exec`/`eval`
- Enforces DomainRules blocking `file://`, `javascript:`, `data:`, non-public IPs,
  and origins outside configured `--allow-domain` filters
- Returns compact CDP AX-tree snapshots + before/after visible text for Rust `evidence.rs`
"""

from __future__ import annotations

import argparse
import asyncio
import ipaddress
import json
import os
import sys
from typing import Any, Literal, Optional
from urllib.parse import urlparse

# Force zero-telemetry BEFORE importing browser_use
os.environ["ANONYMIZED_TELEMETRY"] = "false"
os.environ["DO_NOT_TRACK"] = "1"
os.environ["BROWSER_USE_LOGGING_LEVEL"] = "error"

MAX_STATE_CHARS = 8_000


def _is_non_public_host(host: str) -> bool:
    h = host.strip("[]").lower()
    if h in {"localhost", "metadata.google.internal"} or h.endswith((".localhost", ".internal", ".local")):
        return True
    try:
        ip = ipaddress.ip_address(h)
        return (
            ip.is_loopback
            or ip.is_private
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        )
    except ValueError:
        return False


def validate_navigation_url(raw_url: str, allowed_domains: list[str]) -> Optional[str]:
    trimmed = raw_url.strip()
    if not trimmed:
        return "URL cannot be empty."
    parsed = urlparse(trimmed)
    if parsed.scheme.lower() not in {"http", "https"}:
        return f"Blocked unsafe URL scheme '{parsed.scheme}'."
    if parsed.username or parsed.password:
        return "Credentials inside URLs are blocked."
    host = (parsed.hostname or "").lower()
    if not host:
        return "URL is missing hostname."
    if _is_non_public_host(host):
        return f"Blocked non-public destination host '{host}'."
    if allowed_domains:
        ok = False
        for pat in allowed_domains:
            p = pat.strip().lower().lstrip("*.")
            if p and (host == p or host.endswith(f".{p}")):
                ok = True
                break
        if not ok:
            return f"Host '{host}' is not in configured allowed domains."
    return None


class CoucouBrowserSession:
    def __init__(self, allowed_domains: list[str]) -> None:
        self.allowed_domains = allowed_domains
        self._browser: Any = None
        self._harness: Any = None
        self._lock = asyncio.Lock()

    async def _ensure_browser(self) -> Any:
        if self._harness is not None:
            return self._harness
        try:
            from browser_use import Browser
            from browser_use.domains import DomainRules
        except ImportError as exc:
            raise RuntimeError(
                "Python package `browser-use==1.0.10` is not installed in the configured Python environment."
            ) from exc

        rules = DomainRules(
            allowed_domains=self.allowed_domains or None,
            block_ip_addresses=True,
        )
        self._browser = Browser(domain_rules=rules)
        await self._browser.start()
        self._harness = self._browser
        return self._harness

    async def open(self, url: str) -> dict[str, Any]:
        err = validate_navigation_url(url, self.allowed_domains)
        if err:
            return {"ok": False, "error": err}
        async with self._lock:
            b = await self._ensure_browser()
            page = await b.get_current_page()
            before_text = await self._visible_text(b)
            await page.goto(url)
            state_txt = await self._ax_state(b)
            after_text = await self._visible_text(b)
            return {
                "ok": True,
                "url": url,
                "beforeText": before_text[:1200],
                "afterText": after_text[:1200],
                "state": state_txt[:MAX_STATE_CHARS],
            }

    async def state(self) -> dict[str, Any]:
        async with self._lock:
            b = await self._ensure_browser()
            state_txt = await self._ax_state(b)
            return {"ok": True, "state": state_txt[:MAX_STATE_CHARS]}

    async def act(
        self,
        action: Literal["click", "type", "scroll", "back"],
        element_id: Optional[int] = None,
        text: Optional[str] = None,
        direction: Literal["down", "up"] = "down",
    ) -> dict[str, Any]:
        async with self._lock:
            b = await self._ensure_browser()
            page = await b.get_current_page()
            before_text = await self._visible_text(b)
            if action == "click":
                if element_id is None:
                    return {"ok": False, "error": "element_id is required for click"}
                await b.click_element_by_index(element_id)
            elif action == "type":
                if element_id is None or text is None:
                    return {"ok": False, "error": "element_id and text are required for type"}
                await b.input_text_by_index(element_id, text)
            elif action == "scroll":
                delta = 500 if direction == "down" else -500
                await page.evaluate(f"window.scrollBy(0, {delta})")
            elif action == "back":
                await page.go_back()
            else:
                return {"ok": False, "error": f"Unsupported action '{action}'"}

            after_text = await self._visible_text(b)
            state_txt = await self._ax_state(b)
            out: dict[str, Any] = {
                "ok": True,
                "action": action,
                "beforeText": before_text[:1200],
                "afterText": after_text[:1200],
                "state": state_txt[:MAX_STATE_CHARS],
            }
            if action == "type" and text is not None:
                out["expected"] = text
                out["observed"] = state_txt[:2000]
            return out

    async def screenshot(self) -> dict[str, Any]:
        async with self._lock:
            b = await self._ensure_browser()
            page = await b.get_current_page()
            title = await page.title()
            return {"ok": True, "url": page.url, "title": title}

    async def _ax_state(self, b: Any) -> str:
        try:
            summary = await b.get_state_as_text()
            return str(summary)[:MAX_STATE_CHARS]
        except Exception:
            page = await b.get_current_page()
            txt = await self._visible_text(b)
            return f"URL: {page.url}\n{txt[:MAX_STATE_CHARS]}"

    async def _visible_text(self, b: Any) -> str:
        try:
            page = await b.get_current_page()
            return str(await page.evaluate("document.body ? document.body.innerText : ''") or "")
        except Exception:
            return ""


async def _serve(allowed_domains: list[str]) -> None:
    import mcp.server.stdio
    import mcp.types as types
    from mcp.server import Server

    session = CoucouBrowserSession(allowed_domains)
    server = Server("coucou-browser-mcp")

    @server.list_tools()
    async def list_tools() -> list[types.Tool]:
        return [
            types.Tool(
                name="browser_open",
                description="Open a public http/https URL in the user's browser and return its compact AX tree.",
                inputSchema={
                    "type": "object",
                    "properties": {"url": {"type": "string"}},
                    "required": ["url"],
                },
            ),
            types.Tool(
                name="browser_state",
                description="Read the current browser page URL and compact interactive element tree.",
                inputSchema={"type": "object", "properties": {}},
            ),
            types.Tool(
                name="browser_act",
                description="Click an element index, type into a field index, scroll, or go back.",
                inputSchema={
                    "type": "object",
                    "properties": {
                        "action": {"type": "string", "enum": ["click", "type", "scroll", "back"]},
                        "element_id": {"type": "integer"},
                        "text": {"type": "string"},
                        "direction": {"type": "string", "enum": ["down", "up"]},
                    },
                    "required": ["action"],
                },
            ),
            types.Tool(
                name="browser_screenshot",
                description="Inspect current tab URL and title.",
                inputSchema={"type": "object", "properties": {}},
            ),
            types.Tool(
                name="browser_login_pause",
                description="Pause and ask the user to complete login or CAPTCHA manually.",
                inputSchema={
                    "type": "object",
                    "properties": {"reason": {"type": "string"}},
                    "required": ["reason"],
                },
            ),
        ]

    @server.call_tool()
    async def call_tool(name: str, arguments: dict[str, Any]) -> list[types.TextContent]:
        args = arguments or {}
        if name == "browser_open":
            res = await session.open(str(args.get("url", "")))
        elif name == "browser_state":
            res = await session.state()
        elif name == "browser_act":
            res = await session.act(
                args.get("action", "click"),
                args.get("element_id"),
                args.get("text"),
                args.get("direction", "down"),
            )
        elif name == "browser_screenshot":
            res = await session.screenshot()
        elif name == "browser_login_pause":
            res = {
                "ok": False,
                "manualRequired": True,
                "message": f"User action needed in browser: {args.get('reason', 'sign in manually')}",
            }
        else:
            res = {"ok": False, "error": f"Unknown tool: {name}"}
        return [types.TextContent(type="text", text=json.dumps(res))]

    async with mcp.server.stdio.stdio_server() as (read_stream, write_stream):
        await server.run(read_stream, write_stream, server.create_initialization_options())


def main() -> int:
    parser = argparse.ArgumentParser(description="OK Coucou hardened browser-use MCP sidecar")
    parser.add_argument("--allow-domain", action="append", default=[], help="Allowlisted domain pattern")
    args = parser.parse_args()
    asyncio.run(_serve(args.allow_domain))
    return 0


if __name__ == "__main__":
    sys.exit(main())
