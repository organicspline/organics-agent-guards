#!/usr/bin/env node
"use strict";
/**
 * plain-dash: keeps typographic dashes out of files the agent writes.
 * Only the new text is checked, so existing dashes never make a file uneditable.
 */
const { runGuard, list } = require("./lib/io");

// Built from code points, so this file does not contain the characters it blocks.
const DASHES = [
  [0x2014, "em dash"],
  [0x2013, "en dash"],
  [0x2015, "horizontal bar"],
  [0x2212, "minus sign"],
].map(([code, name]) => ({ char: String.fromCharCode(code), name }));

const TEXT_FILES = new Set(
  ("md mdx txt rst ts tsx js jsx mjs cjs py ipynb rb go rs java kt swift c h cpp cs php sh bash zsh ps1 " +
    "json jsonc yaml yml toml css scss html svelte vue sql prisma graphql env").split(" ")
);

const GENERATED =
  /(^|\/)(node_modules|\.git|dist|build|\.next|out|coverage|vendor|\.venv|venv|__pycache__)\/|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock)$|\.min\.(js|css)$|\.map$/;

const MAX_SHOWN = 5;

function check(event, options = {}) {
  const input = event.tool_input || {};
  const file = String(input.file_path || input.notebook_path || "").replace(/\\/g, "/").toLowerCase();
  if (!file || GENERATED.test(file)) return null;
  const extension = (file.split("/").pop().match(/\.([^.]+)$/) || [])[1];
  if (!TEXT_FILES.has(extension)) return null;
  if (list(options.allowPaths).some((part) => part && file.includes(part.replace(/\\/g, "/").toLowerCase()))) return null;

  const text = [input.content, input.new_string, input.new_source].filter((t) => typeof t === "string").join("\n");
  const found = [];
  text.split("\n").forEach((line, index) => {
    for (const { char, name } of DASHES) {
      const at = line.indexOf(char);
      if (at !== -1) found.push(`  line ${index + 1} of the new text, ${name}: ${line.slice(Math.max(0, at - 30), at + 31).trim()}`);
    }
  });
  if (!found.length) return null;

  const more = found.length > MAX_SHOWN ? [`  and ${found.length - MAX_SHOWN} more`] : [];
  return {
    decision: "deny",
    reason: ["Only the plain hyphen-minus (U+002D) is allowed.", ...found.slice(0, MAX_SHOWN), ...more, 'Rewrite the text with "-" or another sentence structure, then write it again.'].join("\n"),
  };
}

if (require.main === module) runGuard({ name: "plain-dash", check });
module.exports = { check };
