"use strict";
const test = require("node:test");
const assert = require("node:assert");
const os = require("os");
const path = require("path");
const { check } = require("../guards/work-copies");

const home = os.homedir().replace(/\\/g, "/");
const cwd = `${home}/projects/app`;
const run = (command, options = { folder: "~/worktrees" }, tool_name = "Bash") => check({ tool_name, tool_input: { command }, cwd }, options)?.decision ?? null;

test("stops copies outside of the folder", () => {
  for (const c of [
    "git worktree add ../app-fix",
    "git worktree add -b fix ../app-fix main",
    "git worktree add --lock --reason x ../app-fix",
    "git -C .. worktree add app-fix",
    "cd .. && git worktree add app-fix",
    "D=../app-fix; git worktree add $D",
    "git worktree add ../app-$UNKNOWN_BRANCH",
    'git worktree add "../$(basename $PWD)-fix"',
    `git worktree move "${home}/worktrees/app/fix" ../app-fix`,
    "git worktree add ~/worktrees-old/app",
    "git worktree add ~/worktrees/../app-fix",
  ]) assert.equal(run(c), "deny", c);
  assert.equal(run("git worktree add ..\\app-fix", undefined, "PowerShell"), "deny");
});
test("lets the folder, temporary folders and everything else through", () => {
  for (const c of [
    "git worktree add ~/worktrees/app/fix -b fix",
    `git worktree add "${home}/worktrees/app/fix"`,
    "git -C ~/worktrees worktree add app/fix",
    `git worktree add "${path.join(os.tmpdir(), "x").replace(/\\/g, "/")}"`,
    'git worktree add "$(mktemp -d)"',
    'git worktree add "$(mktemp -d)/x"',
    `git worktree add "${home}/worktrees/app/$UNKNOWN_BRANCH"`,
    `git worktree move ../app-fix "${home}/worktrees/app/fix"`,
    "git worktree list",
    "git worktree add --orphan -b docs ~/worktrees/docs",
    "git worktree remove ../app-fix",
    "git commit -m 'git worktree add ../x'",
    "git status",
  ]) assert.equal(run(c), null, c);
});
test("off without a folder, ask mode, the message names the folder", () => {
  assert.equal(run("git worktree add ../x", {}), null);
  assert.equal(run("git worktree add ../x", { folder: "worktrees" }), null);
  assert.equal(run("git worktree add ../x", { folder: "~/worktrees", mode: "ask" }), "ask");
  assert.match(check({ tool_name: "Bash", tool_input: { command: "git worktree add ../x" }, cwd }, { folder: "~/worktrees/" }).reason, /~\/worktrees\/<project>/);
});
