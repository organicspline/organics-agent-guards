#!/usr/bin/env node
"use strict";
/**
 * work-copies: keeps `git worktree add` in the one folder that the user chose, so that copies of a project
 * do not pile up next to it. Off until the setting "folder" is there. Temporary folders are always fine.
 */
const os = require("os");
const { runGuard } = require("./lib/io");
const { startClock, walk, join } = require("./lib/walk");
const { readPlace, locate } = require("./lib/places");

const VALUES = ["-b", "-B", "--reason"];

/** The target of `git worktree add` or `move`, and the folder it is relative to. null for everything else. */
function newWorktree({ name, args, cwd }) {
  if (name !== "git") return null;
  let from = cwd;
  let i = 0;
  for (; args[i]?.startsWith("-"); i++) {
    if (args[i] === "-C") from = join(from, args[++i] || ".");
    else if (/^(-c|--git-dir|--work-tree|--namespace)$/.test(args[i])) i++;
  }
  if (args[i] !== "worktree" || !/^(add|move)$/.test(args[i + 1])) return null;
  if (args[i + 1] === "move") {
    const words = args.slice(i + 2).filter((a) => !a.startsWith("-"));
    return words.length > 1 ? { target: words[1], from } : null;
  }
  for (i += 2; i < args.length; i++) {
    if (VALUES.includes(args[i])) i++;
    else if (!args[i].startsWith("-")) return { target: args[i], from };
  }
  return null;
}

function check(event, options = {}) {
  const command = event.tool_input?.command;
  const folder = readPlace(options.folder);
  if (typeof command !== "string" || !folder) return null;
  const temporary = [os.tmpdir(), "/tmp", "/private/tmp", "/var/tmp"].map((t) => readPlace(t)).filter(Boolean);

  const target = walk(command, { cwd: event.cwd || process.cwd(), powershell: event.tool_name === "PowerShell" }, (visited) => {
    const worktree = newWorktree(visited);
    if (!worktree) return null;
    // Of ../app-$NAME the folder is known. $(mktemp -d) and $DIR/x cannot be judged here.
    const unknown = worktree.target.search(/[$`]|^\(/);
    const known = unknown === -1 ? worktree.target : worktree.target.slice(0, unknown).replace(/[^\\/]*$/, "");
    if (!known) return null;
    const target = unknown === -1 ? known : `${known}x`;
    return [folder, ...temporary].some((place) => locate(target, place, worktree.from, { exact: true }) === "inside") ? null : worktree.target;
  });
  if (!target) return null;
  return {
    decision: options.mode === "ask" ? "ask" : "deny",
    reason: `Work copies belong in ${options.folder}, not in ${target}. Use: git worktree add "${String(options.folder).replace(/[\\/]+$/, "")}/<project>/<name>" ... and remove the copy after merging with: git worktree remove <path>`,
  };
}

if (require.main === module) {
  startClock();
  runGuard({ name: "work-copies", check });
}
module.exports = { check };
