#!/usr/bin/env node
"use strict";
/**
 * protected-places: keeps the agent out of network drives, servers and folders that the user listed.
 *
 * It reads the call, not what a program does afterwards. A script or an application that opens a file in
 * a protected place by itself is not seen. Only the access rights on the server are a real lock.
 * The README section "Limits" says what that means. Keep both texts in step.
 */
const { runGuard } = require("./lib/io");
const { startClock, walk, join, braces, CD } = require("./lib/walk");
const { readPlace, mentions, locate } = require("./lib/places");
const { parse } = require("./lib/shell");
const { holders, refers } = require("./lib/flow");
const { INTERPRETER, SEARCH_VALUES, baseName, unwrap, operands, withSubshell, allIn, powershellAssignment, powershellWords } = require("./lib/command");

const MODES = ["block", "read-only", "ask"];

/** Programs that only read, with the arguments that make them write after all. */
const READERS = new Map(
  Object.entries({
    "ls dir cat head tail wc stat du df nl od hexdump strings cut tac rev fold column paste comm join cmp diff": /^$/,
    "grep egrep fgrep md5 md5sum sha1sum sha224sum sha256sum sha384sum sha512sum shasum cksum b2sum jq test [ [[": /^$/,
    "realpath readlink basename dirname pwd echo printf true false cd pushd popd chdir": /^$/,
    "get-childitem gci get-content gc type get-item gi test-path select-string sls get-filehash get-acl resolve-path measure-object": /^$/,
    "set-location sl push-location pop-location write-output write-host findstr switch": /^$/,
    "less more": /^-\w*[oO]|^--log-file|^\+/i,
    "bat batcat": /^--pager/,
    "zcat gzcat import-csv get-itemproperty split-path": /^$/,
    ffprobe: /^-o$/,
    find: /^-(delete|exec|execdir|ok|okdir|fprint.*|fls)$/,
    rg: /^--(pre|hostname-bin)/,
    sort: /^-[a-zA-Z]*[oT]|^--(o|t|co)/,
    tree: /^-[a-zA-Z]*[oR]|^--output/,
    file: /^-[a-zA-Z]*C|^--compile/,
  }).flatMap(([names, writes]) => names.split(" ").map((name) => [name, writes]))
);
const GIT_READS = /^(status|log|diff|show|ls-files|blame|rev-parse|cat-file)$/;
/** Copying out of a read-only place is fine with these options. Others may remove, link or write there. */
const CP_OPTIONS = /^-[aRrpPvfnLHXiu]+$|^--(recursive|archive|preserve(=.*)?|verbose|no-clobber|force)?$/;
const COPY_OPTIONS = {
  cp: CP_OPTIONS,
  ditto: /^-V$/,
  scp: /^-[rpqC]+$/,
  rsync: /^-[avzrhPnuptgoDi]+$|^--(progress|stats|dry-run|archive|verbose|human-readable|(exclude|include|info)(=.*)?)?$/,
};
const COPY_CMDLET = /^(cp|copy|copy-item|cpi)$/;
const COPY_CMDLET_OPTIONS = /^-(literalpath|path|destination|recurse|filter|exclude|include|passthru|force|verbose|whatif)$/i;

