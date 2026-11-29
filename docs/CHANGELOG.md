# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-11-29

Two new plugins for CI: `migration-review` checks SQL migrations before merge, and `ci-triage` explains failed CI jobs. Both run locally and as reusable GitHub Actions workflows.

### Added

- Add the `migration-review` plugin. It reviews SQL migrations for data loss, locks and missing RLS with static rules and a read-only Claude review, and has a reusable CI workflow. (00515db)
- Add the `ci-triage` plugin. It explains failed CI jobs from trimmed, redacted logs and posts one PR comment from a reusable CI workflow. (00515db)

## [0.2.0] - 2026-11-29

First public release of the `release-notes` plugin. It drafts changelog sections from git history and automates release PRs, tags and GitHub Releases.

### Added

- Add the `release-notes` plugin and marketplace with a `/release-notes:release-notes` command, a skill, a changelog reviewer agent, a changelog lint hook and a CI workflow. (80bd3ae)
- Add the `release-on-tag` workflow. A new `vX.Y.Z` tag creates a GitHub Release with the notes and opens a changelog PR. (de5447f)
- Add the `--notes-out` option to the SDK script. It writes the GitHub Release body. (de5447f)
- Add the `/release-notes:release-pr` command. It opens a release PR with the changelog section in one step. (bece520)
- Add the `release-on-merge` workflow. Merging a `release/vX.Y.Z` PR creates the tag and the GitHub Release from the changelog. (bece520)

### Fixed

- Fix `[Unreleased]` entries being left out of the new release section. They now move into it without duplicates. (97e6de5)
- Fix the new section going below the link list at the end of a changelog. (bece520)
- Fix `release-on-tag` failing when the changelog already has the version. It now publishes that section. (bece520)
- Fix empty release notes when `--to` is a tag. The range now starts at the previous tag. (de5447f)
