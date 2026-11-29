# claude-plugins

A Claude Code plugin marketplace by [@samogray](https://github.com/samogray).

| Plugin                                       | What it does                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------ |
| [`release-notes`](plugins/release-notes)     | Release notes and CHANGELOG entries from git history, in suggest mode    |
| [`migration-review`](plugins/migration-review) | Review SQL migrations for data loss, locks and missing RLS, locally and in CI |
| [`ci-triage`](plugins/ci-triage)             | Explain why CI failed: root cause, file and line, and the fix            |

More plugins will be added to `plugins/` and listed in `.claude-plugin/marketplace.json`.

---

## Purpose

Writing release notes for every release of a SaaS product is slow and easy to get
wrong: someone reads `git log` by hand, forgets a fix, mixes internal chores with
user-facing changes, and the CHANGELOG drifts from the real history. The
`release-notes` plugin reads the commits since the last tag, groups them into
Keep a Changelog sections in plain user language, checks that no commit is lost,
and leaves the result as an uncommitted change for review, so a release note takes
minutes and never ships without a human looking at it.

## Install

In a Claude Code session:

```text
/plugin marketplace add samogray/claude-plugins
/plugin install release-notes@samogray-plugins
```

From a terminal, instead of the second command:

```bash
claude plugin install release-notes@samogray-plugins
```

Local check before publishing (from a clone of this repo):

```bash
claude plugin validate ./plugins/release-notes   # the plugin
claude plugin validate .                          # the marketplace
claude --plugin-dir ./plugins/release-notes       # run Claude Code with the local plugin
```

## Commands

| Command                                                   | What it does                                                                                                   |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `/release-notes:release-notes [version] [--from <tag>] [--changelog <path>]` | Drafts notes for `<last tag>..HEAD`, edits the changelog, asks the `changelog-reviewer` agent to check it, shows the diff. Never commits or pushes. |
| `/release-notes:release-pr [version] [--from <tag>] [--changelog <path>] [--base <branch>]` | One step to a release PR: creates `release/vX.Y.Z` from the base branch, writes and reviews the section, adds the tag link, runs the project's `format` script, commits only the changelog, pushes the branch and opens the PR with the notes as its body. Never tags, merges or pushes the base branch. |

Examples:

```text
/release-notes:release-notes                       # range from last tag, version by SemVer
/release-notes:release-notes 2.0.0                 # force the version
/release-notes:release-notes --from v1.3.0         # custom start of range
/release-notes:release-notes 1.4.1 --changelog CHANGELOG.md
```

```text
/release-notes:release-pr                          # version by SemVer, PR into the default branch
/release-notes:release-pr 0.2.0                    # PR "Release v0.2.0" from release/v0.2.0
/release-notes:release-pr 1.0.0 --base develop
```

`/release-notes:release-notes` can only run read-only git commands (`git log`, `git show`, `git describe`,
`git diff`, `git status`) plus file edits; `git commit`, `git push` and `git tag` are not
in its `allowed-tools`. `/release-notes:release-pr` can also `git commit`, push only a `release/*` branch
and run `gh pr create`; `git tag`, `gh pr merge` and pushes to other branches are not in
its `allowed-tools`.

## Skills

| Skill           | Triggers                                                                                                                                                       | What it knows                                                                                                                                      |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `release-notes` | "release notes", "changelog entry", "what's new", "prepare a release", "bump the version", "оновити CHANGELOG", "що нового", "реліз" | Range detection, Conventional Commits → Keep a Changelog mapping, SemVer bump rules, user-facing wording, the [JSON schema](plugins/release-notes/skills/release-notes/references/release-notes.schema.json) of a release |

Extra component, an **agent**:

| Agent                | When it is used                                                       | Tools (read-only)                                    |
| -------------------- | --------------------------------------------------------------------- | ---------------------------------------------------- |
| `changelog-reviewer` | After a draft, called by the command or by you ("review my changelog") | `Read`, `Grep`, `Glob`, `git log/show/describe/diff` |

It reports missing commits, wrong SHAs, missed breaking changes, a wrong SemVer bump and
unclear wording.

## Hooks

| Hook             | Event         | Matcher                     | Condition                                                         | Effect                                                                                                                                |
| ---------------- | ------------- | --------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `lint-changelog` | `PostToolUse` | `Edit\|MultiEdit\|Write`    | The edited file name matches `CHANGELOG*.md` (any folder); other files are ignored | Checks Keep a Changelog format: `# Changelog` title, `## [x.y.z] - YYYY-MM-DD` headings, newest first, no duplicate versions, only allowed `###` sections. On a problem it exits with code 2, so Claude sees the errors and fixes the file. |

The same lint runs inside the SDK script before it writes the file.

---

## SDK script: release notes pipeline

[`plugins/release-notes/sdk/src/release-notes.ts`](plugins/release-notes/sdk/src/release-notes.ts)
runs Claude Code through `@anthropic-ai/claude-agent-sdk` (TypeScript) without a chat:

1. Finds the range `<last tag>..HEAD` and lists the commits.
2. Calls `query()` with read-only tools (`Bash(git log:*)`, `Bash(git show:*)`, `Read`, ...),
   `permissionMode: "dontAsk"`, **`maxTurns: 8`** (allowed 6 to 12, anything else is
   rejected), and `outputFormat: { type: "json_schema", schema }`.
3. Validates the answer again with Ajv against the same schema and checks **commit
   coverage**: every commit must be in a change or in `skipped_commits`, and every SHA
   must be in the range.
4. Renders the section, lints it, and edits `docs/CHANGELOG.md` in the working tree.
   **Suggest mode:** no commit, no tag, no push.

```bash
cd plugins/release-notes/sdk && npm ci
# local auth: `claude auth login` (Pro/Max/Team) or ANTHROPIC_API_KEY in your shell env
npm run release-notes -- --repo ~/projects/ai-blog --changelog docs/CHANGELOG.md --max-turns 8

# the suggestion
cd ~/projects/ai-blog
git diff > release.patch
/path/to/claude-plugins/scripts/check-patch.sh release.patch   # git apply in a fresh worktree
```

Options: `--from`, `--to`, `--version`, `--date`, `--lang uk`, `--model`, `--dry-run`,
`--input-json <file>` (replay without Claude), `--notes-out <file>` (GitHub Release body). Run with `--help` for all.
Output: JSON on stdout, logs on stderr. Exit codes: `0` ok, `1` error,
`2` schema validation failed, `3` commit coverage failed, `4` nothing to release.

### CI (GitHub Actions)

[`.github/workflows/release-notes.yml`](.github/workflows/release-notes.yml) runs the script
with `ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}` (GitHub Secrets only, never in
YAML, `.env` or code), builds `release.patch`, proves it applies in a separate worktree,
and uploads it as an artifact. The job has `contents: read`, so it cannot push.

Use it from another project:

```yaml
jobs:
  notes:
    uses: samogray/claude-plugins/.github/workflows/release-notes.yml@main
    with:
      changelog: docs/CHANGELOG.md
    secrets:
      ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

### Release on tag (automatic)

[`.github/workflows/release-on-tag.yml`](.github/workflows/release-on-tag.yml) runs when you
push a tag `vX.Y.Z` (or `vX.Y.Z-pre`):

| Job         | Token                              | What it does                                                                        |
| ----------- | ---------------------------------- | ----------------------------------------------------------------------------------- |
| `generate`  | `contents: read` + Anthropic key   | Drafts notes for `<previous tag>..<tag>`, runs all checks, uploads the notes        |
| `publish`   | `contents: write`, no Anthropic key | Creates the GitHub Release with the notes, or updates it if it exists              |
| `changelog` | `contents: write`, `pull-requests: write` | Opens a PR `docs: changelog for vX.Y.Z`. CI does not push to the default branch |

```bash
git tag v1.2.0 && git push origin v1.2.0
```

To build the release again, run the workflow by hand with the tag name.

Use it from another project:

```yaml
on:
  push:
    tags: ["v*.*.*"]
jobs:
  release:
    uses: samogray/claude-plugins/.github/workflows/release-on-tag.yml@main
    permissions: { contents: write, pull-requests: write }
    with:
      changelog: docs/CHANGELOG.md
    secrets:
      ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

Setup in the repository settings:

1. Add the secret `ANTHROPIC_API_KEY`.
2. Turn on "Allow GitHub Actions to create and approve pull requests" (Settings → Actions → General).

Limits:

- If the changelog at the tag already has this version (a merged release PR), the workflow
  publishes that section as is: no Claude call and no changelog PR.
- A PR opened with `GITHUB_TOKEN` does not start other workflows. Close and open the PR again to run CI on it.

### Release PR flow (recommended)

The full release with one command and one merge:

1. `/release-notes:release-pr 0.2.0` in Claude Code opens the PR `Release v0.2.0` with the
   changelog section.
2. You review and merge the PR (merge, squash or rebase, any is fine).
3. [`.github/workflows/release-on-merge.yml`](.github/workflows/release-on-merge.yml) sees a
   merged `release/vX.Y.Z` branch, creates the tag `v0.2.0` on the merge commit and the
   GitHub Release with the section from the changelog. No API key is needed for this step.

Use it from another project (`.github/workflows/release-on-merge.yml` there):

```yaml
on:
  pull_request:
    types: [closed]
jobs:
  release:
    if: github.event.pull_request.merged && startsWith(github.event.pull_request.head.ref, 'release/v')
    uses: samogray/claude-plugins/.github/workflows/release-on-merge.yml@main
    permissions: { contents: write }
    with:
      changelog: docs/CHANGELOG.md
```

A tag created with `GITHUB_TOKEN` does not start other workflows, so `release-on-tag` does
not run again for it. A tag you push by hand still uses `release-on-tag`.

### Acceptance checks

| Check                 | Where                                                                                                                             |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Schema validation     | `outputFormat: json_schema` in the SDK call + `validateAgainstSchema()` (Ajv) after it; exit code 2 on failure                    |
| Manual apply works    | Only the working tree changes; `scripts/check-patch.sh` and `test/patch.test.ts` run `git apply` in another worktree              |
| `--max-turns` capped  | `maxTurns: args.maxTurns`, default 8, `parseArgs` rejects values outside 6 to 12                                                  |
| Secrets via env       | `ANTHROPIC_API_KEY` from env / GitHub Secrets; `.env` is in `.gitignore`; locally `claude auth login` works too                    |

Offline tests (no API key needed): `cd plugins/release-notes/sdk && npm test`.

---

## migration-review

Finds migration risks that tests do not catch. Read-only: no file edits, no database
access, no migration commands.

```text
/plugin install migration-review@samogray-plugins
/migration-review:migration-review                 # migrations changed against origin/main
/migration-review:migration-review --base develop
```

### How it works

1. Lists the `.sql` files changed between the merge-base of `--base` and `--head`.
   Default globs: `**/drizzle/**/*.sql`, `**/migrations/**/*.sql`.
2. Runs the **static rules**. They need no API key and run even if Claude fails.
3. Runs Claude with read-only tools (`git diff/show/log`, `Read`, `Grep`, `Glob`) and
   `outputFormat: json_schema`. Claude adds context findings (a dropped column that the
   code still uses, a missing expand/contract step, lock risks) and rollback notes.
4. Computes the verdict from all findings: `blocking`, `needs-attention` or `safe`.

| Static rule                    | Severity |
| ------------------------------ | -------- |
| `edited-applied-migration`     | blocker  |
| `drop-table`, `drop-column`, `truncate` | blocker |
| `table-without-rls` (new table in `public`, Supabase) | blocker |
| `alter-column-type`, `rename`, `set-not-null`, `add-not-null-without-default` | warning |
| `drop-other`, `permissive-rls-policy`, `journal-mismatch` (Drizzle) | warning |
| `index-without-concurrently` (existing tables only) | info |

The rules check only new files (`A`). A changed base migration gets
`edited-applied-migration`, and its old SQL is not checked again.

### CI

```yaml
on:
  pull_request:
    paths: ["**/drizzle/**", "**/migrations/**"]
jobs:
  migrations:
    uses: samogray/claude-plugins/.github/workflows/migration-review.yml@main
    permissions: { contents: read, pull-requests: write }
    with:
      fail-on: blocker   # none (default) | blocker | warning
      # globs: "db/migrations/*.sql"
      # rls: false       # not a Supabase project
    secrets:
      ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

| Job       | Token                               | What it does                                        |
| --------- | ----------------------------------- | --------------------------------------------------- |
| `review`  | `contents: read` + Anthropic key    | Builds `report.json` and `comment.md`, applies `fail-on` |
| `comment` | `pull-requests: write`, no key      | Creates or updates one PR comment (`<!-- migration-review -->`) |

Without `ANTHROPIC_API_KEY` (for example, PRs from forks) only the static rules run.
PRs from forks get no comment, only the job summary.

Script: `cd plugins/migration-review/sdk && npm ci && npm run migration-review -- --help`.
Exit codes: `0` ok, `1` error, `5` the verdict reached `--fail-on`.

---

## ci-triage

Explains failed CI jobs in a PR comment. Read-only: no file edits, no re-runs, no pushes.

```text
/plugin install ci-triage@samogray-plugins
/ci-triage:ci-triage               # latest failed run of the current branch
/ci-triage:ci-triage 1234567890    # a run ID
```

### How it works

1. Downloads the logs of the failed jobs in the current run (`actions: read`).
2. Strips ANSI codes and timestamps. Keeps the lines around errors and the end of each log.
   **Redacts** database URLs with passwords, JWTs (Supabase keys), `sk-ant-`, `ghp_`,
   AWS and Slack tokens, and `password=`/`token=` values.
3. Runs Claude with read-only tools. Claude finds the first real error, opens the code,
   and compares it with the diff to set `related_to_diff`.
4. Without Claude (no key or a failure) the comment lists the error lines only.

### CI

Add it as the last job of the workflow that it explains:

```yaml
jobs:
  build: ...
  test: ...
  triage:
    needs: [build, test]
    if: failure()
    uses: samogray/claude-plugins/.github/workflows/ci-triage.yml@main
    permissions: { contents: read, actions: read, pull-requests: write }
    secrets:
      ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

| Job       | Token                                          | What it does                                  |
| --------- | ---------------------------------------------- | --------------------------------------------- |
| `triage`  | `contents: read`, `actions: read` + Anthropic key | Downloads, trims and redacts logs; builds `report.json` and `comment.md` |
| `comment` | `pull-requests: write`, no key                 | Creates or updates one PR comment (`<!-- ci-triage -->`) |

Limits:

- The logs go to the Anthropic API after redaction. Redaction is pattern-based, so do not
  print secrets in CI logs.
- `if: failure()` runs it only inside the same workflow. It does not see other workflows.
- When CI passes later, the old comment stays. It shows the head commit it explains.

Script: `cd plugins/ci-triage/sdk && npm ci && npm run ci-triage -- --help`.
Locally: `gh run view <id> --log-failed > logs/run.log`, then `--logs-dir logs`.
Exit codes: `0` ok, `1` error, `4` no failed job logs.

## License

MIT
