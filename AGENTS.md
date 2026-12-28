# Working on this repository

Four Claude Code hooks in plain Node, without dependencies. `guards/` holds one file per guard, `guards/lib/` the shared input, settings and shell reader.

If a user asks you to install or configure the guards: README section "Install", then follow `skills/setup/SKILL.md`. The rest of this file is for changes to the code.

- Run `node --test` before every commit. Watch a new test fail once before you count it.
- A guard exports `check(event, options)` and returns `null` or `{ decision, reason }`. Reasons are read by an agent: say what is wrong and what to do instead.
- `desktop-control` fails closed, the others fail open. Keep it that way: a broken guard on every shell command would lock the user out.
- Settings come from the user's own file only, never from the project folder. A cloned repository must not be able to switch a guard off.
- Every change to what is caught or missed also changes the README section "Limits".
- Use the plain hyphen everywhere. Build other dashes from code points in tests.
- No network calls except the `git fetch` in `repo-freshness`.
- README.md is the original. After a change, update README.de.md and README.es.md too, then the comment in their first line: the first 12 characters of `git hash-object README.md`.
