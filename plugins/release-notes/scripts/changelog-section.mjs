#!/usr/bin/env node
// Print one version's section from a Keep a Changelog file, without its heading.
// Used by CI to create a GitHub Release from a changelog that is already merged.
//
// Usage: node changelog-section.mjs <changelog.md> <version>
// Exit codes: 0 printed, 1 usage or read error, 4 version not in the file.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * @param {string} text changelog contents
 * @param {string} version "1.2.0" or "v1.2.0"
 * @returns {string | undefined} the section body, or undefined if missing
 */
export function extractSection(text, version) {
  const v = version.replace(/^v/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^## \\[${v}\\]`).test(l));
  if (start === -1) return undefined;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    // Next version heading, or the link reference list at the bottom.
    if (lines[i].startsWith("## ") || /^\[[^\]]+\]:\s*\S+/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n").trim() + "\n";
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [file, version] = process.argv.slice(2);
  if (!file || !version) {
    process.stderr.write("Usage: changelog-section.mjs <changelog.md> <version>\n");
    process.exit(1);
  }
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    process.stderr.write(`Cannot read ${file}: ${err.message}\n`);
    process.exit(1);
  }
  const body = extractSection(text, version);
  if (body === undefined) {
    process.stderr.write(`Version ${version} is not in ${file}\n`);
    process.exit(4);
  }
  process.stdout.write(body);
}
