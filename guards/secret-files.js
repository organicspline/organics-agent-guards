#!/usr/bin/env node
"use strict";
/**
 * secret-files: stops calls that put the content of .env files, private keys and stored logins into the
 * conversation or send them away. Programs may still use such files, for example `node --env-file=.env`.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { runGuard, list } = require("./lib/io");
const { startClock, walk, join, braces } = require("./lib/walk");
const { globRegex, GLOB, expandHome } = require("./lib/places");
const { parse } = require("./lib/shell");
const { INTERPRETER, SEARCH_VALUES, baseName, unwrap, operands, withSubshell } = require("./lib/command");

const HARMLESS_ENV = /^\.env\.(example|sample|template|dist|defaults|schema|d\.ts)$|^\.env\..*\.(example|sample|template|dist)$/;
/** secrets.example.yaml, terraform.tfvars.sample */
const EXAMPLE = /(^|[-_.])(example|sample|template|dist|schema)(?=[-_.]|$)/;
const PUBLIC_PEM = /root-?(?:ca|x)?\d*\.pem$|\.crt\.pem$|(^|[-_.])(?:cert|certs|certificates?|fullchain|chain|ca|cacert|bundle|(?:pub|public)(?:[-_.]?key)?)[-_.\d]*(pem|bundle\.pem)$/;

const MORE = /^(\.envrc|\.dev\.vars|\.htpasswd|\.credentials\.json|credentials\.toml|secrets?\.(ya?ml|json|toml)|client_secret.*\.json|.*firebase-adminsdk.*\.json|.+\.(env|tfvars|tfvars\.json|tfstate|tfstate\.backup))$/;

/** Whether a path without wildcards names a file with secrets. */
function isSecret(file, extra = []) {
  const p = file.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const name = p.split("/").pop();
  if (!name) return false;
  if (/^\.env(\..+)?$/.test(name)) return !HARMLESS_ENV.test(name);
  if (/\.pem$/.test(name)) return !PUBLIC_PEM.test(name);
  if (/(^|[-_.])(pub|public)\.key$/.test(name)) return false;
  if (/\.(p12|pfx|key|ppk)$/.test(name) || (/^id_(rsa|dsa|ecdsa|ed25519)([-_.].*)?$/.test(name) && !/\.pub$/.test(name))) return true;
  if (MORE.test(name) && !EXAMPLE.test(name)) return true;
  if (/^(\.netrc|_netrc|\.pypirc|\.pgpass|\.git-credentials|credentials\.json|application_default_credentials\.json)$/.test(name) || (/^service[-_]?account.*\.json$/.test(name) && !/[-_.](example|sample|template|schema)\.json$/.test(name))) return true;
  if (/(^|\/)(\.aws\/credentials|\.kube\/config|\.docker\/config\.json|gh\/hosts\.yml)$/.test(p)) return true;
  if (name === ".npmrc" && p === `${os.homedir().replace(/\\/g, "/").toLowerCase()}/.npmrc`) return true;
  return extra.some((entry) => {
    const wanted = expandHome(entry).replace(/\\/g, "/").toLowerCase();
    return wanted.includes("/") ? new RegExp(`(^|/)${globRegex(wanted).source.slice(1)}`).test(p) || globRegex(wanted).test(p) : globRegex(wanted).test(name);
  });
}

/** Names that a pattern such as .e* or id_* could mean, for files that are not there yet. */
const TYPICAL = [".env", ".env.local", ".env.production", "id_rsa", "id_ed25519", ".netrc", ".git-credentials", "credentials.json"];

/** Without . and .. and double slashes, also for Windows paths on other systems. */
function clean(p) {
  const out = [];
  for (const part of p.replace(/\\/g, "/").split("/")) {
    if (part === "..") out.pop();
    else if (part !== "." && (part || !out.length)) out.push(part);
  }
  return out.join("/");
}

