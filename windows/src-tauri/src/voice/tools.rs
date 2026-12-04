// Shared provider-independent tool registry and scoped executors for « OK Coucou ».
// Every action is explicitly allowlisted, schema-validated, and path-confined:
// no arbitrary shell execution, no arbitrary filesystem reads, no silent sending.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use crate::settings::Settings;

use super::mcp_host::McpToolSpec;
use super::policy::{CapabilityDomain, ToolRiskTier, VerifyMode};
use super::provider::ToolDefinition;
use super::{capabilities, desktop_native, messaging, tools_workspace};

const MAX_READ_CHARS: usize = 6_000;
const MAX_LIST_ITEMS: usize = 30;

pub fn definitions() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition::core(
            "pills",
            "Add, remove, set as main or list the pills shown in the island at the top of the screen. At most 4 pills besides the main one: remove one first if needed.",
            json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["add", "remove", "set_main", "list"] },
                    "names": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Pill names as listed (e.g. Stripe, GitHub, Cursor). Empty for list."
                    }
                },
                "required": ["action"]
            }),
            true,
            ToolRiskTier::Tier1AppSafe,
        ),
        ToolDefinition::core(
            "music",
            "Control Spotify: play or pause, next, previous, set the volume, or search a song, an artist or a playlist in Spotify.",
            json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["play_pause", "next", "previous", "set_volume", "search"] },
                    "query": { "type": "string", "description": "What to search, for search." },
                    "volume": { "type": "integer", "minimum": 0, "maximum": 100, "description": "0-100 for set_volume." }
                },
                "required": ["action"]
            }),
            true,
            ToolRiskTier::Tier1AppSafe,
        ),
        ToolDefinition::core(
            "service_info",
            "Read the user's real data that Coucou already has, as JSON: active pills, coding agent sessions, Claude or Codex plan usage, Spotify now playing, and integration cards.",
            json!({ "type": "object", "properties": {} }),
            false,
            ToolRiskTier::Tier0ReadOnly,
        ),
        ToolDefinition::core(
            "notes",
            "List, read, or create notes and to-dos inside Coucou's Notetaker store.",
            json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "read", "create"] },
                    "query": { "type": "string", "description": "Note ID or title to read." },
                    "title": { "type": "string", "description": "Note title when creating a note." },
                    "body": { "type": "string", "description": "Note text content when creating a note." },
                    "todos": { "type": "array", "items": { "type": "string" }, "description": "Optional checklist items." },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 20 }
                },
                "required": ["action"]
            }),
            true,
            ToolRiskTier::Tier1AppSafe,
        ),
        ToolDefinition::core(
            "authorized_files",
            "List or read text/PDF files explicitly stored in Coucou's inbox or parked on the user's Coucou File Shelf. Never accesses arbitrary system folders.",
            json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "read"] },
                    "query": { "type": "string", "description": "Filename or path to read, or filter when listing." }
                },
                "required": ["action"]
            }),
            false,
            ToolRiskTier::Tier0ReadOnly,
        ),
        ToolDefinition::core(
            "integrations_info",
            "Read-only summary of enabled Coucou integrations and cached Outlook Mail inbox messages currently loaded by Coucou.",
            json!({
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "minimum": 1, "maximum": 20 }
                }
            }),
            false,
            ToolRiskTier::Tier0ReadOnly,
        ),
        ToolDefinition::core(
            "system_info",
            "Read basic local computer and Coucou status (OS, architecture, local date/time, voice model/provider, enabled integrations).",
            json!({ "type": "object", "properties": {} }),
            false,
            ToolRiskTier::Tier0ReadOnly,
        ),
        ToolDefinition::core(
            "open_app",
            "Open or focus an installed desktop application by name (Brave, Google Chrome, Edge, Visual Studio Code, Antigravity, File Explorer, Terminal, Spotify…) and verify it launched.",
            json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" }
                },
                "required": ["name"]
            }),
            true,
            ToolRiskTier::Tier1AppSafe,
        ),
        ToolDefinition::core(
            "open_folder",
            "Open an authorized workspace or user folder in File Explorer or an editor. Omit 'path' or pass 'project' to open the active project folder (never use placeholder paths like /path/to/...).",
            json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Optional real path, or 'project', 'desktop', 'documents', 'downloads'." },
                    "with": { "type": "string", "enum": ["explorer", "vscode", "antigravity", "cursor"] }
                }
            }),
            true,
            ToolRiskTier::Tier2ScopedWrite,
        ),
        ToolDefinition::core(
            "prepare_email",
            "Open the user's mail app with a draft email filled in, for the user to inspect and send manually (it is never sent automatically). The recipient must be an email address.",
            json!({
                "type": "object",
                "properties": {
                    "recipient": { "type": "string", "description": "An email address." },
                    "subject": { "type": "string" },
                    "body": { "type": "string", "description": "The full email text, written for the user." }
                },
                "required": ["recipient", "subject", "body"]
            }),
            true,
            ToolRiskTier::Tier1AppSafe,
        ),
        ToolDefinition::core(
            "explorer_inspect",
            "Inspect currently open Windows File Explorer windows, active paths, selected items, Quick Access pinned items, and Windows Known Folders.",
            json!({ "type": "object", "properties": {} }),
            false,
            ToolRiskTier::Tier0ReadOnly,
        ),
        ToolDefinition::core(
            "explorer_open_pinned",
            "Open a pinned Quick Access item or Known Folder (e.g., Documents, Downloads, Desktop, Pictures, Videos, or a pinned folder name) in File Explorer and verify it opened.",
            json!({
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "Pinned or Known Folder name such as 'Documents', 'Downloads', 'Desktop', 'Pictures', 'Videos', or folder name." }
                },
                "required": ["target"]
            }),
            true,
            ToolRiskTier::Tier1AppSafe,
        ),
        ToolDefinition::core(
            "fs_drives",
            "List mounted storage drives/volumes with free space, total capacity, label, and drive type.",
            json!({ "type": "object", "properties": {} }),
            false,
            ToolRiskTier::Tier0ReadOnly,
        ),
        ToolDefinition::core(
            "fs_known_folders",
            "Resolve standard user folders (Desktop, Documents, Downloads, Pictures, Videos, Music, Profile) including OneDrive-redirected paths.",
            json!({ "type": "object", "properties": {} }),
            false,
            ToolRiskTier::Tier0ReadOnly,
        ),
        ToolDefinition::core(
            "discover_tools",
            "Search the full catalog of Coucou capabilities and parameter schemas by keyword when the currently attached tools lack what you need.",
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Short keyword describing the capability needed (e.g., 'browser', 'word', 'git', 'search', 'screenshot')." }
                },
                "required": ["query"]
            }),
            false,
            ToolRiskTier::Tier0ReadOnly,
        ),
    ]
}

