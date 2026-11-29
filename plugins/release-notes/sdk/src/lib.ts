// Pure helpers for the release notes pipeline. No network, no Claude: easy to test.

import { Ajv, type ErrorObject } from "ajv";

export type ChangeType = "added" | "changed" | "deprecated" | "removed" | "fixed" | "security";

export interface ReleaseNotes {
  version: string;
  date: string;
  summary: string;
  changes: { type: ChangeType; description: string; commits: string[] }[];
  breaking_changes: string[];
  skipped_commits: { sha: string; reason: string }[];
}

export interface Commit {
  sha: string;
  subject: string;
}

// ---------------------------------------------------------------- schema

export function validateAgainstSchema(
  schema: object,
  data: unknown,
): { ok: true; value: ReleaseNotes } | { ok: false; errors: string[] } {
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  if (validate(data)) return { ok: true, value: data as ReleaseNotes };
  return {
    ok: false,
    errors: (validate.errors ?? []).map(
      (e: ErrorObject) => `${e.instancePath || "(root)"} ${e.message ?? "is invalid"}`,
    ),
  };
}

// ---------------------------------------------------------------- coverage

/** SHAs match when one is a prefix of the other (short vs full SHA). */
function sameSha(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.startsWith(y) || y.startsWith(x);
}

/**
 * Every commit in the range must be in a change entry or in skipped_commits,
 * and every SHA in the notes must belong to the range.
 */
export function checkCommitCoverage(
  notes: ReleaseNotes,
  commits: Commit[],
): { missing: Commit[]; unknown: string[] } {
  const referenced = [
    ...notes.changes.flatMap((c) => c.commits),
    ...notes.skipped_commits.map((s) => s.sha),
  ];
  const missing = commits.filter((c) => !referenced.some((r) => sameSha(r, c.sha)));
  const unknown = referenced.filter((r) => !commits.some((c) => sameSha(r, c.sha)));
  return { missing, unknown: [...new Set(unknown)] };
}

// ---------------------------------------------------------------- render

const SECTION_ORDER: [ChangeType, string][] = [
  ["added", "Added"],
  ["changed", "Changed"],
  ["deprecated", "Deprecated"],
  ["removed", "Removed"],
  ["fixed", "Fixed"],
  ["security", "Security"],
];

export function renderSection(notes: ReleaseNotes): string {
  const out: string[] = [`## [${notes.version}] - ${notes.date}`, "", notes.summary.trim(), ""];
  if (notes.breaking_changes.length > 0) {
    out.push("### ⚠ Breaking changes", "");
    for (const b of notes.breaking_changes) out.push(`- ${b.trim()}`);
    out.push("");
  }
  for (const [type, title] of SECTION_ORDER) {
    const items = notes.changes.filter((c) => c.type === type);
    if (items.length === 0) continue;
    out.push(`### ${title}`, "");
    for (const item of items) {
      const shas = item.commits.map((s) => s.slice(0, 7)).join(", ");
      out.push(`- ${item.description.trim()} (${shas})`);
    }
    out.push("");
  }
  return out.join("\n");
}

/** Body for a GitHub Release: the changelog section without its version heading. */
export function renderReleaseBody(notes: ReleaseNotes): string {
  const lines = renderSection(notes).split("\n").slice(1);
  while (lines.length > 0 && lines[0].trim() === "") lines.shift();
  return lines.join("\n").replace(/\s*$/, "") + "\n";
}

const NEW_FILE_HEADER = `# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]
`;

/**
 * Insert the rendered section into the changelog text: below "## [Unreleased]"
 * and its content when present, otherwise above the first "## " heading,
 * otherwise at the end. Throws if the version is already in the file.
 */
