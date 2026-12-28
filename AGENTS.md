# Working on this repository

Seven Claude Code hooks in plain Node, without dependencies. `guards/` holds one file per guard, `guards/lib/` the shared input, settings and shell reader.

If a user asks you to install or configure the guards: README section "Install", then follow `skills/setup/SKILL.md`. Before you set up `protected-places`, read the README section "Limits" and tell the user what the guard cannot do. This is not optional: a user who takes it for a lock is worse off than without it. The rest of this file is for changes to the code.

- Run `node --test` before every commit. Watch a new test fail once before you count it.
- A guard exports `check(event, options)` and returns `null` or `{ decision, reason }`. Reasons are read by an agent: say what is wrong and what to do instead.
- `desktop-control` fails closed, `protected-places` only if the user listed a place, the others fail open. Keep it that way: a broken guard on every shell command would lock the user out.
- `protected-places` must not open a listed server or drive while it judges a call. A drive that does not answer would hold up every command.
- Settings come from the user's own file only, never from the project folder. A cloned repository must not be able to switch a guard off.
- Every change to what is caught or missed also changes the README section "Limits".
- Use the plain hyphen everywhere. Build other dashes from code points in tests.
- No network calls except the `git fetch` in `repo-freshness`.
- README.md is the original. After a change, update README.de.md and README.es.md too, then the comment in their first line: the first 12 characters of `git hash-object README.md`.
