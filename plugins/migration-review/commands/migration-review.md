---
description: Review the SQL migrations changed on this branch for data loss, locks and missing RLS (read-only, no database access)
argument-hint: "[--base <ref>]"
allowed-tools: Bash(git diff:*), Bash(git show:*), Bash(git log:*), Bash(git ls-tree:*), Bash(git merge-base:*), Bash(git rev-parse:*), Read, Glob, Grep
---

Review the SQL migrations that this branch adds or changes.

Arguments: `$ARGUMENTS`

- `--base <ref>` sets the base. Default: `origin/main`, else `main`.

Context:

- Current branch: !`git rev-parse --abbrev-ref HEAD`
- Changed SQL files: !`git diff --name-status origin/main...HEAD -- '*.sql' 2>/dev/null | head -50`

Steps:

1. Use the **migration-review** skill and follow it.
2. Check every static rule and every context check for each changed migration.
3. Report a table per file: severity, line, rule, finding, what to do.
4. End with the rollback notes for each file and one verdict:
   `safe`, `needs-attention` or `blocking`.

Do not edit files. Do not connect to a database. Do not run migration commands.