pub fn files_git_definitions() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "fs_find_files".into(),
            description: "Search files and folders across authorized workspaces or accessible PC drives/folders by name pattern, extension, recent modification days, or text content.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Filename or folder name substring to match." },
                    "path": { "type": "string", "description": "Optional starting folder or drive root (e.g. 'D:\\\\' or 'Downloads')." },
                    "extension": { "type": "string", "description": "Optional file extension filter like 'pdf', 'tsx', 'docx'." },
                    "content_query": { "type": "string", "description": "Optional text substring to match inside small files." },
                    "modified_within_days": { "type": "integer", "minimum": 1, "maximum": 3650 },
                    "max_results": { "type": "integer", "minimum": 1, "maximum": 100 }
                }
            }),
            mutates_state: false,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_storage_summary".into(),
            description: "Inspect drive space usage, top-level user folder sizes, large files, and safe non-destructive cleanup recommendations.".into(),
            parameters: json!({ "type": "object", "properties": {} }),
            mutates_state: false,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_list".into(),
            description: "List files and folders inside the user's authorized workspace folders.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Optional subfolder or absolute path inside workspace." }
                }
            }),
            mutates_state: false,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_read".into(),
            description: "Read a UTF-8 file inside authorized workspace folders.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" }
                },
                "required": ["path"]
            }),
            mutates_state: false,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_write".into(),
            description: "Create or overwrite a file strictly inside authorized workspace folders.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "content": { "type": "string" },
                    "append": { "type": "boolean", "description": "Append to the existing content instead of overwriting it." }
                },
                "required": ["path", "content"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::DiffPreview,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_edit_patch".into(),
            description: "Replace one exact unique snippet in a file inside authorized workspace folders.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "search": { "type": "string" },
                    "replace": { "type": "string" }
                },
                "required": ["path", "search", "replace"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::DiffPreview,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_stat".into(),
            description: "Inspect file or folder metadata (exists, size, modified time, type) inside authorized workspaces.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "path": { "type": "string" } },
                "required": ["path"]
            }),
            mutates_state: false,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_move".into(),
            description: "Move or rename a file or folder inside authorized workspaces.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "from_path": { "type": "string" },
                    "to_path": { "type": "string" },
                    "overwrite": { "type": "boolean" }
                },
                "required": ["from_path", "to_path"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::DiffPreview,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_copy".into(),
            description: "Copy a file inside authorized workspaces.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "from_path": { "type": "string" },
                    "to_path": { "type": "string" },
                    "overwrite": { "type": "boolean" }
                },
                "required": ["from_path", "to_path"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::DiffPreview,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_delete".into(),
            description: "Delete a file or folder inside authorized workspaces (requires user confirmation).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "recursive": { "type": "boolean" }
                },
                "required": ["path"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier3Privileged,
            verify_mode: VerifyMode::DiffPreview,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "git_status".into(),
            description: "Show git branch and changed files in an authorized workspace repository.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "repo_path": { "type": "string" } }
            }),
            mutates_state: false,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "git_diff".into(),
            description: "Show unstaged or staged git diff in an authorized workspace repository.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "repo_path": { "type": "string" },
                    "staged": { "type": "boolean" },
                    "target": { "type": "string" }
                }
            }),
            mutates_state: false,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "git_log".into(),
            description: "Show recent commits in an authorized workspace repository.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "repo_path": { "type": "string" },
                    "max_count": { "type": "integer", "minimum": 1, "maximum": 20 }
                }
            }),
            mutates_state: false,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "git_commit".into(),
            description: "Create a git commit in an authorized workspace repository (requires Island confirmation).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "repo_path": { "type": "string" },
                    "message": { "type": "string" },
                    "stage_all": { "type": "boolean" }
                },
                "required": ["message"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier3Privileged,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_search".into(),
            description: "Search text across files inside authorized workspace folders.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "path": { "type": "string" },
                    "extension": { "type": "string" },
                    "case_sensitive": { "type": "boolean" },
                    "max_results": { "type": "integer", "minimum": 1, "maximum": 60 }
                },
                "required": ["query"]
            }),
            mutates_state: false,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "fs_mkdir".into(),
            description: "Create a directory strictly inside authorized workspace folders.".into(),
            parameters: json!({
                "type": "object",
                "properties": { "path": { "type": "string" } },
                "required": ["path"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "run_command".into(),
            description: "Run a scoped build, test, linter, git, or dev-server command inside an authorized workspace folder. Set background=true for long-running dev servers.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string" },
                    "cwd": { "type": "string" },
                    "background": { "type": "boolean" },
                    "timeout_secs": { "type": "integer", "minimum": 5, "maximum": 60 }
                },
                "required": ["command"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier3Privileged,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "stop_process".into(),
            description: "List or stop a background dev server previously started by Coucou.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "pid": { "type": "integer", "minimum": 1 }
                }
            }),
            mutates_state: true,
            capability: CapabilityDomain::FilesGit,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
    ]
}

