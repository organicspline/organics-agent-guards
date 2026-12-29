<img src="docs/logo.svg" width="96" alt="">

# Organics Agent Guards

English | [Deutsch](README.de.md) | [Español](README.es.md)

Seven small hooks for Claude Code. They stop the agent *before* it does something you would not want, and tell it what to do instead.

![Claude Code is asked to clone a repository, the untrusted-code guard stops the command](docs/demo.png)

| Guard | What it does | If the guard itself fails |
|---|---|---|
| **protected-places** | Keeps the agent out of network drives, servers and folders that you list. Off until you list one | denies the call if you listed a place |
| **secret-files** | Stops calls that show the agent the content of `.env` files, private keys and stored logins, or send them away | lets the call through |
| **untrusted-code** | Stops `git clone`, package installs, `npx`, `curl ... \| bash` and similar until the source was reviewed | lets the call through |
| **desktop-control** | Limits [Windows-MCP](https://github.com/CursorTouch/Windows-MCP) to looking, clicking and typing in programs you allowed | denies the call |
| **work-copies** | Keeps `git worktree add` in the one folder you chose. Off until you choose one | lets the call through |
| **repo-freshness** | Tells the agent at session start when your branch is behind or has diverged | stays silent |
| **plain-dash** | Keeps em dashes and other typographic dashes out of files the agent writes | lets the call through |

Plain Node.js, no dependencies, no telemetry. The only network access is `git fetch` to your own remote.

## Read this first

- **This is not a sandbox.** The guards look at commands and catch common mistakes. An agent can get around them, and so can a cleverly written command.
- **By default the agent confirms its own review.** `untrusted-code` tells it to read the source first, but nothing proves that it did. Set `"mode": "ask"` if you want to decide yourself every time.
- **`protected-places` does not lock a network drive.** It reads what the agent calls. It does not see what a script or an application such as Blender opens by itself, for example linked files on a server. If the agent must never reach something, take the access rights away on the server or run the agent under an account without them. See [Limits](#limits).
- **Five guards are on after installation.** `protected-places` and `work-copies` wait for your settings. `plain-dash` in particular is a matter of taste. You can switch off each one.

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

### protected-places

```text
> ls "R:/clients"

[agent-guards: protected-places] The user protected R:\. This call names it.
Do not look for another way in, for example through a script, another program or another spelling of the path.
Tell the user what you need from there. They can copy it to another folder or do the step themselves.
```

You list drives (`R:\`), servers (`\\nas\projects`, or only `\\nas`) and folders (`/Volumes/Projects`, `~/Private`). Each one gets a mode:

| Mode | Meaning |
|---|---|
| `block` (default) | The agent does not get in, neither with its file tools nor with a command that names the place |
| `read-only` | Listing, reading, searching and copying out work. Everything else is stopped, also programs that the guard does not know as pure readers |
| `ask` | Claude Code asks you each time. Without a prompt, as in `claude -p`, the call is denied |

A network drive usually has two names, the drive or mount and the server path. **List both.** The guard follows `cd`, variables, wildcards, links and the different spellings on Windows, macOS and Linux. A place in the text of a commit message is fine.

If the settings file is broken and names this guard, every call asks you until the file is repaired. **Read [Limits](#limits) before you rely on it.**

### secret-files

**Stops:** reading `.env` and `.env.*`, private keys (`.key`, `.pem`, `.p12`, `id_rsa` and similar), `.netrc`, `.pypirc`, `.git-credentials`, `credentials.json`, `.envrc`, `*.tfvars`, `*.tfstate`, `secrets.yaml`, and the logins of AWS, Docker, kubectl, GitHub and npm in your home folder, with the file tools or with commands such as `cat`, `Get-Content`, `grep`, `findstr`, `git show` or `python -c`. Also uploading them with `curl`, `scp`, `rsync` and similar.

**Lets through:** using such a file without showing it, for example `source .env`, `node --env-file=.env`, `ssh -i key`, adding a line, `grep -q '^NAME=' .env` and listing only the names with `grep -o '^[A-Z_]*=' .env`. Example files such as `.env.example` and public keys are fine too.

### work-copies

With a `folder` in the settings, `git worktree add` works only in there and in temporary folders, so that copies of a project do not pile up next to it.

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

**Stops:** `git clone`, `git submodule add`, `gh repo clone`, `gh extension install`, installs by name with pip, pipx, uv, npm, pnpm, yarn, bun, cargo, gem and go, package runners such as `npx`, `uvx` and `pnpm dlx`, `claude plugin install`, `claude mcp add`, and downloads that go straight into an interpreter. It also looks into `bash -c "..."`, `cmd /c`, `Start-Process`, `$(...)`, subshells, blocks in PowerShell and heredocs that feed a shell.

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
  "protected-places": {
    "mode": "block",
    "places": ["R:\\", "\\\\nas\\projects", { "path": "/Volumes/Archive", "mode": "read-only" }]
  },
  "secret-files": { "files": ["*.kdbx"], "allowPaths": ["tests/fixtures"] },
  "work-copies": { "folder": "~/worktrees" },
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
| `enabled` | `false` switches a guard off, works for all seven |
| `places` | what `protected-places` guards: full paths, or `{ "path": ..., "mode": ... }`. In JSON every backslash is written twice |
| `mode` of `protected-places` | `"block"` (default), `"read-only"` or `"ask"`, for all places without their own mode |
| `mode` of `secret-files`, `work-copies` | `"block"` (default) or `"ask"` |
| `files` | more secret files by name or path, `*` is allowed |
| `folder` | the one folder for work copies |
| `mode` of `untrusted-code` | `"review"` (default): the agent reviews, then repeats the command with a marker. `"ask"`: Claude Code asks you. Without a prompt, as in `claude -p`, the call is denied |
| `scanCommand` | your scanner, named in the message, to the agent in `review` mode and to you in `ask` mode. The guard does not run it |
| `apps`, `projects` | programs the agent may open or switch to, everywhere or per project folder. Write the name as Windows-MCP gets it, for example `Notepad`, not `notepad.exe`. Upper and lower case do not matter |
| `ignoreServers` | MCP servers that are wrongly taken for Windows-MCP |
| `ignoreRepos` | repositories without the freshness check |
| `allowPaths` | parts of paths that `plain-dash` or `secret-files` leaves alone |

Settings inside a project folder are ignored on purpose. Otherwise a cloned repository could switch the guards off.

**Check your settings:** ask `/agent-guards:setup`, or run `node scripts/doctor.js` in a copy of this repository. It names settings that have no effect, for example after a typo, and tests the guards in that copy. What Claude Code really loaded is shown by `/hooks` in a session.

## Limits

### protected-places is no lock

It reads the call of the agent. It cannot see what happens after a program has started. So these still reach a protected place:

- **Programs that open files by themselves:** a Blender, After Effects or Office file with links to the server, a script that has the path inside, a build tool with a config file, an MCP server that gets no path in its call.
- **Paths that are put together:** strings joined or encoded inside a script, a path read from a file.
- **Other ways to the same data:** another drive letter, mount, computer name or IP address that you did not list (a short name such as `nas` when you listed `nas.example.lan`), short 8.3 names, `ssh`, `ftp://` or `rsync://` to the server, a wildcard that runs through a link, search indexes such as Spotlight.
- **Names only:** `echo R:/folder/*` can still list file names.
- **What was set up before:** shell aliases, functions in your profile, a program that is already running.

In `read-only` places the guard sometimes stops too much. In PowerShell a variable that held files from there once counts as part of the place until the end of the command, even after you gave it another value. Copying a file from there through a variable is stopped in many spellings. Another variable name, or the full path instead of a variable, mostly helps.

What really protects: access rights on the server, a separate account for the agent without those rights, a drive that is not connected while the agent works, and a backup. Use this guard as a second layer against mistakes. An agent that sets the guards up for you must tell you this before you choose, the setup skill is written that way.

### The other guards

- **secret-files:** a recursive search such as `grep -r` over a folder that also contains such a file, copying the file first and reading the copy, archives, `printenv`, editors, commands inside `su -c` or a container, variables that were already loaded, programs that print their settings, `copy .env con` and `for /f` in cmd, and MCP tools. Editing `.env` through a shell command is not stopped. It knows common names only, add your own under `files`.
- **work-copies:** plain copies and clones, targets that are only a variable, and work copies that Claude Code creates by itself.
- **untrusted-code:** a download that is saved first and started later, commands and downloads in variables, aliases, scripts and `xargs`, text that `echo` or another program pipes into a shell, `case` inside a quoted `$(...)`, system package managers (brew, apt, winget), `Install-Module` in PowerShell, Docker images, editor extensions, `git pull`, and what a dependency of your own project does. In `review` mode the agent can set the marker without a review.
- **desktop-control:** clicking and typing into a terminal that is already open. Close terminals and stay at the screen. Other desktop control servers are not covered.
- **plain-dash:** text written through shell commands, and the agent's chat replies.
- **repo-freshness:** changes that arrive on the remote during a session.
- **repo-freshness** also uses the Git settings of the repository, as every `git fetch` does. Do not open a folder whose `.git` directory came from someone else.
- **All:** the agent can edit the settings file if you let it write there. You can list `~/.claude/agent-guards.json` as a `read-only` place, then you change it by hand. Guards that read shell commands deny a command that is too long to check. Claude Code itself skips any guard that takes longer than 10 seconds.
- **Translations:** an AI model wrote the German and Spanish README. No native speaker has checked them yet. If they differ, the English text counts.

### Tested with

Automated tests run with `node --test`. Used on macOS and Windows in an earlier private version. The automated tests of this version pass on macOS, Windows and Linux. On macOS, installation, removal, the first four guards and the prompt of `"mode": "ask"` were also tried in real Claude Code sessions. The desktop guard ran there against a stand-in server, not against the real Windows-MCP. `protected-places` and `secret-files` were tried in real sessions on macOS with local folders. On Windows 11 with PowerShell 5.1, `protected-places`, `secret-files` and `untrusted-code` were tried in real sessions with a mapped network drive that led to the same computer, not with a server of its own. PowerShell 7 and `"mode": "ask"` on Windows were not tried. The guards also judged about 80,000 commands from earlier sessions, to find false alarms, but only about 250 of them came from PowerShell. Codex and other agents are not supported.

**If you scan this repository:** pattern-based scanners report it as dangerous, because the tests and this README contain the commands that the guards stop.

## Related projects

- [cc-safety-net](https://github.com/kenryu42/cc-safety-net) stops destructive commands, which these guards do only inside protected places
- [sigil](https://github.com/NOMARJ/sigil) and [golden-thread](https://github.com/shaven/golden-thread) scan what is about to be installed
- [attach-guard](https://github.com/attach-dev/attach-guard) scores packages before installation

## Contributing

Issues with a command that is wrongly stopped or wrongly let through are the most useful. This is a free side project without a promise of support. For security problems see [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE). Not affiliated with Anthropic or Windows-MCP. Claude is a trademark of Anthropic.
