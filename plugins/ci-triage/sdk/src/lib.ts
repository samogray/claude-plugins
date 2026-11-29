// Pure helpers for CI triage. No git, no network, no Claude: easy to test.

import { Ajv, type ErrorObject } from "ajv";

export type Category = "test" | "type" | "lint" | "build" | "dependency" | "infra" | "flaky" | "unknown";
export type Confidence = "high" | "medium" | "low";

export interface JobLog {
  id?: string;
  name: string;
  url?: string;
  failedSteps: string[];
  log: string; // raw log text
}

export interface ClaudeFailure {
  job: string;
  step: string;
  category: Category;
  root_cause: string;
  file: string | null;
  line: number | null;
  log_excerpt: string;
  related_to_diff: boolean;
  suggested_fix: string;
  confidence: Confidence;
}

/** The answer Claude returns (see references/ci-triage.schema.json). */
export interface ClaudeAnswer {
  summary: string;
  failures: ClaudeFailure[];
}

export interface ReportFailure extends Omit<ClaudeFailure, "related_to_diff"> {
  related_to_diff: boolean | null; // null: not known (Claude did not run)
  job_url?: string;
}

export interface Report {
  summary: string;
  head: string;
  base?: string;
  failures: ReportFailure[];
  claude: string; // "ok", "skipped" or "failed: <reason>"
}

// ---------------------------------------------------------------- logs

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
// GitHub job logs start lines with a timestamp. `gh run view --log` adds "job<TAB>step<TAB>" first.
const LINE_PREFIX = /^(?:[^\t\n]*\t[^\t\n]*\t)?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;
const MAX_LINE = 500;

export function normalizeLog(text: string): string[] {
  return text
    .replace(/^\uFEFF/, "")
    .replace(ANSI, "")
    .split(/\r?\n/)
    .map((l) => l.replace(LINE_PREFIX, ""))
    .map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE)} …` : l));
}

/**
 * Remove values that look like secrets. GitHub masks registered secrets, but not
 * values that are not registered (database URLs, Supabase JWTs printed by a tool).
 */
export function redact(text: string): string {
  return text
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, "$1***@")
    .replace(/\bsk-ant-[A-Za-z0-9_-]{8,}/g, "sk-ant-***")
    .replace(/\bsk-[A-Za-z0-9]{20,}/g, "sk-***")
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "gh*_***")
    .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "github_pat_***")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "***jwt***")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "AKIA***")
    .replace(/\b(xox[abpr]-)[A-Za-z0-9-]{10,}/g, "$1***")
    .replace(
      /\b((?:password|passwd|secret|token|api[_-]?key|service[_-]?role[_-]?key)["']?\s*[=:]\s*["']?)[^\s"',;]{6,}/gi,
      "$1***",
    );
}

export const ERROR_LINE =
  /##\[error\]|\b(?:error|Error|ERROR)\b(?:\s+TS\d+)?[:\s]|\bFAIL(?:ED)?\b|^\s*not ok\b|npm ERR!|ERR_[A-Z_]+|✖|✗|AssertionError|Traceback \(most recent|panic:|exit code [1-9]/;

export interface TrimOptions {
  before: number;
  after: number;
  tail: number;
  maxLines: number;
}

export const DEFAULT_TRIM: TrimOptions = { before: 40, after: 15, tail: 80, maxLines: 300 };

/**
 * Keep the lines around error lines and the end of the log. If that is still too
 * long, keep the first part (the first real error) and the last part (the result).
 */
export function trimLog(lines: string[], opts: TrimOptions = DEFAULT_TRIM): string {
  const n = lines.length;
  if (n <= opts.maxLines) return lines.join("\n");
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (!ERROR_LINE.test(l)) return;
    for (let k = Math.max(0, i - opts.before); k <= Math.min(n - 1, i + opts.after); k++) keep.add(k);
  });
  for (let k = Math.max(0, n - opts.tail); k < n; k++) keep.add(k);
  let sel = [...keep].sort((a, b) => a - b);
  if (sel.length > opts.maxLines) {
    const head = Math.floor(opts.maxLines / 2);
    sel = [...sel.slice(0, head), ...sel.slice(sel.length - (opts.maxLines - head))];
  }
  const out: string[] = [];
  let prev = -1;
  for (const i of sel) {
    if (i !== prev + 1) out.push(`… (${i - prev - 1} lines skipped) …`);
    out.push(lines[i]);
    prev = i;
  }
  if (prev < n - 1) out.push(`… (${n - 1 - prev} lines skipped) …`);
  return out.join("\n");
}

/** Lines per job so that all jobs fit in about `budgetChars`. */
export function linesPerJob(jobs: number, budgetChars = 60_000): number {
  const per = Math.floor(budgetChars / Math.max(1, jobs) / 120);
  return Math.min(400, Math.max(60, per));
}

/** A code fence longer than any backtick run in the text. */
export function fence(text: string, lang = "text"): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const f = "`".repeat(Math.max(3, longest + 1));
  return `${f}${lang}\n${text}\n${f}`;
}

