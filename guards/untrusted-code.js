#!/usr/bin/env node
"use strict";
/**
 * untrusted-code: stops commands that fetch or run other people's code until it was reviewed.
 *
 * Why "deny" and not a hint: additional context from a PreToolUse hook reaches the agent
 * together with the tool result, so after the installation already happened.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { runGuard } = require("./lib/io");
const { parse } = require("./lib/shell");

const MARKER = "AGENT_GUARDS_REVIEWED";
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const DOWNLOADER = /^(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)$/;
const INTERPRETER = /^(sh|bash|zsh|dash|ksh|fish|iex|invoke-expression|python[\d.]*|node|perl|ruby|pwsh|powershell)$/;
const WRAPPER = /^(timeout|sudo|doas|command|exec|nohup|time|nice|env|then|do|else|if|while|until|!|\{)$/;
const MAX_DEPTH = 4;

const baseName = (word) => word.split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|ps1)$/, "");

const isLocal = (word) =>
  !/(?<!^file):\/\//i.test(word) &&
  !/^git@/.test(word) &&
  (/^(\.{1,2}|~)?([\\/]|$)/.test(word) || /^[A-Za-z]:[\\/]/.test(word) || /^(file|link|workspace):/.test(word) || /\.(whl|tgz|tar\.gz|zip)$/i.test(word));

/** Removes sudo, env, VAR=value and similar prefixes. */
function unwrap(words) {
  let i = 0;
  let reviewed = false;
  while (i < words.length) {
    if (ASSIGNMENT.test(words[i])) {
      if (words[i] === `${MARKER}=1`) reviewed = true;
      i++;
    } else if (WRAPPER.test(words[i])) {
      const wrapper = words[i++];
      while (i < words.length && words[i].startsWith("-")) {
        const takesValue = (wrapper === "sudo" && /^-[ugCDhpRrTt]$/.test(words[i])) || (wrapper === "env" && /^-[uC]$/.test(words[i])) || (wrapper === "nice" && words[i] === "-n") || (wrapper === "timeout" && /^-[ks]$/.test(words[i]));
        i += takesValue ? 2 : 1;
      }
      if (wrapper === "timeout") i++; // the duration
    } else break;
  }
  return { words: words.slice(i), reviewed };
}

/** Arguments that are neither an option nor the value of one of `valueOptions`. */
function operands(args, valueOptions = []) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (valueOptions.includes(args[i]) || /^(\d*|&)[<>]{1,2}$/.test(args[i])) i++;
    else if (!args[i].startsWith("-") && !/^(\d*|&)[<>]/.test(args[i])) out.push(args[i]);
  }
  return out;
}

const PIP_VALUES = ["-r", "--requirement", "-c", "--constraint", "-e", "--editable", "-i", "--index-url", "--extra-index-url", "-t", "--target", "--python", "-p", "--prefix", "--group"];
const NODE_VALUES = ["--prefix", "--registry", "--filter", "-F", "-C", "--dir", "--cwd", "-w", "--workspace"];

const remote = (args, valueOptions) => operands(args, valueOptions).some((w) => !isLocal(w));

/** Values of an option, written as `--opt value`, `--opt=value` or `-ovalue`. */
const valuesOf = (args, names) =>
  args.flatMap((a, i) => {
    if (names.includes(args[i - 1])) return [a];
    const name = names.find((n) => (n.startsWith("--") ? a.startsWith(`${n}=`) : a.startsWith(n) && a.length > 2 && !a.startsWith("--")));
    return name ? [a.slice(name.length).replace(/^=/, "")] : [];
  });

