# ci-triage

Claude Code plugin that explains why CI failed: the first real error, the file and line,
whether the change caused it (or CI, a flaky test, an upstream change), and the fix.
It is read-only: no file edits, no re-runs, no pushes.

Contents:

- `commands/ci-triage.md`: `/ci-triage:ci-triage [run-id]`, a local triage with `gh`
- `skills/ci-triage/`: the triage rules and the JSON schema of the answer
- `sdk/`: a TypeScript Agent SDK script for CI. It trims and redacts the logs first

Install:

```text
/plugin marketplace add samogray/claude-plugins
/plugin install ci-triage@samogray-plugins
```

CI setup, options and limits: see the [repository README](../../README.md#ci-triage).
