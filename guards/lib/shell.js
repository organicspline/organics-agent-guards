"use strict";
const { checkClock } = require("./clock");
const { CONTROL } = require("./command");
const { tooLong } = require("./io");

/**
 * Reads a command line into pipelines of commands, respecting quotes, comments and heredocs.
 * Not a full shell: variables, aliases and functions are not resolved.
 * See "What the guards do not catch" in the README.
 */

const newCommand = () => ({
  /** Program and arguments, without redirects. */
  words: [],
  /** One list of pipelines for each $(...), <(...) and `...`, also those in a heredoc body. */
  substitutions: [],
  /** Pipelines of a ( ... ) at this place. */
  subshell: [],
  /** Targets of < and <<<. */
  inputs: [],
  /** Heredoc bodies and here-strings on stdin. */
  texts: [],
  /** Every redirect to or from a file, as { operator, target }. Not >&1 and heredocs. */
  redirects: [],
  /** NAME=(a b) as { name, words, append }. */
  arrays: [],
  /** One list of pipelines for each { ... } in PowerShell, and in `leads` the word in front of each. */
  blocks: [],
  leads: [],
  /** Not empty when & of PowerShell stands in front: & $program */
  called: [],
});

/** The text in $'...', where \n and \x41 are escapes. */
const LETTERS = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v" };
const ansi = (text) =>
  text.replace(/\\(?:c([^])|x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|([^]))/g, (all, control, x, u, U, octal, c) => {
    if (control !== undefined) return String.fromCharCode(control.toUpperCase().charCodeAt(0) & 31);
    if (c !== undefined) return LETTERS[c] ?? (/[\\'"?]/.test(c) ? c : all);
    const code = parseInt(x ?? u ?? U ?? octal, octal === undefined ? 16 : 8);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  }).split("\0")[0]; // bash stops there too

const isEmpty = ({ called, ...command }) => Object.values(command).every((list) => !list.length);

/** How deep $(( is read both as arithmetic and as a command. Every level doubles the work. */
const MAX_READINGS = 2;
/** Every level is read again by what surrounds it. No script that a person reads is nested this deep. */
const MAX_NESTED = 50;

/** Words of PowerShell that can stand directly in front of {, also behind another block: } else{ */
const BEFORE_BLOCK = /^(else|elseif|catch|finally|while|until|begin|process|end)$/i;
/** A filter is judged by the text of its block. */
const FILTER = /^(\?|where(-object)?)$/i;

/** What can follow a block in the same statement. Anything else starts a new command, also without a semicolon. */
const CONTINUES = /(?=[ \t]*(?:(?:else|elseif|catch|finally|while|until)\b|\{))/iy;

const dropHereStrings = (source) => source.replace(/@(['"])[ \t]*\r?\n[\s\S]*?\r?\n\1@/g, "''");

function reader(source, powershell, level = 0) {
  const escape = powershell ? "`" : "\\";
  /** Heredocs that were announced with << and whose body starts after the next newline. */
  let heredocs = [];
  let nesting = 0;
  let i = 0;

  const match = (sticky) => {
    sticky.lastIndex = i;
    const found = sticky.exec(source);
    if (found) i += found[0].length;
    return found;
  };

  /** Reads $(...), `...` or arithmetic. Returns its text for the word, null when there is none. */
  function substitution(found) {
    const start = i;
    if (source[i] === "`") {
      const text = match(/`((?:\\[^]|[^`\\])*)`?/y)[1].replace(/\\([`\\$])/g, "$1");
      found.push(reader(text, powershell, level).commands());
      return `(${text})`;
    }
    if (source.startsWith("$((", i) && arithmetic(3, "))", found)) return source.slice(start, i);
    if (source.startsWith("$[", i) && arithmetic(2, "]", found)) return source.slice(start, i);
    if (!source.startsWith("$(", i)) return null;
    i += 2;
    found.push(commands(")"));
    return source.slice(start, i);
  }

  /**
   * Reads arithmetic, where < and # are operators. Returns false and stays in place when the
   * parentheses do not fit, as in $((cmd); cmd). What fits is read as commands as well.
   */
  function arithmetic(skip, close, found) {
    if (powershell || level >= MAX_READINGS) return false;
    const start = i;
    const announced = [...heredocs];
    const inside = [];
    i += skip;
    level++;
    const fits = expansions(close, inside) !== null;
    if (fits) {
      found.push(...inside);
      if (close === "))") found.push(reader(source.slice(start + skip - 1, i - 1), false, level).commands());
    } else {
      i = start;
      heredocs = announced;
    }
    level--;
    return fits;
  }

  /** Reads text in which only substitutions count, up to `close` or the end: "...", heredocs, arithmetic. */
  function expansions(close, found) {
    checkClock();
    const open = { "))": "(", "]": "[" }[close];
    const escaped = powershell ? /[^]/ : close === '"' ? /["\\$`\n]/ : /[\\$`\n]/;
    let depth = 0;
    let text = "";
    while (i < source.length) {
      const c = source[i];
      const next = source[i + 1];
      if (close && c === close[0] && depth-- === 0) {
        if (!source.startsWith(close, i)) return null;
        i += close.length;
        return text;
      }
      if (c === open) depth++;
      if (c === escape && next !== undefined && escaped.test(next)) {
        if (next !== "\n") text += next;
        i += 2;
        continue;
      }
      const inner = substitution(found);
      text += inner ?? c;
      if (inner === null) i++;
    }
    return open ? null : text;
  }

  /** Takes the announced heredoc bodies out of the source. Without an end line it is no heredoc. */
  function readBodies() {
    const announced = heredocs;
    heredocs = [];
    for (const { command, onStdin, indented, delimiter, literal } of announced) {
      const raw = source.slice(i).split("\n");
      const lines = indented ? raw.map((l) => l.replace(/^\t+/, "")) : raw;
      const end = lines.indexOf(delimiter);
      if (end === -1) continue;
      i += raw.slice(0, end + 1).join("\n").length + 1;
      const body = lines.slice(0, end).join("\n");
      const text = literal ? body : reader(body, false, level).expansions(null, command.substitutions);
      if (onStdin) command.texts.push(text);
    }
  }

  /** Reads commands up to `close` or the end. */
  function commands(close) {
    checkClock();
    if (++nesting > MAX_NESTED) throw tooLong();
    const pipelines = [];
    let pipeline = [];
    let command = newCommand();
    let word = null;
    let redirect = null;

    const add = (text) => (word = (word ?? "") + text);
    const endWord = () => {
      if (word === null) return;
      if (!redirect) command.words.push(word);
      else {
        if (redirect.onStdin) {
          command.inputs.push(word);
          if (redirect.operator === "<<<") command.texts.push(word);
        }
        const copiesDescriptor = redirect.operator.endsWith("&") && /^(\d*-?)$/.test(word);
        if (redirect.operator !== "<<<" && !copiesDescriptor) command.redirects.push({ operator: redirect.operator, target: word });
      }
      word = redirect = null;
    };
    const endCommand = () => {
      endWord();
      redirect = null;
      if (!isEmpty(command)) pipeline.push(command);
      command = newCommand();
    };
    const endPipeline = () => {
      endCommand();
      if (pipeline.length) pipelines.push(pipeline);
      pipeline = [];
    };
    /** Where reading goes on after `a |`: until something follows, a newline does not end the pipeline. */
    let openPipe = false;
    /** Commands inside parentheses that are part of a word. Their text stays in the word. */
    const nested = (skip) => {
      const start = i;
      i += skip;
      command.substitutions.push(commands(")"));
      add(source.slice(start, i));
    };
    /** { ... } in PowerShell. @{ ... }, ${name} and stash@{0} are no blocks. Returns false for them and when it is only a character. */
    const block = () => {
      const first = !command.words.length;
      if (word !== null && !/[)\]=]$/.test(word) && !(first ? /^([\w-]+|%|\?)$/ : BEFORE_BLOCK).test(word)) return false;
      endWord();
      const start = i++;
      command.leads.push(command.words.at(-1) ?? "");
      command.blocks.push(commands("}"));
      if (FILTER.test(command.words[0])) command.words.push(source.slice(start, i));
      const { words } = command;
      const statement = /=$/.test(words[0]) || words[1] === "=" ? words[words.findIndex((w) => w.endsWith("=")) + 1] : words[0];
      if (!pipeline.length && CONTROL.test(statement) && !match(CONTINUES)) endPipeline();
      return true;
    };
    /** The entries of a hashtable are data, except for blocks, substitutions and commands in them: @{ a = git status } */
    const hashtable = () => {
      const start = i++;
      for (const entry of commands("}")) {
        const [inner] = entry;
        const at = inner.words.findIndex((w) => w.includes("="));
        const words = at === -1 ? [] : [inner.words[at].replace(/^[^=]*=/, ""), ...inner.words.slice(at + 1)].filter(Boolean);
        command.substitutions.push(...entry.flatMap((c) => c.substitutions));
        for (const inside of entry.flatMap((c) => c.blocks)) {
          command.blocks.push(inside);
          command.leads.push("");
        }
        const runs = /^[a-z][\w.-]*$/i.test(words[0]) && words.length > 1;
        if (runs || entry.length > 1) command.substitutions.push([[{ ...inner, words: runs ? words : [], substitutions: [], blocks: [], leads: [] }, ...entry.slice(1)]]);
      }
      add(source.slice(start, i));
    };
    const redirection = () => {
      const [operator] = match(/&>>?|<<<|<<-?|<>|[<>]&|>>|>\||[<>]/y);
      const descriptor = /^\d+$/.test(word) ? word : null;
      if (descriptor) word = null;
      endWord();
      const onStdin = operator[0] === "<" && (descriptor ?? "0") === "0";
      if (!/^<<-?$/.test(operator)) {
        redirect = { operator, onStdin };
        return;
      }
      const delimiter = match(/[ \t]*((?:\\.|'[^']*'|"[^"]*"|[^\s;&|()<>'"\\])+)/y)?.[1];
      if (!delimiter) return;
      heredocs.push({
        command,
        onStdin,
        indented: operator === "<<-",
        delimiter: delimiter.replace(/\\(.)|['"]/g, "$1"),
        literal: /['"\\]/.test(delimiter),
      });
    };

    while (i < source.length) {
      const c = source[i];
      const next = source[i + 1];
      if (!/[\s#]/.test(c)) openPipe = false;
      if (c === "$" && next === "'" && !powershell) add(ansi(match(/\$'((?:\\[^]|[^'\\])*)'?/y)[1]));
      else if (c === "$" && next === '"' && !powershell) i++;
      else if (c === "'") add(match(/'([^']*)'?/y)[1]);
      else if (c === '"') {
        i++;
        add(expansions('"', command.substitutions));
      } else if (c === escape && next !== undefined) {
        i++;
        if (!match(/\r?\n/y)) add(source[i++]);
      } else if (c === "#" && word === null) match(/[^\n]*/y);
      else if (/[\n;&|]/.test(c) && !(c === "&" && next === ">")) {
        const [operator] = match(/&&|\|\||\|&|[^]/y);
        if (operator === "|" || operator === "|&") {
          endCommand();
          openPipe = true;
        } else if (operator === "&" && powershell && word === null && !command.words.length && isEmpty(command)) command.called.push(true); // also behind a pipe
        else if (operator !== "\n" || !openPipe) endPipeline();
        if (operator === "&" && powershell && !command.words.length) command.called = [true];
        if (operator === "\n") readBodies();
      } else if (/[<>]/.test(c) && next === "(" && !powershell) nested(2);
      else if (/[<>&]/.test(c)) redirection();
      else if (c === "(" && powershell && (command.words.length || word !== null)) {
        if (!command.words.length && /^([\w-]+|%|\?)$/.test(word)) endWord(); // if(...), but not $x.Name(...)
        nested(1);
      } else if (c === "{" && powershell && /(^|[=,(;])@$/.test(word)) hashtable();
      else if (c === "{" && powershell && word?.endsWith("$")) add(match(/\{[^{}]*\}?/y)[0]);
      else if (c === "{" && powershell && block()) continue;
      else if (c === "{" && powershell) add(match(/\{[^{}\s]*\}|\{/y)[0]);
      else if (c === "}" && close === "}") {
        i++;
        break;
      }
      else if (c === "(" && !powershell && /^\w+\+?=$/.test(word)) {
        // An array is data, except for the substitutions in it.
        i++;
        const inside = commands(")").flat();
        command.substitutions.push(...inside.flatMap((inner) => inner.substitutions));
        command.arrays.push({ name: word.replace(/\+?=$/, ""), append: word.endsWith("+="), words: inside.flatMap((inner) => inner.words) });
      } else if (c === "(") {
        if (word !== null || command.words.length) endPipeline();
        if (next === "(" && arithmetic(2, "))", command.substitutions)) continue;
        i++;
        command.subshell.push(...commands(")"));
      } else if (c === ")") {
        i++;
        if (close) break;
        endPipeline();
      } else if (/\s/.test(c)) {
        endWord();
        i++;
      } else {
        const inner = substitution(command.substitutions);
        add(inner ?? c);
        if (inner === null) i++;
      }
    }
    endPipeline();
    nesting--;
    return pipelines;
  }

  return { commands, expansions };
}

/** Returns a list of pipelines, each a list of commands as in newCommand(). */
const parse = (source, { powershell = false } = {}) => reader(powershell ? dropHereStrings(source) : source, powershell).commands();

module.exports = { parse };
