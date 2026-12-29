"use strict";
/**
 * Visits every command of a command line, also those in $(...), subshells, `bash -c "..."`, and text
 * that is piped into a shell. Follows `cd` and variables that are set in the same line.
 */
const os = require("os");
const { parse } = require("./shell");
const { tooLong } = require("./io");
const { MAX_MS, startClock, checkClock } = require("./clock");
const { ASSIGNMENT, SHELL, POWERSHELL, baseName, unwrap, programOf, nativePath, withSubshell, cmdText, START, startText, items, powershellAssignment, powershellWords } = require("./command");

const MAX_DEPTH = 5;
const MAX_WORDS = 200;
const CD = /^(cd|chdir|pushd|set-location|sl|push-location)$/;
const DECLARE = /^(export|declare|typeset|local|readonly|set)$/;

/** {a,b} as the shell expands it. Too many results: the word stays as it is. */
function braces(word) {
  let words = [word];
  for (let round = 0; round < 6; round++) {
    const next = words.flatMap((w) => {
      const m = /(?<!\$)\{([^{},]*,[^{}]*)\}/.exec(w);
      if (!m) return [w];
      const parts = m[1].split(",");
      return parts.length > MAX_WORDS ? Array(MAX_WORDS + 1).fill("") : parts.map((part) => w.slice(0, m.index) + part + w.slice(m.index + m[0].length));
    });
    if (next.length > MAX_WORDS) return [word];
    if (next.length === words.length) break;
    words = next;
  }
  return words;
}

const VARIABLE = /\$\{(?:env:)?(\w+)(?!\w)(?::?-([^{}]*)(?=\}))?[^{}]*\}|\$(?:env:)?(\w+)|%(\w+)%/i;

const USER = os.userInfo().username;
const ENVIRONMENT = new Map(Object.entries(process.env).map(([name, value]) => [name.toLowerCase(), value]));

