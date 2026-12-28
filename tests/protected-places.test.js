"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { check } = require("../guards/protected-places");

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "guards-")));
const work = path.join(dir, "work");
const share = path.join(dir, "Team Share", "jobs");
fs.mkdirSync(work);
fs.mkdirSync(path.join(share, "a"), { recursive: true });
fs.writeFileSync(path.join(share, "a", "plan.txt"), "x");
let links = true;
try {
  fs.symlinkSync(share, path.join(work, "link"), "junction");
} catch {
  links = false;
}
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const S = share.replace(/\\/g, "/");
const D = dir.replace(/\\/g, "/");
const PLACES = ["R:\\", "\\\\nas\\projects", share];
const run = (command, { mode = "block", places = PLACES, tool = "Bash", cwd = work } = {}) =>
  check({ tool_name: tool, tool_input: { command }, cwd }, { mode, places })?.decision ?? null;
const show = (command) => JSON.stringify(command).replaceAll(D, "<dir>");

const BLOCKED = [
  "ls 'R:/'",
  "ls R:",
  "cat 'r:\\clients\\a.txt'",
  "cat /mnt/r/clients/a.txt",
  "ls /cygdrive/r",
  "cd R:/clients && ls",
  "cat '\\\\nas\\projects\\a.txt'",
  "cat '\\\\NAS\\Projects'",
  "cat //nas/projects/a.txt",
  "cat //nas.example.lan/projects/a.txt",
  "cat '\\\\?\\UNC\\nas\\projects\\a.txt'",
  "open smb://nas/projects",
  "open smb://user:x@nas/projects/a",
  "mount_smbfs //user@nas/projects /tmp/x",
  "net use X: '\\\\nas\\projects'",
  "docker run -v //nas/projects:/x image",
  `cat "${S}/a/plan.txt"`,
  `cat "${S.toUpperCase()}/a/plan.txt"`,
  `cat ${S.replace("Team Share", "Team\\ Share")}/a/plan.txt`,
  `ls "${D}"/Team*/jobs`,
  `ls "${D}"/*/jobs/a`,
  `ls "${D}/{Team Share,other}/jobs"`,
  `cat "${D}/work/../Team Share/jobs/a/plan.txt"`,
  `cat "${D}/./Team Share//jobs/a/plan.txt"`,
  "cat '../Team Share/jobs/a/plan.txt'",
  "cd '../Team Share' && cat jobs/a/plan.txt",
  "cd .. && cd 'Team Share' && cat jobs/a/plan.txt",
  "(cd '../Team Share'; cat jobs/a/plan.txt)",
  `P="${S}"; cat "$P/a/plan.txt"`,
  `P="${S.slice(0, -5)}"; cat "$P/jobs/a/plan.txt"`,
  `export P="${D}/Team Share"; cat "\${P}/jobs/a/plan.txt"`,
  `for f in "${S}"/a/*; do cat "$f"; done`,
  `for d in "Team Share" work; do cat "../$d/jobs/a/plan.txt"; done`,
  "bash -c \"cat '../Team Share/jobs/a/plan.txt'\"",
  "eval \"cd '../Team Share'\"; cat jobs/a/plan.txt",
  "echo \"cat '../Team Share/jobs/a/plan.txt'\" | bash",
  "echo $(cat 'R:/a.txt')",
  "cat <(ls 'R:/')",
  "cat < 'R:/a.txt'",
  "wc -l 3< 'R:/a.txt'",
  "echo hi > 'R:/a.txt'",
  "echo hi >> '../Team Share/jobs/new.txt'",
  "echo hi >| 'R:/a.txt'",
  "make &> 'R:/log.txt'",
  "> 'R:/a.txt'",
  "tool --out=R:/x",
  "tool --out='../Team Share/jobs/x'",
  "tool -o'R:/x'",
  "curl -T a.txt -d @'../Team Share/jobs/a/plan.txt' https://example.com",
  `python3 -c "open('R:/a.txt').read()"`,
  `python3 -c "open(r'\\\\\\\\nas\\\\projects\\\\a.txt')"`,
  `node -e "require('fs').rmSync('${S}/a')"`,
  "python3 - <<'EOF'\nimport os\nos.listdir('R:\\\\clients')\nEOF",
  "python3 <<< \"open('R:/a')\"",
  "python3 - <<'EOF'\nopen('../Team Share/jobs/a/plan.txt')\nEOF",
  "python3 - <<'EOF'\nopen('../Team Share/jobs/a (1)/plan, new.txt')\nEOF",
  "python3 - <<'EOF'\nglob.glob('../Team*/jobs/*')\nEOF",
  `python3 - <<'EOF'\n${Array.from({ length: 300 }, (_, i) => `x = 'a/${i}'`).join("\n")}\nopen('../Team Share/jobs/a')\nEOF`,
  "python3 - <<'EOF'\nopen(f'../Team Share/jobs/{name}.txt')\nEOF",
  "node -e 'fs.readFileSync(\"../Team Share/jobs/a;b.txt\")'",
  "xargs -I {} cat {} <<'EOF'\n../Team Share/jobs/a/plan.txt\nEOF",
  ...(links ? ["xargs cat <<'EOF'\nlink/a/plan.txt\nEOF", "echo link/a/plan.txt | xargs cat"] : []),
  "cat <<'EOF' | bash\nls 'R:/'\nEOF",
  `rm -rf "${D}"`,
  "rm -rf ..",
  `mv "${D}/Team Share" "${D}/x"`,
  "grep -r plan ..",
  "find .. -name '*.txt'",
  "rg plan ..",
  "cd .. && rg plan",
  "sudo cat 'R:/a.txt'",
  "ls 'R:/' | head",
  "git -C '../Team Share/jobs' status",
  "git clone 'R:/repo'",
  "git commit -F 'R:/message.txt'",
  "pushd '../Team Share'; pushd /tmp; popd -0; popd; cat jobs/a/plan.txt",
  "cd '../Team Share'; cd /tmp; pushd -; cat jobs/a/plan.txt",
  "cd '../Team Share'; cd /tmp; pushd -n /; cd -; cat jobs/a/plan.txt",
  "pushd -n '../Team Share'; popd; cat jobs/a/plan.txt",
  "pushd '../Team Share'; pushd /tmp; pushd /; popd +1; popd; cat jobs/a/plan.txt",
  "cd '../Team Share' && pushd -n /tmp && cat jobs/a/plan.txt",
  "pushd '../Team Share'; pushd /tmp; pushd +1; cat jobs/a/plan.txt",
  "git -C 'R:/repo' commit -m x",
  "pushd '../Team Share' && pushd ../work && pushd && cat jobs/a/plan.txt",
  "gh release upload v1 'R:/a.zip'",
  "gh pr create --title x --body-file 'R:/a.md'",
  "cd ../other && cd - && cd '../Team Share' && cat jobs/a/plan.txt",
  "pushd '../Team Share'; pushd ../work; popd; cat jobs/a/plan.txt",
  ...(links ? ["cat link/a/plan.txt", "ls link", "cd link && ls"] : []),
  // Windows drops link/.. from the path before it looks at the link.
  ...(links && process.platform !== "win32" ? ["cat link/../jobs/a/plan.txt"] : []),
  ...(process.platform === "win32" ? ["ls /r/", "cat /r/clients/a.txt"] : []),
];
for (const command of BLOCKED) test(`block stops: ${show(command).slice(0, 200)}`, () => assert.equal(run(command), "deny"));

