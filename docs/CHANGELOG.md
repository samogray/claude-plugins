# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Add the `release-on-tag` workflow. A new `vX.Y.Z` tag creates a GitHub Release with the notes and opens a changelog PR.
- Add the `--notes-out` option to the SDK script. It writes the GitHub Release body.
- Add the `/release-notes:release-pr` command. It opens a release PR with the changelog section in one step.
- Add the `release-on-merge` workflow. Merging a `release/vX.Y.Z` PR creates the tag and the GitHub Release from the changelog.

### Fixed

- Fix entries under `[Unreleased]` staying behind or showing up twice. The skill now moves them into the new version.
- Fix the new section going below the link list at the end of a changelog.
- Fix `release-on-tag` failing when the changelog already has the version. It now publishes that section.
- Fix the commit range when `--to` is a tag. The range now starts at the previous tag, not at the same tag.
