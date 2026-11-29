---
name: release-notes
description: Write release notes and Keep a Changelog entries from git history (commits between the last tag and HEAD). Use when the user asks for release notes, a changelog entry, "what's new" text, a version bump suggestion, or to prepare a release; also for "реліз", "release note", "що нового", "оновити CHANGELOG".
---

# Release notes

Turn raw git history into release notes that users can read. Work in **suggest mode**:
edit files in the working tree only. Never run `git commit`, `git push`, `git tag`,
or anything else that changes git history or a remote. The person reviews the diff
and opens the PR.

## 1. Find the range

```bash
git describe --tags --abbrev=0            # last tag, e.g. v1.4.0
git log --no-merges --format='%h %s%n%b---' v1.4.0..HEAD
```

If there is no tag, use the whole history (`git log --no-merges`). If the range is
empty, stop and say there is nothing to release.

## 2. Classify every commit

Every commit in the range must end up in exactly one place: a change entry or the
skipped list. Use the Conventional Commits prefix when it exists, and read the
commit body or `git show --stat <sha>` when the subject is unclear.

| Commit                                   | Section        |
| ---------------------------------------- | -------------- |
| `feat:`                                  | **Added**      |
| `fix:`                                   | **Fixed**      |
| `perf:`, `refactor:` with visible effect | **Changed**    |
| `feat!:`, `BREAKING CHANGE:` in body     | breaking, plus its own section |
| removal of a feature or endpoint         | **Removed**    |
| deprecation notice                       | **Deprecated** |
| dependency or code fix for a CVE, auth   | **Security**   |
| `chore:`, `ci:`, `build:`, `test:`, `docs:` (internal), `style:` | skipped, with a reason |

## 3. Pick the version

Follow SemVer from the last tag: breaking change → major (or minor while `0.x`),
any `feat` → minor, otherwise patch. If the person gave a version, use theirs.

## 4. Write for users

- One line per change, in plain language, starting with a verb: "Add dark theme toggle".
- Say what the user gets, not how the code changed. No file names, no function names.
- Merge several commits about the same thing into one entry and list all their SHAs.
- Keep the project's language. For a bilingual project, ask which language, or write
  the main language first.

## 5. Output

The structured shape is in
[references/release-notes.schema.json](references/release-notes.schema.json).
Render it into the changelog (default `docs/CHANGELOG.md`, else `CHANGELOG.md`) in
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format, newest version on top,
right under `## [Unreleased]` if that heading exists:

```markdown
## [1.5.0] - 2026-11-29

Short summary for users.

### ⚠ Breaking changes

- Rename `--out` flag to `--output`.

### Added

- Add dark theme toggle (a1b2c3d, d4e5f6a)

### Fixed

- Fix login redirect loop on Safari (0f1e2d3)
```

If `## [Unreleased]` already has entries (written by hand during development), move
them into the new version section, merge them with the entries from the commits (no
duplicates: one entry per change), and leave `## [Unreleased]` empty.

If the file ends with a list of link references (`[1.0.0]: https://...`), add one for
the new version on top of that list, pointing to the tag's release page:
`[1.5.0]: https://github.com/<owner>/<repo>/releases/tag/v1.5.0`. Never point it at
`commits/main`. If the file has no link list, do not add one.

Only these `###` headings are allowed: Breaking changes, Added, Changed, Deprecated,
Removed, Fixed, Security. Leave out empty sections. If the file does not exist,
create it with a `# Changelog` title first.

When done, show the person the diff (`git diff -- docs/CHANGELOG.md`) and remind them
it is a suggestion: they commit and tag it themselves.