pub fn desktop_native_definitions() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "desktop_active_window".into(),
            description: "Inspect the currently active non-Coucou application window, focused UI element, and selected text.".into(),
            parameters: json!({ "type": "object", "properties": {} }),
            mutates_state: false,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_list_windows".into(),
            description: "List visible open application windows on the desktop with process names, titles, and window IDs.".into(),
            parameters: json!({ "type": "object", "properties": {} }),
            mutates_state: false,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_focus_window".into(),
            description: "Bring a visible application window (by title, app name, or window_id like w1) to the foreground and verify focus.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "target_window": { "type": "string" }
                },
                "required": ["target_window"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_inspect_controls".into(),
            description: "Inspect enabled interactive UIA controls (buttons, inputs, tabs) inside the active or specified window.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "target_window": { "type": "string" }
                }
            }),
            mutates_state: false,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_type_text".into(),
            description: "Insert or type text/prompts into the active editor or a specified target window (e.g. Antigravity, VS Code, Notepad) after Island confirmation.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "text": { "type": "string" },
                    "target_window": { "type": "string", "description": "Optional app/window title to focus first (e.g. Antigravity, Visual Studio Code). Omit for current active editor." },
                    "mode": { "type": "string", "enum": ["paste", "unicode"] },
                    "press_enter": { "type": "boolean" }
                },
                "required": ["text"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier3Privileged,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_click".into(),
            description: "Click a UI control previously listed by desktop_inspect_controls (requires Island confirmation).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "control_id": { "type": "string" },
                    "double": { "type": "boolean" }
                },
                "required": ["control_id"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier3Privileged,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_shortcut".into(),
            description: "Send a keyboard shortcut (e.g. ctrl+s, ctrl+shift+p, enter) to the active or target window (requires Island confirmation).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "combo": { "type": "string" },
                    "target_window": { "type": "string" }
                },
                "required": ["combo"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier3Privileged,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_read_screen".into(),
            description: "Capture the active window or full desktop and extract visible screen text via Windows OCR + UIA focus inspection.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "'active', 'desktop', or a window title filter." },
                    "include_image": { "type": "boolean", "description": "Attach PNG image for vision models." },
                    "run_ocr": { "type": "boolean", "description": "Run Windows OCR (default true)." }
                }
            }),
            mutates_state: false,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_window_control".into(),
            description: "Minimize, maximize, restore, or close an application window safely (closing requires confirmation).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["minimize", "maximize", "restore", "close"] },
                    "target_window": { "type": "string" }
                },
                "required": ["action"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::FieldReadback,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_scroll".into(),
            description: "Scroll the active or specified desktop window up, down, left, or right.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "direction": { "type": "string", "enum": ["up", "down", "left", "right"] },
                    "amount": { "type": "integer", "minimum": 1, "maximum": 15 },
                    "target_window": { "type": "string" }
                },
                "required": ["direction"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_list_installed_apps".into(),
            description: "Discover installed desktop applications on this PC (Registry App Paths, Start Menu, browsers, IDEs).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "filter": { "type": "string", "description": "Optional app name filter." }
                }
            }),
            mutates_state: false,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "desktop_mouse_action".into(),
            description: "Execute serialized physical mouse move, click, double_click, right_click, or drag inside a verified non-sensitive window (requires confirmation).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["move", "click", "double_click", "right_click", "drag"] },
                    "x": { "type": "integer" },
                    "y": { "type": "integer" },
                    "end_x": { "type": "integer" },
                    "end_y": { "type": "integer" },
                    "target_window": { "type": "string" }
                },
                "required": ["action", "x", "y"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier3Privileged,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "messaging_inspect".into(),
            description: "Inspect open messaging app (e.g. WhatsApp) contacts, active conversation, composer state, and visible text without modifying anything.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "app": { "type": "string", "description": "Messaging app name (default: WhatsApp)." },
                    "query": { "type": "string", "description": "Optional contact filter." }
                }
            }),
            mutates_state: false,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier0ReadOnly,
            verify_mode: VerifyMode::None,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "messaging_open_chat".into(),
            description: "Search and open a unique conversation thread (e.g. WhatsApp contact), verify the active chat header, and fail if missing or ambiguous.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "app": { "type": "string", "description": "Messaging app (default: WhatsApp)." },
                    "recipient": { "type": "string", "description": "Exact contact or conversation name." }
                },
                "required": ["recipient"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::FieldReadback,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "messaging_compose".into(),
            description: "Compose a message inside a verified open conversation WITHOUT sending it yet, reading back the composer contents.".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "app": { "type": "string", "description": "Messaging app (default: WhatsApp)." },
                    "recipient": { "type": "string" },
                    "message": { "type": "string" }
                },
                "required": ["recipient", "message"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::FieldReadback,
            mcp_server: None,
            mcp_raw_name: None,
        },
        ToolDefinition {
            name: "messaging_send".into(),
            description: "Resolve exact recipient, compose exact message, execute authorized send, prevent duplicates, and verify outgoing state (`sent_verified` vs `queued_or_pending` vs `composed`).".into(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "app": { "type": "string", "description": "Messaging app (default: WhatsApp)." },
                    "recipient": { "type": "string" },
                    "message": { "type": "string" },
                    "idempotency_key": { "type": "string" }
                },
                "required": ["recipient", "message"]
            }),
            mutates_state: true,
            capability: CapabilityDomain::DesktopUia,
            risk_tier: ToolRiskTier::Tier2ScopedWrite,
            verify_mode: VerifyMode::FieldReadback,
            mcp_server: None,
            mcp_raw_name: None,
        },
    ]
}

pub fn open_url_definition() -> ToolDefinition {
    ToolDefinition {
        name: "open_url".into(),
        description: "Open a public HTTP/HTTPS URL in the user's web browser.".into(),
        parameters: json!({
            "type": "object",
            "properties": { "url": { "type": "string" } },
            "required": ["url"]
        }),
        mutates_state: true,
        capability: CapabilityDomain::Browser,
        risk_tier: ToolRiskTier::Tier2ScopedWrite,
        verify_mode: VerifyMode::None,
        mcp_server: None,
        mcp_raw_name: None,
    }
}

pub fn web_fetch_definition() -> ToolDefinition {
    ToolDefinition {
        name: "web_fetch".into(),
        description: "Fetch and extract readable text from a public HTTP/HTTPS webpage URL (SSRF-protected).".into(),
        parameters: json!({
            "type": "object",
            "properties": {
                "url": { "type": "string" }
            },
            "required": ["url"]
        }),
        mutates_state: false,
        capability: CapabilityDomain::WebFetch,
        risk_tier: ToolRiskTier::Tier0ReadOnly,
        verify_mode: VerifyMode::None,
        mcp_server: None,
        mcp_raw_name: None,
    }
}

pub fn activate_capability_definition(enabled: &[CapabilityDomain]) -> ToolDefinition {
    let list: Vec<&'static str> = enabled.iter().map(|d| d.as_str()).collect();
    ToolDefinition {
        name: "activate_capability".into(),
        description: "Attach an enabled specialized toolpack for this conversation when needed.".into(),
        parameters: json!({
            "type": "object",
            "properties": {
                "domain": { "type": "string", "enum": list }
            },
            "required": ["domain"]
        }),
        mutates_state: false,
        capability: CapabilityDomain::Core,
        risk_tier: ToolRiskTier::Tier0ReadOnly,
        verify_mode: VerifyMode::None,
        mcp_server: None,
        mcp_raw_name: None,
    }
}

