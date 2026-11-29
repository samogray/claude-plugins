# release-notes

Claude Code plugin that drafts release notes and Keep a Changelog entries from the git
commits between the last tag and HEAD. It works in suggest mode: it edits the changelog
in your working tree and never commits, tags or pushes, so you review the diff first.

Contents:

- `commands/release-notes.md`: the `/release-notes:release-notes [version]` command
- `skills/release-notes/`: the skill with the rules and the JSON schema
- `agents/changelog-reviewer.md`: a read-only reviewer agent
- `hooks/`: a `PostToolUse` hook that lints `CHANGELOG*.md` after edits
- `sdk/`: a TypeScript Agent SDK script for CI (`--max-turns`, JSON schema, suggest mode)

Install:

```text
/plugin marketplace add samogray/claude-plugins
/plugin install release-notes@samogray-plugins
```

More install options, examples and details: see the [repository README](../../README.md).
