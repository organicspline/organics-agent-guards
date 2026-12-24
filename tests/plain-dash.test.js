"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { check } = require("../guards/plain-dash");

const EM = String.fromCharCode(0x2014);
const write = (file_path, content, options) => check({ tool_input: { file_path, content } }, options);

for (const code of [0x2014, 0x2013, 0x2015, 0x2212])
  test(`blocks U+${code.toString(16)}`, () => assert.equal(write("a.md", `x ${String.fromCharCode(code)} y`).decision, "deny"));
test("reports the line", () => assert.match(write("a.md", `one\ntwo ${EM} three`).reason, /line 2 .*em dash/));
test("shortens long lists", () => assert.match(write("a.md", `${EM}\n`.repeat(8)).reason, /and 3 more/));
test("allows the hyphen", () => assert.equal(write("a.md", "x - y, well-known"), null));
test("checks the new text of an edit", () => assert.ok(check({ tool_input: { file_path: "a.js", old_string: "x", new_string: EM } })));
test("ignores dashes that an edit removes", () => assert.equal(check({ tool_input: { file_path: "a.js", old_string: EM, new_string: "-" } }), null));
test("checks notebook cells", () => assert.ok(check({ tool_input: { notebook_path: "a.ipynb", new_source: EM } })));
for (const file of ["node_modules/x/a.md", "C:\\p\\dist\\a.js", "package-lock.json", "photo.png", "noextension"])
  test(`skips ${file}`, () => assert.equal(write(file, EM), null));
test("allowPaths", () => assert.equal(write("/p/docs/typography.md", EM, { allowPaths: ["docs/typography"] }), null));
