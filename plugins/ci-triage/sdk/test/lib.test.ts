import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildLogBundle,
  escapeText,
  fallbackFailures,
  fence,
  linesPerJob,
  normalizeLog,
  parseArgs,
  redact,
  renderComment,
  toReportFailures,
  trimLog,
  validateAgainstSchema,
  type ClaudeAnswer,
  type JobLog,
} from "../src/lib.js";

const schema = JSON.parse(
  readFileSync(new URL("../../skills/ci-triage/references/ci-triage.schema.json", import.meta.url), "utf8"),
);

test("normalize strips ANSI, timestamps and the gh run view prefix", () => {
  const raw = "﻿2026-11-29T10:00:00.1234567Z \x1b[31mError: boom\x1b[0m\ntest\tRun npm test\t2026-11-29T10:00:01Z FAIL src/a.test.ts\nplain";
  assert.deepEqual(normalizeLog(raw), ["Error: boom", "FAIL src/a.test.ts", "plain"]);
});

test("redact removes secrets but keeps normal text", () => {
  const text = [
    "DATABASE_URL=postgresql://postgres:hunter2pass@db.abc.supabase.co:5432/postgres",
    "key eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.abcdefghijk",
    "ANTHROPIC sk-ant-api03-abcdefghijklmnop",
    "token: ghp_abcdefghijklmnopqrstuvwxyz0123",
    "password=SuperSecret1",
    "error TS2345: Argument of type 'string' is not assignable",
  ].join("\n");
  const out = redact(text);
  for (const secret of ["hunter2pass", "eyJyb2xl", "abcdefghijklmnop", "ghp_abcdef", "SuperSecret1"]) {
    assert.ok(!out.includes(secret), `${secret} leaked:\n${out}`);
  }
  assert.match(out, /postgresql:\/\/postgres:\*\*\*@db\.abc/);
  assert.match(out, /error TS2345: Argument of type 'string'/);
});

test("trim keeps the first error, the end, and marks skipped lines", () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `line ${i}`);
  lines[200] = "src/a.ts(3,5): error TS2322: Type 'x' is not assignable";
  lines[999] = "##[error]Process completed with exit code 2.";
  const out = trimLog(lines, { before: 5, after: 2, tail: 10, maxLines: 40 });
  assert.match(out, /error TS2322/);
  assert.match(out, /exit code 2/);
  assert.match(out, /lines skipped/);
  assert.ok(!out.includes("line 100\n"));
  assert.ok(out.split("\n").length < 60);
  assert.equal(trimLog(["a", "b"]), "a\nb");
});

test("trim keeps head and tail when error windows are too many", () => {
  const lines = Array.from({ length: 2000 }, (_, i) => `Error: e${i}`);
  const out = trimLog(lines, { before: 1, after: 1, tail: 5, maxLines: 20 }).split("\n");
  assert.equal(out.filter((l) => l.startsWith("Error")).length, 20);
  assert.ok(out.includes("Error: e0"));
  assert.ok(out.includes("Error: e1999"));
});

test("line budget per job and the fence", () => {
  assert.equal(linesPerJob(1), 400);
  assert.equal(linesPerJob(50), 60);
  assert.equal(fence("a ``` b"), "````text\na ``` b\n````");
});

const jobs: JobLog[] = [
  {
    name: "test",
    url: "https://github.com/o/r/actions/runs/1/job/2",
    failedSteps: ["Run npm test"],
    log: "ok 1\nnot ok 2 - adds user\n  AssertionError: expected 1 to equal 2\n  password=SuperSecret1\n##[error]Process completed with exit code 1.",
  },
];

test("bundle is trimmed, redacted and names failed steps", () => {
  const b = buildLogBundle(jobs);
  assert.match(b, /### Job: test \(failed steps: Run npm test\)/);
  assert.ok(!b.includes("SuperSecret1"));
});

test("fallback lists error lines without Claude", () => {
  const f = fallbackFailures(jobs);
  assert.equal(f.length, 1);
  assert.equal(f[0].related_to_diff, null);
  assert.equal(f[0].step, "Run npm test");
  assert.match(f[0].log_excerpt, /AssertionError/);
  assert.ok(!f[0].log_excerpt.includes("SuperSecret1"));
});

const answer: ClaudeAnswer = {
  summary: "The new users test fails because createUser no longer awaits the insert.",
  failures: [
    {
      job: "test",
      step: "Run npm test",
      category: "test",
      root_cause: "createUser returns before the insert ends. Ping @team.",
      file: "src/server/users.ts",
      line: 42,
      log_excerpt: "AssertionError: expected 1 to equal 2\ntoken=ghp_abcdefghijklmnopqrstuvwxyz0123",
      related_to_diff: true,
      suggested_fix: "Add await before db.insert(users) in src/server/users.ts:42.",
      confidence: "high",
    },
  ],
};

test("schema accepts the answer and rejects bad entries", () => {
  assert.equal(validateAgainstSchema(schema, answer).ok, true);
  assert.equal(validateAgainstSchema(schema, { summary: "x", failures: [] }).ok, false);
  const bad = { summary: "x", failures: [{ ...answer.failures[0], category: "oops", line: 0 }] };
  const r = validateAgainstSchema(schema, bad);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.errors.length >= 2, r.errors.join("\n"));
});

test("comment has the marker, links, escapes and no secrets", () => {
  const failures = toReportFailures(answer, jobs);
  assert.equal(failures[0].job_url, jobs[0].url);
  const text = renderComment(
    { summary: answer.summary, head: "c".repeat(40), failures, claude: "ok" },
    "https://github.com/o/r",
  );
  assert.ok(text.startsWith("<!-- ci-triage -->\n"));
  assert.match(text, /## CI triage: 1 failure\n/);
  assert.match(text, /\[`src\/server\/users\.ts:42`\]\(https:\/\/github\.com\/o\/r\/blob\/c{40}\/src\/server\/users\.ts#L42\)/);
  assert.match(text, /\*\*Caused by this change:\*\* yes/);
  assert.ok(!text.includes("@team"));
  assert.ok(!text.includes("ghp_abcdef"));
});

test("unsafe file paths are not linked", () => {
  const failures = toReportFailures(
    { ...answer, failures: [{ ...answer.failures[0], file: "../../etc/passwd" }] },
    jobs,
  );
  const text = renderComment({ summary: "", head: "c".repeat(40), failures, claude: "ok" }, "https://github.com/o/r");
  assert.ok(!text.includes("/blob/"));
  assert.equal(escapeText("<x>\n@a"), "&lt;x&gt; @​a");
});

test("args: logs dir required, caps, zero base ignored, repo url checked", () => {
  assert.throws(() => parseArgs([]), /--logs-dir is required/);
  const a = parseArgs(["--logs-dir", "logs", "--base", "0000000000000000000000000000000000000000"]);
  assert.equal(a.base, undefined);
  assert.equal(a.maxTurns, 8);
  assert.throws(() => parseArgs(["--logs-dir", "l", "--max-turns", "2"]), /4 to 16/);
  assert.throws(() => parseArgs(["--logs-dir", "l", "--repo-url", "javascript:alert(1)"]), /repo-url/);
  assert.equal(parseArgs(["--logs-dir", "l", "--repo-url", "https://github.com/o/r/"]).repoUrl, "https://github.com/o/r");
});