const ALLOWED = [
  "ls",
  "ls -la ..",
  "cat a.txt",
  "npm test",
  "cat '\\\\nas\\projects-old\\a.txt'",
  "cat //nas/public/a.txt",
  "cat //nas2/projects/a.txt",
  "curl https://nas/projects",
  "git clone https://nas/projects",
  `ls "${S}-old"`,
  `ls "${D}/Team Share 2/jobs"`,
  "cat 'Q:/a.txt'",
  "echo 'see R:/a.txt'",
  "git commit -m 'Explain R:\\\\clients and //nas/projects'",
  "gh pr create --title x --body 'the files in R:/clients'",
  "git commit -am 'see R:/clients' && git push",
  "git commit --message='see R:/clients'",
  "git -C . commit -m 'Document R:/notes.txt'",
  "git commit -m'Document R:/notes.txt'",
  "gh release create v1 --notes 'see R:/clients' dist/a.zip",
  "cd '../Team' ; cd - ; ls",
  "cat > notes.md <<'EOF'\nThe files are in R:\\clients\nEOF",
  "sed -i 's/error:/warning:/' a.txt",
  "grep -r plan .",
  "rm -rf build",
  "rm -rf ../other",
  "tool --color:/x",
  "awk -F: '{print $1}' a.txt",
  "python3 - <<'EOF'\n/** a comment */ x = '/*' ; y = '**/z'\ns.replace(/\\/g, '/')\nEOF",
  "python3 - <<'EOF'\ns = s.replace('/**\\n * Comment', '/** Other */ x')\nt = '// see below'\nEOF",
  "node -e 'x.replace(/.*/g, \"/\"); /** y */'",
  "echo a 2>&1 >/dev/null",
];
for (const command of ALLOWED) test(`block lets through: ${show(command)}`, () => assert.equal(run(command), null));

