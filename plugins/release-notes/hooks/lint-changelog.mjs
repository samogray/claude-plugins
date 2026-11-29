#!/usr/bin/env node
// PostToolUse hook: lint a CHANGELOG file after Claude edits it.
//
// Runs for Edit, MultiEdit and Write. It does nothing unless the edited file is
// named CHANGELOG*.md (any folder). On a problem it exits with code 2, so
// Claude Code shows the message to Claude, and Claude fixes the file.
//
// The lint function is also imported by the SDK script (sdk/src/release-notes.ts).

import { readFileSync, existsSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

const SECTIONS = new Set([
  "⚠ Breaking changes",
  "Breaking changes",
  "Added",
  "Changed",
  "Deprecated",
  "Removed",
  "Fixed",
  "Security",
]);

const VERSION_HEADING =
  /^## \[(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\](?:\([^)]*\))? - (\d{4}-\d{2}-\d{2})$/;

/** @param {string} a @param {string} b */
function compareSemver(a, b) {
  const pa = a.split("-")[0].split(".").map(Number);
  const pb = b.split("-")[0].split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/**
 * Check a changelog against Keep a Changelog rules.
 * @param {string} text
 * @returns {string[]} problems, empty when the file is fine
 */
export function lintChangelog(text) {
  const problems = [];
  const lines = text.split(/\r?\n/);
  const firstHeading = lines.find((l) => l.startsWith("# "));
  if (!firstHeading || !/^# Change ?log/i.test(firstHeading)) {
    problems.push('The file must start with a "# Changelog" title.');
  }

  const seen = new Map();
  let previous = null;
  let inVersion = false;
  let fenced = false;

  lines.forEach((line, i) => {
    const n = i + 1;
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced) return;

    if (line.startsWith("## ")) {
      if (/^## \[Unreleased\]/i.test(line)) {
        if (previous) problems.push(`Line ${n}: "## [Unreleased]" must be above all versions.`);
        inVersion = true;
        return;
      }
      const m = line.match(VERSION_HEADING);
      if (!m) {
        problems.push(
          `Line ${n}: version heading must look like "## [1.2.3] - YYYY-MM-DD", got "${line}".`,
        );
        return;
      }
      const [, version] = m;
      if (seen.has(version)) {
        problems.push(`Line ${n}: version ${version} is already listed on line ${seen.get(version)}.`);
      }
      seen.set(version, n);
      if (previous && compareSemver(version, previous) >= 0) {
        problems.push(`Line ${n}: ${version} must be lower than ${previous} above it (newest first).`);
      }
      previous = version;
      inVersion = true;
      return;
    }

    if (line.startsWith("### ")) {
      const name = line.slice(4).trim();
      if (!inVersion) problems.push(`Line ${n}: "${line}" is not inside a version section.`);
      if (!SECTIONS.has(name)) {
        problems.push(
          `Line ${n}: unknown section "${name}". Use: ${[...SECTIONS].filter((s) => s !== "Breaking changes").join(", ")}.`,
        );
      }
    }
  });

  return problems;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  let input;
  try {
    input = JSON.parse(await readStdin());
  } catch {
    return; // Not a hook call we understand: do nothing.
  }
  const filePath = input?.tool_input?.file_path;
  if (typeof filePath !== "string") return;
  if (!/^CHANGELOG.*\.md$/i.test(basename(filePath))) return;
  if (!existsSync(filePath)) return;

  const problems = lintChangelog(readFileSync(filePath, "utf8"));
  if (problems.length === 0) return;

  process.stderr.write(
    `CHANGELOG lint failed for ${filePath} (Keep a Changelog format):\n` +
      problems.map((p) => `- ${p}`).join("\n") +
      "\nFix these problems in the file.\n",
  );
  process.exit(2);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
