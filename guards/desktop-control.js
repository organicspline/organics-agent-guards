#!/usr/bin/env node
"use strict";
/**
 * desktop-control: limits the Windows-MCP server to looking, clicking and typing in allowed programs.
 *
 * Windows-MCP can run commands next to the agent's own shell tool: through its PowerShell tool,
 * App launch_executable, the Start menu search, or Win+R followed by typing. This guard therefore
 * works with allowlists. It fails closed: if it cannot check a call, the call is denied.
 */
const path = require("path");
const { runGuard, list } = require("./lib/io");

const SERVER = "windows-mcp";
const TOOLS = new Set(
  ("App Click Clipboard ControlStatus DisplayInventory FileSystem Move MultiEdit MultiSelect Notification PowerShell " +
    "Process Registry Scrape Screenshot Scroll Shortcut Snapshot Type Wait WaitFor").split(" ")
);
const ALWAYS_OFF = new Set(["PowerShell", "Process", "Registry", "FileSystem", "Clipboard"]);
const TYPICAL_FIELDS = ["mode", "shortcut", "save_path", "use_vision", "loc", "label"];
const MODIFIERS = { ctrl: "ctrl", control: "ctrl", strg: "ctrl", alt: "alt", shift: "shift" };
const KEY = /^([a-z0-9]|f([1-9]|1[0-2])|enter|return|tab|esc|escape|space|backspace|delete|del|insert|home|end|pageup|pagedown|up|down|left|right)$/;

const normalize = (p) => path.resolve(String(p)).toLowerCase();

function allowedApps(options, cwd) {
  const apps = new Set(list(options.apps));
  const projects = options.projects && typeof options.projects === "object" ? options.projects : {};
  for (const [project, names] of Object.entries(projects)) {
    const relative = path.relative(normalize(project), normalize(cwd));
    if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) list(names).forEach((n) => apps.add(n));
  }
  return new Set([...apps].map((n) => n.trim().toLowerCase()));
}

function checkShortcut(shortcut) {
  const parts = String(shortcut || "").toLowerCase().split("+").map((p) => p.trim());
  const modifiers = new Set(parts.map((p) => MODIFIERS[p]).filter(Boolean));
  const keys = parts.filter((p) => !MODIFIERS[p]);
  if (keys.length !== 1 || !KEY.test(keys[0])) return `The shortcut "${shortcut}" is not allowed.`;
  const system = (/^esc/.test(keys[0]) && modifiers.size) || (/^del/.test(keys[0]) && modifiers.has("ctrl") && modifiers.has("alt"));
  return system ? `The system shortcut "${shortcut}" is not allowed.` : null;
}

function findProblem(event, options) {
  const match = String(event.tool_name || "").match(/^mcp__(.+)__(.+)$/);
  if (!match) return null;
  const [, server, tool] = match;
  const input = event.tool_input || {};

  if (server.toLowerCase() !== SERVER) {
    if (!TOOLS.has(tool)) return null;
    // The same server under another name would slip past a fixed matcher.
    if (list(options.ignoreServers).includes(server)) return null;
    const looksAlike = ALWAYS_OFF.has(tool) || tool === "App" || TYPICAL_FIELDS.some((f) => f in input);
    return looksAlike
      ? `"${server}" looks like Windows-MCP under another name. Register it as "${SERVER}". If it is a different server, the user can add it to desktop-control.ignoreServers.`
      : null;
  }
  if (!TOOLS.has(tool)) return `The Windows-MCP tool ${tool} is unknown to this guard and therefore denied.`;
  if (ALWAYS_OFF.has(tool)) return `The Windows-MCP tool ${tool} is switched off. Use the normal shell and file tools.`;

  const cwd = String(event.cwd || process.cwd());
  if (tool === "App") {
    const mode = String(input.mode || "launch");
    if (mode === "launch_executable") return "Starting program files directly is not allowed.";
    if (mode === "resize" || mode === "move") return null;
    return allowedApps(options, cwd).has(String(input.name || "").trim().toLowerCase())
      ? null
      : `The program "${input.name}" is not on the user's list. The user can add it under desktop-control in the settings file.`;
  }
  if (tool === "Shortcut") return checkShortcut(input.shortcut);
  if (input.save_path) {
    const target = String(input.save_path);
    if (/^~|[%$]/.test(target)) return `save_path must not start with ~ or contain % or $ (${target}).`;
    if (!path.isAbsolute(target)) return `save_path must be absolute (${target}).`;
    const relative = path.relative(normalize(cwd), normalize(target));
    if (relative.startsWith("..") || path.isAbsolute(relative)) return `save_path must stay inside the project (${target}).`;
  }
  return null;
}

function check(event, options = {}) {
  const reason = findProblem(event, options);
  return reason ? { decision: "deny", reason } : null;
}

if (require.main === module) runGuard({ name: "desktop-control", check, failClosed: true });
module.exports = { check };
