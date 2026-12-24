#!/usr/bin/env node
"use strict";
/**
 * repo-freshness: at session start, tells the agent when the local branch is behind its upstream.
 * Runs `git fetch` and nothing that changes files or branches. Stays silent without a repository,
 * without an upstream, offline, or on any error.
 */
const fs = require("fs");
const os = require("os");
const { spawnSync } = require("child_process");
const path = require("path");
const { loadConfig, section, list } = require("./lib/io");

const FETCH_TIMEOUT_MS = 8000;

function realPath(p) {
  let real = path.resolve(p);
  try {
    real = fs.realpathSync.native(real);
  } catch {}
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function check(cwd, options = {}) {
  const git = (args, timeout = 3000) => {
    const run = spawnSync("git", ["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${os.devNull}`, "-C", cwd, ...args], {
      encoding: "utf8",
      timeout,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
    });
    return run.status === 0 ? run.stdout.trim() : null;
  };

  const root = git(["rev-parse", "--show-toplevel"]);
  if (!root || list(options.ignoreRepos).some((r) => realPath(r) === realPath(root))) return null;
  const upstream = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!upstream) return null;
  if (git(["fetch", "--quiet", "--no-recurse-submodules"], FETCH_TIMEOUT_MS) === null) return null;

  const [ahead, behind] = (git(["rev-list", "--left-right", "--count", "HEAD...@{u}"]) || "0 0").split(/\s+/).map(Number);
  if (!behind) return null;
  const dirty = git(["status", "--porcelain"]) ? " There are uncommitted local changes." : "";
  const name = path.basename(root);
  return ahead
    ? `The repository ${name} has diverged from ${upstream}: ${ahead} local and ${behind} remote commit(s).${dirty} Ask the user how to proceed before you pull, merge or push.`
    : `The repository ${name} is ${behind} commit(s) behind ${upstream}.${dirty} Suggest "git pull --ff-only" before starting work, otherwise you work on an old state.`;
}

if (require.main === module) {
  try {
    const options = section(loadConfig().config, "repo-freshness");
    if (options.enabled !== false) {
      let cwd = process.cwd();
      try {
        cwd = JSON.parse(fs.readFileSync(0, "utf8")).cwd || cwd;
      } catch {}
      const message = check(cwd, options);
      if (message) console.log(`[agent-guards: repo-freshness] ${message}`);
    }
  } catch {}
}
module.exports = { check };