pub fn mcp_spec_to_definition(spec: &McpToolSpec) -> ToolDefinition {
    let raw = spec.raw_name.as_str();
    let is_readonly = raw.starts_with("get_")
        || raw.starts_with("read_")
        || raw.starts_with("list_")
        || raw == "browser_state"
        || raw == "browser_screenshot"
        || raw == "browser_extract"
        || raw == "browser_login_pause"
        || raw == "table2markdown"
        || raw == "extract_pdf_text"
        || raw == "list_pdfs_in_directory"
        || raw == "extract_all_pdfs_text";
    let (mutates_state, risk_tier, verify_mode) = if is_readonly {
        (false, ToolRiskTier::Tier0ReadOnly, VerifyMode::None)
    } else if raw == "select_application_window"
        || raw == "browser_open"
        || raw == "browser_act"
        || raw == "browser_tabs"
    {
        (true, ToolRiskTier::Tier2ScopedWrite, VerifyMode::FieldReadback)
    } else if raw == "click_input" {
        (true, ToolRiskTier::Tier3Privileged, VerifyMode::CommitPhrase)
    } else {
        (true, ToolRiskTier::Tier3Privileged, VerifyMode::FieldReadback)
    };
    ToolDefinition {
        name: std::borrow::Cow::Owned(spec.qualified_name.clone()),
        description: std::borrow::Cow::Owned(spec.description.clone()),
        parameters: spec.input_schema.clone(),
        mutates_state,
        capability: spec.domain,
        risk_tier,
        verify_mode,
        mcp_server: Some(spec.server_id.clone()),
        mcp_raw_name: Some(spec.raw_name.clone()),
    }
}

pub fn definitions_for_settings(settings: &Settings) -> Vec<ToolDefinition> {
    let is_local = settings.resolved_voice_provider() == "local";
    let enabled: HashSet<CapabilityDomain> = capabilities::enabled_optional_domains(settings, is_local)
        .into_iter()
        .collect();
    let mut all = definitions();
    if enabled.contains(&CapabilityDomain::FilesGit) {
        all.extend(files_git_definitions());
    }
    if enabled.contains(&CapabilityDomain::WebFetch) {
        all.push(web_fetch_definition());
    }
    if enabled.contains(&CapabilityDomain::Browser) {
        all.push(open_url_definition());
    }
    if enabled.contains(&CapabilityDomain::DesktopUia) {
        all.extend(desktop_native_definitions());
    }
    all
}

pub fn definitions_for_domains(
    settings: &Settings,
    active_domains: &HashSet<CapabilityDomain>,
    mcp_tools: &[McpToolSpec],
    is_local: bool,
) -> Vec<ToolDefinition> {
    let mut defs = definitions();
    let enabled = capabilities::enabled_optional_domains(settings, is_local);
    let unattached: Vec<CapabilityDomain> = enabled
        .iter()
        .copied()
        .filter(|d| !active_domains.contains(d))
        .collect();
    if !unattached.is_empty() {
        defs.push(activate_capability_definition(&unattached));
    }
    if active_domains.contains(&CapabilityDomain::FilesGit) && enabled.contains(&CapabilityDomain::FilesGit) {
        defs.extend(files_git_definitions());
    }
    if active_domains.contains(&CapabilityDomain::WebFetch) && enabled.contains(&CapabilityDomain::WebFetch) {
        defs.push(web_fetch_definition());
    }
    if active_domains.contains(&CapabilityDomain::Browser) && enabled.contains(&CapabilityDomain::Browser) {
        defs.push(open_url_definition());
    }
    if active_domains.contains(&CapabilityDomain::DesktopUia) && enabled.contains(&CapabilityDomain::DesktopUia) {
        defs.extend(desktop_native_definitions());
    }
    for spec in mcp_tools {
        if active_domains.contains(&spec.domain) {
            defs.push(mcp_spec_to_definition(spec));
        }
    }
    defs
}

/// Intent-scoped tool subset selector: keeps small local models focused on turn 0 with only
/// category-relevant tools while preserving full capability discovery (`discover_tools` / `activate_capability`).
pub fn definitions_for_intent(
    intent: &capabilities::IntentClassification,
    settings: &Settings,
    active_domains: &HashSet<CapabilityDomain>,
    mcp_tools: &[McpToolSpec],
    is_local: bool,
) -> Vec<ToolDefinition> {
    let mut defs = definitions_for_domains(settings, active_domains, mcp_tools, is_local);
    if is_local && intent.category == "file_explorer" && defs.len() > 10 {
        let keep = [
            "explorer_open_pinned",
            "explorer_inspect",
            "open_folder",
            "open_app",
            "fs_known_folders",
            "fs_drives",
            "fs_find_files",
            "fs_list",
            "fs_read",
            "discover_tools",
            "activate_capability",
            "system_info",
            "service_info",
        ];
        defs.retain(|d| keep.contains(&d.name.as_ref()));
    } else if is_local && intent.category == "messaging" && defs.len() > 12 {
        let keep = [
            "messaging_open_chat",
            "messaging_inspect",
            "messaging_compose",
            "messaging_send",
            "desktop_active_window",
            "desktop_inspect_controls",
            "desktop_click",
            "desktop_type_text",
            "desktop_read_screen",
            "open_app",
            "discover_tools",
            "activate_capability",
        ];
        defs.retain(|d| keep.contains(&d.name.as_ref()));
    }
    defs
}

pub fn find_definition<'a>(tools: &'a [ToolDefinition], name: &str) -> Option<&'a ToolDefinition> {
    tools.iter().find(|t| t.name.as_ref() == name)
}

/// Validates a model-proposed tool call against the ToolDefinition schema before execution.
pub fn validate_call(def: &ToolDefinition, args: &Value) -> Result<(), String> {
    let Some(obj) = args.as_object() else {
        return Err(format!("Tool '{}' expects a JSON object of arguments.", def.name));
    };

    if let Some(required) = def.parameters.get("required").and_then(Value::as_array) {
        for req in required.iter().filter_map(Value::as_str) {
            let Some(val) = obj.get(req) else {
                return Err(format!("Tool '{}' missing required parameter '{}'.", def.name, req));
            };
            if val.is_null() {
                return Err(format!("Tool '{}' parameter '{}' must not be null.", def.name, req));
            }
            if val.as_str().is_some_and(|s| s.trim().is_empty()) {
                return Err(format!("Tool '{}' parameter '{}' must not be empty.", def.name, req));
            }
        }
    }

    if let Some(props) = def.parameters.get("properties").and_then(Value::as_object) {
        for (key, prop_schema) in props {
            let Some(val) = obj.get(key) else { continue };
            if let Some(kind) = prop_schema.get("type").and_then(Value::as_str) {
                let matches = match kind {
                    "string" => val.is_string(),
                    "boolean" => val.is_boolean(),
                    "integer" => val.is_i64() || val.is_u64(),
                    "number" => val.is_number(),
                    "object" => val.is_object(),
                    "array" => val.is_array(),
                    "null" => val.is_null(),
                    _ => true,
                };
                if !matches {
                    return Err(format!("Tool '{}' parameter '{}' must have type {kind}.", def.name, key));
                }
            }
            if let Some(allowed) = prop_schema.get("enum").and_then(Value::as_array) {
                if !allowed.contains(val) {
                    return Err(format!("Tool '{}' parameter '{}' has unsupported value.", def.name, key));
                }
            }
            if prop_schema.get("type").and_then(Value::as_str) == Some("integer") {
                let Some(num) = val.as_i64() else {
                    return Err(format!("Tool '{}' parameter '{}' must be an integer.", def.name, key));
                };
                if let Some(min) = prop_schema.get("minimum").and_then(Value::as_i64) {
                    if num < min {
                        return Err(format!("Tool '{}' parameter '{}' must be >= {min}.", def.name, key));
                    }
                }
                if let Some(max) = prop_schema.get("maximum").and_then(Value::as_i64) {
                    if num > max {
                        return Err(format!("Tool '{}' parameter '{}' must be <= {max}.", def.name, key));
                    }
                }
            }
        }
    }

    Ok(())
}

