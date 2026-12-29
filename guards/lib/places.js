"use strict";
/** Compares paths with places: a folder, a drive such as R: or a server such as \\nas\share. */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { join } = require("./walk");

const MAX_WORD = 4096;

/** Path without . and .., in lower case, with the kind of its root first: "/", "r:" or "//". null: relative. */
function segments(raw, platform = process.platform) {
  let p = String(raw).normalize("NFC").replace(/\\/g, "/").toLowerCase();
  const scheme = /^(file|smb|cifs|afp|nfs):\/\//.exec(p);
  if (scheme) {
    p = decode(p.slice(scheme[0].length));
    if (scheme[1] !== "file" || !p.startsWith("/")) p = `//${p}`;
  }
  p = p.replace(/^\/\/[?.]\/(unc\/)?/, (all, unc) => (unc ? "//" : "")).replace(/^\/proc\/(self|\d+)\/root(?=\/)|^\/system\/volumes\/data(?=\/)/, "");
  const drive = /^([a-z]):(.*)$/s.exec(p) || /^\/(?:mnt|(?:proc\/)?cygdrive)\/([a-z])(\/.*|)$/s.exec(p) || (platform === "win32" && /^\/([a-z])(\/.*|)$/s.exec(p));
  let root;
  if (drive) [root, p] = [`${drive[1]}:`, drive[2]];
  else if (/^\/\/[^/]/.test(p)) [root, p] = ["//", p.slice(2).replace(/^[^/@]*@/, "").replace(/^([^/@:]+)[@:][^/]*/, "$1")];
  else if (p.startsWith("/")) root = "/";
  else return null;
  const out = [];
  for (const segment of p.split("/")) {
    if (segment === "..") out.pop();
    else if (segment && segment !== ".") out.push(root === "/" ? segment : segment.replace(/[. ]+$/, "") || segment);
  }
  return [root, ...out];
}

function decode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

const GLOB = /[*?[]/;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const MAX_STARS = 6;
/** A pattern of the shell as a regular expression for one name. */
function globRegex(glob) {
  if ((glob.match(/\*+/g) || []).length > MAX_STARS) return /^/; // would take forever, so it counts as a match
  const source = glob.replace(/\[([!^]?)([^\]]+)\]|\*+|\?|[^]/g, (c, not, set) => (set ? `[${not ? "^" : ""}${set.replace(/[\\\]]/g, "\\$&")}]` : c[0] === "*" ? ".*" : c === "?" ? "." : escape(c)));
  try {
    return new RegExp(`^${source}$`, "is");
  } catch {
    return /^/;
  }
}

/** "inside" when p is the place or in it, "parent" when it contains the place, otherwise null. */
function relation(p, place) {
  if (!p || p[0] !== place[0]) return null;
  for (let i = 1; i < place.length; i++) {
    if (i >= p.length) return "parent";
    if (p[i] === "**") return "inside";
    const same = GLOB.test(p[i]) ? globRegex(p[i]).test(place[i]) : p[i] === place[i] || (i === 1 && place[0] === "//" && !place[1].includes(".") && p[1].startsWith(`${place[1]}.`));
    if (!same) return null;
  }
  return "inside";
}

const SEPARATOR = "[\\\\/]+";
const BEFORE = "(?:(?<![\\w.~)}\\]$%-])|(?<=(?:^|[\\s\"'])-\\w))";
const AFTER = "(?=$|[\\s\\\\/\"'`;:,|&()<>\\[\\]{}*?$=#\\0])";

/** Finds a place that is named somewhere in a longer text. */
function textRegex([root, ...rest], platform) {
  const names = rest.map((s) => escape(s).replace(/ /g, "(?:\\\\? |%20)"));
  if (root === "//") {
    const [server, ...folders] = names;
    if (!server) return null;
    const domain = rest[0].includes(".") ? "" : "(?:\\.[\\w.-]+)?";
    const unc = `(?:${SEPARATOR}[?.]${SEPARATOR}unc)?[\\\\/]{2,}(?:[^\\s\\\\/@"']*@)?${[server + domain + "(?:[@:]\\w+)*", ...folders].join(SEPARATOR)}${AFTER}`;
    // https://nas/share is a website, smb://nas/share is the place.
    const website = "(?!(?<=(?<![\\w-])(?!(?:smb|cifs|afp|nfs|file):)[a-z][a-z0-9+.-]+:)//)";
    return new RegExp(`(?<![\\w\\\\/])${website}${unc}`, "i");
  }
  if (root === "/") return new RegExp(BEFORE + (names.length ? SEPARATOR + names.join(SEPARATOR) + AFTER : "/"), "i");
  const letter = root[0];
  const mount = "(?:mnt|(?:proc/)?cygdrive)/";
  // C:/x is a folder on another drive, host:/x is not.
  const unix = `(?<!(?<![a-z0-9_])[a-z]:)/${platform === "win32" ? `(?:${mount})?` : mount}${letter}`;
  const tail = names.length ? SEPARATOR + names.join(SEPARATOR) + AFTER : "(?=$|[\\\\/\"'`])";
  return new RegExp(`(?:(?<![a-z0-9_])${letter}:|${BEFORE}${unix})${tail}`, "i");
}