/** Trimmed and redacted logs for the prompt. */
export function buildLogBundle(jobs: JobLog[], budgetChars = 60_000): string {
  const maxLines = linesPerJob(jobs.length, budgetChars);
  const opts: TrimOptions = { ...DEFAULT_TRIM, maxLines, tail: Math.min(DEFAULT_TRIM.tail, Math.floor(maxLines / 3)) };
  return jobs
    .map((j) => {
      const steps = j.failedSteps.length ? ` (failed steps: ${j.failedSteps.join(", ")})` : "";
      return `### Job: ${j.name}${steps}\n\n${fence(redact(trimLog(normalizeLog(j.log), opts)))}`;
    })
    .join("\n\n");
}

/** Without Claude: one entry per failed job with the last error lines. */
export function fallbackFailures(jobs: JobLog[]): ReportFailure[] {
  return jobs.map((j) => {
    const lines = normalizeLog(j.log);
    const errors = lines.filter((l) => ERROR_LINE.test(l));
    const excerpt = (errors.length ? errors.slice(0, 15) : lines.slice(-15)).join("\n");
    return {
      job: j.name,
      step: j.failedSteps[0] ?? "",
      category: "unknown",
      root_cause: "No triage from Claude. The error lines from the log are below.",
      file: null,
      line: null,
      log_excerpt: redact(excerpt),
      related_to_diff: null,
      suggested_fix: "Open the job log and find the first error.",
      confidence: "low",
      ...(j.url ? { job_url: j.url } : {}),
    };
  });
}

// ---------------------------------------------------------------- merge

export function validateAgainstSchema(
  schema: object,
  data: unknown,
): { ok: true; value: ClaudeAnswer } | { ok: false; errors: string[] } {
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  if (validate(data)) return { ok: true, value: data as ClaudeAnswer };
  return {
    ok: false,
    errors: (validate.errors ?? []).map(
      (e: ErrorObject) => `${e.instancePath || "(root)"} ${e.message ?? "is invalid"}`,
    ),
  };
}

/** Add job URLs and redact again: Claude can copy a secret from the log. */
export function toReportFailures(answer: ClaudeAnswer, jobs: JobLog[]): ReportFailure[] {
  return answer.failures.map((f) => {
    const job = jobs.find((j) => j.name === f.job);
    return {
      ...f,
      root_cause: redact(f.root_cause),
      log_excerpt: redact(f.log_excerpt),
      suggested_fix: redact(f.suggested_fix),
      ...(job?.url ? { job_url: job.url } : {}),
    };
  });
}

// ---------------------------------------------------------------- render

export const COMMENT_MARKER = "<!-- ci-triage -->";
const MAX_COMMENT = 60_000;

/** Make model or log text safe for a GitHub comment: no HTML, no @mentions. */
export function escapeText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@(?=[A-Za-z0-9-])/g, "@\u200b")
    .replace(/\r?\n/g, " ");
}

const SAFE_PATH = /^[\w@+.-]+(?:\/[\w@+.-]+)*$/;

function where(f: ReportFailure, repoUrl?: string, sha?: string): string | null {
  if (!f.file) return null;
  const label = `${f.file}${f.line ? `:${f.line}` : ""}`;
  if (repoUrl && sha && SAFE_PATH.test(f.file) && !f.file.split("/").includes("..")) {
    return `[\`${escapeText(label)}\`](${repoUrl}/blob/${sha}/${f.file}${f.line ? `#L${f.line}` : ""})`;
  }
  return `\`${escapeText(label)}\``;
}

const RELATED: Record<string, string> = {
  true: "yes",
  false: "no (CI, flaky or upstream)",
  null: "unknown",
};

