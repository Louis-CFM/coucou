"""Hardened Windows UIA & Office COM stdio MCP sidecar for OK Coucou.

Selectively adapted from microsoft/UFO (`ufo/client/mcp/local_servers/`,
Copyright (c) Microsoft Corporation, MIT License):
- Excludes LangChain, FAISS, SentenceTransformers, PyTorch, Azure SDK, AIP, and arbitrary CLI shell tools.
- Restores `pyautogui.FAILSAFE = True`.
- Replaces arbitrary `getattr` dispatch with a closed static action dispatcher.
- Enforces `ComputerUseWindowsConfig` process/window protections (blocks self-automation against Coucou
  and sensitive system/credential windows) and returns `beforeText` / `afterText` / `expected` /
  `observed` evidence for Rust `voice/evidence.rs`.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Optional

BLOCKED_APP_TOKENS = (
    "coucou",
    "regedit",
    "taskmgr",
    "mmc",
    "secpol",
    "gpedit",
    "1password",
    "bitwarden",
    "keepass",
    "credential",
    "consent.exe",
)

RESERVED_DEVICE_RE = re.compile(r"^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\..*)?$", re.IGNORECASE)
BLOCKED_OS_PREFIXES = (
    "c:\\windows",
    "c:\\program files",
    "c:\\program files (x86)",
    "c:\\system volume information",
)


def is_sensitive_target(title: str) -> Optional[str]:
    lower = title.strip().lower()
    for token in BLOCKED_APP_TOKENS:
        if token in lower:
            return f"Blocked UI action targeting sensitive or self-referential window '{title}'."
    return None


def validate_office_save_path(raw_path: str) -> Optional[str]:
    trimmed = raw_path.strip()
    if not trimmed or "\0" in trimmed or ".." in Path(trimmed).parts:
        return "Invalid destination file path."
    # Block NTFS ADS outside drive letter C:
    rest = trimmed[2:] if len(trimmed) >= 2 and trimmed[1] == ":" else trimmed
    if ":" in rest:
        return "Blocked NTFS alternate data stream path."
    for part in Path(trimmed).parts:
        clean = part.rstrip(". ")
        if RESERVED_DEVICE_RE.match(clean):
            return f"Blocked reserved Windows device name '{part}'."
    norm = str(Path(trimmed).resolve()).replace("/", "\\").lower()
    if any(norm == p or norm.startswith(p + "\\") for p in BLOCKED_OS_PREFIXES):
        return f"Blocked saving Office file inside protected OS folder '{trimmed}'."
    return None


class HardenedDesktopController:
    def __init__(self, enable_uia: bool, enable_office: bool) -> None:
        self.enable_uia = enable_uia
        self.enable_office = enable_office
        self._selected_hwnd: Optional[int] = None
        self._selected_title: str = ""
        self._controls_cache: dict[str, Any] = {}
        self._windows_cache: dict[str, Any] = {}

        if sys.platform == "win32":
            try:
                import pyautogui

                pyautogui.FAILSAFE = True
            except Exception:
                pass

    def _require_windows(self) -> None:
        if sys.platform != "win32":
            raise RuntimeError("Windows UIA/COM automation is only available on Windows hosts.")

    def get_desktop_app_info(self) -> dict[str, Any]:
        self._require_windows()
        from pywinauto import Desktop

        self._windows_cache.clear()
        items = []
        for idx, win in enumerate(Desktop(backend="uia").windows(), start=1):
            try:
                if not win.is_visible():
                    continue
                title = (win.window_text() or "").strip()
                if not title:
                    continue
                wid = f"w{idx}"
                self._windows_cache[wid] = win
                items.append({"id": wid, "title": title, "className": win.class_name()})
                if len(items) >= 25:
                    break
            except Exception:
                continue
        return {"ok": True, "windows": items}

    def select_application_window(self, window_id: str) -> dict[str, Any]:
        self._require_windows()
        win = self._windows_cache.get(window_id)
        if win is None:
            return {"ok": False, "error": f"Unknown window_id '{window_id}'. Call get_desktop_app_info first."}
        title = (win.window_text() or "").strip()
        if err := is_sensitive_target(title):
            return {"ok": False, "error": err}
        win.set_focus()
        self._selected_hwnd = getattr(win, "handle", None)
        self._selected_title = title
        return {"ok": True, "selected": title, "windowId": window_id}

    def get_app_window_controls_info(self) -> dict[str, Any]:
        self._require_windows()
        win = self._resolve_active_window()
        if win is None:
            return {"ok": False, "error": "No window selected. Call select_application_window first."}
        self._controls_cache.clear()
        controls = []
        for idx, ctrl in enumerate(win.descendants(), start=1):
            try:
                if not ctrl.is_visible() or not ctrl.is_enabled():
                    continue
                info = ctrl.element_info
                name = (info.name or "").strip()
                ctype = info.control_type or ""
                if not name and ctype not in {"Edit", "Button", "CheckBox", "ComboBox", "MenuItem", "TabItem"}:
                    continue
                cid = f"c{idx}"
                self._controls_cache[cid] = ctrl
                controls.append({"id": cid, "name": name[:80], "type": ctype})
                if len(controls) >= 50:
                    break
            except Exception:
                continue
        return {"ok": True, "window": self._selected_title, "controls": controls}

    def click_input(self, control_id: str, double: bool = False) -> dict[str, Any]:
        self._require_windows()
        ctrl = self._controls_cache.get(control_id)
        if ctrl is None:
            return {"ok": False, "error": f"Control '{control_id}' not found. Refresh controls first."}
        win = self._resolve_active_window()
        if win is not None and (err := is_sensitive_target(win.window_text() or "")):
            return {"ok": False, "error": err}
        before = self._read_window_text(win)
        if double:
            ctrl.double_click_input()
        else:
            ctrl.click_input()
        after = self._read_window_text(win)
        return {"ok": True, "clicked": control_id, "beforeText": before, "afterText": after}

    def set_edit_text(self, control_id: str, text: str) -> dict[str, Any]:
        self._require_windows()
        ctrl = self._controls_cache.get(control_id)
        if ctrl is None:
            return {"ok": False, "error": f"Control '{control_id}' not found."}
        win = self._resolve_active_window()
        if win is not None and (err := is_sensitive_target(win.window_text() or "")):
            return {"ok": False, "error": err}
        ctrl.set_edit_text(text)
        observed = ""
        try:
            observed = str(ctrl.window_text() or "")
        except Exception:
            pass
        return {
            "ok": True,
            "controlId": control_id,
            "expected": text,
            "observed": observed,
        }

    def keyboard_input(self, keys: str) -> dict[str, Any]:
        self._require_windows()
        import pywinauto.keyboard as kb

        win = self._resolve_active_window()
        if win is not None and (err := is_sensitive_target(win.window_text() or "")):
            return {"ok": False, "error": err}
        kb.send_keys(keys, with_spaces=True, pause=0.02)
        return {"ok": True, "sent": keys}

    # ── Hardened Office COM Actions ─────────────────────────────────────────

    def word_insert_text(self, text: str) -> dict[str, Any]:
        self._require_windows()
        import win32com.client

        word = win32com.client.GetActiveObject("Word.Application")
        doc = word.ActiveDocument
        before_count = doc.Characters.Count
        sel = word.Selection
        sel.TypeText(text)
        after_count = doc.Characters.Count
        return {
            "ok": after_count >= before_count,
            "expected": text,
            "observed": str(doc.Content.Text or "")[-max(200, len(text) + 40) :],
        }

    def word_save_as(self, path: str) -> dict[str, Any]:
        self._require_windows()
        if err := validate_office_save_path(path):
            return {"ok": False, "error": err}
        import win32com.client

        word = win32com.client.GetActiveObject("Word.Application")
        doc = word.ActiveDocument
        abs_path = str(Path(path).resolve())
        doc.SaveAs2(abs_path)
        exists = Path(abs_path).is_file()
        return {"ok": exists, "savedPath": abs_path, "commitPhrase": "Saved" if exists else ""}

    def excel_get_range(self, cell_range: str) -> dict[str, Any]:
        self._require_windows()
        import win32com.client

        excel = win32com.client.GetActiveObject("Excel.Application")
        ws = excel.ActiveSheet
        val = ws.Range(cell_range).Value
        return {"ok": True, "sheet": ws.Name, "range": cell_range, "value": val}

    def excel_set_cell(self, cell: str, value: str) -> dict[str, Any]:
        self._require_windows()
        import win32com.client

        excel = win32com.client.GetActiveObject("Excel.Application")
        ws = excel.ActiveSheet
        ws.Range(cell).Value = value
        readback = str(ws.Range(cell).Value or "")
        return {"ok": True, "cell": cell, "expected": value, "observed": readback}

    def _resolve_active_window(self) -> Any:
        from pywinauto import Desktop

        if self._selected_hwnd is None:
            return None
        try:
            return Desktop(backend="uia").window(handle=self._selected_hwnd)
        except Exception:
            return None

    def _read_window_text(self, win: Any) -> str:
        if win is None:
            return ""
        try:
            return str(win.window_text() or "")
        except Exception:
            return ""


async def _serve(enable_uia: bool, enable_office: bool) -> None:
    import mcp.server.stdio
    import mcp.types as types
    from mcp.server import Server

    ctrl = HardenedDesktopController(enable_uia, enable_office)
    server = Server("coucou-desktop-mcp")

    @server.list_tools()
    async def list_tools() -> list[types.Tool]:
        tools: list[types.Tool] = []
        if enable_uia:
            tools.extend(
                [
                    types.Tool(
                        name="get_desktop_app_info",
                        description="List visible desktop application windows with their IDs.",
                        inputSchema={"type": "object", "properties": {}},
                    ),
                    types.Tool(
                        name="select_application_window",
                        description="Focus a visible window by window_id from get_desktop_app_info.",
                        inputSchema={
                            "type": "object",
                            "properties": {"window_id": {"type": "string"}},
                            "required": ["window_id"],
                        },
                    ),
                    types.Tool(
                        name="get_app_window_controls_info",
                        description="List enabled interactive UI controls in the currently selected window.",
                        inputSchema={"type": "object", "properties": {}},
                    ),
                    types.Tool(
                        name="click_input",
                        description="Click a UI control by control_id in the selected window.",
                        inputSchema={
                            "type": "object",
                            "properties": {
                                "control_id": {"type": "string"},
                                "double": {"type": "boolean"},
                            },
                            "required": ["control_id"],
                        },
                    ),
                    types.Tool(
                        name="set_edit_text",
                        description="Set text in an editable control by control_id and verify read-back.",
                        inputSchema={
                            "type": "object",
                            "properties": {
                                "control_id": {"type": "string"},
                                "text": {"type": "string"},
                            },
                            "required": ["control_id", "text"],
                        },
                    ),
                    types.Tool(
                        name="keyboard_input",
                        description="Send safe keystrokes to the focused window.",
                        inputSchema={
                            "type": "object",
                            "properties": {"keys": {"type": "string"}},
                            "required": ["keys"],
                        },
                    ),
                ]
            )
        if enable_office:
            tools.extend(
                [
                    types.Tool(
                        name="word_insert_text",
                        description="Insert text at the cursor in Microsoft Word.",
                        inputSchema={
                            "type": "object",
                            "properties": {"text": {"type": "string"}},
                            "required": ["text"],
                        },
                    ),
                    types.Tool(
                        name="word_save_as",
                        description="Save active Microsoft Word document to a validated path.",
                        inputSchema={
                            "type": "object",
                            "properties": {"path": {"type": "string"}},
                            "required": ["path"],
                        },
                    ),
                    types.Tool(
                        name="excel_get_range",
                        description="Read cell or range values from active Microsoft Excel sheet.",
                        inputSchema={
                            "type": "object",
                            "properties": {"cell_range": {"type": "string"}},
                            "required": ["cell_range"],
                        },
                    ),
                    types.Tool(
                        name="excel_set_cell",
                        description="Write a value into a cell on the active Microsoft Excel sheet.",
                        inputSchema={
                            "type": "object",
                            "properties": {
                                "cell": {"type": "string"},
                                "value": {"type": "string"},
                            },
                            "required": ["cell", "value"],
                        },
                    ),
                ]
            )
        return tools

    @server.call_tool()
    async def call_tool(name: str, arguments: dict[str, Any]) -> list[types.TextContent]:
        args = arguments or {}
        dispatch = {
            "get_desktop_app_info": lambda: ctrl.get_desktop_app_info(),
            "select_application_window": lambda: ctrl.select_application_window(str(args.get("window_id", ""))),
            "get_app_window_controls_info": lambda: ctrl.get_app_window_controls_info(),
            "click_input": lambda: ctrl.click_input(str(args.get("control_id", "")), bool(args.get("double", False))),
            "set_edit_text": lambda: ctrl.set_edit_text(str(args.get("control_id", "")), str(args.get("text", ""))),
            "keyboard_input": lambda: ctrl.keyboard_input(str(args.get("keys", ""))),
            "word_insert_text": lambda: ctrl.word_insert_text(str(args.get("text", ""))),
            "word_save_as": lambda: ctrl.word_save_as(str(args.get("path", ""))),
            "excel_get_range": lambda: ctrl.excel_get_range(str(args.get("cell_range", "A1"))),
            "excel_set_cell": lambda: ctrl.excel_set_cell(str(args.get("cell", "A1")), str(args.get("value", ""))),
        }
        handler = dispatch.get(name)
        if handler is None:
            res = {"ok": False, "error": f"Unknown tool '{name}'"}
        else:
            try:
                res = await asyncio.to_thread(handler)
            except Exception as exc:
                res = {"ok": False, "error": str(exc)}
        return [types.TextContent(type="text", text=json.dumps(res, default=str))]

    async with mcp.server.stdio.stdio_server() as (read_stream, write_stream):
        await server.run(read_stream, write_stream, server.create_initialization_options())


def main() -> int:
    parser = argparse.ArgumentParser(description="OK Coucou hardened UIA/Office MCP sidecar")
    parser.add_argument("--enable-uia", action="store_true")
    parser.add_argument("--enable-office", action="store_true")
    args = parser.parse_args()
    asyncio.run(_serve(args.enable_uia, args.enable_office))
    return 0


if __name__ == "__main__":
    sys.exit(main())
