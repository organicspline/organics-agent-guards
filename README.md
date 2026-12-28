<img src="docs/logo.svg" width="96" alt="">

# Organics Agent Guards

English | [Deutsch](README.de.md) | [Español](README.es.md)

Four small hooks for Claude Code. They stop the agent *before* it does something you would not want, and tell it what to do instead.

![Claude Code is asked to clone a repository, the untrusted-code guard stops the command](docs/demo.png)

| Guard | What it does | If the guard itself fails |
|---|---|---|
| **untrusted-code** | Stops `git clone`, package installs, `npx`, `curl ... \| bash` and similar until the source was reviewed | lets the call through |
| **desktop-control** | Limits [Windows-MCP](https://github.com/CursorTouch/Windows-MCP) to looking, clicking and typing in programs you allowed | denies the call |
| **repo-freshness** | Tells the agent at session start when your branch is behind or has diverged | stays silent |
| **plain-dash** | Keeps em dashes and other typographic dashes out of files the agent writes | lets the call through |

Plain Node.js, no dependencies, no telemetry. The only network access is `git fetch` to your own remote.

## Read this first

- **This is not a sandbox.** The guards look at commands and catch common mistakes. An agent can get around them, and so can a cleverly written command.
- **By default the agent confirms its own review.** `untrusted-code` tells it to read the source first, but nothing proves that it did. Set `"mode": "ask"` if you want to decide yourself every time.
- **All four guards are on after installation.** `plain-dash` in particular is a matter of taste. You can switch off each one.

## Install

You need Claude Code and Node.js 18 or newer on your `PATH`. In a Claude Code session:

```text
/plugin marketplace add organicspline/organics-agent-guards
/plugin install agent-guards@organics
```

`organics` is the name of the plugin list in this repository. In your shell, or for an agent that installs it for you, the same is:

```text
claude plugin marketplace add organicspline/organics-agent-guards
claude plugin install agent-guards@organics
```

Restart Claude Code, then run `/agent-guards:setup`. The skill looks at your machine, suggests settings and writes them only after you agreed. You can also write the settings file yourself, see below.

**Update:** `/plugin marketplace update organics`, then `claude plugin update agent-guards@organics` in your shell

**Remove:** `/plugin uninstall agent-guards@organics` and `/plugin marketplace remove organics`. Some files may stay behind that you can delete: your settings `~/.claude/agent-guards.json`, their backup `agent-guards.json.bak` and an unused copy in `~/.claude/plugins/cache/organics`.

<details>
<summary>Install by hand, or only one guard</summary>

Review and copy the `guards` folder to a place of your choice, for example `~/.claude/agent-guards`, and add the hooks you want to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|PowerShell",
        "hooks": [
          { "type": "command", "command": "node \"$HOME/.claude/agent-guards/untrusted-code.js\"", "timeout": 10 }
        ]
      }
    ]
  }
}
```

The matchers of the other guards are in [`hooks/hooks.json`](hooks/hooks.json). To remove a guard, delete its entry. If no entry is left, delete the folder too.
</details>

## Use

After the installation the guards work by themselves. When one of them steps in, the agent sees the reason and what to do instead.

### Example

In a copy of this repository you can see what a guard answers, without Claude Code and without running the command in the file:

```text
node guards/untrusted-code.js < examples/git-clone.json
```

In PowerShell: `Get-Content examples/git-clone.json | node guards/untrusted-code.js`

With the default settings the answer contains `"permissionDecision":"deny"` and the text that the agent gets. With a harmless command in the file, such as `git status`, the guard prints nothing.

### untrusted-code

```text
> git clone https://example.com/some/tool

[agent-guards: untrusted-code] This brings in code from outside the project (git clone).
Review it before it lands on this machine.
1. Read the source without running it: install scripts, hooks, .mcp.json, ...
2. Tell the user what you found. If anything looks risky, stop and let the user decide.
3. After the review, repeat it with the marker directly in front of the stopped command,
   also inside a longer line: env AGENT_GUARDS_REVIEWED=1 <command>