const expandHome = (p) => p.replace(/^~(?=$|[\\/])/, os.homedir()).replace(/^(\$HOME|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%)(?=$|[\\/])/i, os.homedir());

/**
 * The place itself, and where it really is if a link leads to it. Reads only the folder above the place:
 * a network drive that does not answer must not hold up every command.
 */
function aliases(place) {
  const p = expandHome(place);
  const out = [p];
  if (/^([\\/]{2}|[A-Za-z]:|\w+:\/\/)/.test(p) && process.platform !== "win32") return out;
  if (/^([\\/]{2}|\w+:\/\/)/.test(p)) return out;
  try {
    const clean = path.resolve(p);
    const parent = fs.realpathSync.native(path.dirname(clean));
    const real = path.join(parent, path.basename(clean));
    out.push(real);
    const entry = fs.readdirSync(parent, { withFileTypes: true }).find((e) => e.name.toLowerCase() === path.basename(clean).toLowerCase());
    if (entry?.isSymbolicLink()) out.push(fs.realpathSync.native(real));
  } catch {}
  return out;
}

/** null when the text is no usable place. */
function readPlace(text, platform = process.platform) {
  if (typeof text !== "string" || !text.trim() || /^[\\/]{2,}$/.test(text.trim())) return null;
  const own = segments(expandHome(text.trim()), platform);
  if (!own || (own[0] === "//" && own.length === 1)) return null;
  const all = [own, ...aliases(text.trim()).map((a) => segments(a, platform))].filter(Boolean);
  const seen = [...new Map(all.map((s) => [s.join("/"), s])).values()];
  return { name: text.trim(), forms: seen, regexes: seen.map((s) => textRegex(s, platform)).filter(Boolean), platform };
}

const mentions = (text, place) => {
  const t = String(text).normalize("NFC").replace(/([\\/])[\\/]{2,}/g, "$1$1").replace(/^(~)(?=[\\/])|(?<=[\s"'=(:,@])~(?=[\\/])|\$HOME\b|\$\{HOME\}|\$env:USERPROFILE\b|%USERPROFILE%/gi, () => os.homedir());
  return place.regexes.some((r) => r.test(t));
};

/** One process judges one call, so a path is looked up once. */
const known = new Map();

/** The real location of a path, also when its last parts do not exist yet. */
function realPath(p) {
  if (!known.has(p)) known.set(p, findRealPath(p));
  return known.get(p);
}

function findRealPath(p) {
  let head = p;
  let tail = "";
  for (let i = 0; i < 64; i++) {
    try {
      return fs.realpathSync.native(head) + tail;
    } catch {
      const at = Math.max(head.lastIndexOf("/"), head.lastIndexOf("\\"));
      if (at <= 0) return null;
      tail = head.slice(at) + tail;
      head = head.slice(0, at);
    }
  }
  return null;
}

/** The paths that can be hidden in one word: --out=x, -Cx, @x, a:b, a,b */
function candidates(word) {
  if (/^(?!(?:smb|cifs|afp|nfs|file):)[a-z][a-z0-9+.-]+:\/\//i.test(word)) return []; // a website
  const out = [word];
  if (word.includes("=")) out.push(word.slice(word.indexOf("=") + 1));
  if (/^-\w./.test(word)) out.push(word.slice(2));
  if (/^[@<(]/.test(word)) out.push(word.replace(/^[@<(]+/, ""));
  if (/[:,@]/.test(word)) out.push(...word.split(/(?<!^[A-Za-z]):|[,@]/)); // not C:/x
  out.push(...out.slice(1).filter((w) => w.includes("=")).map((w) => w.slice(w.indexOf("=") + 1))); // type=bind,source=x
  return [...new Set(out)].filter((w) => w && !/^-/.test(w));
}

/** How a word of a command relates to the place, seen from cwd. exact: the word is a path and nothing else. */
function locate(word, place, cwd, { exact = false } = {}) {
  if (!exact && mentions(word, place)) return "inside";
  if (word.length > MAX_WORD || word.includes("\n")) return null;
  let found = null;
  for (const candidate of exact ? [word] : candidates(word)) {
    const at = join(cwd, candidate);
    const ways = [segments(at, place.platform)];
    // On macOS and Linux //folder is the same as /folder.
    if (place.platform !== "win32" && /^\/{2,}/.test(at)) ways.push(segments(at.replace(/^\/+/, "/"), place.platform));
    for (const way of ways) for (const form of place.forms) found = stronger(found, relation(way, form));
    if (found === "inside") return found;
    // Links. Not for servers: a server that does not answer would hold up the command.
    if (/^[\\/]{2}/.test(at) || /^[a-z][a-z+]+:\/\//i.test(candidate)) continue;
    const glob = at.search(GLOB);
    const fixed = glob === -1 ? at : at.slice(0, Math.max(0, at.slice(0, glob).lastIndexOf("/")));
    const real = fixed && realPath(fixed);
    if (!real || real === fixed) continue;
    for (const form of place.forms) found = stronger(found, relation(segments(real + at.slice(fixed.length), place.platform), form));
    if (found === "inside") return found;
  }
  return found;
}

const stronger = (a, b) => (a === "inside" || b === "inside" ? "inside" : a || b);

module.exports = { segments, relation, readPlace, mentions, locate, globRegex, GLOB, realPath, expandHome };
