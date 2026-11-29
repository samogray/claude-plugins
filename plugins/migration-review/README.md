# migration-review

Claude Code plugin that reviews SQL migrations (Drizzle, Supabase, plain Postgres) before
merge. It finds data loss, long locks, breaking renames, new public tables without RLS and
edited migrations. It is read-only: no file edits, no database access.

Contents:

- `commands/migration-review.md`: `/migration-review:migration-review [--base <ref>]`, a local review
- `skills/migration-review/`: the rules and the JSON schema of the answer
- `sdk/`: a TypeScript Agent SDK script for CI. Static rules run first and need no API key

Install:

```text
/plugin marketplace add samogray/claude-plugins
/plugin install migration-review@samogray-plugins
```

CI setup, options and limits: see the [repository README](../../README.md#migration-review).