const POWERSHELL_BLOCKED = [
  "Get-Content R:\\clients\\a.txt",
  "Set-Location R:; dir",
  "$p = 'R:\\clients'; Get-ChildItem $p",
  "Get-Content -LiteralPath:R:\\a.txt",
  "[IO.File]::ReadAllText('R:\\a.txt')",
  "Get-Content \\\\nas\\projects\\a.txt",
  "cmd /c \"dir R:\\\"",
  "Copy-Item a.txt R:\\",
  "New-PSDrive -Name X -PSProvider FileSystem -Root \\\\nas\\projects",
  "'x' | Out-File R:\\a.txt",
  "Push-Location ../work; Set-Location '../Team Share'; Push-Location; Get-Content jobs/a/plan.txt",
  "@'\nimport os; os.listdir('R:/')\n'@ | python",
];
for (const command of POWERSHELL_BLOCKED) test(`block stops in PowerShell: ${show(command)}`, () => assert.equal(run(command, { tool: "PowerShell" }), "deny"));

const readOnly = (command, options) => run(command, { mode: "read-only", ...options });
const READS = [
  "ls -la 'R:/clients'",
  "cat 'R:/a.txt' | grep x | sort | uniq -c | head",
  "head -n 5 < 'R:/a.txt'",
  "python3 count.py < 'R:/a.txt'",
  "grep -rn plan '../Team Share/jobs'",
  "find 'R:/' -name '*.txt' | wc -l",
  "cp 'R:/a.txt' .",
  "cp -r '../Team Share/jobs/a' /tmp/copy",
  "rsync -av --exclude=x 'R:/a/' copy/",
  "cat 'R:/a.txt' > a.txt",
  "sed -n '1,20p' 'R:/a.txt'",
  "git -C 'R:/repo' log --oneline",
  "cd 'R:/clients' && ls && cat a.txt",
  "for f in 'R:/a.txt' 'R:/b.txt'; do cat \"$f\"; done",
  "X=$(cat 'R:/a.txt'); echo \"$X\"",
  "bash -c \"ls 'R:/'\"",
  "[ -f 'R:/a.txt' ] && echo yes",
  "rg plan 'R:/' | awk '{print $1}'",
  "diff 'R:/a.txt' a.txt",
  "cp README.md 'R:/notes.txt' ./dist/",
  "cp -- 'R:/notes.txt' ./copy.txt",
  "rsync -av --exclude '*.bak' 'R:/notes.txt' ./dist/",
  "sort --field-separator=, 'R:/notes.txt'",
  "git -C . diff --output-indicator-new=X -- 'R:/notes.txt'",
];
for (const command of READS) test(`read-only lets through: ${show(command)}`, () => assert.equal(readOnly(command), null));