/** Allowed behind a pipe that comes from a read-only place, because they take their input as text. */
const FILTERS = /^(sed|awk|tr|tee|uniq|less|more|xxd|base64|select-object|select|sort-object|where-object|where|\?|format-table|ft|format-list|fl|out-string|out-null|out-host|convertto-json|convertto-csv|group-object|compare-object)$/;
const FILTER_ACTS = /system|getline|[|>(]|\b[we]\b|\/\w*[we]\w*(\s|$|;)|^-[a-z]*i|^--in-place/;

/** Programs that go down into folders, so a folder above the place is enough. */
const DESTROYERS = /^(rm|rmdir|rd|del|erase|unlink|trash|shred|mv|move|chmod|chown|chgrp|remove-item|ri|move-item|mi|rename-item|rni|rsync|robocopy)$/;
const RECURSIVE = /^(find|fd|fdfind|rg|ag|ack|tree|du|tar|bsdtar|zip|7z|rsync|ditto|robocopy|xcopy|aws|rclone|compress-archive)$/;
/** Others go down only with an option. In PowerShell -r is short for -Recurse, but -Force and -Directory are something else. */
const POWERSHELL_FLAG = /^-r(e(c(u(r(se?)?)?)?)?)?$|^-(depth|recurse:.*)$|^\/s$/i;
const FLAGS = Object.entries({
  "grep egrep fgrep": /^-[a-zA-Z]*[rR]|^--r(e(c\w*)?)?$|^--der[\w-]*$/,
  "ls dir chmod chown chgrp": /^-[a-zA-Z]*R|^--r(e(c\w*)?)?$/,
  "eza exa lsd": /^-[a-zA-Z]*[RT]|^--(recurse|tree)$/,
  "cp scp rm": /^-[a-zA-Z]*[rRa]|^--r(e(c\w*)?)?$|^--a(r\w*)?$/,
}).flatMap(([names, flag]) => names.split(" ").map((name) => [name, flag]));
const FLAG = new Map(FLAGS);
const DEPTH = { find: /^-maxdepth$/, tree: /^-L$/, fd: /^(-d|--max-depth)$/, fdfind: /^(-d|--max-depth)$/, rg: /^(-d|--max-depth)$/ };
const goesDown = ({ name, args, powershell }) => {
  // One level deep shows the names in this folder, not what is in the place.
  const depth = Object.hasOwn(DEPTH, name) ? args.findIndex((a) => DEPTH[name].test(a)) : -1;
  if (depth !== -1 && /^[01]$/.test(args[depth + 1])) return false;
  if (RECURSIVE.test(name)) return true;
  if (/^(copy-item|cpi|get-childitem|gci)$/.test(name) || (powershell && /^(cp|copy|ls|dir)$/.test(name))) return args.some((a) => POWERSHELL_FLAG.test(a));
  return FLAG.has(name) && args.some((a) => FLAG.get(name).test(a) || (name === "dir" && /^\/s$/i.test(a)));
};

const PROSE = {
  git: /^(-[a-zA-Z]*m|--message)$/,
  gh: /^(-t|--title|-b|--body|-n|--notes|-c|--comment)$/,
};

/** The arguments without text for people, such as a commit message. A path in it is no access. */
function withoutTalk({ name, args, pipeline }) {
  if (pipeline.length === 1 && /^(echo|printf|write-output|write-host)$/.test(name)) return [];
  let at = 0;
  while (name === "git" && args[at]?.startsWith("-")) at += /^-[Cc]$/.test(args[at]) ? 2 : 1;
  const option = (name === "git" && /^(commit|tag|merge|stash|notes)$/.test(args[at])) || (name === "gh" && /^(pr|issue|release)$/.test(args[0])) ? PROSE[name] : null;
  if (!option) return args;
  return args.filter((a, i) => !option.test(args[i - 1] ?? "") && !(name === "git" && i > at && /^-[aesqvn]*m./.test(a)) && !(a.startsWith("--") && a.includes("=") && option.test(a.slice(0, a.indexOf("=")))));
}

const nameOf = (command) => baseName(unwrap(command.words).words[0] || "");

/** Heredocs are only a danger when something runs or reads them as more than text. */
const textsMatter = ({ pipeline, name }) => pipeline.some((c) => INTERPRETER.test(nameOf(c)) || /^(xargs|parallel|ssh|cmd|eval)$/.test(nameOf(c))) || (!/^(cat|tee|git|gh|grep|)$/.test(name) && !FILTERS.test(name) && !READERS.has(name));

/** Quoted relative paths in a program, such as open("../share/a.txt"). Comments and patterns such as /* are none. */
const quotedPaths = (text) => [...text.matchAll(/(["'])([^"'\n]*[\\/][^"'\n]*)\1/g)].map((m) => m[2]);
const COMMENT = /^\s*\/\*|\*\/(\s|$)|^\s*\/\/\s/;

function pathsIn(text, pipeline) {
  const takesWords = pipeline.some((c) => /^(xargs|parallel|ssh|cmd|eval)$/.test(nameOf(c)));
  const words = [...quotedPaths(text).filter((w) => !COMMENT.test(w)).map((w) => w.replace(/\$?\{[^]*$/, "")), ...(takesWords ? [...text.split("\n").map((l) => l.trim().replace(/\\ /g, " ")), ...text.split(/\s+/)] : [])];
  return [...new Set(words)].filter((w) => w && !/^[\\/*?.\s]+$/.test(w));
}

/** The programs in python -c "..." and node -e "...". */
const programsIn = ({ name, args }) => (INTERPRETER.test(name) || name === "deno" || name === "bun" ? args.filter((a) => /["']/.test(a)) : []);

/** Where a word leads. In PowerShell and cmd /E is an option, not the drive that Git Bash writes as /e. */
const find = (word, place, { cwd, powershell, held }) => held && refers(word, held) ? "inside" : (powershell && /^\/{1,2}[a-z]$/i.test(word) && place.forms.every(([root]) => /^[a-z]:$/.test(root)) ? null : locate(word, place, cwd));

const OPERATOR = /^(-[ci]?(eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|notcontains|in|notin|replace|split)|-(join|f|and|or|is|isnot|as)|[+*\/%-])$/i;
/** A ( right behind something may call it: $_.Delete(), $_.$name(). What stands in other parentheses is judged as a command of its own. */
const CALLS = /[\w"'\])}.]\s*\(/;
/** What follows ( ... ): the number of lines in (Get-Content x).Count */
const PART = /^(\.\w+|\[-?\d+\])+$/;
/** $_.Name, "$($_.Line): x", $_.Length -gt 5. Not $_.Delete(), $_.Name = 'x' and & $program. */
const isExpression = ({ called }, words) =>
  !words.length || (words.length === 1 && !called.length && PART.test(words[0])) || (!called.length && (/^([$\d]|\()/.test(words[0]) || /\s/.test(words[0])) && !words.some((w) => CALLS.test(w)) && !/^\$[\w.]+\W?=/.test(words[0]) && (words[1] === undefined || OPERATOR.test(words[1])));

/** ForEach-Object { ... } whose block only reads or shows something. */
function blocksOnlyRead({ command, name, powershell, index }) {
  if (!powershell || !index || !/^(%|foreach|foreach-object)$/.test(name) || !command.blocks.length) return false;
  return command.blocks.flat(2).flatMap(allIn).every((inner) => {
    if (inner.redirects.some(({ operator, target }) => operator !== "<" && !/^\$null$/i.test(target))) return false;
    let words = powershellWords(inner, 0);
    words = powershellAssignment(words)?.values ?? words;
    if (isExpression(inner, words)) return true;
    const program = baseName(words[0]);
    return READERS.has(program) && onlyReads({ name: program, args: words.slice(1), powershell }, []);
  });
}

/** $f.IsReadOnly = $true changes the file. */
function setsProperty({ powershell, raw, valuesOf }, isInside) {
  const [, holder] = (powershell && /^(\$\{?\w+\}?)(?:\.\w+|\[[^[\]]*\])*\.\w+(?=$|\W?=)/.exec(raw[0] ?? "")) || [];
  return holder !== undefined && /^[^=]*=(?!=)/.test(raw[0] + (raw[1] ?? "")) && valuesOf(holder).some(isInside);
}

/** $files | Move-Item: the variable holds files of the place. Lines of Get-Content know their file too. */
const holdsFiles = ({ powershell, valuesOf }, { words }, isInside) => powershell && words.some((w) => /\$/.test(w) && valuesOf(w).some(isInside));

/** $t | python x.py, where $t only ever got the text of a file. */
function holdsText(words, held) {
  const name = words.length === 1 && /^\$\{?(\w+)\}?$/.exec(words[0])?.[1].toLowerCase();
  return !!name && !!held?.texts.has(name) && !held.others.has(name);
}

/** Takes what comes through the pipe as text. A command that writes needs a file that is named and known: -Path { $_.FullName } is not. */
function takesText({ name, args, raw, command, pipeline, valuesOf, held }, isInside) {
  if (command.blocks.length) return false;
  if (/^(convertfrom-(json|csv)|clip|set-clipboard|scb|out-gridview|ogv|measure|group)$/.test(name)) return true;
  // Lines of a file go into a script. Not files, and not a program that stands in the command: perl -ne unlink
  if (/^(python[\d.]*|node|ruby|perl)$/.test(name)) return /^[^-]/.test(args[0] ?? "") && holdsText(pipeline[0].words, held);
  if (/^(%|foreach|foreach-object)$/.test(name)) return args.length === 1 && /^(name|basename|fullname|extension|length)$/i.test(args[0]);
  if (/^(copy-item|cpi|cp|copy)$/.test(name)) return args.length === 2 && /^-destination$/i.test(args[0]) && !isInside(args[1]) && !/[$({]/.test(args[1]);
  if (!/^(set-content|sc|add-content|ac|out-file|export-csv|epcsv|tee-object)$/.test(name)) return false;
  const words = raw.slice(1);
  const at = words.findIndex((w) => /^-(literal|file)?path$/i.test(w));
  const target = at === -1 ? words[0] : words[at + 1];
  return !!target && !target.startsWith("-") && valuesOf(target).every((v) => !/[({]|\$_|\$.*[.[]/.test(v) && !isInside(v)) && !args.some(isInside);
}

/** What a command does with the place: null, or a short text. */
function touches(place, visited, readOnly) {
  const { name, cwd, redirects, inputs, texts, command, powershell } = visited;
  const args = withoutTalk(visited);
  // git -C folder and make -C folder read the other words from there.
  const other = /^(git|make|gmake|tar|bsdtar)$/.test(name) ? args[args.indexOf("-C") + 1] : null;
  const base = other && args.includes("-C") ? join(cwd, other) : null;
  const at = (word) => {
    const here = find(word, place, visited);
    return here === "inside" || !base ? here : locate(word, place, base) || here;
  };

  for (const { operator, target } of redirects) {
    if (operator !== "<" && at(target) === "inside") return "writes into it";
    if (operator === "<" && !readOnly && at(target) === "inside") return "reads from it";
  }
  if (readOnly && setsProperty(visited, (w) => at(w) === "inside")) return "may change it";
  const talks = visited.args.length > 0 && !args.length;

  const where = args.map(at);
  const programText = (command.texts.length || texts.length) && textsMatter(visited) && texts.some((t) => mentions(t, place) || pathsIn(t, visited.pipeline).some((w) => at(w) === "inside"));
  const inPlace = where.includes("inside") || programsIn(visited).some((t) => pathsIn(t, []).some((w) => at(w) === "inside"));
  // <(find ...) and <<< "path" hand over names. A plain `<` only reads.
  const named = inputs.some((w) => (/^[$<]?\(/.test(w) || command.texts.includes(w)) && mentions(w, place));
  const programItself = !visited.isValue && /[\\/]/.test(visited.raw[0] || "") && at(visited.program) === "inside";
  const standing = locate(".", place, cwd) === "inside" && !CD.test(name) && !visited.isValue && !talks && name !== "";

  const parent = where.includes("parent") || (locate(".", place, cwd) === "parent" && !pathOperands(name, args).length);
  const recursive = goesDown({ name, args, powershell });
  // What rsync changes is its target. rm, chmod and the like leave the content of a folder alone without -r.
  const reaches = name === "rsync" ? !rsyncOnlyReads(args, where) : powershell || !/^(rm|chmod|chown|chgrp)$/.test(name) || recursive;
  const destroys = (DESTROYERS.test(name) && reaches) || (name === "find" && args.some((a) => READERS.get("find").test(a))) || (name === "git" && args.includes("clean"));

  if (!readOnly) {
    if (inPlace || named || programText || programItself || visited.assignments.some((w) => mentions(w, place))) return "names it";
    if (standing) return "runs in it";
    return parent && (recursive || destroys) ? "works on a folder above it" : null;
  }

  if (parent && destroys) return "works on a folder above it";
  if (!(inPlace || named || programText || programItself || standing)) return null;
  if (visited.isValue && !programItself) return null; // the use of the variable counts
  if (visited.inShell && !inPlace) return null; // the commands inside are visited one by one
  const reader = onlyReads({ name, args, powershell }, where) || (!inPlace && blocksOnlyRead(visited));
  if (!reader) return "may change it";
  if (powershell && args.some((a) => /\.\w+\s*\(|::/.test(a))) return "may change it";
  return null;
}

/** rsync changes its target, and with some options its source. An option that is not known here counts as one of them. */
function rsyncOnlyReads(args, where) {
  if (args.some((a) => a.startsWith("-") && !COPY_OPTIONS.rsync.test(a) && !/^--delete(-\w+)?$/.test(a))) return false;
  const target = copyArguments(args, /^--(exclude|include|info)$/).free.at(-1);
  return target !== undefined && where[target] !== "parent";
}

/** Operands without the search pattern of grep-like programs. */
function pathOperands(name, args) {
  if (name === "find") {
    const start = args.findIndex((a) => !/^-([HLPEXdsx]+|O\d)$/.test(a));
    const rest = start === -1 ? [] : args.slice(start);
    const end = rest.findIndex((a) => /^[-(!]/.test(a));
    return end === -1 ? rest : rest.slice(0, end);
  }
  if (name === "git") return args.includes("clean") ? operands(args.slice(args.indexOf("clean") + 1), ["-e", "--exclude"]) : args;
  const kind = /grep$/.test(name) ? "grep" : name;
  const words = operands(args, SEARCH_VALUES[kind] || OTHER_VALUES[kind] || []);
  const noPattern = args.some((a) => /^(-e|-f|--files|--regexp(=.*)?|--file(=.*)?)$/.test(a)) && !/^fd/.test(name);
  return /^(rg|ag|ack|grep|egrep|fgrep|fd|fdfind)$/.test(name) && !noPattern ? words.slice(1) : words;
}
const OTHER_VALUES = {
  fd: ["-e", "-E", "-t", "-d", "-j", "-S", "--extension", "--exclude", "--type", "--max-depth"],
  fdfind: ["-e", "-E", "-t", "-d", "-j", "-S", "--extension", "--exclude", "--type", "--max-depth"],
  tree: ["-L", "-I", "-P", "-o", "--filelimit"],
  du: ["-d", "-I", "-t", "-B", "--max-depth", "--exclude"],
  ls: ["-I", "--ignore"],
  "get-childitem": ["-Depth", "-Filter", "-Include", "-Exclude"],
  gci: ["-Depth", "-Filter", "-Include", "-Exclude"],
};

/** Reads from left to right: positions of the free arguments, and of the value of -Destination (-1: none). */
function copyArguments(args, takesValue) {
  const free = [];
  let target = -1;
  let onlyFree = false;
  for (let i = 0; i < args.length; i++) {
    if (onlyFree || !args[i].startsWith("-")) free.push(i);
    else if (args[i] === "--") onlyFree = true;
    else if (takesValue.test(args[i])) {
      if (/^-destination$/i.test(args[i])) target = i + 1;
      i++;
    }
  }
  return { free, target };
}

function onlyReads({ name, args, powershell }, where) {
  if (READERS.has(name)) return !args.some((a) => READERS.get(name).test(a));
  if (name === "uniq" || name === "xxd") return !args.some((a) => /^-[a-z]*r/.test(a)) && args.filter((a) => a === "-" || !a.startsWith("-")).length < 2;
  if (name === "sed") return args.some((a) => /^-[nE]+$/.test(a) && a.includes("n")) && args.filter((a) => a.startsWith("-")).every((a) => /^-[nE]+$/.test(a)) && /^[\d,$; p]+$/.test(args.find((a) => !a.startsWith("-")) || "");
  if (name === "git") {
    let i = 0;
    while (args[i] === "-C" || args[i] === "--no-pager") i += args[i] === "-C" ? 2 : 1;
    return GIT_READS.test(args[i]) && !args.some((a) => /^--(output(=|$)|ext-diff|textconv|filters)|^-O/.test(a));
  }
  const isIn = (i) => where[i] === "inside";
  // A target such as "$DIR" that cannot be resolved may be in the place.
  const isKnown = (i) => i < args.length && !/[$`]|^\(|^-/.test(args[i]);
  if (powershell && COPY_CMDLET.test(name)) {
    if (args.some((a) => a.startsWith("-") && !COPY_CMDLET_OPTIONS.test(a))) return false;
    const { target, free } = copyArguments(args, /^-(literalpath|path|filter|exclude|include|destination)$/i);
    if (target !== -1) return free.length < 2 && isKnown(target) && !isIn(target);
    // Without -Destination the values of other options could be taken for it: the place must come first.
    const inside = args.map((a, i) => (a.startsWith("-") ? null : isIn(i))).filter((x) => x !== null);
    const outside = inside.indexOf(false);
    return !inside.includes(true) || (outside > 0 && !inside.slice(outside).includes(true));
  }
  if (!powershell && Object.hasOwn(COPY_OPTIONS, name)) {
    if (args.some((a) => a.startsWith("-") && !COPY_OPTIONS[name].test(a))) return false;
    const { free } = copyArguments(args, /^--(exclude|include|info)$/);
    return free.length > 1 && isKnown(free.at(-1)) && !isIn(free.at(-1)); // the target comes last
  }
  return false;
}

/** In a read-only place `find ... | xargs rm` changes something although find only reads. */
function pipesOn(place, visited, seen) {
  const { pipeline, index, name, args, command } = visited;
  // ( ... ) | rm, { ...; } | rm and for ...; done | rm: the names come from the commands before.
  // Blocks and parentheses are visited in between, so each pipeline keeps its own state.
  if (!seen.has(pipeline)) seen.set(pipeline, { from: seen.any && /^(\}|done)$/.test(pipeline[0].words[0]) ? 0 : -1 });
  const state = seen.get(pipeline);
  if (state.from < 0 && (command.subshell.length || command.blocks.length) && withSubshell(command).some((c) => c.words.some((w) => find(w, place, visited) === "inside"))) state.from = index;
  const isInside = (w) => find(w, place, visited) === "inside";
  if (state.from < 0 && visited.held?.functions.has(name)) state.from = index;
  if (state.from < 0 && index > 0 && !state.held && allIn(pipeline[0]).some((c) => holdsFiles(visited, c, isInside))) Object.assign(state, { held: true, from: 0 });
  if (state.from >= 0 && index > state.from && name) {
    const fine = (state.held && takesText(visited, isInside)) || blocksOnlyRead(visited) || (READERS.has(name) ? onlyReads(visited, []) : FILTERS.test(name) && !((/^(sed|awk)$/.test(name) || /^(\?|where)/.test(name)) && args.some((a) => FILTER_ACTS.test(a))));
    if (!fine) return "may change it";
  }
  if (state.from < 0 && (withoutTalk(visited).some((w) => find(w, place, visited) === "inside") || visited.texts.some((t) => mentions(t, place)) || locate(".", place, visited.cwd) === "inside")) state.from = index;
  if (state.from >= 0) seen.any = true;
  return null;
}

/** The entries of the setting. `broken` lists what is no place. */
function readPlaces(options) {
  const entries = options.places === undefined ? [] : Array.isArray(options.places) ? options.places : [options.places];
  const broken = [];
  const places = [];
  for (const entry of entries) {
    const { path, mode = options.mode ?? "block" } = entry && typeof entry === "object" ? entry : { path: entry };
    const place = readPlace(path);
    // A mode with a typo counts as the strictest one. The doctor names it.
    if (place) places.push({ ...place, mode: MODES.includes(mode) ? mode : "block" });
    else broken.push(entry);
  }
  return { places, broken };
}

/** In PowerShell objects carry the path: $files | Remove-Item, Remove-Item $_.FullName */
const CHANGERS = /(?:^|[|;{(\n])[ \t]*(?:remove-item|ri|rm|del|erase|rd|rmdir|move-item|mi|mv|move|rename-item|rni|ren|set-content|clear-content|clc|add-content|sc|ac|set-itemproperty)\b([^|;{}\n]*)/gi;
const changesUnknown = (source) => [...source.matchAll(CHANGERS)].some(([, rest]) => !/(^|\s)["']?[^\s"'$()-]/.test(rest) || /\$(?!env:)/i.test(rest));

/** Remove-Item @options: the path stands in a hashtable. */
const SPLAT = /(?:^|[|;{(\n])[ \t]*([\w-]+)\b(?=[^|;{}\n]*\s@(\w+)(?![\w/.-]))/g;
function changesSplat(source, place) {
  return [...source.matchAll(SPLAT)].some(([, name, options]) => {
    if (READERS.has(name.toLowerCase()) || !new RegExp(`\\$(?:\\w+:)?${options}\\b`, "i").test(source)) return false; // 'mail @bob'
    const table = new RegExp(`\\$${options}\\s*=\\s*@\\{([^{}]*)\\}`, "i").exec(source)?.[1];
    return table === undefined || table.includes("$") || mentions(table, place);
  });
}

const PATH_TOOLS = { LS: "reads", Read: "reads", Glob: "reads", Grep: "reads", Write: "writes", Edit: "writes", MultiEdit: "writes", NotebookEdit: "writes" };

function strings(value, depth = 0) {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" && depth < 8 ? Object.values(value).flatMap((v) => strings(v, depth + 1)) : [];
}

/** Texts under a key that carries a path, at any level: { files: [{ path: "x" }] } */
function pathValues(value, depth = 0) {
  if (!value || typeof value !== "object" || depth >= 8) return [];
  return Object.entries(value).flatMap(([key, v]) => (/path|file|dir|folder|source|src|dest|target|root|uri/i.test(key) ? strings(v) : pathValues(v, depth + 1)));
}

function inspect(event, place, cwd) {
  const input = event.tool_input || {};
  const tool = String(event.tool_name || "");
  const readOnly = place.mode === "read-only";
  if (typeof input.command === "string" && !tool.startsWith("mcp__")) {
    const seen = new Map();
    const source = input.command;
    const powershell = tool === "PowerShell";
    // Here-strings are not visited, so they are searched as text.
    if (powershell && (source.match(/@(['"])[ \t]*\r?\n[^]*?\r?\n\1@/g) || []).some((t) => mentions(t, place))) return "names it";
    if (powershell && readOnly && /\)\s*\.\s*\w+\s*\(|::|\.\w+\(/.test(source) && mentions(source, place)) return "may change it";
    if (powershell && readOnly && (changesUnknown(source) || changesSplat(source, place)) && mentions(source, place)) return "may change it";
    const held = powershell && readOnly && mentions(source, place) ? holders(parse(source, { powershell }), (w) => mentions(w, place)) : null;
    return walk(source, { cwd, powershell, marked: held?.variables }, (visited) => touches(place, { ...visited, held }, readOnly) || (readOnly ? pipesOn(place, { ...visited, held }, seen) : null));
  }
  if (Object.hasOwn(PATH_TOOLS, tool)) {
    if (readOnly && PATH_TOOLS[tool] === "reads") return null;
    const base = input.file_path || input.notebook_path || input.path || ".";
    const words = [base];
    if (tool === "Glob" && input.pattern) words.push(...braces(String(input.pattern)).map((p) => locateBase(base, p)));
    if (tool === "Grep" && input.glob) words.push(...braces(String(input.glob)).map((p) => locateBase(base, p)));
    const found = words.map((w) => locate(String(w), place, cwd));
    if (found.includes("inside")) return PATH_TOOLS[tool] === "reads" ? "reads from it" : "writes into it";
    return found[0] === "parent" && tool === "Grep" ? "searches a folder above it" : found.includes("parent") && tool === "Glob" && /\*\*/.test(input.pattern) ? "searches a folder above it" : null;
  }
  if (tool.startsWith("mcp__")) {
    const goesDown = /search|find|tree|grep|glob|copy|move|rename|delete|remove|zip|archive/i.test(tool);
    const named = new Set(pathValues(input));
    for (const text of strings(input)) {
      const found = mentions(text, place) ? "inside" : (named.has(text) || /[\\/]|^\.+$/.test(text)) && text.length < 1024 ? locate(text, place, cwd) : null;
      if (found === "inside") return "names it";
      if (found === "parent" && goesDown) return "works on a folder above it";
    }
    return null;
  }
  return null;
}

const locateBase = (base, pattern) => (/^([\\/~]|[A-Za-z]:)/.test(pattern) ? pattern : `${base}/${pattern}`);

function check(event, options = {}) {
  const { places, broken } = readPlaces(options);
  if (broken.length) {
    return { decision: "ask", reason: `The setting "places" has an entry that is no full path: ${JSON.stringify(broken[0])}. Repair it in the settings file. Until then every call needs your yes.` };
  }
  const cwd = event.cwd || process.cwd();
  let ask = null;
  for (const place of places) {
    const how = inspect(event, place, cwd);
    if (!how) continue;
    if (place.mode === "ask") {
      ask ??= { decision: "ask", reason: `This touches the protected place ${place.name} (${how}). Allow it only if you want the agent to work there.` };
      continue;
    }
    return {
      decision: "deny",
      reason: [
        `The user protected ${place.name}${place.mode === "read-only" ? ". It is read-only for you" : ""}. This call ${how}.`,
        "Do not look for another way in, for example through a script, another program or another spelling of the path.",
        place.mode === "read-only"
          ? "Reading with simple commands such as ls, cat, grep or cp to another folder works. If something there has to change, tell the user what and let them do it."
          : how === "searches a folder above it" || how === "works on a folder above it"
            ? "Choose a narrower folder that does not contain the protected place."
            : "Tell the user what you need from there. They can copy it to another folder or do the step themselves.",
      ].join("\n"),
    };
  }
  return ask;
}

const hasPlaces = (options) => options.enabled !== false && options.places !== undefined && !(Array.isArray(options.places) && !options.places.length);

if (require.main === module) {
  startClock();
  runGuard({ name: "protected-places", check, failClosed: hasPlaces, offWithoutSettings: true });
}
module.exports = { check, readPlaces, MODES };