export function insertSection(existing: string | null, section: string, version: string): string {
  const text = existing ?? NEW_FILE_HEADER;
  if (new RegExp(`^## \\[${version.replace(/\./g, "\\.")}\\]`, "m").test(text)) {
    throw new Error(`Version ${version} is already in the changelog.`);
  }
  const lines = text.replace(/\s*$/, "").split("\n");
  const unreleased = lines.findIndex((l) => /^## \[Unreleased\]/i.test(l));
  // The new section goes above the first version, or above the link reference
  // list at the bottom ("[1.0.0]: https://..."), or at the end.
  const firstVersion = lines.findIndex(
    (l, i) =>
      i > unreleased &&
      ((l.startsWith("## ") && !/^## \[Unreleased\]/i.test(l)) || /^\[[^\]]+\]:\s*\S+/.test(l)),
  );
  const at = firstVersion === -1 ? lines.length : firstVersion;

  const before = lines.slice(0, at);
  while (before.length > 0 && before[before.length - 1].trim() === "") before.pop();
  const after = lines.slice(at);

  const result = [...before, "", section.replace(/\s*$/, ""), ""];
  if (after.length > 0) result.push(...after);
  return result.join("\n").replace(/\s*$/, "") + "\n";
}

// ---------------------------------------------------------------- args

export interface Args {
  repo: string;
  changelog: string;
  from?: string;
  to: string;
  version?: string;
  date: string;
  lang: string;
  maxTurns: number;
  model?: string;
  dryRun: boolean;
  allowDirty: boolean;
  inputJson?: string;
  notesOut?: string;
}

export const MAX_TURNS_MIN = 6;
export const MAX_TURNS_MAX = 12;
export const MAX_TURNS_DEFAULT = 8;

export function parseArgs(argv: string[], today = new Date()): Args {
  const args: Args = {
    repo: process.cwd(),
    changelog: "docs/CHANGELOG.md",
    to: "HEAD",
    date: today.toISOString().slice(0, 10),
    lang: "en",
    maxTurns: MAX_TURNS_DEFAULT,
    dryRun: false,
    allowDirty: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case "--repo": args.repo = value(); break;
      case "--changelog": args.changelog = value(); break;
      case "--from": args.from = value(); break;
      case "--to": args.to = value(); break;
      case "--version": args.version = value().replace(/^v/, ""); break;
      case "--date": args.date = value(); break;
      case "--lang": args.lang = value(); break;
      case "--max-turns": args.maxTurns = Number(value()); break;
      case "--model": args.model = value(); break;
      case "--input-json": args.inputJson = value(); break;
      case "--notes-out": args.notesOut = value(); break;
      case "--dry-run": args.dryRun = true; break;
      case "--allow-dirty": args.allowDirty = true; break;
      case "-h":
      case "--help": throw new HelpRequested();
      default: throw new Error(`Unknown option: ${flag}`);
    }
  }
  if (
    !Number.isInteger(args.maxTurns) ||
    args.maxTurns < MAX_TURNS_MIN ||
    args.maxTurns > MAX_TURNS_MAX
  ) {
    throw new Error(`--max-turns must be an integer from ${MAX_TURNS_MIN} to ${MAX_TURNS_MAX}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date)) throw new Error("--date must be YYYY-MM-DD");
  if (args.changelog.startsWith("/") || args.changelog.split(/[\\/]/).includes("..")) {
    throw new Error("--changelog must be a path inside the repository");
  }
  return args;
}

export class HelpRequested extends Error {}

export const HELP = `Usage: release-notes [options]

Generate release notes for commits between the last tag and HEAD with Claude
(Agent SDK), validate them against a JSON schema, and add them to the changelog
in the working tree. Suggest mode: never commits, tags or pushes.

Options:
  --repo <path>        Repository to read (default: current directory)
  --changelog <path>   Changelog file inside the repo (default: docs/CHANGELOG.md)
  --from <ref>         Start of range (default: the last tag before --to, or the
                       whole history; if --to is a tag, the tag before it)
  --to <ref>           End of range (default: HEAD)
  --version <x.y.z>    Version to use (default: Claude suggests by SemVer)
  --date <YYYY-MM-DD>  Release date (default: today, UTC)
  --lang <code>        Language of the notes (default: en)
  --max-turns <n>      Agent turn cap, ${MAX_TURNS_MIN}-${MAX_TURNS_MAX} (default: ${MAX_TURNS_DEFAULT})
  --model <id>         Claude model (default: CLI default)
  --dry-run            Print the JSON and the section, do not edit files
  --allow-dirty        Run even if the changelog has uncommitted changes
  --input-json <file>  Skip Claude and use this JSON (for tests and replays)
  --notes-out <file>   Also write the section body (no heading) for a GitHub Release

Output: the validated JSON on stdout, logs on stderr.
Exit codes: 0 ok, 1 error, 2 schema validation failed, 3 commit coverage failed,
            4 nothing to release.

Auth: ANTHROPIC_API_KEY from the environment (in CI: a GitHub Secret), or a
local "claude auth login" session.`;