const WRITES = [
  "rm 'R:/a.txt'",
  "rm -rf ..",
  "echo x > 'R:/a.txt'",
  "cat a.txt >> 'R:/a.txt'",
  "cat a.txt | tee 'R:/a.txt'",
  "cp a.txt 'R:/'",
  "cp a.txt -- 'R:/'",
  "cp 'R:/a.txt' \"$UNKNOWN_TARGET\"",
  "cp 'R:/a.txt' $(cat target)",
  "rsync -a -- 'R:/a' --exclude 'R:/b'",
  "rsync -a copy/ 'R:/a' --exclude x",
  "rsync -a copy/ 'R:/a' --include x --info y",
  "cp 'R:/a.txt' 'R:/b.txt'",
  "cp -t 'R:/' a.txt",
  "cp -rt 'R:/' a",
  "cp -l 'R:/a.txt' b.txt",
  "mv 'R:/a.txt' .",
  "ln -s 'R:/' x",
  "rsync -a --remove-source-files 'R:/a/' copy/",
  "rsync -a --delete copy/ 'R:/a/'",
  "touch '../Team Share/jobs/x'",
  "mkdir 'R:/new'",
  "chmod -R 777 'R:/a'",
  "sed -i s/a/b/ 'R:/a.txt'",
  "sed -n 'w out' 'R:/a.txt'",
  "find 'R:/' -name x -delete",
  "find 'R:/' -exec rm {} +",
  "find 'R:/' | xargs rm",
  "find 'R:/' | while read f; do rm \"$f\"; done",
  "while read f; do rm \"$f\"; done < <(find 'R:/')",
  "xargs rm <<< 'R:/a.txt'",
  "for f in 'R:/a.txt'; do rm \"$f\"; done",
  "X='R:/a.txt'; rm \"$X\"",
  "X=$(ls -d 'R:/a'); rm -r $X",
  "rm $(find 'R:/' -name x)",
  "cd 'R:/clients' && rm a.txt",
  "cd 'R:/clients' && touch a.txt",
  "cd 'R:/clients' && echo x > a.txt",
  "bash -c \"rm 'R:/a.txt'\"",
  "bash -c 'rm \"$1\"' _ 'R:/a.txt'",
  "python3 -c \"open('R:/a.txt','w')\"",
  "python3 'R:/tool.py'",
  "'R:/tool.sh'",
  "sort -o 'R:/a.txt' a.txt",
  "uniq a.txt 'R:/a.txt'",
  "tree -o 'R:/a.txt'",
  "cat 'R:/a' | awk '{system(\"rm \" $1)}'",
  "rg --pre rm x 'R:/'",
  "git -C 'R:/repo' checkout main",
  "git -C 'R:/repo' diff --output=x",
  "echo 'R:/a.txt' | xargs rm",
  "exec 3<> 'R:/a.txt'",
  "cd 'R:/repo' && git commit -m x",
];
for (const command of WRITES) test(`read-only stops: ${show(command)}`, () => assert.equal(readOnly(command), "deny"));

const POWERSHELL_WRITES = [
  "Remove-Item R:\\a.txt",
  "Get-ChildItem R:\\ | Remove-Item",
  "Get-ChildItem R:\\ | ForEach-Object { Remove-Item $_ }",
  "(Get-Item R:\\a.txt).Delete()",
  "$x = Get-Item R:\\a.txt; $x.Delete()",
  "[IO.File]::Delete('R:\\a.txt')",
  "Copy-Item C:\\a R:\\b -Filter *.txt",
  "cp C:\\a R:\\b -Filter *.txt",
  "Copy-Item C:\\a R:\\b -Filter -Destination x",
  "Copy-Item C:\\a R:\\b -Destination -Force",
  "Copy-Item -Destination R:\\b C:\\a",
  "Copy-Item -Dest R:\\b C:\\a",
  "Set-Content R:\\a.txt x",
  "$x = 'R:\\a.txt'; Remove-Item $x",
];
for (const command of POWERSHELL_WRITES) test(`read-only stops in PowerShell: ${show(command)}`, () => assert.equal(readOnly(command, { tool: "PowerShell" }), "deny"));
for (const command of ["Get-ChildItem R:\\ -Recurse | Select-Object Name", "Copy-Item R:\\a.txt C:\\work", "Copy-Item -Destination ./copy.txt -Path 'R:/notes.txt'", "Copy-Item -LiteralPath 'R:/notes.txt' -Destination ./copy.txt -WhatIf", "Get-Content R:\\a.txt | Select-String x"])
  test(`read-only lets through in PowerShell: ${show(command)}`, () => assert.equal(readOnly(command, { tool: "PowerShell" }), null));

