# Changelog

## 0.2.1 (unreleased)

Closes gaps on Windows. **Update if you use PowerShell or cmd:** with 0.2.0, some everyday spellings got past the guards, among them deleting a file in a `read-only` place.

- PowerShell: assignments in all common spellings (`$d='X:\'`, `[string]$d = ...`, `$d += ...`, `Set-Variable`), `cd` and variables inside `{ ... }`, and commands behind `$result =` are followed, by every guard.
- `untrusted-code` looks into PowerShell blocks, `cmd /c` and `Start-Process`.
- `secret-files` knows `findstr`, `switch -File`, `fc` and `certutil`.
- `protected-places` knows `/proc/cygdrive/x`.
- Fewer false alarms: a folder that is named like a protected drive (`C:/x`), `cmd /c type` and reading inside `if`, `try` and `foreach` in a `read-only` place.

## 0.2.0 (2026-12-28)

Three new guards. Two of them do nothing until you set them up, `secret-files` is on right after the update.

- `protected-places` keeps the agent out of network drives, servers and folders that you list, fully, for changes only, or with a question each time. It is no lock: read "Limits" in the README before you rely on it.
- `secret-files` stops calls that show the agent the content of `.env` files, private keys and stored logins, or send them away. Switch it off with `"secret-files": { "enabled": false }`.
- `work-copies` keeps `git worktree add` in one folder.
- A command that is too long to check is denied, also by `untrusted-code`. Before, such a command could take so long that Claude Code skipped the guard.
- The setup skill explains the limits first and looks for network drives. The doctor tests the new guards and lists what is protected.

## 0.1.0 (2026-12-28)

First public version with the guards `plain-dash`, `untrusted-code`, `desktop-control` and `repo-freshness`, a doctor script that also names settings without effect, and a setup skill.
