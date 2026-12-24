"use strict";
const test = require("node:test");
const assert = require("node:assert");
const os = require("os");
const path = require("path");
const { check } = require("../guards/desktop-control");

const cwd = path.join(os.tmpdir(), "guards-project");
const options = { apps: ["Notepad"], projects: { [cwd]: ["Paint"] } };
const call = (tool, input, o = options, server = "windows-mcp", dir = cwd) =>
  check({ tool_name: `mcp__${server}__${tool}`, tool_input: input, cwd: dir }, o);

const BLOCKED = {
  "launch_executable": ["App", { mode: "launch_executable", executable: "cmd.exe" }],
  "unlisted program": ["App", { mode: "launch", name: "PowerShell" }],
  "fuzzy program name": ["App", { mode: "launch", name: "comand prompt" }],
  "switch to unlisted program": ["App", { mode: "switch", name: "Terminal" }],
  "no program name": ["App", {}],
  "Win+R": ["Shortcut", { shortcut: "win+r" }],
  "command+r": ["Shortcut", { shortcut: "command+r" }],
  "brace trick": ["Shortcut", { shortcut: "Win}r{Home" }],
  "ctrl+esc": ["Shortcut", { shortcut: "ctrl+esc" }],
  "apps key": ["Shortcut", { shortcut: "apps" }],
  "ctrl+shift+esc": ["Shortcut", { shortcut: "ctrl+shift+esc" }],
  "ctrl+alt+del": ["Shortcut", { shortcut: "ctrl+alt+del" }],
  "control+alt+delete": ["Shortcut", { shortcut: "Control + Alt + Delete" }],
  "strg+alt+del": ["Shortcut", { shortcut: "strg+alt+del" }],
  "empty shortcut": ["Shortcut", {}],
  "relative save_path": ["Screenshot", { save_path: "a.png" }],
  "home save_path": ["Screenshot", { save_path: "~/a.png" }],
  "variable save_path": ["Screenshot", { save_path: "%USERPROFILE%\\a.png" }],
  "save_path outside": ["Snapshot", { save_path: path.join(cwd, "..", "a.png") }],
  "PowerShell": ["PowerShell", { command: "whoami" }],
  "Registry": ["Registry", {}],
};
const ALLOWED = {
  "global program": ["App", { mode: "launch", name: " notepad " }],
  "project program": ["App", { mode: "switch", name: "Paint" }],
  "resize": ["App", { mode: "resize", window_size: [800, 600] }],
  "ctrl+s": ["Shortcut", { shortcut: "ctrl+s" }],
  "alt+tab": ["Shortcut", { shortcut: "alt+tab" }],
  "esc": ["Shortcut", { shortcut: "esc" }],
  "f5": ["Shortcut", { shortcut: "f5" }],
  "screenshot": ["Screenshot", {}],
  "save_path inside": ["Screenshot", { save_path: path.join(cwd, "shots", "a.png") }],
  "click": ["Click", { loc: [1, 1] }],
  "type": ["Type", { text: "hi", label: 3 }],
};
for (const [name, [tool, input]] of Object.entries(BLOCKED)) test(`blocks ${name}`, () => assert.equal(call(tool, input)?.decision, "deny"));
for (const [name, [tool, input]] of Object.entries(ALLOWED)) test(`allows ${name}`, () => assert.equal(call(tool, input), null));

test("project programs stay in their project", () => assert.ok(call("App", { name: "Paint" }, options, "windows-mcp", os.tmpdir())));
test("no settings: no programs", () => assert.ok(call("App", { name: "Notepad" }, {})));
test("renamed server is caught", () => assert.ok(call("Click", { loc: [1, 1] }, options, "winmcp")));
test("server name in other case follows the same rules", () => {
  assert.ok(call("App", { name: "Terminal" }, options, "Windows-MCP"));
  assert.equal(call("App", { name: "Notepad" }, options, "Windows-MCP"), null);
});
test("App without mode on a renamed server", () => assert.ok(call("App", { name: "Terminal" }, options, "winmcp")));
test("unknown tools of windows-mcp are denied", () => assert.ok(call("Run_Command2", {})));
test("ignoreServers", () => assert.equal(call("Click", { loc: [1, 1] }, { ignoreServers: ["other"] }, "other"), null));
test("similar tool of another server passes", () => assert.equal(call("Screenshot", { format: "png" }, options, "other"), null));
test("other tools pass", () => assert.equal(check({ tool_name: "Bash", tool_input: { command: "ls" } }), null));
