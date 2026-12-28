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

/**
 * For a command that a guard cannot read to its end. Every guard denies it, also those that fail open:
 * otherwise a long text in front of a command would hide it.
 */
const TOO_LONG = "TOO_LONG";
const tooLong = () => Object.assign(new Error("This command is too long to check"), { code: TOO_LONG });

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
    return { config: {}, error: err.message, raw };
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
 * A command that is too long to check is always denied.
 * failClosed: deny when the guard itself breaks. Otherwise the call goes through. Can be a function of the options.
 * offWithoutSettings: this guard does nothing without its settings. If they are there but cannot be read, it asks.
 */
function runGuard({ name, check, failClosed = false, offWithoutSettings = false }) {
  let options = {};
  try {
    const { config, error, raw } = loadConfig();
    if (offWithoutSettings && error && (raw === undefined || raw.includes(name))) {
      decide("ask", `[agent-guards: ${name}] The settings in ${configPath()} cannot be read (${error}), so this guard does not know what to protect. Repair the file. Until then every call needs your yes.`);
      return;
    }
    options = section(config, name);
    if (options.enabled === false) return;
    const result = check(JSON.parse(fs.readFileSync(0, "utf8")), options);
    if (result) decide(result.decision, `[agent-guards: ${name}] ${result.reason}`);
  } catch (err) {
    // RangeError: nested so deep, or grown so long, that Node gave up.
    if (err.code === TOO_LONG || err instanceof RangeError) decide("deny", `[agent-guards: ${name}] ${tooLong().message}. Split it into shorter commands.`);
    else if (typeof failClosed === "function" ? failClosed(options) : failClosed) decide("deny", `[agent-guards: ${name}] The guard could not check this call: ${err.message}`);
  }
}

module.exports = { tooLong, configPath, loadConfig, section, list, runGuard };
