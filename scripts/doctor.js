#!/usr/bin/env node
"use strict";
/** Checks the installation. Reads only, changes nothing, uses no network. */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { configPath, loadConfig, section } = require("../guards/lib/io");

const DASH = String.fromCharCode(0x2014);
const SAMPLES = {
  "plain-dash": { tool_name: "Write", tool_input: { file_path: "sample.md", content: `a ${DASH} b` } },
  "untrusted-code": { tool_name: "Bash", tool_input: { command: "git clone https://example.com/sample" } },
  "desktop-control": { tool_name: "mcp__windows-mcp__PowerShell", tool_input: { command: "whoami" } },
};

let failed = 0;
const report = (state, text) => {
  if (state === "FAIL") failed++;
  console.log(`${state.padEnd(4)}  ${text}`);
};

const major = Number(process.versions.node.split(".")[0]);
report(major >= 18 ? "ok" : "FAIL", `Node.js ${process.versions.node} (18 or newer needed)`);
const git = spawnSync("git", ["--version"], { encoding: "utf8" });
report(git.status === 0 ? "ok" : "warn", git.status === 0 ? git.stdout.trim() : "git not found: repo-freshness stays silent");

const { config, error } = loadConfig();
if (error) report("FAIL", `settings ${configPath()} are ignored: ${error}`);
else report("ok", `settings ${configPath()} ${fs.existsSync(configPath()) ? "loaded" : "not present, defaults apply"}`);

const known = [...Object.keys(SAMPLES), "repo-freshness"];
for (const key of Object.keys(config)) if (!known.includes(key)) report("warn", `unknown settings key "${key}" (known: ${known.join(", ")})`);

for (const [name, sample] of Object.entries(SAMPLES)) {
  if (section(config, name).enabled === false) {
    report("off", `${name} is switched off in the settings`);
    continue;
  }
  const run = spawnSync(process.execPath, [path.join(__dirname, "..", "guards", `${name}.js`), "--settings", configPath()], { input: JSON.stringify({ ...sample, cwd: process.cwd() }), encoding: "utf8" });
  let decision;
  try {
    decision = JSON.parse(run.stdout).hookSpecificOutput.permissionDecision;
  } catch {}
  report(decision === "deny" || decision === "ask" ? "ok" : "FAIL", `${name} answers a forbidden sample call with "${decision || "nothing"}"`);
}
report(section(config, "repo-freshness").enabled === false ? "off" : "ok", "repo-freshness runs at session start (not tested here)");
console.log("\nThis checks the guard scripts. To see whether Claude Code loaded them, run /hooks in a session.");
process.exit(failed ? 1 : 0);
