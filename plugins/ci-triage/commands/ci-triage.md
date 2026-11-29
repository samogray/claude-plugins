---
description: Find why the last CI run failed - root cause, file and line, whether this branch caused it, and the fix (read-only)
argument-hint: "[run-id]"
allowed-tools: Bash(gh run list:*), Bash(gh run view:*), Bash(gh pr checks:*), Bash(git diff:*), Bash(git log:*), Bash(git show:*), Bash(git rev-parse:*), Bash(git merge-base:*), Read, Glob, Grep
---

Find why CI failed for this branch.

Arguments: `$ARGUMENTS`

- A run ID selects the run. Without one, use the latest failed run of the current branch.

Context:

- Current branch: !`git rev-parse --abbrev-ref HEAD`
- Recent runs: !`gh run list --branch "$(git rev-parse --abbrev-ref HEAD)" --limit 5 2>/dev/null || echo "(gh is not available)"`

Steps:

1. Use the **ci-triage** skill and follow it.
2. Read the failed logs: `gh run view <run-id> --log-failed`. Do not read the full log
   unless the failed log is not enough.
3. Find the first real error for each failed job, open the code, and compare with
   `git diff` against the base branch.
4. Report for each failure: category, root cause, `file:line`, whether this branch caused
   it, the fix, and the confidence. Quote the few log lines that prove it.

Do not re-run jobs, push, or edit files. Do not copy secrets from the logs.
