"use strict";

/**
 * Reads a command line into pipelines -> commands -> words, respecting quotes.
 * Not a full shell: variables, aliases and functions are not resolved.
 * See "What the guards do not catch" in the README.
 */

const SHELL_READS_STDIN = /(^|[\s;&|(/])(sh|bash|zsh|dash|ksh)(\s+-\S+)*\s*$/;

/** Removes heredoc bodies, which are data. A body fed to a shell is kept as commands. */
function dropHeredocs(source) {
  const lines = source.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    for (const m of lines[i].matchAll(/(?<!<)<<(-?)\s*(['"]?)([A-Za-z_][\w.-]*)\2/g)) {
      const end = lines.findIndex((l, n) => n > i && (m[1] ? l.replace(/^\t+/, "") : l) === m[3]);
      if (end === -1) continue;
      if (SHELL_READS_STDIN.test(lines[i].slice(0, m.index))) out.push(...lines.slice(i + 1, end));
      i = end;
    }
  }
  return out.join("\n");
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

function read(source, powershell) {
  const pipelines = [];
  let pipeline = [];
  let words = [];
  let word = null;
  let quote = null;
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
  return read(powershell ? dropHereStrings(source) : dropHeredocs(source), powershell);
}

module.exports = { parse };