/// Runs a normalized tool and returns `(result_for_model, did_mutate_state)`.
pub fn execute(app: &AppHandle, name: &str, input: &Value) -> (String, bool) {
    let settings = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().clone())
        .unwrap_or_default();
    execute_scoped(app, &settings, name, input)
}

/// Runs a normalized tool under an explicit `Settings` snapshot.
pub fn execute_scoped(app: &AppHandle, settings: &Settings, name: &str, input: &Value) -> (String, bool) {
    match name {
        "pills" => {
            let answer = super::ask_island(app, "pills", input.clone())
                .unwrap_or_else(|| "the island did not answer".into());
            let acted = input["action"].as_str() != Some("list") && !answer.contains("unknown");
            (answer, acted)
        }
        "service_info" => (
            super::ask_island(app, "info", json!({})).unwrap_or_else(|| "no data".into()),
            false,
        ),
        "music" => music(app, input),
        "notes" => notes_tool(app, input),
        "authorized_files" => authorized_files_tool(app, input),
        "integrations_info" => integrations_info_tool(app, input),
        "system_info" => (system_info_json(app).to_string(), false),
        "open_app" => open_app(input["name"].as_str().unwrap_or("")),
        "open_folder" => tools_workspace::execute_open_folder(settings, input),
        "open_url" => {
            let url = input["url"].as_str().unwrap_or("").trim();
            if url.starts_with("http://") || url.starts_with("https://") {
                crate::platform::open_url(url);
                (json!({ "opened": true, "url": url }).to_string(), true)
            } else {
                ("Invalid HTTP/HTTPS URL.".into(), false)
            }
        }
        "prepare_email" => prepare_email(input),
        "explorer_inspect" => {
            let snap = super::explorer_fs::inspect_explorer();
            (serde_json::to_string(&snap).unwrap_or_else(|_| "{}".into()), false)
        }
        "explorer_open_pinned" => {
            let target = input["target"]
                .as_str()
                .or_else(|| input["path"].as_str())
                .or_else(|| input["name"].as_str())
                .unwrap_or("")
                .trim();
            if target.is_empty() {
                (json!({ "opened": false, "error": "Missing required 'target' pinned/folder name." }).to_string(), false)
            } else {
                let snap = super::explorer_fs::inspect_explorer();
                match super::explorer_fs::resolve_known_or_explorer_folder(target, Some(&snap), settings) {
                    Some(resolved) => match super::explorer_fs::open_and_verify_folder(&resolved, settings) {
                        Ok(v) => (v.to_string(), true),
                        Err(e) => (json!({ "opened": false, "error": e }).to_string(), false),
                    },
                    None => (json!({ "opened": false, "error": format!("Could not find pinned or known folder matching '{target}'.") }).to_string(), false),
                }
            }
        }
        "fs_drives" => {
            let drives = super::explorer_fs::enumerate_drives();
            (json!({ "drives": drives }).to_string(), false)
        }
        "fs_known_folders" => {
            let folders = super::explorer_fs::resolve_known_folders();
            (json!({ "folders": folders }).to_string(), false)
        }
        "discover_tools" => {
            let query = input["query"].as_str().unwrap_or("");
            let all_defs = definitions_for_settings(settings);
            (super::tool_repair::discover_tools_catalog(query, &all_defs, settings).to_string(), false)
        }
        "fs_find_files" => {
            let query = input["query"].as_str().unwrap_or("");
            let extension = input["extension"].as_str();
            let content_query = input["content_query"].as_str();
            let modified_within_days = input["modified_within_days"].as_u64();
            let max_results = input["max_results"].as_u64().unwrap_or(25) as usize;
            let mut explicit_roots = Vec::new();
            if let Some(p) = input["path"].as_str().filter(|s| !s.trim().is_empty()) {
                let norm = super::explorer_fs::normalize_synthetic_model_path(p, settings);
                if let Some(resolved) = super::explorer_fs::resolve_known_or_explorer_folder(&norm, None, settings) {
                    explicit_roots.push(resolved);
                } else {
                    explicit_roots.push(std::path::PathBuf::from(norm.trim()));
                }
            }
            match super::explorer_fs::find_files_progressive(
                super::explorer_fs::ProgressiveSearchOptions {
                    query,
                    extension,
                    content_query,
                    modified_within_days,
                    explicit_roots,
                    max_results,
                    max_visited_nodes: 12_000,
                },
                settings,
            ) {
                Ok(v) => (v.to_string(), false),
                Err(e) => (json!({ "count": 0, "error": e }).to_string(), false),
            }
        }
        "fs_storage_summary" => match super::explorer_fs::storage_summary(settings) {
            Ok(v) => (v.to_string(), false),
            Err(e) => (json!({ "error": e }).to_string(), false),
        },
        "fs_list" => tools_workspace::execute_fs_list(settings, input),
        "fs_read" => tools_workspace::execute_fs_read(settings, input),
        "fs_search" => tools_workspace::execute_fs_search(settings, input),
        "fs_mkdir" => tools_workspace::execute_fs_mkdir(settings, input),
        "fs_write" => tools_workspace::execute_fs_write(settings, input),
        "fs_edit_patch" => tools_workspace::execute_fs_edit_patch(settings, input),
        "fs_stat" => tools_workspace::execute_fs_stat(settings, input),
        "fs_move" => tools_workspace::execute_fs_move(settings, input),
        "fs_copy" => tools_workspace::execute_fs_copy(settings, input),
        "fs_delete" => tools_workspace::execute_fs_delete(settings, input),
        "git_status" => tools_workspace::execute_git_status(settings, input),
        "git_diff" => tools_workspace::execute_git_diff(settings, input),
        "git_log" => tools_workspace::execute_git_log(settings, input),
        "git_commit" => tools_workspace::execute_git_commit(settings, input),
        "run_command" => tools_workspace::execute_run_command(settings, input),
        "stop_process" => tools_workspace::execute_stop_process(input),
        "desktop_active_window" => match desktop_native::foreground_window_context() {
            Some(ctx) => (serde_json::to_string(&ctx).unwrap_or_default(), false),
            None => (json!({ "activeWindow": null, "note": "No non-Coucou foreground window detected." }).to_string(), false),
        },
        "desktop_list_windows" => {
            let list = desktop_native::list_windows();
            (json!({ "windows": list }).to_string(), false)
        }
        "desktop_focus_window" => {
            let target = input["target_window"].as_str().unwrap_or("");
            match desktop_native::focus_window(target) {
                Ok(w) => (serde_json::to_string(&w).unwrap_or_default(), true),
                Err(e) => (json!({ "focused": false, "error": e }).to_string(), false),
            }
        }
        "desktop_inspect_controls" => {
            let target = input["target_window"].as_str();
            match desktop_native::inspect_controls(target) {
                Ok((win, controls)) => (json!({ "window": win, "controls": controls }).to_string(), false),
                Err(e) => (json!({ "ok": false, "error": e }).to_string(), false),
            }
        }
        "desktop_type_text" => {
            let text = input["text"].as_str().unwrap_or("");
            let target = input["target_window"].as_str();
            let mode = input["mode"].as_str().unwrap_or("paste");
            let press_enter = input["press_enter"].as_bool().unwrap_or(false);
            match desktop_native::insert_text(text, target, mode, press_enter) {
                Ok(v) => (v.to_string(), true),
                Err(e) => (json!({ "inserted": false, "error": e }).to_string(), false),
            }
        }
        "desktop_click" => {
            let cid = input["control_id"].as_str().unwrap_or("");
            let dbl = input["double"].as_bool().unwrap_or(false);
            match desktop_native::click_control(cid, dbl) {
                Ok(v) => (v.to_string(), true),
                Err(e) => (json!({ "clicked": false, "error": e }).to_string(), false),
            }
        }
        "desktop_shortcut" => {
            let combo = input["combo"].as_str().unwrap_or("");
            let target = input["target_window"].as_str();
            match desktop_native::send_shortcut(combo, target) {
                Ok(v) => (v.to_string(), true),
                Err(e) => (json!({ "sent": false, "error": e }).to_string(), false),
            }
        }
        "desktop_read_screen" => {
            let target = input["target"].as_str().unwrap_or("active");
            let include_image = input["include_image"].as_bool().unwrap_or(false);
            let run_ocr = input["run_ocr"].as_bool().unwrap_or(true);
            match desktop_native::capture_screen(target, include_image, run_ocr) {
                Ok(v) => (v.to_string(), false),
                Err(e) => (json!({ "captured": false, "error": e }).to_string(), false),
            }
        }
        "desktop_window_control" => {
            let action = input["action"].as_str().unwrap_or("");
            let target = input["target_window"].as_str();
            match desktop_native::window_control(target, action) {
                Ok(v) => (v.to_string(), true),
                Err(e) => (json!({ "ok": false, "error": e }).to_string(), false),
            }
        }
        "desktop_scroll" => {
            let dir = input["direction"].as_str().unwrap_or("down");
            let amount = input["amount"].as_i64().unwrap_or(4) as i32;
            let target = input["target_window"].as_str();
            match desktop_native::scroll_window(target, dir, amount) {
                Ok(v) => (v.to_string(), true),
                Err(e) => (json!({ "scrolled": false, "error": e }).to_string(), false),
            }
        }
        "desktop_list_installed_apps" => {
            let filter = input["filter"].as_str();
            (desktop_native::list_installed_apps(filter).to_string(), false)
        }
        "desktop_mouse_action" => {
            let act = input["action"].as_str().unwrap_or("");
            let x = input["x"].as_i64().unwrap_or(0) as i32;
            let y = input["y"].as_i64().unwrap_or(0) as i32;
            let end_x = input["end_x"].as_i64().map(|n| n as i32);
            let end_y = input["end_y"].as_i64().map(|n| n as i32);
            let target = input["target_window"].as_str();
            match desktop_native::mouse_action(act, x, y, end_x, end_y, target) {
                Ok(v) => (v.to_string(), true),
                Err(e) => (json!({ "ok": false, "error": e }).to_string(), false),
            }
        }
        "messaging_inspect" => messaging::execute_messaging_inspect(input),
        "messaging_open_chat" => messaging::execute_messaging_open_chat(input),
        "messaging_compose" => messaging::execute_messaging_compose(input),
        "messaging_send" => messaging::execute_messaging_send(input),
        _ => (format!("unknown tool {name}"), false),
    }
}

