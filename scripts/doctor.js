#!/usr/bin/env node
"use strict";
/** Checks the installation. Reads only, changes nothing, uses no network. */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { configPath, loadConfig, section } = require("../guards/lib/io");
const { readPlace } = require("../guards/lib/places");
const { readPlaces, MODES } = require("../guards/protected-places");

const DASH = String.fromCharCode(0x2014);
const SAMPLES = {
  "protected-places": null, // needs a place, see below
  "secret-files": { tool_name: "Bash", tool_input: { command: "cat .env.doctor-sample" } },
  "work-copies": null,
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

// The guards ignore what they do not understand, so a typo would go unnoticed.
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isList = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
const LIST = [isList, 'a list such as ["..."]'];
const ENABLED = { enabled: [(v) => typeof v === "boolean", "true or false, without quotes"] };
const isPlace = (v) => readPlace(typeof v === "string" ? v : v?.path) !== null && (typeof v === "string" || v.mode === undefined || MODES.includes(v.mode)) && (typeof v === "string" || Object.keys(v).every((k) => k === "path" || k === "mode"));
const DENY_OR_ASK = [(v) => v === "block" || v === "ask", '"block" or "ask"'];
const SETTINGS = {
  "protected-places": {
    ...ENABLED,
    mode: [(v) => MODES.includes(v), '"block", "read-only" or "ask"'],
    places: [(v) => Array.isArray(v) && v.every(isPlace), 'a list of full paths such as ["R:\\\\", { "path": "/Volumes/Projects", "mode": "read-only" }]'],
  },
  "secret-files": { ...ENABLED, mode: DENY_OR_ASK, files: LIST, allowPaths: LIST },
  "work-copies": { ...ENABLED, mode: DENY_OR_ASK, folder: [(v) => readPlace(v) !== null, "one full path"] },
  "untrusted-code": {
    ...ENABLED,
    mode: [(v) => v === "review" || v === "ask", '"review" or "ask"'],
    scanCommand: [(v) => typeof v === "string", "a text"],
  },
  "desktop-control": {
    ...ENABLED,
    apps: LIST,
    projects: [(v) => isObject(v) && Object.values(v).every(isList), 'folders with lists, such as { "C:\\\\work": ["Paint"] }'],
    ignoreServers: LIST,
  },
  "repo-freshness": { ...ENABLED, ignoreRepos: LIST },
  "plain-dash": { ...ENABLED, allowPaths: LIST },
};
for (const [name, values] of Object.entries(config)) {
  const allowed = Object.hasOwn(SETTINGS, name) ? SETTINGS[name] : null;
  if (!allowed) report("warn", `unknown setting "${name}" has no effect (known: ${Object.keys(SETTINGS).join(", ")})`);
  else if (!isObject(values)) report("warn", `setting ${name} has no effect, expected { ... }`);
  else {
    for (const [key, value] of Object.entries(values)) {
      if (!Object.hasOwn(allowed, key)) report("warn", `unknown setting ${name}.${key} has no effect (known: ${Object.keys(allowed).join(", ")})`);
      else if (!allowed[key][0](value)) report("warn", `setting ${name}.${key} is not understood, expected ${allowed[key][1]}`);
    }
  }
}

const { places } = readPlaces(section(config, "protected-places"));
if (places.length) SAMPLES["protected-places"] = { tool_name: "Write", tool_input: { file_path: `${places[0].name}/agent-guards-sample`, content: "" } };
if (readPlace(section(config, "work-copies").folder)) SAMPLES["work-copies"] = { tool_name: "Bash", tool_input: { command: "git worktree add /agent-guards-sample/x" } };

for (const [name, sample] of Object.entries(SAMPLES)) {
  if (section(config, name).enabled === false) {
    report("off", `${name} is switched off in the settings`);
    continue;
  }
  if (!sample) {
    report("off", name === "work-copies" ? 'work-copies does nothing until "folder" is set' : 'protected-places does nothing until "places" are set');
    continue;
  }
  const run = spawnSync(process.execPath, [path.join(__dirname, "..", "guards", `${name}.js`), "--settings", configPath()], { input: JSON.stringify({ ...sample, cwd: process.cwd() }), encoding: "utf8" });
  let decision;
  try {
    decision = JSON.parse(run.stdout).hookSpecificOutput.permissionDecision;
  } catch {}
  report(decision === "deny" || decision === "ask" ? "ok" : "FAIL", `${name} answers a forbidden sample call with "${decision || "nothing"}"`);
}
if (section(config, "repo-freshness").enabled === false) report("off", "repo-freshness is switched off in the settings");
else report("ok", "repo-freshness runs at session start (not tested here)");
if (places.length && section(config, "protected-places").enabled !== false) {
  for (const { name, mode } of places) report("ok", `protected: ${name} (${mode})`);
  report("note", "protected-places reads the agent's calls, not what a program or script opens by itself. The only real lock is the access rights on the server or folder. Tell the user, see README, Limits.");
}
console.log(`\nThis checks your settings and the guards in ${path.join(__dirname, "..", "guards")}.\nTo see whether Claude Code loaded them, run /hooks in a session.`);
process.exit(failed ? 1 : 0);
