# Changelog

## 0.1.0 (unreleased)

First public version with the guards `plain-dash`, `untrusted-code`, `desktop-control` and `repo-freshness`, a doctor script and a setup skill.

`untrusted-code` reads heredocs, comments and arithmetic in one pass with the rest of the command. It finds the program of an interpreter by position, notices `npx --registry`, and follows `cd` separately in subshells, substitutions and heredocs.
