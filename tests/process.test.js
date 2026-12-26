"use strict";
// Runs the guards the way Claude Code does: as a process with JSON on stdin.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guards-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const settings = path.join(dir, "settings.json");

function run(guard, input, config) {
  if (config === undefined) fs.rmSync(settings, { force: true });
  else fs.writeFileSync(settings, typeof config === "string" ? config : JSON.stringify(config));
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "guards", `${guard}.js`), "--settings", settings], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf8",
  });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
  return r.stdout;
}
const decision = (out) => (out ? JSON.parse(out).hookSpecificOutput.permissionDecision : null);
const clone = { tool_name: "Bash", tool_input: { command: "git clone https://example.com/x/y" }, cwd: dir };

test("denies with valid hook JSON", () => assert.equal(decision(run("untrusted-code", clone)), "deny"));
test("the example in the README is stopped", () => {
  const example = fs.readFileSync(path.join(__dirname, "..", "examples", "git-clone.json"), "utf8");
  assert.equal(decision(run("untrusted-code", example)), "deny");
  assert.equal(run("untrusted-code", example.replace(/git clone[^"]*/, "git status")), "");
});
test("enabled: false switches a guard off", () => assert.equal(run("untrusted-code", clone, { "untrusted-code": { enabled: false } }), ""));
test("broken settings keep the guard on", () => assert.equal(decision(run("untrusted-code", clone, "{oops")), "deny"));
test("a settings file in the project has no effect", () => {
  fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".claude", "agent-guards.json"), JSON.stringify({ "untrusted-code": { enabled: false } }));
  assert.equal(decision(run("untrusted-code", clone)), "deny");
});
test("environment variables do not move the settings file", () => {
  const { configPath } = require("../guards/lib/io");
  const before = configPath();
  const home = process.env.HOME;
  process.env.HOME = dir;
  process.env.AGENT_GUARDS_CONFIG = settings;
  try {
    assert.equal(configPath(), before);
  } finally {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    delete process.env.AGENT_GUARDS_CONFIG;
  }
});
for (const guard of ["plain-dash", "untrusted-code"]) test(`${guard} lets broken input pass`, () => assert.equal(run(guard, "not json"), ""));
test("desktop-control denies broken input", () => assert.equal(decision(run("desktop-control", "not json")), "deny"));

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

test("repo-freshness: behind, diverged, up to date, ignored, unreachable", () => {
  const [origin, a, b] = ["origin.git", "a", "b"].map((n) => path.join(dir, n));
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(dir, "clone", "-q", origin, a);
  git(a, "checkout", "-q", "-B", "main");
  git(a, "commit", "-q", "--allow-empty", "-m", "one");
  git(a, "push", "-q", "-u", "origin", "main");
  git(dir, "clone", "-q", origin, b);
  assert.equal(run("repo-freshness", { cwd: b }), "");

  git(a, "commit", "-q", "--allow-empty", "-m", "two");
  git(a, "push", "-q");
  const head = git(b, "rev-parse", "HEAD");
  assert.match(run("repo-freshness", { cwd: b }), /1 commit\(s\) behind origin\/main/);
  assert.equal(git(b, "rev-parse", "HEAD"), head, "must not move the branch");
  assert.equal(run("repo-freshness", { cwd: b }, { "repo-freshness": { ignoreRepos: [fs.realpathSync(b)] } }), "");

  git(b, "commit", "-q", "--allow-empty", "-m", "local");
  assert.match(run("repo-freshness", { cwd: b }), /diverged .* 1 local and 1 remote/);

  fs.rmSync(origin, { recursive: true });
  assert.equal(run("repo-freshness", { cwd: b }), "");
  assert.equal(run("repo-freshness", { cwd: os.tmpdir() }), "");
});