/** file:///a%20b?x as a path */
function fromUrl(word) {
  const url = /^file:(?:\/\/[^/]*)?(\/[^?#]*)/i.exec(word);
  if (url) return url[1].replace(/(?:%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replace(/%/g, ""), "hex").toString("utf8"));
  return word.replace(/^file:/i, "");
}

/** allowPaths names whole folders or files: "fixtures" is not "my-fixtures". */
const isAllowed = (p, parts) => parts.some((part) => part && `/${p}/`.toLowerCase().includes(`/${clean(expandHome(part)).replace(/^\/+|\/+$/g, "")}/`.toLowerCase()));

/** Reads a word as path, resolves wildcards on the disk. Returns the secret file it means, or null. */
function secretIn(word, cwd, options, literal = false) {
  if (!word || word.length > 4096 || word.includes("\n")) return null;
  // aws reads what follows file:// as it is, also file://keys/x
  const local = /^fileb?:\/\/(.+)$/i.exec(word)?.[1];
  if (local && secretIn(local, cwd, options, literal)) return word;
  const at = clean(join(cwd, fromUrl(word)));
  const test = (p) => isSecret(p, list(options.files)) && !isAllowed(p, list(options.allowPaths));
  const orTarget = (p) => {
    if (test(p)) return true;
    try {
      const real = clean(fs.realpathSync.native(p));
      return real !== p && test(real);
    } catch {
      return false;
    }
  };
  if (literal || !GLOB.test(at)) return orTarget(at) ? word : null;
  const slash = at.lastIndexOf("/");
  const [folder, pattern] = [at.slice(0, slash) || "/", at.slice(slash + 1)];
  const regex = globRegex(pattern);
  const hidden = pattern.startsWith(".");
  if (!/^[*?]/.test(pattern) && TYPICAL.some((n) => regex.test(n) && test(`${folder}/${n}`))) return word;
  if (/^\*+\.\w+$/.test(pattern) && test(`${folder}/x${pattern.replace(/^\*+/, "")}`)) return word;
  if (GLOB.test(folder)) return !GLOB.test(pattern) && test(at) ? word : null;
  try {
    return fs.readdirSync(folder).some((n) => (hidden || !n.startsWith(".")) && regex.test(n) && orTarget(`${folder}/${n}`)) ? word : null;
  } catch {
    return null;
  }
}

const PRINTERS = /^(cat|bat|batcat|tac|nl|head|tail|less|more|most|cut|sort|uniq|strings|xxd|od|hexdump|hd|base64|base32|paste|column|fold|rev|pr|fmt|expand|tr|diff|sdiff|comm|join|dd|tee|get-content|gc|format-hex|select-string|sls|import-csv|gron|pygmentize|batcat)$/;
const prints = ({ name, powershell }) => PRINTERS.test(name) || (powershell && name === "type");
/** The first operand is a pattern or a script, not a file. */
const SEARCHERS = /^(grep|egrep|fgrep|zgrep|rg|ag|ack|sed|awk|gawk|mawk|jq|yq|perl|select-string|sls|findstr)$/;
const GREPS = /^(grep|egrep|fgrep|zgrep|rg|ag|ack)$/;
/** An option of findstr: /i, //i in Git Bash, /c:"text" */
const FINDSTR_OPTION = /^(?:\/{1,2}|-)([a-z]+)(?::(.*))?$/is;
const VALUES = {
  ...SEARCH_VALUES,
  awk: ["-F", "-v", "-f"],
  jq: ["--indent", "-f", "-L"],
  sed: ["-e", "-f"],
  scp: ["-i", "-F", "-o", "-P", "-c", "-J", "-l", "-S"],
  sftp: ["-i", "-F", "-o", "-P", "-b"],
  rsync: ["-e", "--rsh", "--password-file", "--exclude", "--include", "--exclude-from", "--filter"],
};
const valuesOf = (name) => VALUES[name] || (/grep$/.test(name) ? VALUES.grep : /awk$/.test(name) ? VALUES.awk : /^(jq|yq)$/.test(name) ? VALUES.jq : ["-i", "--key-file", "--kubeconfig", "--exclude", "--include"]);
const SCRIPT_OPTION = /^(-e|-f|--regexp(=.*)?|--file(=.*)?|--expression(=.*)?|-e.+)$/;
/** A search that names files or counts, without showing lines. In rg -L means something else. */
const isQuiet = (name, args) =>
  (name === "findstr" && args.some((a) => /m/i.test(FINDSTR_OPTION.exec(a)?.[2] === undefined ? FINDSTR_OPTION.exec(a)?.[1] : ""))) ||
  GREPS.test(name) &&
  args.some((a) => (name === "rg" ? /^-[a-zA-Z]*[qcl][a-zA-Z]*$/ : /^-[a-zA-Z]*[qclL][a-zA-Z]*$/).test(a) || /^--(quiet|silent|count|files|files-with-matches|files-without-match|count-matches)$/.test(a));
const PREFIX = /^(xargs|parallel|stdbuf|busybox|builtin|setsid|caffeinate|ionice|unbuffer)$/;
const UPLOADERS = /^(scp|rsync|sftp|aws|gsutil|gcloud|rclone|az|nc|ncat|netcat|croc|wormhole|transfer)$/;

/** find -name '*env*' also finds hidden files, unlike the shell. */
const typical = (pattern, options) => /[*?[]/.test(pattern) && /env|secret|cred|id_|rsa|netrc/i.test(pattern) && TYPICAL.find((n) => globRegex(pattern).test(n) && isSecret(n, list(options.files)));

/** cat $(find . -name .env): the names that a command in a word writes. */
function fromSubstitution(words, cwd, options) {
  for (const word of words) {
    if (!/^[$]?\(|\$\(/.test(word) || word.length > 4096) continue;
    for (const command of parse(word).flat().flatMap((c) => [...withSubshell(c), ...c.substitutions.flat(2)])) {
      const [program, ...args] = unwrap(command.words).words;
      if (!/^(find|fd|fdfind|ls|gls|echo|printf|realpath|readlink|resolve-path|join-path|get-item|get-childitem)$/.test(baseName(program || ""))) continue;
      const hit = args.map((a) => secretIn(a, cwd, options) || typical(a, options)).find(Boolean);
      if (hit) return hit;
    }
  }
  return null;
}

const isRemote = (word) => word === "-" || /[$`]/.test(word) || /^(?![a-z]:)[^/\\]*:/i.test(word);

/** Fetching files from a server into a folder shows nothing. Only for options that are known, otherwise a value could pass for an operand. */
const FETCHERS = {
  scp: { skip: [], values: ["-P", "-i"], flags: /^-[rpqC]+$/ },
  rsync: { skip: [], values: ["--exclude", "--include"], flags: /^-[avzrhPnut]+$|^--(exclude|include)=|^--(progress|stats|dry-run)$/ },
  aws: { skip: [/^s3$/, /^(cp|mv|sync)$/], values: ["--exclude", "--include"], flags: /^--(recursive|quiet)$|^--(exclude|include)=/ },
  gsutil: { skip: [/^(cp|mv|rsync)$/], values: [], flags: /^-r$/ },
  rclone: { skip: [/^(copy|copyto|sync|move)$/], values: ["--exclude", "--include"], flags: /^--(exclude|include)=/ },
};
function isDownload(name, args) {
  if (!Object.hasOwn(FETCHERS, name)) return false;
  const { skip, values, flags } = FETCHERS[name];
  if (args.some((a, i) => a.startsWith("-") && !values.includes(a) && !flags.test(a) && !values.includes(args[i - 1]))) return false;
  const free = operands(args, values);
  if (!skip.every((part, i) => part.test(free[i] ?? ""))) return false;
  const files = free.slice(skip.length);
  return files.length > 1 && files.slice(0, -1).every(isRemote) && !isRemote(files.at(-1));
}

/** Get-Content in PowerShell can stand in many places: $x = gc .env, foreach (... in gc .env), [IO.File]::ReadAllText('.env'). */
const PS_READS = /(?:(?<![\w-])(?:get-content|gc|import-csv)(?![\w-])|(?<=[=(][ \t]{0,9})(?:cat|type)(?![\w-])|\.?Read(?:AllText|AllLines|AllBytes|Lines)\(|OpenText\()([^;|\n}]{0,400})/gi;
const PS_PIPED = /\|\s*(?:(?:%|foreach-object)\s*\{\s*)?(?:gc|cat|type|get-content)\b\s*(?:-raw\s*)?(?:\$_[\w.]*\s*)?(?=[}|;\n]|$)/gi;
function secretInPowershell(source, cwd, options) {
  const find = (text) =>
    text
      .split(/[\s"'(),]+/)
      .map((w) => w.replace(/^-\w+:/, "").replace(/^\$(PWD|PSScriptRoot)[\\/]/i, ""))
      .map((w) => secretIn(w, cwd, options))
      .find(Boolean);
  for (const m of source.matchAll(PS_READS)) {
    const hit = find(m[1]);
    if (hit) return hit;
  }
  for (const m of source.matchAll(PS_PIPED)) {
    const before = source.slice(Math.max(0, m.index - 2000), m.index);
    const hit = find(before.slice(Math.max(before.lastIndexOf(";"), before.lastIndexOf("\n")) + 1));
    if (hit) return hit;
  }
  return null;
}

/** find . -name "*.key" */
const FIND_OF_UNIX = /^-(i?(name|path|regex|wholename|lname)|type|(max|min)depth|depth|print0?|delete|exec(dir)?|ok(dir)?|not|and|or|[oa]|prune|size|empty|newer\w*|[acm](time|min)|user|group|perm|links|ls|follow|x?dev|mount|quit|true|false|[HLPEXds])$/;

/** [IO.File]::ReadAllText($f) with the value of $f */
const READ_CALL = /(?:Read(?:All\w+|Lines)|Open(?:Text|Read)|StreamReader\]::new)\(\s*["']?([^"'),]+)/i;

/** Secret file as a quoted text of a program, such as open(".env"). Loading it with dotenv shows nothing. */
function secretInText(name, text, cwd, options, depth = 0, shown = false) {
  const quotes = /^(node|deno|bun)$/.test(name) ? /(["'`])([^"'`\n]{1,300})\1/g : /(["'])((?:\\.|(?!\1)[^\\\n]){1,300})\1/g;
  const rest = shown ? text : text.replace(LOADER, "");
  for (const [, , word] of rest.matchAll(quotes)) {
    if (namesSecret(word, cwd, options)) return word;
    // os.system("cat .env")
    const hit = STARTS.test(text) && depth < 3 && walk(word.replace(/\\(["'])/g, "$1"), { cwd }, (v) => leaks(v, options, [], depth + 1));
    if (hit) return hit;
  }
  return null;
}

const STARTS = /system|exec|spawn|popen|subprocess|check_output|qx/i;

/** A call that loads the file into the environment, or only asks whether it exists. One level of parentheses inside. */
const LOADER = /(load_dotenv|loadEnvFile)\((?:[^()]|\([^()]*\))*\)|(?=require|dotenv)(?<=(?:^|[;{}]|[)"'`][^\S\n]*\n)\s*)(?:require\(["'`]dotenv["'`]\)|dotenv)\.config\([^()]*\)(?=\s*(?:[;\n}]|$))|(existsSync|\.exists|\.isfile)\(\s*(["'`])[^"'`\n]*\3\s*\)/g;

/** Tells a file name from prose, slices such as [2:-1] and patterns such as process\.env. */
function namesSecret(word, cwd, options) {
  if (/(^|process|meta)\\{1,2}\.env/.test(word)) return false;
  if (/[\s`(](~?\/|\.{1,2}\/|\.env)/.test(word)) return false; // "see ~/x/.env", but not "My App/.env"
  if (secretIn(word, cwd, options, true)) return true;
  // As a pattern only when its last part has letters: ".env*", but not ".*?"
  if (/[()|<>\s]/.test(word) || (/[[\]]/.test(word) && !/(^|[\\/])\.[a-z[][^\\/]*$/i.test(word))) return false;
  return /[*?[]/.test(word) && /[a-z][^\\/]*$/i.test(word) && !!secretIn(word, cwd, options);
}

/** grep -o '^[A-Z_]*=' shows the names in an .env file, not the values. Any other option or pattern: no. */
function onlyNames(name, args) {
  if (!GREPS.test(name)) return false;
  const flags = args.filter((a) => a.startsWith("-"));
  return flags.some((a) => /o|^--only-matching$/.test(a)) && flags.every((a) => /^-[oEhi]+$|^--only-matching$/.test(a)) && /^\^(\[[A-Za-z0-9_-]+\][*+]?){1,2}=$/.test(args.find((a) => !a.startsWith("-")) || "");
}

function matches(pattern, text) {
  try {
    return new RegExp(pattern).test(text);
  } catch {
    return true;
  }
}

function filesOf(name, args, piped, cwd) {
  if (!SEARCHERS.test(name)) return args.filter((a) => !a.startsWith("-") || a.includes("=")).flatMap((a) => (/^-|^if=/.test(a) ? [a.slice(a.indexOf("=") + 1)] : [a]));
  if (/^(select-string|sls)$/.test(name)) {
    const isPath = (a) => /^-(path|literalpath)$/i.test(a ?? "");
    const isPattern = (a) => /^-pattern$/i.test(a ?? "");
    const free = args.filter((a, i) => !a.startsWith("-") && !isPath(args[i - 1]) && !isPattern(args[i - 1]));
    return [...args.filter((a, i) => isPath(args[i - 1])), ...(args.some(isPattern) ? free : free.slice(1))];
  }
  if (name === "findstr") {
    const options = args.map((a) => FINDSTR_OPTION.exec(a)).filter(Boolean);
    const free = args.filter((a) => !FINDSTR_OPTION.test(a));
    const lists = options.filter(([, option]) => /^[fg]$/i.test(option)).map(([, , file]) => file);
    return [...(options.some(([, option, value]) => /^[cg]$/i.test(option) && value !== undefined) ? free : free.slice(1)), ...lists];
  }
  // jq --arg name value holds no file, --rawfile name file does.
  const jqValue = (i, option) => name === "jq" && (option.test(args[i - 1] ?? "") || option.test(args[i - 2] ?? ""));
  // In ag and ack the number after -A, -B and -C may be missing.
  const isNumber = (i) => /^(ag|ack)$/.test(name) && /^-[ABC]$/.test(args[i - 1] ?? "") && /^\d+$/.test(args[i]);
  const files = operands(args.filter((a, i) => !jqValue(i, /^--(arg|argjson|rawfile|slurpfile)$/) && !isNumber(i)), valuesOf(name));
  if (name === "yq" && /^(eval|e|eval-all|ea)$/.test(files[0])) files.shift();
  // yq takes the first word as a file if there is one with this name, or if nothing else is there to read.
  const isFile = name === "yq" && files.length > 0 && (fs.existsSync(join(cwd, files[0])) || (files.length === 1 && !piped));
  if (!args.some((a) => SCRIPT_OPTION.test(a)) && !isFile) files.shift();
  if (name === "jq") files.push(...args.filter((a, i) => /^--(rawfile|slurpfile)$/.test(args[i - 2] ?? "")));
  if (name === "ag") {
    const patterns = args.flatMap((a, i) => (/^(-G|--file-search-regex)$/.test(args[i - 1] ?? "") ? [a] : /^-G./.test(a) ? [a.slice(2)] : []));
    files.push(...patterns.flatMap((p) => [...TYPICAL, "server.key", "private.pem", "a.p12", "a.pfx", ".pgpass", ".pypirc", "service-account.json"].filter((n) => matches(p, n) || matches(p, `a/${n}`))));
  }
  // rg -g '.env*' and grep --include=.env choose the file by its name
  args.forEach((a, i) => {
    const value = /^--(?:i?glob|include)=(.*)$/.exec(a)?.[1] ?? (/^(-g|--i?glob|--include)$/.test(a) ? args[i + 1] : null);
    if (value && !value.startsWith("!")) files.push(name === "rg" ? value : typical(value, {}) || value);
  });
  return files;
}

/** Returns the secret file whose content this command prints or sends, or null. */
function leaks(visited, options, pipelineSecrets, depth = 0) {
  let { name, args } = visited;
  const { cwd, inputs, texts, command } = visited;
  const find = (words) => words.map((w) => secretIn(w, cwd, options)).find(Boolean) ?? null;
  while (PREFIX.test(name)) {
    // xargs cat: the names come through the pipe
    const viaPipe = /^(xargs|parallel)$/.test(name);
    const at = args.findIndex((a) => PRINTERS.test(baseName(a)) || SEARCHERS.test(baseName(a)) || PREFIX.test(baseName(a)));
    if (at === -1) return null;
    name = baseName(args[at]);
    args = args.slice(at + 1);
    if (viaPipe && pipelineSecrets.length && (PRINTERS.test(name) || (SEARCHERS.test(name) && !isQuiet(name, args)))) return pipelineSecrets[0];
  }
  const read = find(inputs.filter((w) => !command.texts.includes(w)));
  if (read && (!name || PRINTERS.test(name) || SEARCHERS.test(name) || UPLOADERS.test(name) || /^(read|while|mapfile|readarray|done|curl|envsubst|mail)$/.test(name)) && !isQuiet(name, args)) return read;

  if (/^(select-string|sls)$/.test(name) && args.some((a) => /^-quiet$/i.test(a))) return null;
  if (isQuiet(name, args) || onlyNames(name, args)) return null;
  // The names in an .env file. -s leaves out lines without "=", such as the inside of a key.
  if (name === "cut" && /^\.env(\.|$)|\.env$/.test(baseName(args.at(-1) || "")) && /^(-s -d ?= -f ?1|-d ?= -f ?1 -s|-d ?= -s -f ?1)$/.test(args.slice(0, -1).join(" "))) return null;
  if (PRINTERS.test(name) || (SEARCHERS.test(name) && name !== "perl")) {
    const hit = fromSubstitution(args, cwd, options);
    if (hit) return hit;
  }
  if (visited.powershell) {
    const opened = [visited.program, ...args].map((w) => READ_CALL.exec(w)?.[1]).filter(Boolean);
    const sent = /^(irm|iwr|invoke-restmethod|invoke-webrequest)$/.test(name) ? args.filter((a, i) => /^-inf(i(le?)?)?$/i.test(args[i - 1] ?? "")) : [];
    // find "text" file, as in cmd. /c only counts.
    const searched = name === "find" && !args.some((a) => /^\/{1,2}c$/i.test(a) || FIND_OF_UNIX.test(a)) ? args.filter((a) => !/^\/{1,2}\w+$/.test(a)).slice(1) : [];
    const hit = find([...opened, ...sent, ...searched]);
    if (hit) return hit;
  }
  if (name === "switch" && visited.powershell) return find(args.filter((a, i) => /^-f(i(le?)?)?$/i.test(args[i - 1] ?? "")));
  // In bash fc is the list of earlier commands.
  if (name === "fc" && (visited.powershell || /\.exe$/i.test(visited.program))) return find(args.filter((a) => !/^\/{1,2}\w+$/.test(a)));
  if (name === "certutil") {
    const verbs = args.filter((a) => /^[-/]{1,2}[a-z]+$/i.test(a)).map((a) => a.replace(/^[-/]+/, "").toLowerCase());
    return !verbs.length || verbs.some((v) => /^(dump|dumppfx|asn|encode|encodehex)$/.test(v)) ? find(args) : null;
  }
  if (name === "openssl") {
    const input = args[args.indexOf("-in") + 1];
    const silent = args.includes("-out") || args.includes("-pubout") || (args.includes("-noout") && !args.includes("-text")) || args.includes("-nokeys");
    return args.includes("-in") && !silent && /^(rsa|dsa|ec|pkey|pkcs8|pkcs12|base64|enc)$/.test(args[0]) ? find([input]) : null;
  }
  if (/^(sed|perl)$/.test(name) && args.some((a) => /^-[a-z]*i|^--in-place/.test(a))) return null;
  if (name === "tee") return null; // writes its files, what it reads was checked above
  if (name === "diff" && args.some((a) => /^(-q|--brief)$/.test(a))) return null;
  if (prints({ name, powershell: visited.powershell }) || (SEARCHERS.test(name) && name !== "perl")) return find(filesOf(name, args, visited.index > 0 || inputs.length > 0, cwd));
  if (name === "find") {
    const at = args.findIndex((a) => /^-(exec|execdir|ok|okdir)$/.test(a));
    const run = at === -1 ? "" : baseName(args[at + 1] || "");
    if (!(PRINTERS.test(run) || SEARCHERS.test(run) || INTERPRETER.test(run))) return null;
    return isQuiet(run, args.slice(at + 2)) ? null : find(args.slice(0, at).filter((a) => !a.startsWith("-"))) || args.slice(0, at).map((a) => typical(a, options)).find(Boolean) || null;
  }
  if (name === "git") {
    let i = 0;
    while (args[i]?.startsWith("-")) i += /^-[Cc]$/.test(args[i]) ? 2 : 1;
    const [sub, ...rest] = args.slice(i);
    const shows = /^(show|diff|blame|annotate)$/.test(sub) || (sub === "cat-file" && !rest.some((a) => /^-[ets]$/.test(a))) || (sub === "log" && rest.some((a) => /^(-p|-u|--patch|-L.*)$/.test(a))) || (sub === "grep" && !isQuiet("grep", rest));
    if (!shows) return null;
    const onlyFacts = /^(show|diff|log)$/.test(sub) && rest.some((a) => /^(--(stat|name-only|name-status|numstat|shortstat|quiet|summary|dirstat|no-patch)|-s)$/.test(a)) && !rest.some((a) => /^(-p|-u|--patch)$/.test(a));
    // HEAD:.env shows the file itself, whatever the other options say.
    const words = (sub === "grep" ? filesOf("grep", rest) : rest.filter((a, i) => !/^-[SG]$/.test(rest[i - 1] ?? ""))).filter((a) => !onlyFacts || /^(?![a-z]:[\\/])[^:\\]*:/i.test(a));
    return find(words.map((a) => a.replace(/^(?![a-z]:[\\/])[^:\\]*:(?=[^\\])/i, "")));
  }
  if (/^(curl|wget|http|https|xh)$/.test(name)) {
    // -d @file, -F name=@file;type=x, -F name=<file, --data-urlencode name@file, -T file, file:///...
    return find(
      args.flatMap((a, i) => [
        ...a.split(/[@<]/).slice(1).flatMap((part) => part.split(/[;,]/)).map((part) => part.trim().replace(/^"|"$/g, "").trim()),
        ...(/^(-T|--upload-file|--post-file|--body-file)$/.test(args[i - 1]) ? [a] : []),
        ...(/^(-T.|--(upload|post|body)-file=)/.test(a) ? [a.replace(/^-T|^[^=]*=/, "")] : []),
        ...(/^file:/i.test(a) ? [a] : []),
      ])
    );
  }
  if (UPLOADERS.test(name)) {
    const free = operands(args, valuesOf(name)).concat(args.at(-1) === "-" ? ["-"] : []);
    if (isDownload(name, args)) return null;
    return find(free);
  }
  if (name === "gh" && args[0] === "gist") return find(args.slice(1));
  if (/^python/.test(name) && args.includes("json.tool")) return find(args.filter((a) => !a.startsWith("-")));
  if (INTERPRETER.test(name) || /^(deno|bun|php)$/.test(name)) {
    const isInline = (a) => (/^python|^py$/.test(name) ? /^-[a-zA-Z]*c$/ : /^-[a-zA-Z]*[ceEp]$|^-r$|^--(eval|print|command)$|^-command$/i).test(a ?? "");
    const programs = args.filter((a, i) => isInline(args[i - 1]));
    const joined = args.filter((a) => /^--(eval|print)=/.test(a));
    for (const text of [...(programs.length ? args : joined), ...texts]) {
      const hit = secretInText(name, text, cwd, options, depth, /^(node|bun|deno)$/.test(name) && args.some((a) => /^(-[a-z]*p[a-z]*|--print(=.*)?)$/.test(a)));
      if (hit) return hit;
    }
    // The file may also be an argument of the program: python -c "..." .env
    if (programs.length) return find(args.filter((a) => !(programs.includes(a) && /[\s()[\]{};'"]/.test(a)) && !a.startsWith("-")));
  }
  return null;
}

function check(event, options = {}) {
  const input = event.tool_input || {};
  const cwd = event.cwd || process.cwd();
  let hit = null;
  if (typeof input.command === "string") {
    const seen = { secrets: new Map(), read: new Map() };
    const powershell = event.tool_name === "PowerShell";
    if (powershell) hit = secretInPowershell(input.command.replace(/@(['"])[ \t]*\r?\n[^]*?\r?\n\1@/g, "''"), cwd, options);
    hit ||= walk(input.command, { cwd, powershell }, (visited) => {
      // Blocks are visited in between, so each pipeline keeps its own list.
      if (!seen.secrets.has(visited.pipeline)) seen.secrets.set(visited.pipeline, []);
      const secrets = seen.secrets.get(visited.pipeline);
      // find -name .env | while read f; do cat "$f"; done
      const viaRead = PRINTERS.test(visited.name) && visited.raw.map((w) => seen.read.get(/^\$\{?(\w+)\}?$/.exec(w)?.[1])).find(Boolean);
      const found = viaRead || leaks(visited, options, secrets);
      if (visited.name === "read" && secrets.length) for (const w of visited.args) seen.read.set(w, secrets[0]);
      if (!found) secrets.push(...visited.args.map((a) => secretIn(a, visited.cwd, options) || (visited.name === "find" && typical(a, options))).filter(Boolean));
      return found;
    });
  } else if (event.tool_name === "Read") hit = secretIn(String(input.file_path || ""), cwd, options);
  else if (event.tool_name === "Grep" && input.output_mode === "content") {
    const globs = braces(String(input.glob || ""));
    // Too many combinations to look at each one.
    const tooMany = globs.some((g) => /\{[^{}]*,[^{}]*\}/.test(g));
    hit = secretIn(String(input.path || ""), cwd, options) || (tooMany && input.glob) || globs.flatMap((g) => [g, ...g.split(/[\s,]+/)]).map((g) => secretIn(g, String(input.path || cwd), options)).find(Boolean);
  }
  if (!hit) return null;
  if (options.mode === "ask") return { decision: "ask", reason: `This would show the agent the content of ${hit} or send it away. Files like this usually hold passwords or keys.` };
  return {
    decision: "deny",
    reason: [
      `This would put the content of ${hit} into the conversation or send it away. Files like this usually hold passwords or keys.`,
      "What works without showing values: load it (set -a; . ./.env; set +a, or node --env-file=.env), list the names (grep -o '^[A-Z_]*=' .env), check for one (grep -q '^NAME=' .env), add a line (echo 'NAME=...' >> .env), or read the example file.",
      "If you need to know more, ask the user. Do not look for another way to read the file.",
    ].join("\n"),
  };
}

if (require.main === module) {
  startClock();
  runGuard({ name: "secret-files", check });
}
module.exports = { check, isSecret };
