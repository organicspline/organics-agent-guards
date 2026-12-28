"use strict";
/** Parts of reading a command that several guards share. */

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const INTERPRETER = /^(sh|bash|zsh|dash|ksh|fish|iex|invoke-expression|python[\d.]*|node|perl|ruby|pwsh|powershell)$/;
const SHELL = /^(sh|bash|zsh|dash|ksh|fish|eval|pwsh|powershell|iex|invoke-expression)$/;
const POWERSHELL = /^(pwsh|powershell|iex|invoke-expression)$/;
const WRAPPER = /^(timeout|sudo|doas|command|exec|nohup|time|nice|env|then|do|else|if|while|until|!|\{)$/;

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
const withSubshell = (command) => [command, ...command.subshell.flat().flatMap(withSubshell)];

module.exports = { SEARCH_VALUES, ASSIGNMENT, INTERPRETER, SHELL, POWERSHELL, baseName, unwrap, operands, programOf, nativePath, withSubshell };
