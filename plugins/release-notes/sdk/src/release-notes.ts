#!/usr/bin/env node
// Release notes pipeline (suggest mode).
//
// 1. Reads git log between the last tag and HEAD.
// 2. Runs Claude Code through the Agent SDK with read-only git tools, an explicit
//    maxTurns cap and a JSON schema for the final answer (outputFormat json_schema).
// 3. Validates the answer again with Ajv and checks that every commit is covered.
// 4. Edits the changelog in the working tree. It never commits, tags or pushes:
//    `git diff > release.patch` is the suggestion for a PR.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { query } from "@anthropic-ai/claude-agent-sdk";
import {
  HELP,
  HelpRequested,
  checkCommitCoverage,
  insertSection,
  parseArgs,
  renderReleaseBody,
  renderSection,
  validateAgainstSchema,
  type Args,
  type Commit,
} from "./lib.js";
// @ts-expect-error: plain JS module without types, shared with the plugin hook.
import { lintChangelog } from "../../hooks/lint-changelog.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = resolve(here, "../..");
const schemaPath = join(pluginRoot, "skills/release-notes/references/release-notes.schema.json");
const skillPath = join(pluginRoot, "skills/release-notes/SKILL.md");

const log = (msg: string) => process.stderr.write(`[release-notes] ${msg}\n`);

class ExitError extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
  }
}

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