fn prepare_email(input: &Value) -> (String, bool) {
    let raw_to = input["recipient"].as_str().unwrap_or("").trim();
    let raw_subject = input["subject"].as_str().unwrap_or("");
    let raw_body = input["body"].as_str().unwrap_or("");

    let Some(url) = build_mailto_url(raw_to, raw_subject, raw_body) else {
        return ("Invalid or missing recipient email address: ask the user to spell it.".into(), false);
    };
    crate::platform::open_url(&url);
    (
        format!(
            "The mail app opened with the email draft to {}. Nothing is sent until the user sends it.",
            sanitize_single_line(raw_to)
        ),
        true,
    )
}

fn sanitize_single_line(s: &str) -> String {
    s.chars().filter(|&c| !c.is_control()).collect::<String>().trim().to_string()
}

fn build_mailto_url(raw_to: &str, subject: &str, body: &str) -> Option<String> {
    let raw_trimmed = raw_to.trim();
    if raw_trimmed.is_empty()
        || raw_trimmed
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '?' || c == '&')
        || !raw_trimmed.contains('@')
    {
        return None;
    }
    let to = raw_trimmed;
    let clean_subject = sanitize_single_line(subject);
    let clean_body: String = body
        .chars()
        .filter(|&c| !c.is_control() || c == '\n' || c == '\t')
        .collect();

    let enc = |s: &str| -> String {
        s.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
                _ => format!("%{b:02X}"),
            })
            .collect()
    };
    Some(format!(
        "mailto:{}?subject={}&body={}",
        enc(&to).replace("%40", "@"),
        enc(&clean_subject),
        enc(&clean_body)
    ))
}

