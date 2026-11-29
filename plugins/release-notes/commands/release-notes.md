---
description: Draft release notes for commits since the last tag and add them to the CHANGELOG (suggest mode, no commit or push)
argument-hint: "[version] [--from <tag>] [--changelog <path>]"
allowed-tools: Bash(git log:*), Bash(git describe:*), Bash(git tag --list:*), Bash(git show:*), Bash(git diff:*), Bash(git status:*), Bash(git rev-parse:*), Read, Glob, Grep, Edit, Write, Task
---

Draft release notes for this repository and add them to the changelog as an
uncommitted suggestion.

Arguments: `$ARGUMENTS`

- A bare version such as `1.5.0` is the version to use. Without one, suggest it by SemVer.
- `--from <tag>` sets the start of the range. Default: `git describe --tags --abbrev=0`.
- `--changelog <path>` sets the file. Default: `docs/CHANGELOG.md`, else `CHANGELOG.md`.

Context:

- Last tag: !`git describe --tags --abbrev=0 2>/dev/null || echo "(no tags)"`
- Working tree: !`git status --short | head -20`

Steps:

1. Use the **release-notes** skill and follow it: find the range, classify every
   commit, choose the version, write the entries.
2. Edit the changelog file. Do not touch any other file.
3. Hand the draft to the **changelog-reviewer** agent and apply its fixes for
   missing commits or unclear wording.
4. Show `git diff --stat` and the new section. End with the next steps for the
   person: review, `git commit`, `git tag v<version>`, open the PR.

Never run `git commit`, `git push`, `git tag <name>`, `git reset` or `git checkout`.
This command only suggests changes in the working tree.
