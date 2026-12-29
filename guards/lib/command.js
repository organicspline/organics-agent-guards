"use strict";
const { checkClock } = require("./clock");
/** Parts of reading a command that several guards share. */

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const INTERPRETER = /^(sh|bash|zsh|dash|ksh|fish|iex|invoke-expression|python[\d.]*|node|perl|ruby|pwsh|powershell)$/;
const SHELL = /^(sh|bash|zsh|dash|ksh|fish|eval|pwsh|powershell|iex|invoke-expression)$/;
const POWERSHELL = /^(pwsh|powershell|iex|invoke-expression)$/;
const WRAPPER = /^(timeout|sudo|doas|command|exec|nohup|time|nice|env|then|do|else|if|while|until|!|\{|winpty)$/;

const baseName = (word) => word.split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|ps1)$/, "");

/** Removes sudo, env, VAR=value and similar prefixes. The assignments are returned too. */
function unwrap(words) {
  let i = 0;
  const assignments = [];
  while (i < words.length) {
    if (ASSIGNMENT.test(words[i])) {
      assignments.push(words[i++]);
    } else if (WRAPPER.test(words[i])) {
      const wrapper = words[i++];
      while (i < words.length && words[i].startsWith("-")) {
        const takesValue = (wrapper === "sudo" && /^-[ugCDhpRrTt]$/.test(words[i])) || (wrapper === "env" && /^-[uC]$/.test(words[i])) || (wrapper === "nice" && words[i] === "-n") || (wrapper === "timeout" && /^-[ks]$/.test(words[i]));
        i += takesValue ? 2 : 1;
      }
      if (wrapper === "timeout") i++; // the duration
    } else break;
  }
  return { words: words.slice(i), assignments };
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

/** Options whose value is the next word, so that it is not taken for the pattern or a file. */
const SEARCH_VALUES = {
  grep: ["-A", "-B", "-C", "-m", "-e", "-f", "-d", "-D", "--context", "--after-context", "--before-context", "--max-count", "--include", "--exclude", "--exclude-dir", "--label"],
  rg: ["-A", "-B", "-C", "-m", "-e", "-f", "-g", "-t", "-T", "-j", "-M", "-E", "-r", "--glob", "--iglob", "--type", "--type-not", "--max-count", "--max-columns", "--context", "--after-context", "--before-context", "--threads", "-d", "--color", "--colors", "--sort", "--max-depth", "--replace"],
  ag: ["-m", "-G", "-p", "-W", "--ignore", "--ignore-dir", "--depth", "--file-search-regex"],
  ack: ["-m", "-t", "-T", "--type", "--ignore-dir", "--ignore-file"],
};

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

/** Git Bash on Windows writes C:\\work as /c/work. */
const nativePath = (p, platform = process.platform) => (platform === "win32" ? p.replace(/^\/([a-z])(?=\/|$)/i, "$1:/") : p);

/** A command and everything in its subshell: all of it writes into the same pipe. */
function withSubshell(command) {
  checkClock();
  return [command, ...[...command.subshell, ...command.blocks.flat()].flat().flatMap(withSubshell)];
}
/** The same with everything in $(...) and the like. */
const allIn = (command) => [command, ...[...command.subshell, ...command.blocks.flat(), ...command.substitutions.flat()].flat().flatMap(allIn)];

const inQuotes = (word) => (/\s/.test(word) && !word.includes('"') ? `"${word}"` : word);

/** What `cmd /c ...` runs: { at, text }, where `at` is the place of /c. null when it runs nothing. */
function cmdText(args) {
  const at = args.findIndex((a) => /^\/{1,2}[ckr]$/i.test(a));
  if (at === -1) return null;
  const [first = "", ...rest] = args.slice(at + 1);
  return { at, text: fromCmd([first, ...rest.map(inQuotes)].join(" ")) };
}

// Without quotes, & | ( ) end a condition: what follows is a command and must stay.
const CMD_WORD = '(?:"[^"]*"|`[^]|[^\\s"=&|()<>`])+';
const CMD_FILE = '(?:"[^"]*"|`[^]|[^\\s"&|()<>`])+';
const CMD_IF = new RegExp(`\\bif\\s+(?:/i\\s+)?(?:not\\s+)?(?:exist\\s+(${CMD_FILE})|(?:errorlevel|defined|cmdextversion)\\s+${CMD_FILE}|${CMD_WORD}(?:\\s*==\\s*|\\s+(?:equ|neq|lss|leq|gtr|geq)\\s+)${CMD_WORD})(?=[\\s&|()<>])`, "gi");

/** Text for cmd in the spelling of PowerShell: only " quotes, ^ escapes outside of it, and ' # { } ` are ordinary characters. */
function fromCmd(text) {
  let quoted = false;
  let out = "";
  for (let i = 0; i < text.length; i++) {
    let c = text[i];
    if (c === '"') quoted = !quoted;
    else if (c === "^" && !quoted) {
      c = text[++i] ?? "";
      out += /^\s?$/.test(c) ? c : `\`${c}`;
      continue;
    }
    out += (quoted ? /[`$]/ : /['#{}`$]/).test(c) ? `\`${c}` : c;
  }
  out = out.replace(CMD_IF, (all, file) => (file ? `test-path ${file}; ` : "; "));
  if (/\bfor\b/i.test(out)) out = out.replace(/\)\s*do\b/gi, "); ");
  return out.replace(/(^|[&|(;]|\belse\b)\s*@[@\s]*/gi, "$1 ").replace(/(^|[&|(;]\s*|\belse\s+)\s*call\s+/gi, "$1 ");
}

const START = /^(start-process|saps|start)$/;
const START_OPTIONS = [["program", "filepath"], ["rest", "argumentlist args"], ["skip", "workingdirectory windowstyle verb credential environment redirectstandardinput redirectstandardoutput redirectstandarderror erroraction ea warningaction wa informationaction infa progressaction proga errorvariable ev warningvariable wv informationvariable iv outvariable ov outbuffer ob pipelinevariable pv"], ["", "verbose vb debug db wait nonewwindow passthru loaduserprofile usenewenvironment confirm whatif"]];
/** What follows an option of Start-Process, which may be shortened. undefined: not an option of it. */
function startOption(option) {
  const exact = START_OPTIONS.find(([, names]) => names.split(" ").includes(option));
  const kinds = START_OPTIONS.filter(([, names]) => names.split(" ").some((name) => name.startsWith(option)));
  return (exact ?? (kinds.length === 1 ? kinds[0] : []))[0];
}
const unquote = (text) => text.trim().replace(/^(['"])(.*)\1$/s, "$2");
/** 'a','b' and @('a', 'b') as single texts. */
const items = (word) => word.replace(/^@?\(([^()]*)\)$/s, "$1").split(",").map(unquote).filter(Boolean);

/** The command that Start-Process, or `start` of cmd, runs in another process. null when none is named. */
function startText(name, args) {
  const { text, at } = startProcess(args);
  if (name !== "start" || !text) return text;
  // As `start` of cmd everything behind the program belongs to it, also what looks like an option of Start-Process.
  return `${text}; ${args.slice(at).map(inQuotes).join(" ")}`;
}

/** `at` is the place of the program in `args`. */
function startProcess(args) {
  let program = null;
  let place = 0;
  const rest = [];
  let next = null;
  const words = args.flatMap((a) => {
    const [, option, value] = /^(-[a-z]+):(.*)$/is.exec(a) ?? [];
    if (!option || startOption(option.slice(1).toLowerCase()) === undefined) return [a];
    return startOption(option.slice(1).toLowerCase()) ? [option, value] : [];
  });
  for (const [i, word] of words.entries()) {
    const option = next ? null : /^-([a-z]+)$/i.exec(word)?.[1].toLowerCase();
    const follows = option ? startOption(option) : undefined;
    if (follows !== undefined) next = follows || null;
    else if (!next && program === null && word.startsWith("-")) continue;
    else if (!next && program === null && /^\/{1,2}[a-z]+$/i.test(word)) next = /^\/+(d|affinity|node|machine)$/i.test(word) ? "skip" : null;
    else {
      // start "My title" program
      const isTitle = !next && program === null && (!word || (/^[^\\/]*\s[^\\/]*$/.test(word) && i < words.length - 1));
      if (next === "program" || (!next && program === null)) {
        program = isTitle ? null : unquote(word);
        place = i;
      }
      else if (next !== "skip") rest.push(...items(word));
      if (!word.endsWith(",")) next = null;
    }
  }
  return { text: program && [inQuotes(program), ...rest].join(" "), at: Math.max(0, args.indexOf(words[place])) };
}

const COMMON = /^-(ea|ev|wa|wv|infa|iv|proga|ov|ob|pv|error[a-z]+|warning[a-z]+|inf[a-z]+|pro[a-z]*|out[a-z]+|pi[a-z]*)$/i;
/** Without the options that every PowerShell cmdlet has, and their values. */
const withoutCommon = (args) => args.filter((a, i) => !COMMON.test(a) && !COMMON.test(args[i - 1] ?? ""));

const TYPES = /^(?:\[[\w.,[\]]+\])+/;
const TARGET = /^\$(?:\{([^{}]+)\}|((?:\w+:)?\w+))/;

/**
 * Reads an assignment in PowerShell: $a='x', [string]$a = 'x', $script:a += 'x', $a,$b = 1,2, $a=$b='x'.
 * Returns { names, append, values }, where `values` are the words on the right side, or null.
 */
function powershellAssignment(words) {
  const names = [];
  let i = 0;
  let word = words[0] ?? "";
  for (;;) {
    word = word.replace(TYPES, "") || words[++i];
    const found = TARGET.exec(word ?? "");
    if (!found) return null;
    names.push((found[1] ?? found[2]).replace(/^\w+:/, ""));
    word = word.slice(found[0].length) || words[++i] || "";
    if (word[0] !== ",") break;
    word = word.slice(1) || words[++i] || "";
  }
  const operator = /^(\+|-|\*|\/|%|\?\?)?=(?!=)/.exec(word);
  if (!operator) return null;
  const values = [word.slice(operator[0].length), ...words.slice(i + 1)].filter((w, at) => at || w);
  const more = powershellAssignment(values);
  return { names: [...names, ...(more?.names ?? [])], append: !!operator[1] || !!more?.append, values: more ? more.values : values };
}

const ARGUMENT = `("[^"]*"|'[^']*'|[^\\s()'",;]+)`;
const JOIN_PATH = new RegExp(`\\(\\s*join-path\\s+(?:-path\\s+)?${ARGUMENT}\\s+(?:-childpath\\s+)?${ARGUMENT}\\s*\\)`, "gi");
const SAME_PATH = new RegExp(`\\(\\s*(?:resolve-path|rvpa|convert-path|get-item|gi)\\s+(?:-(?:literal)?path\\s+)?${ARGUMENT}\\s*\\)(?:\\.(?:path|fullname|providerpath)\\b)?`, "gi");
/** (Join-Path a b) and (Resolve-Path a).Path as the path they give. */
const plainPaths = (word) => (word.includes("(") ? word.replace(JOIN_PATH, (all, a, b) => `${unquote(a)}\\${unquote(b)}`).replace(SAME_PATH, (all, a) => unquote(a)) : word);

const CONTROL = /^(if|elseif|else|while|until|do|for|foreach|switch|try|catch|finally|begin|process|end|trap|function|filter|class|enum)$/i;
/**
 * The words of a PowerShell command without `param(...)`. Empty for a statement such as `if (...) { ... }`:
 * its condition and its blocks are read separately. In a pipeline `foreach` is a cmdlet.
 */
function powershellWords(command, index) {
  const words = /^param$/i.test(command.words[0]) ? command.words.slice(2) : command.words;
  if (index || !CONTROL.test(words[0])) return words;
  if (/^switch$/i.test(words[0])) return words.filter((w) => !w.startsWith("("));
  return command.blocks.length || /^(function|filter|class|enum)$/i.test(words[0]) || words.slice(1).every((w) => w.startsWith("(")) ? [] : words;
}

module.exports = { SEARCH_VALUES, ASSIGNMENT, INTERPRETER, SHELL, POWERSHELL, baseName, unwrap, operands, programOf, nativePath, withSubshell, allIn, plainPaths, CONTROL, withoutCommon, cmdText, START, startText, items, powershellAssignment, powershellWords };
