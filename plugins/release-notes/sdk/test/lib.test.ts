import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  checkCommitCoverage,
  insertSection,
  parseArgs,
  renderReleaseBody,
  renderSection,
  validateAgainstSchema,
  type ReleaseNotes,
} from "../src/lib.js";
// @ts-expect-error: plain JS module
import { lintChangelog } from "../../hooks/lint-changelog.mjs";

const schema = JSON.parse(
  readFileSync(new URL("../../skills/release-notes/references/release-notes.schema.json", import.meta.url), "utf8"),
);

const notes: ReleaseNotes = {
  version: "1.1.0",
  date: "2026-11-29",
  summary: "Dark theme and a faster post list.",
  changes: [
    { type: "added", description: "Add dark theme toggle", commits: ["aaaaaaa"] },
    { type: "fixed", description: "Fix login redirect loop", commits: ["bbbbbbbcccc"] },
  ],
  breaking_changes: [],
  skipped_commits: [{ sha: "ddddddd", reason: "CI only" }],
};

test("schema accepts valid notes", () => {
  assert.equal(validateAgainstSchema(schema, notes).ok, true);
});

test("schema rejects bad notes", () => {
  const bad = { ...notes, version: "v1", changes: [{ type: "misc", description: "x", commits: [] }] };
  const r = validateAgainstSchema(schema, bad);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.errors.length >= 3, r.errors.join("\n"));
});

test("coverage finds missing and unknown commits", () => {
  const commits = [
    { sha: "aaaaaaa1111", subject: "feat: dark" },
    { sha: "bbbbbbbcccc22", subject: "fix: login" },
    { sha: "eeeeeee333", subject: "feat: forgotten" },
  ];
  const r = checkCommitCoverage(notes, commits);
  assert.deepEqual(r.missing.map((c) => c.subject), ["feat: forgotten"]);
  assert.deepEqual(r.unknown, ["ddddddd"]);
});

test("render + insert keeps Keep a Changelog order and passes lint", () => {
  const old = "# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-10-01\n\nFirst.\n\n### Added\n\n- Init (1234567)\n";
  const out = insertSection(old, renderSection(notes), notes.version);
  assert.ok(out.indexOf("## [1.1.0]") < out.indexOf("## [1.0.0]"));
  assert.ok(out.indexOf("## [Unreleased]") < out.indexOf("## [1.1.0]"));
  assert.match(out, /### Fixed\n\n- Fix login redirect loop \(bbbbbbb\)/);
  assert.deepEqual(lintChangelog(out), []);
});

test("insert creates a new changelog and refuses duplicates", () => {
  const out = insertSection(null, renderSection(notes), "1.1.0");
  assert.match(out, /^# Changelog/);
  assert.throws(() => insertSection(out, renderSection(notes), "1.1.0"), /already/);
});

test("lint catches wrong order, duplicates and unknown sections", () => {
  const bad = "# Changelog\n\n## [1.0.0] - 2026-01-01\n\n### Misc\n\n## [1.2.0] - 2026-02-01\n\n## [1.0.0] - 2026-01-01\n";
  const problems: string[] = lintChangelog(bad);
  assert.equal(problems.length, 3, problems.join("\n"));
});

test("max turns must be capped 6..12", () => {
  assert.equal(parseArgs([]).maxTurns, 8);
  assert.equal(parseArgs(["--max-turns", "10"]).maxTurns, 10);
  assert.throws(() => parseArgs(["--max-turns", "50"]), /6 to 12/);
  assert.throws(() => parseArgs(["--changelog", "../x.md"]), /inside/);
});

test("release body drops the version heading and keeps the sections", () => {
  const body = renderReleaseBody(notes);
  assert.ok(!body.includes("## [1.1.0]"), body);
  assert.ok(body.startsWith("Dark theme and a faster post list."), body);
  assert.match(body, /### Added\n\n- Add dark theme toggle \(aaaaaaa\)/);
  assert.match(body, /### Fixed/);
});

test("parseArgs reads --notes-out", () => {
  assert.equal(parseArgs(["--notes-out", "notes.md"]).notesOut, "notes.md");
});

test("insert goes above the link reference list", () => {
  const old = "# Changelog\n\n## [Unreleased]\n\n[Unreleased]: https://github.com/o/r/compare/v1.0.0...HEAD\n";
  const out = insertSection(old, renderSection(notes), notes.version);
  assert.ok(out.indexOf("## [1.1.0]") < out.indexOf("[Unreleased]: https"));
});

test("changelog-section extracts one version body", async () => {
  // @ts-expect-error: plain JS module
  const { extractSection } = await import("../../scripts/changelog-section.mjs");
  const text = insertSection(
    "# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-10-01\n\nOld.\n\n[1.1.0]: https://x/releases/tag/v1.1.0\n",
    renderSection(notes),
    "1.1.0",
  );
  const body: string = extractSection(text, "v1.1.0");
  assert.match(body, /^Dark theme and a faster post list\./);
  assert.match(body, /### Fixed/);
  assert.doesNotMatch(body, /Old\.|## \[|releases\/tag/);
  assert.equal(extractSection(text, "9.9.9"), undefined);
});
