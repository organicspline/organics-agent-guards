---
name: setup
description: Set up, adjust or check the Organics Agent Guards with the user.
disable-model-invocation: true
---

# Set up the agent guards

The plugin root is two folders above this file. The settings live in `~/.claude/agent-guards.json`. Every setting is described in the README section "Settings".

1. **Read the limits.** Read the section "Limits" in `<plugin root>/README.md`, all of it. You have to explain it in step 3. Done when you can say in your own words what `protected-places` does not see.
2. **Look.** Run `node <plugin root>/scripts/doctor.js` and read the settings file if there is one. Find out:
   - the operating system, and whether an MCP server named `windows-mcp` is registered (`claude mcp list`, and `.mcp.json` in the project)
   - which network drives are connected: `net use` on Windows, `mount` on macOS, `findmnt -t cifs,nfs,nfs4,smb3,fuse.sshfs` on Linux. Note the drive or mount and the server path of each one. Only list them, do not open them.
   - whether the user already has hooks for the same purpose in `~/.claude/settings.json`
   Done when you can name the state of all seven guards and the connected network drives.
3. **Say what protected-places cannot do.** Before any question about places, tell the user in their language, in full and not as a footnote:
   - It reads your calls. It does not see what a script or an application opens by itself, for example a Blender file with links to the server.
   - It knows only the names that are listed. Another drive letter, mount or IP address leads past it.
   - A real lock is only the access rights on the server, or an account for the agent without them. A backup is needed anyway.
   Then ask whether they want the guard as a second layer under these conditions. Done when the user has answered this. Do not take silence or "just set it up" as an answer.
4. **Ask what to protect.** Only after a yes in step 3. Show the network drives you found and ask which of them, and which other folders, should be protected, and how: `block` (stay out), `read-only` (look and copy out) or `ask` (ask every time). For a network drive, list both names, the drive or mount and the server path. Suggest nothing as protected that the user did not name or confirm.
5. **Propose the rest.** Show a short table: guard, what it would mean for this user, your recommendation. Recommend switching off what does not fit, for example `plain-dash` for people who use typographic dashes. Name these choices explicitly:
   - `secret-files`: on by default. `ask` if the user wants to allow single cases.
   - `untrusted-code`: `review` lets the agent continue by itself after its review, `ask` leaves every decision to the user.
   - `work-copies`: only if the user wants one folder for work copies. Ask for the folder.
   - `desktop-control`: which programs the agent may open, only if Windows-MCP is in use.
   Done when the user has answered.
6. **Confirm.** Show the exact JSON you will write, and the old content if the file exists. Done when the user has said yes to this text.
7. **Write.** Copy an existing settings file to `agent-guards.json.bak` first, then write the confirmed JSON and nothing else. If the settings file itself is protected, give the user the text instead.
8. **Check.** Run the doctor again and report its output as it is, including failures and the note about protected places. Mention that `/hooks` shows whether Claude Code loaded the plugin, and that `/plugin` switches it off or removes it.
