"use strict";
/**
 * Finds out which variables and functions of a PowerShell command may hold files of a place: $l = gci X:\ro,
 * gci X:\ro | % { $l += $_ }, function Get-Old { gci X:\ro }. The order of the commands does not count, so a variable
 * that holds such files once counts everywhere.
 */
const { checkClock } = require("./clock");
const { powershellAssignment } = require("./command");

const REFERENCE = /\$\{?(?:\w+:)?(\w+)\}?((?:\.\w+|\[[^[\]]*\])*)/g;
/** What is no path: a name, a size, a date. */
const PLAIN = /^(?:\[[^[\]]*\])*\.(?:name|basename|extension|length|count|longlength|sum|average|maximum|minimum|mode|exists|psiscontainer|(?:creation|lastwrite|lastaccess)time(?:utc)?|line|linenumber)\b/i;
/** ( ... ).Sum, where the first parenthesis closes right before the last part. Not (a).FullName, (b).Name */
const RESULT = /^[@$]?\((.*)\)\.(?:sum|count|length|average|maximum|minimum|name|basename|extension)$/is;
function isPlainResult(word) {
  const inner = RESULT.exec(word)?.[1];
  if (inner === undefined) return false;
  if (/["'`]/.test(inner)) return false; // a parenthesis in quotes would count
  let depth = 0;
  for (const c of inner) {
    if (c === "(") depth++;
    else if (c === ")" && --depth < 0) return false;
  }
  return depth === 0;
}
/** Commands whose result is the text of a file, not a file and no list of paths. */
const TEXT = /^(?:@?\(\s*)?(?:(?:get-content|gc|cat|type)\s|git\s(?:-c\s+\S+\s+)?(?:log|show|diff|blame)\b)[^|;{}()]*\)?$/i;
const STORES = /^-(ov|outvariable|pv|pipelinevariable|variable)$/i;

/** Does the word name one of these variables or functions, for more than a name or a size? */
function refers(word, { variables, functions, tables }, current = false) {
  if (!variables.size && !functions.size && !current) return false;
  if (word.includes("$")) {
    for (const [, name, members] of word.matchAll(REFERENCE)) if ((variables.has(name.toLowerCase()) || (current && name === "_")) && (tables.has(name.toLowerCase()) || !PLAIN.test(members))) return true;
  }
  if (!functions.size) return false;
  if (functions.has(word.toLowerCase())) return true;
  return word.includes("(") && !isPlainResult(word) && [...word.matchAll(/\(\s*([\w-]+)/g)].some(([, name]) => functions.has(name.toLowerCase()));
}

function holders(list, isInside) {
  const found = { variables: new Set(), functions: new Set(), /** In $h = @{ Name = $file } a name is what somebody put there. */ tables: new Set(), /** Variables that hold text, and those that got something else. */ texts: new Set(), others: new Set() };
  const size = () => found.variables.size + found.functions.size + found.tables.size;
  const add = (name) => name && found.variables.add(name.toLowerCase());
  const known = new Map();
  const names = (word) => {
    if (!known.has(word)) known.set(word, isInside(word));
    return known.get(word);
  };
  const isDirty = (word, current) => !isPlainResult(word) && (names(word) || refers(word, found, current));

  let judged; // one answer for each command and round
  /** The command, or something in it, gives files of the place. `current`: $_ is such a file. */
  function gives(command, current) {
    const at = current ? 1 : 0;
    const answers = judged.get(command) ?? [];
    if (answers[at] !== undefined) return answers[at];
    checkClock();
    judged.set(command, answers);
    const words = powershellAssignment(command.words)?.values ?? command.words;
    if (words.length === 1 && isPlainResult(words[0])) return (answers[at] = false);
    const inner = [command.subshell, ...command.blocks, ...command.substitutions].flat(2);
    // "$($f.Name) x" holds only names, and its parts are judged one by one.
    return (answers[at] = [...words, ...command.inputs].some((w) => isDirty(w, current)) || inner.some((c) => gives(c, current)));
  }

  const tables = new Map();
  /** Something in it builds an object whose names somebody chose: @{ Name = $file } */
  function buildsTable(command) {
    if (tables.has(command)) return tables.get(command);
    checkClock();
    const inner = [command.subshell, ...command.blocks, ...command.substitutions].flat(2);
    const answer = command.words.some((w) => w.includes("@{")) || inner.some(buildsTable);
    tables.set(command, answer);
    return answer;
  }

  function visit(pipelines, current) {
    for (const [place, pipeline] of pipelines.entries()) {
      const builds = pipeline.some(buildsTable);
      const store = (name) => {
        if (!name) return;
        add(name);
        found.others.add(name.toLowerCase());
        if (builds) found.tables.add(name.toLowerCase());
      };
      // $l = & { ... } is read as two commands: "$l =" and what is called.
      const called = /=$/.test(pipeline[0].words.at(-1)) && pipelines[place + 1]?.[0].called.length ? pipelines[place + 1] : [];
      const whole = [...pipeline, ...called].some((c) => gives(c, current));
      let flows = false;
      for (const [index, command] of pipeline.entries()) {
        const { words } = command;
        const assigned = index ? null : powershellAssignment(words);
        const copied = assigned?.values.length === 1 && /^\$\{?(?:\w+:)?(\w+)\}?$/.exec(assigned.values[0])?.[1].toLowerCase();
        for (const name of assigned?.names ?? []) {
          if (builds || found.tables.has(copied)) found.tables.add(name.toLowerCase());
          found[pipeline.length === 1 && TEXT.test(assigned.values.join(" ")) ? "texts" : "others"].add(name.toLowerCase());
        }
        const member = !index && /^[^=]*=(?!=)/.test((words[0] ?? "") + (words[1] ?? "")) && /^\$\{?(?:\w+:)?(\w+)\}?[.[]/.exec(words[0]);
        if (member) found.tables.add(member[1].toLowerCase());
        const loop = /^in$/i.test(words[1]) && /^\$\{?(\w+)\}?$/.exec(words[0]);
        if (loop && whole) store(loop[1]);
        else if (!index && whole) {
          for (const name of powershellAssignment(words)?.names ?? []) add(name);
          // $h.F = gci X:\ro
          if (/^\$/.test(words[0] ?? "") && /^[^=]*=(?!=)/.test(words[0] + (words[1] ?? ""))) add(/^\$\{?(?:\w+:)?(\w+)/.exec(words[0])?.[1]);
        }
        if (whole) for (const [i, w] of words.entries()) if (STORES.test(w)) store((words[i + 1] ?? "").replace(/^\+/, ""));
        if (/^(function|filter)$/i.test(words[0]) && words[1] && command.blocks.flat(2).some((c) => gives(c, false))) found.functions.add(words[1].toLowerCase());
        const switched = /^switch$/i.test(words[0]) && (words.slice(1).some((w) => isDirty(w, current)) || command.substitutions.flat(2).some((c) => gives(c, current)));
        for (const inner of [command.subshell, ...command.substitutions]) visit(inner, current);
        for (const block of command.blocks) visit(block, current || flows || switched);
        flows ||= gives(command, current);
      }
    }
  }

  for (let round = 0, before = -1; before !== size() && round < 12; round++) {
    before = size();
    judged = new Map();
    visit(list, false);
  }
  return found;
}

module.exports = { holders, refers };