fn music(app: &AppHandle, input: &Value) -> (String, bool) {
    let action = input["action"].as_str().unwrap_or("");
    let (control, value) = match action {
        "play_pause" => ("playPause", None),
        "next" => ("next", None),
        "previous" => ("previous", None),
        "set_volume" => ("volume", Some(input["volume"].as_f64().unwrap_or(50.0).clamp(0.0, 100.0))),
        "search" => {
            let q = sanitize_single_line(input["query"].as_str().unwrap_or(""));
            if q.is_empty() {
                return ("missing query".into(), false);
            }
            let encoded: String = q
                .chars()
                .map(|c| if c.is_alphanumeric() { c.to_string() } else { "%20".into() })
                .collect();
            crate::platform::open_url(&format!("spotify:search:{encoded}"));
            return (format!("Spotify opened on a search for {q}: the user picks what to play."), true);
        }
        _ => return ("unknown action".into(), false),
    };
    let app2 = app.clone();
    let done = tauri::async_runtime::block_on(crate::spotify::spotify_control(app2, control.into(), value));
    if done {
        ("done".into(), true)
    } else {
        ("Spotify is not running or not playing: tell the user to open it.".into(), false)
    }
}

fn notes_tool(app: &AppHandle, input: &Value) -> (String, bool) {
    let action = input["action"].as_str().unwrap_or("list");
    match action {
        "list" => {
            let limit = input["limit"].as_u64().unwrap_or(8) as usize;
            (crate::notes::list_notes_summary(app, limit).to_string(), false)
        }
        "read" => {
            let q = input["query"].as_str().unwrap_or("");
            match crate::notes::read_note_content(app, q) {
                Some(md) => (md, false),
                None => ("No matching note found.".into(), false),
            }
        }
        "create" => {
            let title = input["title"].as_str().unwrap_or("");
            let body = input["body"].as_str().unwrap_or("");
            let todos: Vec<String> = input["todos"]
                .as_array()
                .map(|arr| arr.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default();
            match crate::notes::create_quick_note(app, title, body, todos) {
                Ok(note) => (
                    json!({ "created": true, "id": note.id, "title": note.title }).to_string(),
                    true,
                ),
                Err(err) => (err, false),
            }
        }
        _ => ("unknown action".into(), false),
    }
}

fn integrations_info_tool(app: &AppHandle, input: &Value) -> (String, bool) {
    let limit = input["limit"].as_u64().unwrap_or(8) as usize;
    let enabled_integrations: Vec<String> = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().active_integrations.clone())
        .unwrap_or_default();
    let mail = crate::mail::cached_summary(limit);
    let cards = super::ask_island(app, "info", json!({}))
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .unwrap_or_else(|| json!({}));
    (
        json!({
            "enabledIntegrations": enabled_integrations,
            "mail": mail,
            "cards": cards.get("services").cloned().unwrap_or_else(|| json!([])),
        })
        .to_string(),
        false,
    )
}

fn system_info_json(app: &AppHandle) -> Value {
    let t = crate::platform::local_time();
    let settings = app
        .try_state::<crate::Shared>()
        .map(|s| s.settings.lock().unwrap().clone())
        .unwrap_or_default();
    let tts_engine = crate::flow::get(app)
        .map(|f| f.store.lock().unwrap().prefs.voice_output.clone())
        .unwrap_or_else(|| "system".to_string());
    json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "localTime": format!("{:04}-{:02}-{:02} {:02}:{:02}", t.year, t.month, t.day, t.hour, t.minute),
        "companionName": crate::settings::active_companion_name(),
        "voiceProvider": settings.resolved_voice_provider(),
        "voiceModel": if settings.resolved_voice_provider() == "claude" {
            if settings.model.is_empty() { "claude-haiku-4-5".to_string() } else { settings.model.clone() }
        } else {
            settings.voice_local_model.clone()
        },
        "language": settings.language,
        "ttsEngine": tts_engine,
        "enabledIntegrations": settings.active_integrations,
    })
}

#[derive(Deserialize)]
struct ParkedItem {
    #[serde(default)]
    shelf: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    missing: bool,
}

fn authorized_files_tool(app: &AppHandle, input: &Value) -> (String, bool) {
    let parked: Vec<ParkedItem> = super::ask_island(app, "fileshelf", json!({}))
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let explicit_paths: Vec<PathBuf> = parked
        .iter()
        .filter(|p| !p.missing && !p.path.is_empty())
        .map(|p| PathBuf::from(&p.path))
        .collect();
    let roots = vec![crate::files::inbox_dir(), crate::notes::folder()];

    let action = input["action"].as_str().unwrap_or("list");
    let query = input["query"].as_str().unwrap_or("").trim();

    match action {
        "list" => (list_authorized_files(&roots, &parked, query).to_string(), false),
        "read" => {
            if query.is_empty() {
                return ("Specify a filename or authorized path to read.".into(), false);
            }
            match read_authorized_entry(&roots, &explicit_paths, query) {
                Ok(text) => (text, false),
                Err(err) => (err, false),
            }
        }
        _ => ("unknown action".into(), false),
    }
}

fn canonical_roots(roots: &[PathBuf]) -> Vec<PathBuf> {
    roots.iter().filter_map(|r| r.canonicalize().ok()).collect()
}

fn path_within_roots(canon_file: &Path, canon_roots: &[PathBuf]) -> bool {
    canon_roots.iter().any(|root| canon_file.starts_with(root))
}

fn is_regular_non_symlink(path: &Path) -> bool {
    std::fs::symlink_metadata(path).map(|m| m.is_file()).unwrap_or(false)
}

fn list_authorized_files(roots: &[PathBuf], parked: &[ParkedItem], query: &str) -> Value {
    let q_lower = query.to_lowercase();
    let mut entries = Vec::new();
    let mut seen = HashSet::new();

    // Inbox files (copied dropped files, shallow scan).
    if let Some(inbox) = roots.first() {
        if let Ok(dir) = std::fs::read_dir(inbox) {
            for e in dir.flatten() {
                let p = e.path();
                if !is_regular_non_symlink(&p) {
                    continue;
                }
                let name = p.file_name().unwrap_or_default().to_string_lossy().to_string();
                if !q_lower.is_empty() && !name.to_lowercase().contains(&q_lower) {
                    continue;
                }
                let canon = p.canonicalize().unwrap_or_else(|_| p.clone());
                let key = canon.to_string_lossy().to_string();
                if seen.insert(key.clone()) {
                    let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                    entries.push(json!({ "source": "inbox", "name": name, "path": key, "size": size }));
                }
                if entries.len() >= MAX_LIST_ITEMS {
                    break;
                }
            }
        }
    }

    // Parked File Shelf files explicitly staged by the user.
    for item in parked {
        if entries.len() >= MAX_LIST_ITEMS {
            break;
        }
        if item.missing || item.path.is_empty() {
            continue;
        }
        if !q_lower.is_empty() && !item.name.to_lowercase().contains(&q_lower) {
            continue;
        }
        let p = Path::new(&item.path);
        if let Ok(canon) = p.canonicalize() {
            if is_regular_non_symlink(&canon) {
                let key = canon.to_string_lossy().to_string();
                if seen.insert(key.clone()) {
                    entries.push(json!({
                        "source": format!("shelf:{}", item.shelf),
                        "name": item.name,
                        "path": key,
                        "size": item.size,
                    }));
                }
            }
        }
    }

    json!({ "files": entries })
}