/** All values that a word can have. A variable of a `for` loop has several. */
function expand(word, scope) {
  const lookup = (name) => {
    if (/^pwd$/i.test(name)) return [scope.cwd];
    if (/^(home|userprofile)$/i.test(name)) return [os.homedir()];
    if (scope.variables[name.toLowerCase()]) return scope.variables[name.toLowerCase()];
    const value = ENVIRONMENT.get(name.toLowerCase());
    return value === undefined ? null : [value];
  };
  // $script:name, $($name)
  if (scope.powershell) word = word.replace(/\$\(\s*\$(?:\{([^{}]+)\}|((?:\w+:)?\w+))\s*\)/g, "$${$1$2}").replace(/\$(\{?)(?:script|global|local|private|using|variable):/gi, "$$$1");
  if (!/[$%~{(]/.test(word)) return [word];
  const above = () => scope.cwd.replace(/[\\/][^\\/]*[\\/]?$/, "") || "/";
  const start = word
    .replace(/[$]?\(dirname\s+"?(?:\$PWD|\$\{PWD\}|[$]?\(pwd\)|`pwd`)"?\s*\)|\$\{PWD%\/\*\}/g, above)
    .replace(/[$]?\(pwd\)/g, () => scope.cwd).replace(/^~(\w[\w.-]*)?(?=$|[\\/])/, (all, name) => (!name || name === USER ? os.homedir() : all));
  let done = [];
  let open = braces(start).map((w) => ["", w]);
  for (let round = 0; open.length && round < 20; round++) {
    open = open.flatMap(([before, rest]) => {
      const m = VARIABLE.exec(rest);
      if (!m) {
        done.push(before + rest);
        return [];
      }
      const values = lookup(m[1] || m[3] || m[4]) || [m[2] ?? m[0]];
      return values.map((v) => [before + rest.slice(0, m.index) + v, rest.slice(m.index + m[0].length)]);
    });
    if (done.length + open.length > MAX_WORDS) return [word];
  }
  return done.concat(open.map(([before, rest]) => before + rest));
}

/** No path is longer. Without a limit A=$A$A doubles until the memory is full. */
const MAX_VALUE = 200000;
function assign(scope, name, values) {
  if (values.reduce((sum, v) => sum + v.length, 0) > MAX_VALUE) throw tooLong();
  scope.variables[name.toLowerCase()] = values;
}

/**
 * Calls visit({ name, program, args, raw, command, pipeline, index, cwd, powershell, inShell, inputs, redirects, texts })
 * for each command, in order. `program` and `args` are expanded, `raw` are the words as written. `inShell` is true when the
 * command only starts a shell whose program is visited separately. Stops at the first truthy result.
 */
function walk(source, { cwd, powershell = false }, visit) {
  const end = Date.now() + MAX_MS;
  const inTime = (visited) => {
    checkClock();
    if (Date.now() > end) throw tooLong();
    return visit(visited);
  };
  return pipelines(parse(source, { powershell }), { cwd, powershell, variables: Object.create(null), before: cwd, stack: [], others: [], depth: 0, texts: [] }, inTime);
}

const copy = (scope, changes) => ({ ...scope, variables: Object.assign(Object.create(null), scope.variables), ...changes });

const pipelines = (list, outer, visit) => pipelinesIn(list, copy(outer), visit, outer.texts);

/** The same without a copy: `cd` and variables stay for what follows. */
function pipelinesIn(list, scope, visit, before) {
  // Parentheses in PowerShell open no shell of their own.
  const inside = (inner, received) => (scope.powershell ? pipelinesIn(inner, scope, visit, received) : pipelines(inner, copy(scope, { texts: received }), visit));
  for (const pipeline of list) {
    let texts = before;
    for (const [index, command] of pipeline.entries()) {
      const received = [...texts, ...command.texts];
      const hit =
        first(command.substitutions, (inner) => inside(inner, [])) ||
        inside(command.subshell, received) ||
        single(command, { pipeline, index, received }, scope, visit) ||
        blocksOf(command, received, scope, visit);
      if (hit) return hit;
      texts = [...texts, ...withSubshell(command).flatMap((c) => [...c.texts, ...echoed(c, scope)])];
    }
  }
  return null;
}

/** These run their block in place. Others may define a function or start a job, so nothing stays behind. */
const RUNS_BLOCK = /^(if|elseif|else|while|until|do|for|foreach|switch|try|catch|finally|begin|process|end|%|foreach-object|\?|where|where-object|measure-command|\.)$/i;

/** The blocks of a PowerShell command. Nobody knows which one runs, so a variable keeps its values from before and from each block. */
function blocksOf(command, received, scope, visit) {
  const words = powershellAssignment(command.words)?.values ?? command.words;
  const stays = !words.length || RUNS_BLOCK.test(words[0]);
  for (const [i, block] of command.blocks.entries()) {
    const known = scope.variables;
    const folders = foldersOf(scope);
    const own = stays ? Object.assign(scope, { variables: Object.assign(Object.create(null), known) }) : copy(scope);
    const hit = pipelinesIn(block, own, visit, received);
    if (hit) return hit;
    if (!stays) continue;
    // Only these blocks run for sure: & { }, do { }, finally { }
    if (!/^(|finally|do|begin|process|end|\.|measure-command)$/i.test(command.leads[i])) addFolders(scope, folders);
    for (const [name, values] of Object.entries(known)) {
      if (scope.variables[name] !== values) assign(scope, name, [...new Set([...values, ...scope.variables[name]])].slice(0, MAX_WORDS));
    }
  }
  return null;
}

const foldersOf = ({ cwd, before, stack, others }) => [{ cwd, before, stack }, ...others];
const MAX_FOLDERS = 16;
/** After `if (...) { cd x }` nobody knows the folder, so what follows is judged in each one. */
function addFolders(scope, more) {
  const seen = new Set();
  const all = [...foldersOf(scope), ...more].filter(({ cwd, before, stack }) => {
    const key = JSON.stringify([cwd, before, stack]);
    return !seen.has(key) && seen.add(key);
  });
  if (all.length > MAX_FOLDERS) throw tooLong();
  scope.others = all.slice(1);
}

/** All values that the right side of a PowerShell assignment can have. */
function valuesOf(words, scope) {
  const each = (w) => [...new Set(/^@?\(|,/.test(w) ? [w, ...items(w)] : [w])].flatMap((v) => expand(v, scope));
  if (!words.includes("+")) return words.length ? words.flatMap(each) : [""];
  return combine(words.filter((w) => w !== "+").map(each));
}
const combine = (lists) => lists.reduce((all, next) => all.flatMap((a) => next.map((b) => a + b)).slice(0, MAX_WORDS));

/** Set-Variable name value, also with -Name and -Value. */
function setVariable(args) {
  const named = (option) => args[args.findIndex((a) => option.test(a)) + 1 || Infinity];
  const free = args.filter((a, i) => !a.startsWith("-") && !/^-(name|value|scope|option|description|visibility)$/i.test(args[i - 1] ?? ""));
  const name = named(/^-name$/i) ?? free.shift();
  return [name, named(/^-value$/i) ?? free.shift()];
}

/** What echo and printf write into the pipe. */
function echoed(command, scope) {
  const { words } = unwrap(command.words);
  return /^(echo|printf|write-output)$/.test(baseName(words[0] || "")) ? [words.slice(1).flatMap((w) => expand(w, scope)).join(" ")] : [];
}

function first(list, find) {
  for (const item of list) {
    const hit = find(item);
    if (hit) return hit;
  }
  return null;
}

function single(command, { pipeline, index, received }, scope, visit) {
  const own = scope.powershell ? powershellWords(command, index) : command.words;
  if (!own.length && command.words.length) return null;
  const { words, assignments } = unwrap(own);
  const expandAll = (list) => list.flatMap((w) => expand(w, scope));
  // In a loop header or a PowerShell assignment the words are the values of a variable.
  const loop = /^(for|foreach|select)$/.test(words[0]) && words[2] === "in" ? [words[1], words.slice(3)] : null;
  const header = scope.powershell && /^\$\w+$/.test(words[0]) && /^in$/i.test(words[1]) ? { names: [words[0].slice(1)], values: words.slice(2) } : null;
  const assigned = header || (scope.powershell && powershellAssignment(words));
  const values = loop || (assigned && [null, assigned.values]);
  const starts = (!values && expand(words[0] || "", scope)[0]) || "";
  const name = baseName(starts);
  const args = values ? expandAll(values[1]) : expandAll(words.slice(1));
  const declared = DECLARE.test(name) ? args.filter((w) => ASSIGNMENT.test(w)) : [];

  const cmd = name === "cmd" ? cmdText(args) : null;
  const program = SHELL.test(name) ? programOf(name, args) : START.test(name) ? { text: startText(args) } : cmd;
  // cmd has no \ as escape either.
  const innerPower = POWERSHELL.test(name) || name === "cmd" || START.test(name);
  const lists = command.arrays.map(({ name: list, words: items, append }) => ({ list, append, items: expandAll(items) }));
  const inside = scope.depth < MAX_DEPTH;
  const text = inside && program?.text ? program.text : null;
  const visited = {
    name,
    program: starts,
    args: text === null ? args : cmd ? args.slice(0, cmd.at + 1) : args.filter((a) => a !== text && !(/^(eval|iex|invoke-expression)$/.test(name) || POWERSHELL.test(name))),
    raw: words,
    assignments: [...expandAll(assignments), ...lists.flatMap(({ items }) => items)],
    isValue: !!values || !name || declared.length > 0,
    command,
    pipeline,
    index,
    cwd: scope.cwd,
    powershell: scope.powershell,
    inShell: text !== null,
    inputs: expandAll(command.inputs),
    redirects: command.redirects.flatMap(({ operator, target }) => expand(target, scope).map((t) => ({ operator, target: t }))),
    texts: received,
  };
  const hit = first([scope.cwd, ...new Set(scope.others.map((o) => o.cwd))], (cwd) => visit({ ...visited, cwd }));
  if (hit) return hit;

  if (loop) assign(scope, loop[0], args);
  if (assigned) {
    const found = valuesOf(assigned.values, scope);
    for (const target of assigned.names) {
      const old = assigned.append ? scope.variables[target.toLowerCase()] ?? [] : [];
      assign(scope, target, old.length ? [...new Set([...combine([old, found]), ...found])].slice(0, MAX_WORDS) : found);
    }
    // $result = Remove-Item ... also runs the command
    if (/^[a-z?%][\w.-]*$/i.test(assigned.values[0])) return single({ ...command, words: assigned.values }, { pipeline, index, received }, scope, visit);
  }
  if (scope.powershell && /^(set-variable|sv|new-variable|nv|set)$/.test(name) && !declared.length) {
    const [target, value] = setVariable(args);
    if (target && value !== undefined) assign(scope, target, [value]);
  }
  if (!name) for (const w of assignments) assign(scope, w.slice(0, w.indexOf("=")), expand(w.slice(w.indexOf("=") + 1), scope));
  for (const { list, items, append } of lists) assign(scope, list, [...((append && scope.variables[list.toLowerCase()]) || []), ...items]);
  for (const w of declared) assign(scope, w.slice(0, w.indexOf("=")), [w.slice(w.indexOf("=") + 1)]);
  changeFolder(name, args, scope);

  if (text !== null) {
    const inner = pipelines(parse(text, { powershell: innerPower }), copy(scope, { depth: scope.depth + 1, powershell: innerPower, texts: [] }), visit);
    if (inner) return inner;
    if (name === "eval") pipelinesKeepScope(text, scope);
  }
  // The shell may also stand further back, as in `ssh host bash`.
  const at = received.length && inside ? words.findIndex((w) => SHELL.test(baseName(w))) : -1;
  if (at === -1 || !programOf(baseName(words[at]), words.slice(at + 1)).stdin) return null;
  const power = POWERSHELL.test(baseName(words[at]));
  return first(received, (t) => pipelines(parse(t, { powershell: power }), copy(scope, { depth: scope.depth + 1, powershell: power, texts: [] }), visit));
}

/** pushd and popd as in bash: +N counts from the top of the stack, -N from its end, -n does not change the folder. */
function turnStack(name, args, scope) {
  const all = [scope.cwd, ...scope.stack];
  const stay = args.includes("-n");
  const nth = args.find((a) => /^[+-]\d+$/.test(a));
  const at = nth ? (nth[0] === "+" ? Number(nth) : all.length - 1 + Number(nth)) : null;
  const word = args.find((a) => !/^(-n|[+-]\d+|--)$/.test(a));
  const to = word === "-" ? scope.before : word && join(scope.cwd, word);
  let next = all;
  if (name === "popd") next = all.filter((_, i) => i !== (at ?? (stay ? 1 : 0)));
  else if (to) next = stay ? [all[0], to, ...all.slice(1)] : [to, ...all];
  else if (at !== null) next = [...all.slice(at), ...all.slice(0, at)];
  else if (all.length > 1) next = [all[1], all[0], ...all.slice(2)];
  if (!next.length || (at !== null && (at < 0 || at >= all.length))) return;
  if (next[0] !== scope.cwd) scope.before = scope.cwd;
  [scope.cwd, scope.stack] = [next[0], next.slice(1)];
}

/** Follows cd, `cd -`, pushd and popd, from every folder that is possible here. */
function changeFolder(name, args, scope) {
  const moved = scope.others.map((other) => {
    const own = { ...scope, ...other };
    changeOne(name, args, own);
    return { cwd: own.cwd, before: own.before, stack: own.stack };
  });
  changeOne(name, args, scope);
  if (moved.length) addFolders(Object.assign(scope, { others: [] }), moved);
}

function changeOne(name, args, scope) {
  const before = scope.cwd;
  // `R:` alone changes the drive on Windows.
  if (scope.powershell && /^[a-z]:$/.test(name)) return void (scope.cwd = `${name}/`);
  if (/^(pushd|popd)$/.test(name) && !scope.powershell) return turnStack(name, args, scope);
  if (/^(popd|pop-location)$/.test(name)) {
    if (!scope.stack.length) return;
    scope.cwd = scope.stack[0];
    scope.stack = scope.stack.slice(1);
  } else if (CD.test(name)) {
    const to = args.find((a) => a === "-" || !/^(-.*|\/d)$/i.test(a));
    if (to === "-") scope.cwd = scope.before;
    else if (to) scope.cwd = join(before, to);
    else if (name === "cd" && !scope.powershell) scope.cwd = os.homedir();
    if (/^push/.test(name)) scope.stack = [before, ...scope.stack];
  } else return;
  scope.before = before;
}

/** `eval "cd x"` changes the directory and the variables of the caller. */
function pipelinesKeepScope(text, scope) {
  for (const [command] of parse(text)) {
    const { words, assignments } = unwrap(command.words);
    changeFolder(words[0], words.slice(1).flatMap((w) => expand(w, scope)), scope);
    if (!words.length) for (const w of assignments) assign(scope, w.slice(0, w.indexOf("=")), expand(w.slice(w.indexOf("=") + 1), scope));
  }
}

const ABSOLUTE = /^([\\/]|[A-Za-z]:)/;
/** Joins without touching the disk and without losing a drive or server that this system does not know. */
function join(cwd, to) {
  checkClock(); // every word that is judged as a path comes through here
  if (ABSOLUTE.test(to)) return nativePath(to);
  const at = `${cwd.replace(/[\\/]$/, "")}/${to}`;
  if (at.length < MAX_LENGTH) return at;
  const short = at.replace(/(?<=[^\\/])([\\/])(?:\.?[\\/])+/g, "$1");
  if (short.length > MAX_LENGTH) throw tooLong();
  return short;
}
const MAX_LENGTH = 8192;

module.exports = { startClock, walk, join, braces, CD };
