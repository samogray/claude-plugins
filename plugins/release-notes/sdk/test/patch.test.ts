// End-to-end, offline: run the CLI with a replayed JSON on a throwaway repo,
// then prove the suggestion is a clean patch that applies in another worktree
// and that the script made no commit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/release-notes.ts", import.meta.url));
const tsx = fileURLToPath(new URL("../node_modules/.bin/tsx", import.meta.url));

function sh(cwd: string, cmd: string, ...args: string[]) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();
}

test("suggest mode: edits the working tree only, patch applies cleanly", () => {
  const dir = mkdtempSync(join(tmpdir(), "rn-"));
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "docs"), { recursive: true });
  sh(repo, "git", "init", "-q", "-b", "main");
  sh(repo, "git", "config", "user.email", "test@example.com");
  sh(repo, "git", "config", "user.name", "Test");
  writeFileSync(join(repo, "docs/CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-10-01\n\nFirst release.\n\n### Added\n\n- Initial blog (0000000)\n");
  sh(repo, "git", "add", ".");
  sh(repo, "git", "commit", "-q", "-m", "chore: init");
  sh(repo, "git", "tag", "v1.0.0");
  writeFileSync(join(repo, "a.txt"), "a");
  sh(repo, "git", "add", ".");
  sh(repo, "git", "commit", "-q", "-m", "feat: dark theme");
  writeFileSync(join(repo, "b.txt"), "b");
  sh(repo, "git", "add", ".");
  sh(repo, "git", "commit", "-q", "-m", "ci: cache pnpm");
  const [feat, ci] = sh(repo, "git", "log", "--format=%h", "v1.0.0..HEAD").split("\n").reverse();
  const head = sh(repo, "git", "rev-parse", "HEAD");

  const json = join(dir, "notes.json");
  writeFileSync(json, JSON.stringify({
    version: "1.1.0",
    date: "2026-11-29",
    summary: "Readers can switch to a dark theme.",
    changes: [{ type: "added", description: "Add dark theme", commits: [feat] }],
    breaking_changes: [],
    skipped_commits: [{ sha: ci, reason: "CI only" }],
  }));

  const run = spawnSync(tsx, [cli, "--repo", repo, "--input-json", json], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).version, "1.1.0");

  // No commit, no tag: HEAD unchanged, only the changelog is modified.
  assert.equal(sh(repo, "git", "rev-parse", "HEAD"), head);
  assert.equal(sh(repo, "git", "tag", "--list"), "v1.0.0");
  assert.equal(sh(repo, "git", "status", "--porcelain"), "M docs/CHANGELOG.md");

  // git diff > release.patch && git apply release.patch in another worktree
  const patch = join(dir, "release.patch");
  writeFileSync(patch, sh(repo, "git", "diff") + "\n");
  const wt = join(dir, "wt");
  sh(repo, "git", "worktree", "add", "-q", "--detach", wt, "HEAD");
  sh(wt, "git", "apply", "--check", patch);
  sh(wt, "git", "apply", patch);
  assert.match(sh(wt, "git", "diff"), /\+## \[1\.1\.0\] - 2026-11-29/);

  // Coverage failure: a missing commit gives exit code 3 and no edit.
  sh(repo, "git", "checkout", "--", "docs/CHANGELOG.md");
  writeFileSync(json, JSON.stringify({
    version: "1.1.0", date: "2026-11-29", summary: "Readers can switch to a dark theme.",
    changes: [{ type: "added", description: "Add dark theme", commits: [feat] }],
    breaking_changes: [], skipped_commits: [],
  }));
  const bad = spawnSync(tsx, [cli, "--repo", repo, "--input-json", json], { encoding: "utf8" });
  assert.equal(bad.status, 3, bad.stderr);
  assert.equal(sh(repo, "git", "status", "--porcelain"), "");
});

test("tag build: range starts at the previous tag, release body is written", () => {
  const dir = mkdtempSync(join(tmpdir(), "rn-tag-"));
  const repo = join(dir, "repo");
  mkdirSync(join(repo, "docs"), { recursive: true });
  sh(repo, "git", "init", "-q", "-b", "main");
  sh(repo, "git", "config", "user.email", "test@example.com");
  sh(repo, "git", "config", "user.name", "Test");
  writeFileSync(join(repo, "docs/CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n");
  sh(repo, "git", "add", ".");
  sh(repo, "git", "commit", "-q", "-m", "chore: init");
  sh(repo, "git", "tag", "v1.0.0");
  writeFileSync(join(repo, "a.txt"), "a");
  sh(repo, "git", "add", ".");
  sh(repo, "git", "commit", "-q", "-m", "fix: login redirect");
  sh(repo, "git", "tag", "v1.0.1"); // CI runs on this tag: HEAD == v1.0.1
  const fix = sh(repo, "git", "log", "-1", "--format=%h");

  const json = join(dir, "notes.json");
  writeFileSync(json, JSON.stringify({
    version: "1.0.1",
    date: "2026-11-29",
    summary: "Login works again.",
    changes: [{ type: "fixed", description: "Fix login redirect loop", commits: [fix] }],
    breaking_changes: [],
    skipped_commits: [],
  }));
  const notesOut = join(dir, "notes.md");

  const run = spawnSync(
    tsx,
    [cli, "--repo", repo, "--to", "v1.0.1", "--version", "v1.0.1", "--input-json", json, "--notes-out", notesOut],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /range v1\.0\.0\.\.v1\.0\.1: 1 commit/);
  const body = readFileSync(notesOut, "utf8");
  assert.ok(body.startsWith("Login works again."), body);
  assert.match(body, /### Fixed\n\n- Fix login redirect loop/);
});