fn resolve_authorized_path(roots: &[PathBuf], explicit_files: &[PathBuf], requested: &str) -> Result<PathBuf, String> {
    let trimmed = requested.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("Invalid file name.".into());
    }

    let canon_roots = canonical_roots(roots);
    let canon_explicit: Vec<PathBuf> = explicit_files
        .iter()
        .filter_map(|p| p.canonicalize().ok())
        .filter(|p| is_regular_non_symlink(p))
        .collect();

    // Exact path match against allowed roots or explicit shelf files.
    let cand = PathBuf::from(trimmed);
    if !trimmed.contains("..") {
        if let Ok(canon) = cand.canonicalize() {
            if is_regular_non_symlink(&canon)
                && (path_within_roots(&canon, &canon_roots) || canon_explicit.iter().any(|e| e == &canon))
            {
                return Ok(canon);
            }
        }
    }

    // Filename lookup (reject any path separators so callers cannot traverse).
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err("Access denied: file is outside Coucou's authorized folders and File Shelf.".into());
    }
    let lower = trimmed.to_lowercase();

    for root in &canon_roots {
        if let Ok(dir) = std::fs::read_dir(root) {
            for entry in dir.flatten() {
                let p = entry.path();
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name.to_lowercase() == lower {
                        if let Ok(canon) = p.canonicalize() {
                            if is_regular_non_symlink(&canon) && canon.starts_with(root) {
                                return Ok(canon);
                            }
                        }
                    }
                }
            }
        }
    }

    for exp in &canon_explicit {
        if let Some(name) = exp.file_name().and_then(|n| n.to_str()) {
            if name.to_lowercase() == lower {
                return Ok(exp.clone());
            }
        }
    }

    Err(format!("Authorized file '{trimmed}' was not found in Coucou's inbox or File Shelf."))
}

fn read_authorized_entry(roots: &[PathBuf], explicit_files: &[PathBuf], requested: &str) -> Result<String, String> {
    let path = resolve_authorized_path(roots, explicit_files, requested)?;
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();

    let mut text = if ext == "pdf" {
        crate::openai_compat::extract_pdf_text(&path.to_string_lossy())
            .ok_or_else(|| format!("PDF '{name}' does not contain extractable text."))?
    } else {
        let meta = std::fs::metadata(&path).map_err(|_| format!("Cannot read '{name}'."))?;
        if meta.len() > 2 * 1024 * 1024 {
            return Err(format!("File '{name}' is too large to read into context."));
        }
        let bytes = std::fs::read(&path).map_err(|_| format!("Cannot read '{name}'."))?;
        if bytes.contains(&0) {
            return Err(format!("Binary file '{name}' cannot be read as text."));
        }
        String::from_utf8(bytes).map_err(|_| format!("File '{name}' is not UTF-8 text."))?
    };

    if text.chars().count() > MAX_READ_CHARS {
        text = text.chars().take(MAX_READ_CHARS).collect();
        text.push_str("\n... [truncated]");
    }
    Ok(format!("File: {name}\n\n{text}"))
}

/// Opens and verifies an installed application on Windows or Linux cleanly.
fn open_app(name: &str) -> (String, bool) {
    desktop_native::open_app_verified(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_call_rejects_bad_arguments_and_unknown_enum_values() {
        let defs = definitions();
        let music_def = find_definition(&defs, "music").unwrap();
        assert!(validate_call(music_def, &json!({"action": "play_pause"})).is_ok());
        assert!(validate_call(music_def, &json!({"action": "set_volume", "volume": 80})).is_ok());
        assert!(validate_call(music_def, &json!({})).is_err());
        assert!(validate_call(music_def, &json!({"action": "format_disk"})).is_err());
        assert!(validate_call(music_def, &json!({"action": "set_volume", "volume": 500})).is_err());
        let files = files_git_definitions();
        let write = find_definition(&files, "fs_write").unwrap();
        assert!(validate_call(write, &json!({"path":"draft.txt","content":123})).is_err());
        assert!(validate_call(write, &json!({"path":"draft.txt","content":"x","append":"false"})).is_err());
        assert!(validate_call(write, &json!({"path":"draft.txt","content":"x","append":true})).is_ok());
    }

    #[test]
    fn prepare_email_blocks_header_injection_and_requires_address() {
        assert!(build_mailto_url("notanemail", "Hi", "Body").is_none());
        assert!(build_mailto_url("a@b.com\nBcc:evil@x.com", "Hi", "Body").is_none());
        assert!(build_mailto_url("a@b.com?bcc=evil", "Hi", "Body").is_none());

        let url = build_mailto_url("alice@example.com", "Hello\r\nBcc: x", "Line 1\nLine 2").unwrap();
        assert!(url.starts_with("mailto:alice@example.com?subject=HelloBcc%3A%20x&body=Line%201%0ALine%202"));
    }

    #[test]
    fn authorized_files_enforces_root_and_shelf_boundaries() {
        let base = std::env::temp_dir().join(format!("coucou-voice-files-{}", std::process::id()));
        let inbox = base.join("inbox");
        let outside = base.join("outside");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&inbox).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let allowed_doc = inbox.join("summary.txt");
        let parked_doc = outside.join("parked-on-shelf.txt");
        let secret_doc = outside.join("secret.txt");
        std::fs::write(&allowed_doc, "Inbox report text").unwrap();
        std::fs::write(&parked_doc, "Shelf document content").unwrap();
        std::fs::write(&secret_doc, "PRIVATE SECRET").unwrap();

        let roots = vec![inbox];
        let explicit = vec![parked_doc.clone()];

        assert!(read_authorized_entry(&roots, &explicit, "summary.txt").unwrap().contains("Inbox report text"));
        assert!(read_authorized_entry(&roots, &explicit, "parked-on-shelf.txt").unwrap().contains("Shelf document content"));
        assert!(resolve_authorized_path(&roots, &explicit, "secret.txt").is_err());
        assert!(resolve_authorized_path(&roots, &explicit, "../outside/secret.txt").is_err());
        assert!(resolve_authorized_path(&roots, &explicit, secret_doc.to_str().unwrap()).is_err());

        let _ = std::fs::remove_dir_all(&base);
    }
}
