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

test("the marker works at the place that the message names", () => {
  const line = "cd /tmp && git clone https://example.com/x/y";
  const reason = JSON.parse(run("untrusted-code", { ...clone, tool_input: { command: line } })).hookSpecificOutput.permissionDecisionReason;
  assert.match(reason, /directly in front of the stopped command/);
  assert.equal(run("untrusted-code", { ...clone, tool_input: { command: line.replace("git clone", "env AGENT_GUARDS_REVIEWED=1 git clone") } }), "");
});
test("ask mode names the scanner too", () => {
  const out = run("untrusted-code", clone, { "untrusted-code": { mode: "ask", scanCommand: "my-scanner <path>" } });
  assert.equal(decision(out), "ask");
  assert.match(out, /my-scanner <path>/);
});

function doctor(config) {
  fs.writeFileSync(settings, JSON.stringify(config));
  return spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "doctor.js"), "--settings", settings], { encoding: "utf8" });
}
test("the doctor names every setting that has no effect", () => {
  const r = doctor({
    typo: {},
    "untrusted-code": { mode: "aks", enabled: "false", scanComand: "x" },
    "plain-dash": { allowPaths: "docs" },
    "desktop-control": { apps: "Notepad", projects: { "C:\\work": "Paint" } },
    "repo-freshness": [],
  });
  assert.equal(r.status, 0);
  for (const part of ['"typo"', "untrusted-code.mode", "untrusted-code.enabled", "untrusted-code.scanComand", "plain-dash.allowPaths", "desktop-control.apps", "desktop-control.projects", "repo-freshness"]) {
    assert.ok(r.stdout.split("\n").some((l) => l.startsWith("warn") && l.includes(part)), part + "\n" + r.stdout);
  }
});
test("the doctor accepts the settings from the README", () => {
  const readme = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");
  const example = readme.split("### Settings")[1].match(/```json\r?\n([\s\S]*?)```/)[1];
  const r = doctor(JSON.parse(example));
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /^warn .*setting/m);
});
test("the doctor says when repo-freshness is off", () => {
  assert.match(doctor({ "repo-freshness": { enabled: false } }).stdout, /^off +repo-freshness is switched off/m);
});

const inPlace = { tool_name: "Bash", tool_input: { command: "ls R:/" }, cwd: dir };
const protect = { "protected-places": { places: ["R:\\"] } };
test("protected-places: off without places, on with them", () => {
  assert.equal(run("protected-places", inPlace), "");
  assert.equal(run("protected-places", inPlace, {}), "");
  assert.equal(decision(run("protected-places", inPlace, protect)), "deny");
  assert.equal(run("protected-places", inPlace, { "protected-places": { ...protect["protected-places"], enabled: false } }), "");
});
test("protected-places asks when its settings are broken, and stays off when they name something else", () => {
  const out = run("protected-places", { ...inPlace, tool_input: { command: "ls" } }, `${JSON.stringify(protect).slice(0, -1)},`);
  assert.equal(decision(out), "ask");
  assert.match(out, /cannot be read/);
  assert.equal(run("protected-places", inPlace, '{"plain-dash": {'), "");
});
test("protected-places denies broken input only when something is protected", () => {
  assert.equal(run("protected-places", "not json"), "");
  assert.equal(decision(run("protected-places", "not json", protect)), "deny");
});
test("secret-files and work-copies answer as processes", () => {
  assert.equal(decision(run("secret-files", { ...inPlace, tool_input: { command: "cat .env" } })), "deny");
  assert.equal(run("secret-files", "not json"), "");
  const copy = { ...inPlace, tool_input: { command: "git worktree add ~/x-copy" } };
  assert.equal(run("work-copies", copy), "");
  assert.equal(decision(run("work-copies", copy, { "work-copies": { folder: "~/worktrees" } })), "deny");
});
test("the doctor tests the new guards and names the limit of protected places", () => {
  const off = doctor({}).stdout;
  assert.match(off, /^off +protected-places does nothing/m);
  assert.doesNotMatch(off, /only real lock/);
  const r = doctor({ "protected-places": { places: ["R:\\", { path: "//nas/x", mode: "read-only" }] }, "work-copies": { folder: "~/worktrees" } });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /protected-places answers a forbidden sample call with "deny"/);
  assert.match(r.stdout, /protected: \/\/nas\/x \(read-only\)/);
  assert.match(r.stdout, /only real lock is the access rights/);
  assert.doesNotMatch(r.stdout, /^warn .*setting/m);
  const wrong = doctor({ "protected-places": { places: ["projects"], mode: "readonly" }, "work-copies": { folder: "x" }, "secret-files": { files: ".env" } }).stdout;
  for (const part of ["protected-places.places", "protected-places.mode", "work-copies.folder", "secret-files.files"]) assert.match(wrong, new RegExp(`^warn .*${part}`, "m"));
});
test("every guard file has a hook", () => {
  const hooks = fs.readFileSync(path.join(__dirname, "..", "hooks", "hooks.json"), "utf8");
  for (const f of fs.readdirSync(path.join(__dirname, "..", "guards")).filter((n) => n.endsWith(".js"))) assert.ok(hooks.includes(`/guards/${f}`), f);
});
test("protected-places denies what it cannot read to the end, in time", () => {
  for (const command of ["$(".repeat(2000), "cd a;".repeat(20000)]) {
    const start = Date.now();
    assert.equal(decision(run("protected-places", { ...inPlace, tool_input: { command } }, protect)), "deny");
    assert.ok(Date.now() - start < 9000);
  }
});
test("a command that is too long to check does not slip through any guard", () => {
  const pads = ["cd a;".repeat(200000), "A=xxxxxxxxxx;" + "A=$A$A;".repeat(40), `cd ${"a/".repeat(6000)};`];
  for (const pad of pads) {
    const out = run("secret-files", { ...inPlace, tool_input: { command: `${pad} cat .env` } });
    assert.equal(decision(out), "deny");
  }
  assert.equal(decision(run("secret-files", { ...inPlace, tool_input: { command: "$(".repeat(5000) + "cat .env" } })), "deny");
  const start = Date.now();
  assert.equal(decision(run("secret-files", { ...inPlace, tool_input: { command: `cat ${"a* ".repeat(300000)} .env` } })), "deny");
  assert.ok(Date.now() - start < 9000);
});

test("deeply nested arithmetic is denied in time", () => {
  const { spawnSync } = require("child_process");
  for (const guard of ["untrusted-code", "secret-files"]) {
    const start = Date.now();
    const input = JSON.stringify({ tool_name: "Bash", tool_input: { command: "$((".repeat(3000) }, cwd: require("os").tmpdir() });
    const out = spawnSync(process.execPath, [require("path").join(__dirname, "..", "guards", `${guard}.js`)], { input, encoding: "utf8" }).stdout;
    assert.match(out, /"deny"/);
    assert.ok(Date.now() - start < 9000, `${Date.now() - start} ms`);
  }
});
