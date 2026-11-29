# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Add the `release-on-tag` workflow. A new `vX.Y.Z` tag creates a GitHub Release with the notes and opens a changelog PR.
- Add the `--notes-out` option to the SDK script. It writes the GitHub Release body.

### Fixed

- Fix the commit range when `--to` is a tag. The range now starts at the previous tag, not at the same tag.