function tryGit(repo: string, ...args: string[]): string | undefined {
  try {
    return execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

/**
 * The tag before `to`. On a tag build `to` is the new tag itself, so
 * `git describe <to>` would return it and the range would be empty.
 * In that case start from the parent commit.
 */
function lastTag(repo: string, to: string): string | undefined {
  const isTagged = tryGit(repo, "describe", "--tags", "--exact-match", to) !== undefined;
  const base = isTagged ? `${to}^` : to;
  return tryGit(repo, "describe", "--tags", "--abbrev=0", base); // undefined: no earlier tag
}

function listCommits(repo: string, range: string): Commit[] {
  const out = git(repo, "log", "--no-merges", "--format=%H%x09%s", range);
  if (!out) return [];
  return out.split("\n").map((line) => {
    const [sha, ...rest] = line.split("\t");
    return { sha, subject: rest.join("\t") };
  });
}

function skillRules(): string {
  // Reuse the plugin skill as the rules for the SDK run (without its frontmatter).
  return readFileSync(skillPath, "utf8").replace(/^---[\s\S]*?---\s*/, "");
}

async function askClaude(args: Args, range: string, from: string | undefined, schema: object) {
  const prompt = [
    `Prepare release notes for the git repository in the current directory.`,
    `Commit range: ${range} (${from ? `last tag ${from}` : "no tags yet, whole history"}).`,
    `Read it yourself: git log --no-merges --format='%h %s%n%b---' ${range}`,
    `Use git show --stat <sha> only when a subject is unclear.`,
    args.version
      ? `The version is ${args.version}.`
      : `Choose the next version by SemVer from ${from ?? "0.0.0"}.`,
    `Release date: ${args.date}. Write descriptions and summary in language "${args.lang}".`,
    `Every non-merge commit in the range must be in "changes" or "skipped_commits".`,
    `Do not edit any file. Answer only with the structured result.`,
  ].join("\n");

  // Read-only tools. dontAsk denies everything that is not allowed below,
  // so Claude cannot edit files, commit or push.
  const allowedTools = [
    "Bash(git log:*)",
    "Bash(git show:*)",
    "Bash(git describe:*)",
    "Bash(git tag --list:*)",
    "Read",
    "Grep",
    "Glob",
  ];

  let result: unknown;
  for await (const message of query({
    prompt,
    options: {
      cwd: args.repo,
      maxTurns: args.maxTurns, // explicit cap (CLI equivalent: --max-turns)
      tools: ["Bash", "Read", "Grep", "Glob"],
      allowedTools,
      disallowedTools: ["Edit", "Write", "NotebookEdit", "WebFetch", "WebSearch"],
      permissionMode: "dontAsk",
      settingSources: [], // ignore local settings, hooks and CLAUDE.md overrides
      systemPrompt: { type: "preset", preset: "claude_code", append: skillRules() },
      outputFormat: { type: "json_schema", schema: schema as Record<string, unknown> },
      ...(args.model ? { model: args.model } : {}),
    },
  })) {
    if (message.type === "result") {
      log(`turns: ${message.num_turns}/${args.maxTurns}, cost: $${message.total_cost_usd.toFixed(4)}`);
      if (message.subtype !== "success" || message.is_error) {
        throw new ExitError(`Claude run failed: ${message.subtype}`, 1);
      }
      result = message.structured_output ?? safeJson(message.result);
    }
  }
  if (result === undefined) throw new ExitError("Claude returned no result.", 1);
  return result;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  args.repo = resolve(args.repo);
  const schema = JSON.parse(readFileSync(schemaPath, "utf8"));

  // Range
  const from = args.from ?? lastTag(args.repo, args.to);
  const range = from ? `${from}..${args.to}` : args.to;
  const commits = listCommits(args.repo, range);
  log(`range ${range}: ${commits.length} commit(s)`);
  if (commits.length === 0) throw new ExitError("Nothing to release.", 4);

  // Keep the patch clean: the changelog must not have other uncommitted edits.
  const changelogPath = join(args.repo, args.changelog);
  if (!args.dryRun && !args.allowDirty) {
    const dirty = git(args.repo, "status", "--porcelain", "--", args.changelog);
    if (dirty) {
      throw new ExitError(`${args.changelog} has uncommitted changes. Commit them or use --allow-dirty.`, 1);
    }
  }

  // 1) Claude (or a replayed JSON file)
  const raw = args.inputJson
    ? JSON.parse(readFileSync(args.inputJson, "utf8"))
    : await askClaude(args, range, from, schema);

  // 2) Schema validation (second check on top of the SDK json_schema)
  const checked = validateAgainstSchema(schema, raw);
  if (!checked.ok) {
    throw new ExitError(`Schema validation failed:\n- ${checked.errors.join("\n- ")}`, 2);
  }
  const notes = checked.value;
  if (args.version && notes.version !== args.version) {
    throw new ExitError(`Claude returned version ${notes.version}, expected ${args.version}.`, 2);
  }
  log("schema validation: pass");

  // 3) Commit coverage
  const coverage = checkCommitCoverage(notes, commits);
  if (coverage.missing.length > 0 || coverage.unknown.length > 0) {
    const lines = [
      ...coverage.missing.map((c) => `missing: ${c.sha.slice(0, 7)} ${c.subject}`),
      ...coverage.unknown.map((s) => `not in range: ${s}`),
    ];
    throw new ExitError(`Commit coverage failed:\n- ${lines.join("\n- ")}`, 3);
  }
  log(`commit coverage: ${commits.length}/${commits.length}`);

  // 4) Render and edit the working tree (suggestion only)
  const section = renderSection(notes);
  const existing = existsSync(changelogPath) ? readFileSync(changelogPath, "utf8") : null;
  const updated = insertSection(existing, section, notes.version);
  const problems: string[] = lintChangelog(updated);
  if (problems.length > 0) {
    throw new ExitError(`Changelog lint failed:\n- ${problems.join("\n- ")}`, 1);
  }

  if (args.notesOut) {
    writeFileSync(resolve(args.notesOut), renderReleaseBody(notes));
    log(`wrote release body to ${args.notesOut}`);
  }

  if (args.dryRun) {
    process.stderr.write(`\n${section}\n`);
  } else {
    mkdirSync(dirname(changelogPath), { recursive: true });
    writeFileSync(changelogPath, updated);
    log(`updated ${args.changelog} (not committed). Review with: git diff -- ${args.changelog}`);
  }
  process.stdout.write(JSON.stringify(notes, null, 2) + "\n");
}

main().catch((err: unknown) => {
  if (err instanceof HelpRequested) {
    process.stdout.write(HELP + "\n");
    process.exit(0);
  }
  log(err instanceof Error ? err.message : String(err));
  process.exit(err instanceof ExitError ? err.code : 1);
});