function pipRemote(args) {
  if (valuesOf(args, ["-i", "--index-url", "--extra-index-url"]).length) return true;
  if (valuesOf(args, ["-e", "--editable"]).some((v) => !isLocal(v) && /[:@]/.test(v))) return true;
  if (valuesOf(args, ["-r", "--requirement", "-c", "--constraint"]).some((v) => /:\/\//.test(v))) return true;
  return operands(args, PIP_VALUES).some((w) => w !== "pip" && !isLocal(w));
}

/** True when the project itself installed or declares the tool. */
function belongsToProject(tool, dir) {
  if (fs.existsSync(path.join(dir, "node_modules", ".bin", tool))) return true;
  try {
    const { dependencies, devDependencies } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    return Object.hasOwn({ ...dependencies, ...devDependencies }, tool);
  } catch {
    return false;
  }
}

/** Package runners such as npx: fine for tools of the project itself. */
function runnerRemote(args, cwd, valueOptions = ["-p", "--package", "-c", "--call"]) {
  if (args.includes("--no-install") || args.includes("--no")) return false;
  if (args.some((a) => /^(-p|--package)(=|$)/.test(a))) return true;
  const tool = operands(args, valueOptions)[0];
  if (!tool || isLocal(tool)) return false;
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (/^[\w.-]+$/.test(tool) && belongsToProject(tool, dir)) return false;
    if (dir === path.dirname(dir)) return true;
  }
}

/** Returns a short description when the command brings in foreign code, otherwise null. */
function classify(words, cwd) {
  const [program, ...rest] = words;
  if (!program) return null;
  const name = baseName(program);

  if (name === "git") {
    const args = [...rest];
    while (args[0] && args[0].startsWith("-")) args.splice(0, /^(-C|-c|--git-dir|--work-tree)$/.test(args[0]) ? 2 : 1);
    if (args[0] === "clone") {
      const from = operands(args.slice(1), ["-b", "--branch", "--depth", "-o", "--origin", "-c", "--config", "-j", "--jobs", "--reference", "--filter"])[0];
      return from && !isLocal(from) ? "git clone" : null;
    }
    return args[0] === "submodule" && args.includes("add") ? "git submodule add" : null;
  }
  if (name === "gh") return (rest[0] === "repo" && rest[1] === "clone") || (rest[0] === "extension" && rest[1] === "install") ? `gh ${rest[0]} ${rest[1]}` : null;

  if (/^python[\d.]*$|^py$/.test(name)) {
    const m = rest.indexOf("-m");
    return m !== -1 && rest[m + 1] === "pip" ? classify(["pip", ...rest.slice(m + 2)], cwd) : null;
  }
  if (/^pip[\d.]*$/.test(name)) return rest[0] === "install" && pipRemote(rest.slice(1)) ? "pip install" : null;
  if (name === "pipx") return /^(install|run)$/.test(rest[0]) && pipRemote(rest.slice(1)) ? `pipx ${rest[0]}` : null;
  if (name === "uvx") return remote(rest, ["--from", "--with", "--python", "-p"]) || rest.includes("--from") ? "uvx" : null;
  if (name === "uv") {
    if (rest[0] === "pip") return classify(rest, cwd);
    if (rest[0] === "add") return pipRemote(rest.slice(1)) ? "uv add" : null;
    if (rest[0] === "tool" && rest[1] === "install") return pipRemote(rest.slice(2)) ? "uv tool install" : null;
    return rest[0] === "tool" && rest[1] === "run" ? classify(["uvx", ...rest.slice(2)], cwd) : null;
  }

  if (name === "npx" || name === "bunx") return runnerRemote(rest, cwd) ? name : null;
  if (/^(npm|pnpm|yarn|bun)$/.test(name)) {
    if (valuesOf(rest, ["--registry"]).length && !/^(run|test|publish|view|info|whoami|login)$/.test(operands(rest, NODE_VALUES)[0])) return `${name} with another registry`;
    const args = [...rest];
    while (args[0] && args[0].startsWith("-")) args.splice(0, NODE_VALUES.includes(args[0]) ? 2 : 1);
    if (name === "yarn" && args[0] === "global") args.shift();
    const [sub, ...after] = args;
    if (/^(i|install|add)$/.test(sub)) return remote(after, NODE_VALUES) ? `${name} ${sub}` : null;
    if ((name === "npm" && /^(exec|x)$/.test(sub)) || (name !== "npm" && sub === "dlx") || (name === "bun" && sub === "x")) return runnerRemote(after, cwd) ? `${name} ${sub}` : null;
    return /^(create|init)$/.test(sub) && operands(after).length ? `${name} ${sub}` : null;
  }

  if (name === "cargo") return rest[0] === "install" && !rest.includes("--path") ? "cargo install" : null;
  if (name === "gem") return rest[0] === "install" && remote(rest.slice(1), ["-v", "--version"]) ? "gem install" : null;
  if (name === "go") return /^(install|run)$/.test(rest[0]) && rest.some((w) => w.includes("@")) ? `go ${rest[0]}` : null;
  if (name === "claude") {
    if (/^plugins?$/.test(rest[0]) && /^(install|i)$/.test(rest[1])) return "claude plugin install";
    return rest[0] === "mcp" && /^add/.test(rest[1] || "") ? "claude mcp add" : null;
  }
  return null;
}

const SHELL = /^(sh|bash|zsh|dash|ksh|fish|eval|pwsh|powershell|iex|invoke-expression)$/;
const POWERSHELL = /^(pwsh|powershell|iex|invoke-expression)$/;
/** $(curl ...), <(curl ...), (irm ...) as an argument */
const FETCHED = /^[$<]?\(\s*(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b/i;

/** True when the interpreter takes its program from stdin. With -c, -e, -m or a file, stdin is only data. */
function readsProgramFromStdin(name, args) {
  if (/^(iex|invoke-expression)$/.test(name)) return true;
  const shell = SHELL.test(name);
  if (shell && args.some((a) => /^-[a-z]*s[a-z]*$/.test(a))) return true;
  const inline = shell ? /^-[a-z]*c$|^-command$/i : /^-[A-Za-z]*[cem]$|^-p$|^--(eval|print)$/;
  if (args.some((a) => inline.test(a))) return false;
  const program = args.find((a) => a === "-" || operands([a]).length);
  return program === undefined || /^(-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/.test(program) || !operands(args).length;
}

/** The command text handed to a shell: bash -c "...", eval "...", iex "..." */
function innerCommand(name, args) {
  if (/^(eval|iex|invoke-expression)$/.test(name)) return args.join(" ");
  const flag = args.findIndex((a) => /^-[a-z]*c$/i.test(a) || /^-command$/i.test(a));
  return flag === -1 ? "" : args[flag + 1] || "";
}

/** Resolves ~ and variables set earlier in the same command, so that `cd` can be followed. */
const expand = (word, variables) =>
  word.replace(/^~(?=$|[\\/])/, os.homedir()).replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, a, b) => variables[a || b] ?? all);

/** Git Bash on Windows writes C:\\work as /c/work. */
const nativePath = (p, platform = process.platform) => (platform === "win32" ? p.replace(/^\/([a-z])(?=\/|$)/i, "$1:/") : p);

/** Finds the first unreviewed foreign code in a command line. */
function findForeign(source, { cwd, powershell = false, depth = 0 }) {
  let sessionReviewed = false;
  const variables = {};
  for (const pipeline of parse(source, { powershell })) {
    if (powershell && pipeline.length === 1 && pipeline[0].join("") === `$env:${MARKER}=1`) {
      sessionReviewed = true;
      continue;
    }
    if (pipeline.length === 1 && pipeline[0].every((w) => ASSIGNMENT.test(w))) {
      for (const w of pipeline[0]) variables[w.slice(0, w.indexOf("="))] = w.slice(w.indexOf("=") + 1);
    }
    const commands = pipeline.map(unwrap);
    if (sessionReviewed || commands.some((c) => c.reviewed)) continue;

    let downloads = false;
    for (const { words } of commands) {
      if (!words.length) continue;
      const name = baseName(words[0]);
      const args = words.slice(1);
      if (name === "cd" && args[0]) cwd = path.resolve(cwd, nativePath(expand(args[0], variables)));
      const runs = INTERPRETER.test(name) || /^(eval|source|\.)$/.test(name);
      if (runs && downloads && readsProgramFromStdin(name, args)) return "a downloaded script piped into an interpreter";
      if (runs && args.some((a) => FETCHED.test(a))) return "a downloaded script run by an interpreter";
      if (DOWNLOADER.test(name)) downloads = true;

      const inner = SHELL.test(name) && depth < MAX_DEPTH ? innerCommand(name, args) : "";
      const hit = classify(words, cwd) || (inner && findForeign(inner, { cwd, powershell: POWERSHELL.test(name), depth: depth + 1 }));
      if (hit) return hit;
    }
  }
  return null;
}

function check(event, options = {}) {
  if (event.tool_name !== "Bash" && event.tool_name !== "PowerShell") return null;
  const powershell = event.tool_name === "PowerShell";
  const what = findForeign(String((event.tool_input || {}).command || ""), { cwd: event.cwd || process.cwd(), powershell });
  if (!what) return null;

  if (options.mode === "ask") {
    return { decision: "ask", reason: `This brings in code from outside the project (${what}). Allow it only if you trust the source.` };
  }
  const scan = typeof options.scanCommand === "string" && options.scanCommand ? ` Scan it with: ${options.scanCommand}` : "";
  const repeat = powershell ? `$env:${MARKER}=1; <command>` : `env ${MARKER}=1 <command>`;
  return {
    decision: "deny",
    reason: [
      `This brings in code from outside the project (${what}). Review it before it lands on this machine.`,
      `1. Read the source without running it: install scripts, hooks, .mcp.json, .claude/settings*.json, network calls.${scan}`,
      "2. Tell the user what you found. If anything looks risky, stop and let the user decide.",
      `3. After the review, repeat the command as: ${repeat}`,
    ].join("\n"),
  };
}

if (require.main === module) runGuard({ name: "untrusted-code", check });
module.exports = { check, nativePath };