```

**Stops:** `git clone`, `git submodule add`, `gh repo clone`, `gh extension install`, installs by name with pip, pipx, uv, npm, pnpm, yarn, bun, cargo, gem and go, package runners such as `npx`, `uvx` and `pnpm dlx`, `claude plugin install`, `claude mcp add`, and downloads that go straight into an interpreter. It also looks into `bash -c "..."`, `$(...)`, subshells and heredocs that feed a shell.

**Lets through:** `npm install` and `pip install -r requirements.txt` for what your project already declares, local paths, `npx` for tools of your own project, and commands that only appear as text, such as in a commit message.

### desktop-control

Windows-MCP can run commands next to the agent's own shell, for example through its PowerShell tool, the Start menu or Win+R. This guard works with allowlists: no PowerShell, Process, Registry, FileSystem or Clipboard tool, only programs you listed, only harmless shortcuts, screenshots only inside the project. It also notices the same server registered under another name. Without Windows-MCP it only stops tools of other MCP servers that look the same, for example one named `PowerShell`. List such a server under `ignoreServers`.

Windows-MCP can switch off whole tools itself with `--exclude-tools`. Use both.

### repo-freshness

```text
[agent-guards: repo-freshness] The repository app is 3 commit(s) behind origin/main.
Suggest "git pull --ff-only" before starting work, otherwise you work on an old state.
```

It runs `git fetch` and never pulls, merges or changes files. The fetch may delay the start by up to 8 seconds on a slow network.

### plain-dash

Checks only the text being written, so old dashes in a file do not block an edit. It stops the em dash, the en dash, the horizontal bar (U+2015) and the minus sign (U+2212). It skips generated folders, lock files and file types that are not in the list `TEXT_FILES` in [`guards/plain-dash.js`](guards/plain-dash.js).

### Settings

`~/.claude/agent-guards.json`. All entries are optional:

```json
{
  "untrusted-code": { "mode": "ask", "scanCommand": "my-scanner <path>" },
  "desktop-control": {
    "apps": ["Notepad"],
    "projects": { "C:\\work\\poster": ["Paint"] },
    "ignoreServers": []
  },
  "repo-freshness": { "ignoreRepos": ["/path/to/repo"] },
  "plain-dash": { "enabled": false, "allowPaths": ["docs/typography"] }
}
```

| Setting | Meaning |
|---|---|
| `enabled` | `false` switches a guard off, works for all four |
| `mode` | `"review"` (default): the agent reviews, then repeats the command with a marker. `"ask"`: Claude Code asks you. Without a prompt, as in `claude -p`, the call is denied |
| `scanCommand` | your scanner, named in the message, to the agent in `review` mode and to you in `ask` mode. The guard does not run it |
| `apps`, `projects` | programs the agent may open or switch to, everywhere or per project folder. Write the name as Windows-MCP gets it, for example `Notepad`, not `notepad.exe`. Upper and lower case do not matter |
| `ignoreServers` | MCP servers that are wrongly taken for Windows-MCP |
| `ignoreRepos` | repositories without the freshness check |
| `allowPaths` | parts of paths where typographic dashes are fine |

Settings inside a project folder are ignored on purpose. Otherwise a cloned repository could switch the guards off.

**Check your settings:** ask `/agent-guards:setup`, or run `node scripts/doctor.js` in a copy of this repository. It names settings that have no effect, for example after a typo, and tests the guards in that copy. What Claude Code really loaded is shown by `/hooks` in a session.

## Limits

This is what the guards do not catch:

- **untrusted-code:** a download that is saved first and started later, commands in variables, aliases, scripts and `xargs`, text that `echo` or another program pipes into a shell, `case` inside a quoted `$(...)`, `$'...'` with an escaped quote, system package managers (brew, apt, winget), Docker images, editor extensions, `git pull`, and what a dependency of your own project does. In `review` mode the agent can set the marker without a review.
- **desktop-control:** clicking and typing into a terminal that is already open. Close terminals and stay at the screen. Other desktop control servers are not covered.
- **plain-dash:** text written through shell commands, and the agent's chat replies.
- **repo-freshness:** changes that arrive on the remote during a session.
- **repo-freshness** also uses the Git settings of the repository, as every `git fetch` does. Do not open a folder whose `.git` directory came from someone else.
- **All:** the agent can edit the settings file if you let it write there.
- **Translations:** an AI model wrote the German and Spanish README. No native speaker has checked them yet. If they differ, the English text counts.

### Tested with

Automated tests run with `node --test`. Used on macOS and Windows in an earlier private version. The automated tests of this version pass on macOS, Windows and Linux. On macOS, installation, removal, all four guards and the prompt of `"mode": "ask"` were also tried in real Claude Code sessions. The desktop guard ran there against a stand-in server, not against the real Windows-MCP. Codex and other agents are not supported.

**If you scan this repository:** pattern-based scanners report it as dangerous, because the tests and this README contain the commands that the guards stop.

## Related projects

- [cc-safety-net](https://github.com/kenryu42/cc-safety-net) stops destructive commands, which these guards do not
- [sigil](https://github.com/NOMARJ/sigil) and [golden-thread](https://github.com/shaven/golden-thread) scan what is about to be installed
- [attach-guard](https://github.com/attach-dev/attach-guard) scores packages before installation

## Contributing

Issues with a command that is wrongly stopped or wrongly let through are the most useful. This is a free side project without a promise of support. For security problems see [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE). Not affiliated with Anthropic or Windows-MCP. Claude is a trademark of Anthropic.
