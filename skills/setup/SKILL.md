---
name: setup
description: Set up, adjust or check the Organics Agent Guards with the user.
disable-model-invocation: true
---

# Set up the agent guards

The plugin root is two folders above this file. The settings live in `~/.claude/agent-guards.json`. Every setting is described in the README section "Settings".

1. **Look.** Run `node <plugin root>/scripts/doctor.js` and read the settings file if there is one. Find out the operating system, whether an MCP server named `windows-mcp` is registered (`claude mcp list`, and `.mcp.json` in the project), and whether the user already has hooks for the same purpose in `~/.claude/settings.json`. Done when you can name the state of all four guards.
2. **Propose.** Show a short table: guard, what it would mean for this user, your recommendation. Recommend switching off what does not fit, for example `plain-dash` for people who use typographic dashes. Name these two choices explicitly:
   - `untrusted-code`: `review` lets the agent continue by itself after its review, `ask` leaves every decision to the user.
   - `desktop-control`: which programs the agent may open, only if Windows-MCP is in use.
   Done when the user has answered.
3. **Confirm.** Show the exact JSON you will write, and the old content if the file exists. Done when the user has said yes to this text.
4. **Write.** Copy an existing settings file to `agent-guards.json.bak` first, then write the confirmed JSON and nothing else.
5. **Check.** Run the doctor again and report its output as it is, including failures. Mention that `/hooks` shows whether Claude Code loaded the plugin, and that `/plugin` switches it off or removes it.