export function renderComment(report: Report, repoUrl?: string): string {
  const n = report.failures.length;
  const out: string[] = [COMMENT_MARKER, `## CI triage: ${n} failure${n === 1 ? "" : "s"}`, ""];
  if (report.summary) out.push(escapeText(report.summary), "");
  for (const f of report.failures) {
    const title = `\`${escapeText(f.job)}\`${f.step ? ` › \`${escapeText(f.step)}\`` : ""}`;
    out.push(`### ❌ ${f.job_url ? `[${title}](${f.job_url})` : title}`, "");
    out.push(
      `**Category:** ${f.category} · **Caused by this change:** ${RELATED[String(f.related_to_diff)]} · **Confidence:** ${f.confidence}`,
      "",
    );
    out.push(`**Root cause:** ${escapeText(f.root_cause)}`, "");
    const w = where(f, repoUrl, report.head);
    if (w) out.push(`**Where:** ${w}`, "");
    out.push(`**Fix:** ${escapeText(f.suggested_fix)}`, "");
    if (f.log_excerpt.trim()) {
      out.push("<details><summary>Log</summary>", "", fence(f.log_excerpt.trim()), "", "</details>", "");
    }
  }
  const note =
    report.claude === "ok"
      ? "Generated by ci-triage with Claude. Check the cause before you change code."
      : report.claude === "skipped"
        ? "Generated by ci-triage without Claude (error lines only)."
        : `Claude triage failed: ${escapeText(report.claude.replace(/^failed:\s*/, ""))}. Error lines only.`;
  out.push(`<sub>${note} Head \`${report.head.slice(0, 12)}\`.</sub>`);
  let text = out.join("\n") + "\n";
  if (text.length > MAX_COMMENT) {
    text = text.slice(0, MAX_COMMENT) + "\n\n… (cut: the comment is too long, see the job artifact)\n";
  }
  return text;
}

// ---------------------------------------------------------------- args

export interface Args {
  repo: string;
  logsDir: string;
  base?: string;
  head: string;
  maxTurns: number;
  model?: string;
  noClaude: boolean;
  inputJson?: string;
  commentOut?: string;
  repoUrl?: string;
}

export const MAX_TURNS_MIN = 4;
export const MAX_TURNS_MAX = 16;
export const MAX_TURNS_DEFAULT = 8;

export function parseArgs(argv: string[]): Args {
  const args: Partial<Args> & Pick<Args, "repo" | "head" | "maxTurns" | "noClaude"> = {
    repo: process.cwd(),
    head: "HEAD",
    maxTurns: MAX_TURNS_DEFAULT,
    noClaude: false,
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
      case "--logs-dir": args.logsDir = value(); break;
      case "--base": {
        const v = value();
        if (!/^0+$/.test(v)) args.base = v; // a new branch push has base 0000…
        break;
      }
      case "--head": args.head = value(); break;
      case "--max-turns": args.maxTurns = Number(value()); break;
      case "--model": args.model = value(); break;
      case "--no-claude": args.noClaude = true; break;
      case "--input-json": args.inputJson = value(); break;
      case "--comment-out": args.commentOut = value(); break;
      case "--repo-url": args.repoUrl = value().replace(/\/+$/, ""); break;
      case "-h":
      case "--help": throw new HelpRequested();
      default: throw new Error(`Unknown option: ${flag}`);
    }
  }
  if (!args.logsDir) throw new Error("--logs-dir is required");
  if (
    !Number.isInteger(args.maxTurns) ||
    args.maxTurns < MAX_TURNS_MIN ||
    args.maxTurns > MAX_TURNS_MAX
  ) {
    throw new Error(`--max-turns must be an integer from ${MAX_TURNS_MIN} to ${MAX_TURNS_MAX}`);
  }
  if (args.repoUrl && !/^https:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+$/.test(args.repoUrl)) {
    throw new Error("--repo-url must look like https://github.com/owner/repo");
  }
  return args as Args;
}

export class HelpRequested extends Error {}

export const HELP = `Usage: ci-triage --logs-dir <dir> [options]

Explain failed CI jobs. The logs are trimmed and redacted, then Claude (Agent SDK,
read-only tools) finds the root cause in the code and compares it with the diff.
No file edits, no re-runs, no pushes.

Logs folder:
  jobs.json            Optional: [{"id", "name", "html_url", "failed_steps": []}]
  <id>.log             The log of each job in jobs.json
  *.log                Without jobs.json: every .log file is one job

Options:
  --logs-dir <dir>     Folder with the failed job logs (required)
  --repo <path>        Repository to read (default: current directory)
  --base <ref>         Base of the diff, to decide if the change caused it
  --head <ref>         Head of the diff (default: HEAD)
  --max-turns <n>      Agent turn cap, ${MAX_TURNS_MIN}-${MAX_TURNS_MAX} (default: ${MAX_TURNS_DEFAULT})
  --model <id>         Claude model (default: CLI default)
  --no-claude          Skip Claude, report only the error lines
  --input-json <file>  Skip Claude and use this answer (for tests and replays)
  --comment-out <file> Write the Markdown PR comment to this file
  --repo-url <url>     https://github.com/owner/repo, for file links in the comment

Output: the report JSON on stdout, logs on stderr.
Exit codes: 0 ok, 1 error, 4 no failed job logs.
A Claude failure is not an error: the report then has only the error lines.`;