const tool = (tool_name, tool_input, mode = "block") => check({ tool_name, tool_input, cwd: work }, { mode, places: PLACES })?.decision ?? null;
test("file tools", () => {
  const file = path.join(share, "a", "plan.txt");
  for (const [name, input] of [
    ["Read", { file_path: file }],
    ["Read", { file_path: "R:\\a.txt" }],
    ["Write", { file_path: file, content: "x" }],
    ["Edit", { file_path: "\\\\nas\\projects\\a.txt" }],
    ["NotebookEdit", { notebook_path: file }],
    ["Glob", { pattern: "**/*.txt", path: share }],
    ["Glob", { pattern: `${S}/**` }],
    ["Glob", { pattern: "../**/*.txt" }],
    ["Grep", { pattern: "x", path: share }],
    ["Grep", { pattern: "x", path: dir }],
    ["mcp__files__read_file", { path: file }],
    ["mcp__files__read_file", { path: "../Team Share/jobs/a/plan.txt" }],
    ["mcp__files__read_file", { path: `${D}/work/../Team Share/jobs` }],
    ["mcp__files__search_files", { path: dir }],
    ["mcp__files__copy_folder", { source: "..", destination: "/tmp/x" }],
    ["mcp__blender__execute_code", { code: "bpy.ops.wm.open_mainfile(filepath='R:/a.blend')" }],
  ]) assert.equal(tool(name, input), "deny", `${name} ${JSON.stringify(input)}`);
  assert.equal(tool("Read", { file_path: path.join(work, "a.txt") }), null);
  assert.equal(tool("mcp__files__read_file", { path: path.join(work, "a.txt") }), null);
  assert.equal(tool("mcp__web__open", { url: "https://nas/projects" }), null);
  assert.equal(tool("Write", { file_path: path.join(work, "a.md"), content: "see R:\\a.txt" }), null);
  assert.equal(tool("Grep", { pattern: "R:/", path: work }), null);
  assert.equal(tool("Read", { file_path: file }, "read-only"), null);
  assert.equal(tool("Glob", { pattern: "**", path: share }, "read-only"), null);
  assert.equal(tool("Write", { file_path: file }, "read-only"), "deny");
  assert.equal(tool("mcp__files__write_file", { path: file }, "read-only"), "deny");
});
test("a session that runs inside a protected place", () => {
  assert.equal(run("ls", { cwd: share }), "deny");
  assert.equal(run(`cd "${D}/work" && ls`, { cwd: share }), null);
  assert.equal(run("cd C:/work && ls", { cwd: share }), null);
  assert.equal(readOnly("ls", { cwd: share }), null);
  assert.equal(readOnly("touch x", { cwd: share }), "deny");
});
test("cd without a folder goes home", () => {
  assert.equal(run("cd && cat 'Private Files/a'", { places: ["~/Private Files"] }), "deny");
});
test("modes: per place, ask, and a typo counts as block", () => {
  const places = [{ path: "R:\\", mode: "read-only" }, { path: "S:\\", mode: "ask" }, { path: "T:\\", mode: "readonly" }, "U:\\"];
  assert.equal(run("cat R:/a", { places }), null);
  assert.equal(run("cat S:/a", { places }), "ask");
  assert.equal(run("cat T:/a", { places }), "deny");
  assert.equal(run("cat U:/a", { places }), "deny");
  assert.equal(run("cat S:/a U:/a", { places }), "deny");
  assert.equal(run("cat U:/a", { places, mode: "ask" }), "ask");
});
test("without places it does nothing, with an unusable one it asks", () => {
  assert.equal(check({ tool_name: "Bash", tool_input: { command: "rm -rf /" } }, {}), null);
  for (const places of ["projects", ["projects"], [{}], [null], [""], ["\\\\"]]) assert.equal(run("ls", { places }), "ask", JSON.stringify(places));
  assert.equal(run("cat R:/a", { places: "R:" }), "deny");
});
test("a long way inside a server stays inside", () => {
  const command = `cd ${"./".repeat(5000)} && rm a.txt`;
  assert.equal(check({ tool_name: "Bash", tool_input: { command }, cwd: "//nas/projects" }, { places: PLACES, mode: "read-only" })?.decision, "deny");
});
test("only the server is enough", () => {
  assert.equal(run("cat //nas/anything/a", { places: ["\\\\nas"] }), "deny");
  assert.equal(run("cat //other/anything/a", { places: ["\\\\nas"] }), null);
});
test("the home folder in all its spellings", () => {
  const places = ["~/Private Files"];
  for (const command of ["cat ~/'Private Files'/a", 'cat "$HOME/Private Files/a"', 'cat "${HOME}/Private Files/a"', `python3 -c "import os; open(os.path.expanduser('~/Private Files/a'))"`])
    assert.equal(run(command, { places }), "deny", command);
  assert.equal(run("Get-Content \"$env:USERPROFILE\\Private Files\\a\"", { places, tool: "PowerShell" }), "deny");
  assert.equal(run("cat ~/Private/a", { places }), null);
});
test("MCP tools with a link as a plain name", { skip: !links }, () => assert.equal(tool("mcp__files__read_file", { files: [{ path: "link" }] }), "deny"));
test("a listed link protects its target too", { skip: !links }, () => {
  assert.equal(run(`cat "${S}/a/plan.txt"`, { places: [path.join(work, "link")] }), "deny");
});
