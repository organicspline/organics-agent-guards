"use strict";

/**
 * Reads a command line into pipelines -> commands -> words, respecting quotes.
 * Not a full shell: variables, aliases and functions are not resolved.
 * See "What the guards do not catch" in the README.
 */

const SHELL_NAME = /(^|[\s;&|(/])(sh|bash|zsh|dash|ksh)(?=$|[\s;&|)<>])/;

/** True when the text ends inside a string, a comment or arithmetic, where << starts no heredoc. */
function endsAsData(text) {
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const top = stack[stack.length - 1];
    if (top === "'") {
      if (c === "'") stack.pop();
    } else if (c === "\\") i++;
    else if (c === "$" && text[i + 1] === "(") {
      if (text[i + 2] === "(") {
        stack.push("((");
        i += 2;
        continue;
      }
      stack.push("(");
      i++;
    } else if (top === '"') {
      if (c === '"') stack.pop();
    } else if (c === '"' || c === "'") stack.push(c);
    else if (c === "#" && /^$|\s/.test(text[i - 1] ?? "")) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
      if (i + 1 >= text.length) return true;
    } else if (c === ")" && top === "((") {
      if (text[i + 1] === ")") {
        stack.pop();
        i++;
      }
    } else if (c === "(") stack.push("(");
    else if (c === ")" && top === "(") stack.pop();
  }
  return /["']|\(\(/.test(stack[stack.length - 1] || "");
}

/**
 * Takes heredoc bodies out of the source, because they are data. Two exceptions, each read on its
 * own: a body on a line that starts a shell holds commands, and in a body with an unquoted
 * delimiter the shell runs $(...) and `...`.
 */
function readWithHeredocs(source) {
  const lines = source.split("\n");
  const out = [];
  const pipelines = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    for (const m of lines[i].matchAll(/(?<!<)<<(-?)\s*(['"]?)([A-Za-z_][\w.-]*)\2/g)) {
      const end = lines.findIndex((l, n) => n > i && (m[1] ? l.replace(/^\t+/, "") : l) === m[3]);
      if (end === -1) continue;
      const before = [...out.slice(0, -1), lines[i].slice(0, m.index)].join("\n");
      if (endsAsData(before)) continue;
      const body = lines.slice(i + 1, end);
      if (SHELL_NAME.test(lines[i])) pipelines.push(...readWithHeredocs(body.join("\n")));
      else if (!m[2]) pipelines.push(...read(body.join("\n"), false, HEREDOC).slice(0, -1));
      i = end;
      break;
    }
  }
  return [...read(out.join("\n"), false), ...pipelines];
}

const dropHereStrings = (source) => source.replace(/@(['"])[ \t]*\r?\n[\s\S]*?\r?\n\1@/g, "''");

/** Index of the parenthesis that closes the one at `open`. */
function closing(source, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if (c === "\\") i++;
    else if (c === "'" || c === '"') quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return source.length;
}

/** Quote state for heredoc text: only substitutions count. The text itself becomes the last pipeline. */
const HEREDOC = "heredoc";

function read(source, powershell, quote = null) {
  const pipelines = [];
  let pipeline = [];
  let words = [];
  let word = null;
  const escape = powershell ? "`" : "\\";

  const add = (text) => (word = (word ?? "") + text);
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) pipeline.push(words);
    words = [];
  };
  const endPipeline = () => {
    endCommand();
    if (pipeline.length) pipelines.push(pipeline);
    pipeline = [];
  };
  /** Commands inside $(...), <(...) or `...` run too. Their text also stays in the word. */
  const nested = (open, close) => {
    const text = source.slice(open + 1, close);
    pipelines.push(...read(text, powershell));
    add(`(${text})`);
    return close;
  };
  const backtick = (i) => {
    const end = source.indexOf("`", i + 1);
    return nested(i, end === -1 ? source.length : end);
  };

  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    const next = source[i + 1];

    if (quote) {
      if (c === quote) quote = null;
      else if (quote === "'") add(c);
      else if (c === escape && next !== undefined && (powershell || '"\\$`\n'.includes(next))) {
        if (next !== "\n") add(next);
        i++;
      } else if (c === "$" && next === "(") {
        add(c);
        i = nested(i + 1, closing(source, i + 1));
      } else if (c === "`") i = backtick(i);
      else add(c);
      continue;
    }

    if (c === "'" || c === '"') {
      quote = c;
      add("");
    } else if (c === escape && next !== undefined) {
      if (next === "\r" && source[i + 2] === "\n") i++;
      else if (next !== "\n") add(next);
      i++;
    } else if (c === "#" && word === null) {
      while (i + 1 < source.length && source[i + 1] !== "\n") i++;
    } else if (c === "\n" || c === ";") endPipeline();
    else if (c === "&") {
      if (next === "&") {
        endPipeline();
        i++;
      } else if (next === ">" || /[<>]$/.test(word || "")) add(c);
      else endPipeline();
    } else if (c === "|") {
      if (next === "|") {
        endPipeline();
        i++;
      } else {
        if (next === "&") i++;
        endCommand();
      }
    } else if (c === "(" && (/[$<>]$/.test(word || "") || (powershell && words.length))) {
      i = nested(i, closing(source, i));
    } else if (c === "(" || c === ")") endPipeline();
    else if (c === "`") i = backtick(i);
    else if (/\s/.test(c)) endWord();
    else add(c);
  }
  endPipeline();
  return pipelines;
}

function parse(source, { powershell = false } = {}) {
  return powershell ? read(dropHereStrings(source), true) : readWithHeredocs(source);
}

module.exports = { parse };
