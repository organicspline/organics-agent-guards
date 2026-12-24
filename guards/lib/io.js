"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * Settings are read from the user's own file only. A cloned repository must not be able to switch
 * a guard off. Its .claude/settings.json can set environment variables, so neither a variable nor
 * $HOME decides the path. `--settings <file>` is for tests and manual hook entries.
 */
function configPath() {
  const at = process.argv.indexOf("--settings");
  return at !== -1 && process.argv[at + 1] ? process.argv[at + 1] : path.join(os.userInfo().homedir, ".claude", "agent-guards.json");
}

/** Missing or broken settings mean "defaults", and every guard is on by default. */
function loadConfig() {
  let raw;
  try {
    raw = fs.readFileSync(configPath(), "utf8");
  } catch (err) {
    return { config: {}, error: err.code === "ENOENT" ? null : err.message };
  }
  try {
    const config = JSON.parse(raw.replace(/^\uFEFF/, ""));
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("expected a JSON object");
    return { config, error: null };
  } catch (err) {
    return { config: {}, error: err.message };
  }
}

function section(config, name) {
  const s = config[name];
  return s && typeof s === "object" && !Array.isArray(s) ? s : {};
}

function list(value) {
  return Array.isArray(value) ? value.map(String) : [];
}

function decide(permissionDecision, permissionDecisionReason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason },
    })
  );
}

/**
 * Runs one PreToolUse guard. `check(event, options)` returns null or { decision, reason }.
 * failClosed: deny when the guard itself breaks. Otherwise the call goes through.
 */
function runGuard({ name, check, failClosed = false }) {
  try {
    const { config } = loadConfig();
    const options = section(config, name);
    if (options.enabled === false) return;
    const result = check(JSON.parse(fs.readFileSync(0, "utf8")), options);
    if (result) decide(result.decision, `[agent-guards: ${name}] ${result.reason}`);
  } catch (err) {
    if (failClosed) decide("deny", `[agent-guards: ${name}] The guard could not check this call: ${err.message}`);
  }
}

module.exports = { configPath, loadConfig, section, list, runGuard };
