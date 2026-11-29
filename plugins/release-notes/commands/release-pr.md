---
description: Open a release PR with the new CHANGELOG section (branch, notes, format, commit, push, gh pr create). Never tags or merges.
argument-hint: "[version] [--from <tag>] [--changelog <path>] [--base <branch>]"
allowed-tools: Bash(git log:*), Bash(git describe:*), Bash(git tag --list:*), Bash(git show:*), Bash(git diff:*), Bash(git status:*), Bash(git rev-parse:*), Bash(git remote get-url:*), Bash(git fetch:*), Bash(git switch:*), Bash(git add:*), Bash(git commit:*), Bash(git push -u origin release/*), Bash(gh auth status:*), Bash(gh repo view:*), Bash(gh pr list:*), Bash(gh pr create:*), Bash(pnpm format:*), Bash(pnpm run format:*), Bash(npm run format:*), Bash(yarn format:*), Read, Glob, Grep, Edit, Write, Task
---

Open a release pull request that already contains the changelog section.
This is the one-step version of `/release-notes:release-notes`: it also creates the
branch, commits the changelog, pushes the branch and opens the PR.

Arguments: `$ARGUMENTS`

- A bare version such as `1.5.0` (or `v1.5.0`) is the version. Without one, choose it by SemVer.
- `--from <tag>`: start of the range. Default: last tag (`git describe --tags --abbrev=0`).
- `--changelog <path>`: default `docs/CHANGELOG.md`, else `CHANGELOG.md`.
- `--base <branch>`: target branch. Default: the repo's default branch.

Context:

- Current branch: !`git rev-parse --abbrev-ref HEAD`
- Working tree: !`git status --short | head -20`
- Last tag: !`git describe --tags --abbrev=0 2>/dev/null || echo "(no tags)"`
- Remote: !`git remote get-url origin 2>/dev/null || echo "(no origin)"`
- Default branch: !`gh repo view --json defaultBranchRef --jq .defaultBranchRef.name 2>/dev/null || echo "(gh not signed in)"`

## Steps

Stop and explain at the first failed check. Do not try to fix the repo state yourself.

1. **Checks.** The working tree must be clean. `gh auth status` must pass. No open PR
   from `release/v<version>` may exist (`gh pr list --head release/v<version>`).
2. **Branch.** `git fetch origin`, then
   `git switch -c release/v<version> origin/<base>`. If the version is not known yet,
   find it first with the **release-notes** skill (step 3) on `origin/<base>`, then
   create the branch.
3. **Notes.** Use the **release-notes** skill: range, classify every commit, version,
   wording. Edit only the changelog file. Entries already under `## [Unreleased]` move
   into the new version (the skill explains how).
4. **Tag link.** If the changelog has link references at the bottom
   (`[1.0.0]: https://...`), add `[<version>]: <repo url>/releases/tag/v<version>` on top
   of that list. Take the repo URL from `gh repo view --json url --jq .url`. Do not add a
   link list if the file has none.
5. **Review.** Give the draft to the **changelog-reviewer** agent. Apply its fixes for
   missing commits and wording. Check any claim it makes against the commit diff
   (`git show <sha>`) before you apply it.
6. **Format.** If `package.json` has a `format` script, run it with the project's
   package manager (`pnpm-lock.yaml` → `pnpm format`, `yarn.lock` → `yarn format`,
   else `npm run format`). After that, `git status --short` must list only the
   changelog. If other files changed, stop and tell the person.
7. **Commit.** `git add -- <changelog>` and
   `git commit -m "docs: changelog for v<version>"`. Follow the commit message rules in
   the project's CLAUDE.md if it has any.
8. **Push.** `git push -u origin release/v<version>`. Never push the base branch and
   never use `--force`.
9. **PR.** `gh pr create --base <base> --head release/v<version> --title "Release v<version>"`
   with a body made of:
   - the new changelog section without its `## [x.y.z]` heading,
   - a line: "Merge this PR, then tag the merge commit: `v<version>`. With the
     `release-on-merge` workflow the tag and the GitHub Release are created
     automatically."
   Use the PR template of the repo if it has one and put the notes in it.
10. **Report.** Give the PR URL, the version, the commit SHA and the list of skipped
    commits. Say that nothing was tagged or merged.

Never run `git tag`, `git merge`, `gh pr merge`, `git reset`, or push to the base
branch. The tag goes on the merge commit after the PR is merged, so a squash merge
cannot leave the tag outside the base branch.
