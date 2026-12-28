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
    if (valueOptions.includes(args[i])) i++;
    else if (!args[i].startsWith("-")) out.push(args[i]);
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

/**
 * True for subcommands that install nothing, so that --registry does no harm. After an option that is
 * not known the subcommand is uncertain: in `npm --opt run install`, "run" may be a value.
 */
function ignoresRegistry(args) {
  let i = 0;
  while (/^-/.test(args[i]) && (NODE_VALUES.includes(args[i]) || /=|^(-s|--silent)$/.test(args[i]))) i += NODE_VALUES.includes(args[i]) ? 2 : 1;
  return /^(run|test|publish|view|info|whoami|login)$/.test(args[i]);
}

const RUNNER_VALUES = ["-c", "--call", "--cache", "--userconfig", "--prefix", "-w", "--workspace"];
const RUNNER_FLAG = /^(-y|--yes|-q|--quiet|-s|--silent|--bun|--prefer-offline|--offline)$/;
const OTHER_SOURCE = /^(-p|--package|--registry)(=|$)/;

/**
 * Package runners such as npx: fine for tools of the project itself. Options after the tool belong
 * to the tool, except with npm exec, which reads its own options up to `--`. An unknown option
 * before the tool blocks, because the next word may be its value.
 */
function runnerRemote(args, cwd, runner) {
  let at = 0;
  let offline = false;
  for (; at < args.length && args[at].startsWith("-") && args[at] !== "--"; at++) {
    if (args[at] === "--no" || args[at] === "--no-install") offline = true;
    else if (/^np[mx]$/.test(runner) && RUNNER_VALUES.includes(args[at])) at++;
    else if (!RUNNER_FLAG.test(args[at])) return true;
  }
  if (offline) return false;
  const end = args.indexOf("--");
  if (runner === "npm" && args.slice(0, end === -1 ? undefined : end).some((a) => OTHER_SOURCE.test(a))) return true;
  if (args[at] === "--") at++;
  const tool = args[at];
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

  if (name === "npx" || name === "bunx") return runnerRemote(rest, cwd, name) ? name : null;
  if (/^(npm|pnpm|yarn|bun)$/.test(name)) {
    if (valuesOf(rest, ["--registry"]).length && !ignoresRegistry(rest)) return `${name} with another registry`;
    const values = name === "pnpm" ? NODE_VALUES.filter((o) => o !== "-w") : NODE_VALUES;
    const args = [...rest];
    while (args[0] && args[0].startsWith("-")) args.splice(0, values.includes(args[0]) ? 2 : 1);
    if (name === "yarn" && args[0] === "global") args.shift();
    const [sub, ...after] = args;
    if (/^(i|install|add)$/.test(sub)) return remote(after, values) ? `${name} ${sub}` : null;
    if ((name === "npm" && /^(exec|x)$/.test(sub)) || (name !== "npm" && sub === "dlx") || (name === "bun" && sub === "x")) return runnerRemote(after, cwd, name) ? `${name} ${sub}` : null;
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

const STDIN = /^(-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/;
/** Per interpreter: options that carry the program, and options that take the next word as their value. */
const OPTIONS = [
  [/^(sh|bash|zsh|dash|ksh|fish)$/, /^-[a-z]*c[a-z]*$/i, /^([-+][a-z]*o|--rcfile|--init-file)$/i],
  [/^(pwsh|powershell)$/, /^-(c|command)$/i, /^-(executionpolicy|ep|ex|inputformat|outputformat|windowstyle|w|workingdirectory|wd|version)$/i],
  [/^python/, /^-[a-z]*[cm]$/i, /^-[a-z]*[WX]$/],
  [/^node$/, /^(-[a-z]*[ep]|--eval|--print)$|^--(eval|print)=/, /^(-[rC]|--(require|import|loader|experimental-loader|conditions|input-type))$/],
  [/^(perl|ruby)$/, /^-[a-z0-9]*e$/i, /^-[Ir]$/],
];

/**
 * Finds out where an interpreter takes its program from: `text` holds a program given as an argument,
 * `stdin` is true when it is read from there. The first word that is no option decides.
 */
function programOf(name, args) {
  if (name === "eval") return { text: args.join(" ") };
  if (/^(iex|invoke-expression)$/.test(name)) return { text: args.join(" "), stdin: true };
  const [, inline, takesValue] = OPTIONS.find(([names]) => names.test(name)) || [];
  const shell = SHELL.test(name);
  let hasInline = false;
  let i = 0;
  for (; i < args.length && /^[-+]./.test(args[i]); i++) {
    if (args[i] === "--") {
      i++;
      break;
    }
    if (inline?.test(args[i])) {
      if (!shell) return {};
      hasInline = true; // the program is the first word after all options: bash -c -e "..."
    } else if (shell && !POWERSHELL.test(name) && /^-[a-z]*s[a-z]*$/.test(args[i])) return { stdin: true };
    if (takesValue?.test(args[i])) i++;
  }
  if (POWERSHELL.test(name) && hasInline && args[i] !== "-") return { text: args.slice(i).join(" ") };
  if (hasInline && !POWERSHELL.test(name)) return { text: args[i] || "" };
  return { stdin: args[i] === undefined || STDIN.test(args[i]) };
}

/** Resolves ~ and variables set earlier in the same command, so that `cd` can be followed. */
const expand = (word, variables) =>
  word.replace(/^~(?=$|[\\/])/, os.homedir()).replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, a, b) => variables[a || b] ?? all);

/** Git Bash on Windows writes C:\\work as /c/work. */
const nativePath = (p, platform = process.platform) => (platform === "win32" ? p.replace(/^\/([a-z])(?=\/|$)/i, "$1:/") : p);

const NO_INPUT = { downloads: false, texts: [] };

/** A command and everything in its subshell: all of it writes into the same pipe. */
const withSubshell = (command) => [command, ...command.subshell.flat().flatMap(withSubshell)];

/** Finds the first unreviewed foreign code in a command line. */
const findForeign = (source, scope) => foreignInPipelines(parse(source, { powershell: scope.powershell }), scope);

/**
 * `scope` holds cwd, variables, powershell, reviewed, depth and what arrives on stdin (input).
 * It is copied, so a `cd` in a subshell, substitution or heredoc does not leak out.
 */
function foreignInPipelines(pipelines, outer) {
  const scope = { ...outer, variables: { ...outer.variables } };
  for (const pipeline of pipelines) {
    const [{ words: first }] = pipeline;
    if (scope.powershell && pipeline.length === 1 && first.join("") === `$env:${MARKER}=1`) {
      scope.reviewed = true;
      continue;
    }
    if (pipeline.length === 1 && first.every((w) => ASSIGNMENT.test(w))) {
      for (const w of first) scope.variables[w.slice(0, w.indexOf("="))] = w.slice(w.indexOf("=") + 1);
    }

    const reviewed = scope.reviewed || pipeline.some((c) => unwrap(c.words).reviewed);
    let input = scope.input;
    for (const command of pipeline) {
      for (const inner of command.substitutions) {
        const hit = foreignInPipelines(inner, { ...scope, input: NO_INPUT });
        if (hit) return hit;
      }
      const received = { ...input, texts: [...input.texts, ...command.texts] };
      const hit = foreignInPipelines(command.subshell, { ...scope, input: reviewed ? NO_INPUT : received }) || (!reviewed && foreignInCommand(command, scope, received));
      if (hit) return hit;

      const writers = withSubshell(command);
      input = {
        downloads: input.downloads || writers.some((c) => DOWNLOADER.test(baseName(unwrap(c.words).words[0] || ""))),
        texts: [...input.texts, ...writers.flatMap((c) => c.texts)],
      };
    }
  }
  return null;
}

/** Checks one command. A `cd` changes the cwd of the scope. */
function foreignInCommand(command, scope, input) {
  const { words } = unwrap(command.words);
  if (!words.length) return null;
  const name = baseName(words[0]);
  const args = words.slice(1);
  if (name === "cd" && args[0]) scope.cwd = path.resolve(scope.cwd, nativePath(expand(args[0], scope.variables)));

  const program = INTERPRETER.test(name) || /^(eval|source|\.)$/.test(name) ? programOf(name, args) : null;
  if (program?.stdin && input.downloads) return "a downloaded script piped into an interpreter";
  if (program && [...args, ...(program.stdin ? command.inputs : [])].some((a) => FETCHED.test(a))) return "a downloaded script run by an interpreter";

  const hit = classify(words, scope.cwd);
  if (hit || scope.depth >= MAX_DEPTH) return hit;
  const inside = { ...scope, depth: scope.depth + 1 };
  if (SHELL.test(name) && program.text) {
    const inner = findForeign(program.text, { ...inside, input, powershell: POWERSHELL.test(name) });
    if (inner) return inner;
  }
  // The shell may also stand further back, as in `ssh host bash`.
  const at = input.texts.length ? words.findIndex((w) => SHELL.test(baseName(w))) : -1;
  if (at === -1 || !programOf(baseName(words[at]), words.slice(at + 1)).stdin) return null;
  for (const text of input.texts) {
    const inner = findForeign(text, { ...inside, input: NO_INPUT, powershell: POWERSHELL.test(baseName(words[at])) });
    if (inner) return inner;
  }
  return null;
}

function check(event, options = {}) {
  if (event.tool_name !== "Bash" && event.tool_name !== "PowerShell") return null;
  const powershell = event.tool_name === "PowerShell";
  const what = findForeign(String((event.tool_input || {}).command || ""), {
    cwd: event.cwd || process.cwd(),
    powershell,
    variables: {},
    reviewed: false,
    depth: 0,
    input: NO_INPUT,
  });
  if (!what) return null;

  const scan = typeof options.scanCommand === "string" && options.scanCommand ? ` Scan it with: ${options.scanCommand}` : "";
  if (options.mode === "ask") {
    return { decision: "ask", reason: `This brings in code from outside the project (${what}). Allow it only if you trust the source.${scan}` };
  }
  const repeat = powershell ? `$env:${MARKER}=1; <command>` : `env ${MARKER}=1 <command>`;
  return {
    decision: "deny",
    reason: [
      `This brings in code from outside the project (${what}). Review it before it lands on this machine.`,
      `1. Read the source without running it: install scripts, hooks, .mcp.json, .claude/settings*.json, network calls.${scan}`,
      "2. Tell the user what you found. If anything looks risky, stop and let the user decide.",
      `3. After the review, repeat it with the marker directly in front of the stopped command, also inside a longer line: ${repeat}`,
    ].join("\n"),
  };
}

if (require.main === module) runGuard({ name: "untrusted-code", check });
module.exports = { check, nativePath };
