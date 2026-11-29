// Pure helpers for the migration review. No git, no network, no Claude: easy to test.

import { Ajv, type ErrorObject } from "ajv";

export type Severity = "blocker" | "warning" | "info";
export type Verdict = "safe" | "needs-attention" | "blocking";

export interface Finding {
  file: string;
  line: number | null;
  rule: string;
  severity: Severity;
  summary: string;
  why: string;
  suggestion: string;
  source: "static" | "claude";
}

export interface ChangedFile {
  status: string; // A, M, D, R, C, T
  path: string;
  oldPath?: string;
}

export interface MigrationInput {
  path: string;
  status: string;
  content: string | null; // null for deleted files
}

/** The answer Claude returns (see references/migration-review.schema.json). */
export interface ClaudeAnswer {
  summary: string;
  migrations: {
    file: string;
    rollback_notes: string;
    findings: Omit<Finding, "file" | "source">[];
  }[];
}

export interface Report {
  verdict: Verdict;
  summary: string;
  base: string;
  head: string;
  files: ChangedFile[];
  findings: Finding[];
  rollback: { file: string; notes: string }[];
  claude: string; // "ok", "skipped" or "failed: <reason>"
}

// ---------------------------------------------------------------- files

/** Convert a glob (`**`, `*`, `?`) to an anchored RegExp for repo-relative paths. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/** Parse `git diff --name-status` output. */
export function parseNameStatus(out: string): ChangedFile[] {
  return out
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((line) => {
      const [code, a, b] = line.split("\t");
      const status = code[0];
      return b !== undefined ? { status, path: b, oldPath: a } : { status, path: a };
    });
}

export function selectMigrations(files: ChangedFile[], globs: string[]): ChangedFile[] {
  const res = globs.map(globToRegExp);
  return files.filter((f) => res.some((r) => r.test(f.path) || (f.oldPath ? r.test(f.oldPath) : false)));
}

// ---------------------------------------------------------------- SQL

/**
 * Replace comments, string literals and dollar-quoted bodies with spaces.
 * Newlines stay, so offsets and line numbers do not change.
 */
export function maskSql(sql: string): string {
  const out = sql.split("");
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== "\n") out[k] = " ";
  };
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    if (rest.startsWith("--")) {
      const end = sql.indexOf("\n", i);
      const stop = end === -1 ? sql.length : end;
      blank(i, stop);
      i = stop;
    } else if (rest.startsWith("/*")) {
      const end = sql.indexOf("*/", i + 2);
      const stop = end === -1 ? sql.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") break;
        else j++;
      }
      blank(i + 1, j); // keep the quotes
      i = j + 1;
    } else {
      const tag = /^\$[A-Za-z_]*\$/.exec(rest);
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        const stop = end === -1 ? sql.length : end + tag[0].length;
        blank(i + tag[0].length, stop - tag[0].length);
        i = stop;
      } else i++;
    }
  }
  return out.join("");
}

export interface Statement {
  text: string; // masked text
  start: number; // offset in the file
}

export function splitStatements(masked: string): Statement[] {
  const result: Statement[] = [];
  let start = 0;
  for (let i = 0; i <= masked.length; i++) {
    if (i === masked.length || masked[i] === ";") {
      const text = masked.slice(start, i);
      if (text.trim() !== "") result.push({ text, start });
      start = i + 1;
    }
  }
  return result;
}

export function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text[i] === "\n") line++;
  return line;
}

/** `"public"."Users"` → `users`; `auth.users` stays `auth.users`. */
export function normalizeTable(name: string): string {
  const n = name.replace(/"/g, "").toLowerCase();
  return n.startsWith("public.") ? n.slice("public.".length) : n;
}

const IDENT = String.raw`((?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))?)`;
const CREATE_TABLE = new RegExp(String.raw`\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${IDENT}`, "i");
const ENABLE_RLS = new RegExp(String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${IDENT}\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY\b`, "i");
const CREATE_INDEX = new RegExp(String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\b(\s+CONCURRENTLY\b)?[\s\S]*?\bON\s+(?:ONLY\s+)?${IDENT}`, "i");

interface Rule {
  rule: string;
  severity: Severity;
  re: RegExp;
  summary: string;
  why: string;
  suggestion: string;
}

const RULES: Rule[] = [
  {
    rule: "drop-table",
    severity: "blocker",
    re: /\bDROP\s+TABLE\b/i,
    summary: "The migration drops a table.",
    why: "The data in the table is lost. Old code that reads the table fails during the deploy.",
    suggestion: "Remove all reads and writes first. Back up the data. Drop the table in a later release.",
  },
  {
    rule: "drop-column",
    severity: "blocker",
    re: /\bDROP\s+COLUMN\b/i,
    summary: "The migration drops a column.",
    why: "The data in the column is lost. Old code that selects the column fails during the deploy.",
    suggestion: "Remove the column from the code and the Drizzle schema first. Drop it in a later release.",
  },
  {
    rule: "truncate",
    severity: "blocker",
    re: /\bTRUNCATE\b/i,
    summary: "The migration deletes all rows of a table.",
    why: "The data is lost and the change is not reversible.",
    suggestion: "Make sure this is intended. Back up the data first.",
  },
  {
    rule: "alter-column-type",
    severity: "warning",
    re: /\bALTER\s+COLUMN\s+\S+\s+(?:SET\s+DATA\s+)?TYPE\b/i,
    summary: "The migration changes a column type.",
    why: "Postgres can rewrite the table under an ACCESS EXCLUSIVE lock. Old code can fail with the new type.",
    suggestion: "Add a new column, backfill it, switch the code, then drop the old column.",
  },
  {
    rule: "rename",
    severity: "warning",
    re: /\bRENAME\b/i,
    summary: "The migration renames a table or column.",
    why: "Old code uses the old name until the deploy ends, so its queries fail.",
    suggestion: "Use expand/contract: add the new name, write to both, switch reads, then remove the old name.",
  },
  {
    rule: "set-not-null",
    severity: "warning",
    re: /\bALTER\s+COLUMN\s+\S+\s+SET\s+NOT\s+NULL\b/i,
    summary: "The migration adds NOT NULL to an existing column.",
    why: "The migration fails if a row has NULL. Postgres scans the full table under a lock.",
    suggestion: "Backfill the NULL rows first. On a large table, add a NOT VALID CHECK constraint, validate it, then set NOT NULL.",
  },
  {
    rule: "drop-other",
    severity: "warning",
    re: /\bDROP\s+(?:CONSTRAINT|INDEX|POLICY|VIEW|MATERIALIZED\s+VIEW|FUNCTION|TRIGGER|TYPE|SEQUENCE|SCHEMA|EXTENSION)\b/i,
    summary: "The migration drops a database object.",
    why: "Code, policies or other objects can depend on it.",
    suggestion: "Check that nothing uses the object. Keep a way to create it again.",
  },
  {
    rule: "permissive-rls-policy",
    severity: "warning",
    re: /\bCREATE\s+POLICY\b[\s\S]*\b(?:USING|WITH\s+CHECK)\s*\(\s*true\s*\)/i,
    summary: "The RLS policy allows all rows.",
    why: "`USING (true)` gives every role in the policy access to every row through the API.",
    suggestion: "Limit the rows, for example with `auth.uid() = user_id`, or limit the policy to a role.",
  },
];

function pushUnique(list: Finding[], f: Finding): void {
  if (!list.some((x) => x.file === f.file && x.rule === f.rule && x.line === f.line)) list.push(f);
}

/** Split `ALTER TABLE t ADD a int, ADD b int` into clauses at top-level commas. */
function topLevelClauses(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (i === text.length || (c === "," && depth === 0)) {
      out.push({ text: text.slice(start, i), start });
      start = i + 1;
    }
  }
  return out;
}

export interface StaticOptions {
  rls: boolean;
}

/** Run the static rules over all changed migrations of one PR. */
export function runStaticChecks(files: MigrationInput[], opts: StaticOptions): Finding[] {
  const findings: Finding[] = [];
  const created: { table: string; file: string; line: number }[] = [];
  const rlsEnabled = new Set<string>();
  // Statement rules run only on new files. A changed base migration already ran in
  // production, so its old SQL is not a new risk; edited-applied-migration covers it.
  const parsed = files
    .filter((f) => f.status === "A" && f.content !== null)
    .map((f) => ({ file: f, masked: maskSql(f.content as string) }));

  // Pass 1: tables created and tables with RLS, over all files.
  for (const { file, masked } of parsed) {
    for (const st of splitStatements(masked)) {
      const c = CREATE_TABLE.exec(st.text);
      if (c) created.push({ table: normalizeTable(c[1]), file: file.path, line: lineAt(masked, st.start + c.index) });
      const e = ENABLE_RLS.exec(st.text);
      if (e) rlsEnabled.add(normalizeTable(e[1]));
    }
  }
  const createdHere = new Set(created.map((c) => c.table));

  for (const f of files) {
    if (f.status !== "A") {
      findings.push({
        file: f.path,
        line: null,
        rule: "edited-applied-migration",
        severity: "blocker",
        summary: f.status === "D" ? "A migration from the base branch is deleted." : "A migration from the base branch is changed.",
        why: "Databases that already ran this migration do not run it again, so they drift from the new SQL.",
        suggestion: "Revert the change. Put the new SQL in a new migration file.",
        source: "static",
      });
    }
  }

  // Pass 2: statement rules.
  for (const { file, masked } of parsed) {
    for (const st of splitStatements(masked)) {
      for (const r of RULES) {
        const m = r.re.exec(st.text);
        if (!m) continue;
        pushUnique(findings, {
          file: file.path,
          line: lineAt(masked, st.start + m.index),
          rule: r.rule,
          severity: r.severity,
          summary: r.summary,
          why: r.why,
          suggestion: r.suggestion,
          source: "static",
        });
      }

      if (/^\s*ALTER\s+TABLE\b/i.test(st.text)) {
        for (const cl of topLevelClauses(st.text)) {
          const body = cl.text.replace(/^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?\S+\s*/i, "");
          if (!/^\s*ADD\b/i.test(body)) continue;
          if (/^\s*ADD\s+(?:CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|EXCLUDE)\b/i.test(body)) continue;
          if (!/\bNOT\s+NULL\b/i.test(body) || /\bDEFAULT\b|\bGENERATED\b/i.test(body)) continue;
          const at = st.start + cl.start + (cl.text.search(/\bADD\b/i) || 0);
          pushUnique(findings, {
            file: file.path,
            line: lineAt(masked, at),
            rule: "add-not-null-without-default",
            severity: "warning",
            summary: "The migration adds a NOT NULL column without a default.",
            why: "The migration fails if the table already has rows.",
            suggestion: "Add a DEFAULT, or add the column as nullable, backfill it, then set NOT NULL.",
            source: "static",
          });
        }
      }

      const idx = CREATE_INDEX.exec(st.text);
      if (idx && !idx[1] && !createdHere.has(normalizeTable(idx[2]))) {
        pushUnique(findings, {
          file: file.path,
          line: lineAt(masked, st.start + idx.index),
          rule: "index-without-concurrently",
          severity: "info",
          summary: "The index is created without CONCURRENTLY on an existing table.",
          why: "CREATE INDEX blocks writes to the table until it ends. On a large table this can take minutes.",
          suggestion: "Use CREATE INDEX CONCURRENTLY in a migration that does not run in a transaction.",
          source: "static",
        });
      }
    }
  }

  if (opts.rls) {
    for (const c of created) {
      if (c.table.includes(".")) continue; // only the public schema is exposed by the Supabase API
      if (rlsEnabled.has(c.table)) continue;
      pushUnique(findings, {
        file: c.file,
        line: c.line,
        rule: "table-without-rls",
        severity: "blocker",
        summary: `The new table \`${c.table}\` has no row level security.`,
        why: "In Supabase, a table in the public schema without RLS is open to anyone with the anon key.",
        suggestion: `Add \`ALTER TABLE ${c.table} ENABLE ROW LEVEL SECURITY;\` and the policies you need.`,
        source: "static",
      });
    }
  }
  return findings;
}

/**
 * Drizzle journal check for one migrations folder.
 * `journal` is the parsed `meta/_journal.json`, `sqlFiles` the `.sql` names in the folder,
 * `added` the `.sql` names this PR adds.
 */
export function journalFindings(
  dir: string,
  journal: unknown,
  sqlFiles: string[],
  added: string[],
): Finding[] {
  const entries = (journal as { entries?: { tag?: unknown }[] })?.entries;
  if (!Array.isArray(entries)) return [];
  const tags = new Set(entries.map((e) => String(e.tag)));
  const names = new Set(sqlFiles.map((f) => f.replace(/\.sql$/, "")));
  const prefix = dir ? `${dir}/` : "";
  const out: Finding[] = [];
  for (const a of added) {
    const tag = a.replace(/\.sql$/, "");
    if (!tags.has(tag)) {
      out.push({
        file: `${prefix}${a}`,
        line: null,
        rule: "journal-mismatch",
        severity: "warning",
        summary: "The migration is not in `meta/_journal.json`.",
        why: "drizzle-kit migrate runs only the migrations in the journal, so this file does not run.",
        suggestion: "Create migrations with `drizzle-kit generate`, not by hand, or add the journal entry.",
        source: "static",
      });
    }
  }
  for (const tag of tags) {
    if (!names.has(tag)) {
      out.push({
        file: `${prefix}meta/_journal.json`,
        line: null,
        rule: "journal-mismatch",
        severity: "warning",
        summary: `The journal has \`${tag}\`, but there is no \`${tag}.sql\`.`,
        why: "drizzle-kit migrate fails when a journal entry has no SQL file.",
        suggestion: "Restore the SQL file or remove the entry with `drizzle-kit drop`.",
        source: "static",
      });
    }
  }
  return out;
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

export function verdictOf(findings: Finding[]): Verdict {
  if (findings.some((f) => f.severity === "blocker")) return "blocking";
  if (findings.some((f) => f.severity === "warning")) return "needs-attention";
  return "safe";
}

const SEVERITY_ORDER: Record<Severity, number> = { blocker: 0, warning: 1, info: 2 };

/**
 * Combine static findings with Claude's answer. Static findings always stay.
 * Claude findings for files outside the PR are dropped and listed in `dropped`.
 */
export function mergeFindings(
  staticFindings: Finding[],
  answer: ClaudeAnswer | null,
  files: ChangedFile[],
): { findings: Finding[]; rollback: { file: string; notes: string }[]; dropped: string[] } {
  const findings = [...staticFindings];
  const rollback: { file: string; notes: string }[] = [];
  const dropped: string[] = [];
  const known = new Set(files.map((f) => f.path));
  for (const m of answer?.migrations ?? []) {
    if (!known.has(m.file)) {
      dropped.push(m.file);
      continue;
    }
    if (m.rollback_notes.trim()) rollback.push({ file: m.file, notes: m.rollback_notes.trim() });
    for (const f of m.findings) pushUnique(findings, { ...f, file: m.file, source: "claude" });
  }
  findings.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      a.file.localeCompare(b.file) ||
      (a.line ?? 0) - (b.line ?? 0),
  );
  return { findings, rollback, dropped: [...new Set(dropped)] };
}

// ---------------------------------------------------------------- render

export const COMMENT_MARKER = "<!-- migration-review -->";
const MAX_COMMENT = 60_000;

/** Make model or file text safe for a GitHub comment: no HTML, no @mentions, no table breaks. */
export function escapeText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@(?=[A-Za-z0-9-])/g, "@​")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

const VERDICT_TITLE: Record<Verdict, string> = {
  blocking: "🔴 blocking",
  "needs-attention": "🟡 needs attention",
  safe: "🟢 safe",
};
const SEVERITY_ICON: Record<Severity, string> = { blocker: "🔴", warning: "🟡", info: "🔵" };

export function renderComment(report: Report): string {
  const out: string[] = [COMMENT_MARKER, `## Migration review: ${VERDICT_TITLE[report.verdict]}`, ""];
  if (report.summary) out.push(escapeText(report.summary), "");
  out.push(
    `Migrations: ${report.files.map((f) => `\`${escapeText(f.path)}\` (${f.status})`).join(", ")}`,
    "",
  );
  if (report.findings.length === 0) out.push("No findings.", "");
  else {
    out.push("| | Rule | Where | Finding | What to do |", "| --- | --- | --- | --- | --- |");
    for (const f of report.findings) {
      const where = `\`${escapeText(f.file)}${f.line ? `:${f.line}` : ""}\``;
      const src = f.source === "claude" ? " (Claude)" : "";
      out.push(
        `| ${SEVERITY_ICON[f.severity]} | \`${escapeText(f.rule)}\`${src} | ${where} | ${escapeText(f.summary)} ${escapeText(f.why)} | ${escapeText(f.suggestion)} |`,
      );
    }
    out.push("");
  }
  if (report.rollback.length > 0) {
    out.push("### Rollback", "");
    for (const r of report.rollback) out.push(`- \`${escapeText(r.file)}\`: ${escapeText(r.notes)}`);
    out.push("");
  }
  const claudeNote =
    report.claude === "ok"
      ? "Static rules run without Claude. Findings marked (Claude) are advice: check them."
      : report.claude === "skipped"
        ? "Only static rules ran (no Claude review)."
        : `Only static rules ran. Claude review failed: ${escapeText(report.claude.replace(/^failed:\s*/, ""))}`;
  out.push(`<sub>${claudeNote} Base \`${report.base.slice(0, 12)}\`, head \`${report.head.slice(0, 12)}\`.</sub>`);
  let text = out.join("\n") + "\n";
  if (text.length > MAX_COMMENT) {
    text = text.slice(0, MAX_COMMENT) + "\n\n… (cut: the comment is too long, see the job artifact)\n";
  }
  return text;
}

// ---------------------------------------------------------------- args

export interface Args {
  repo: string;
  base: string;
  head: string;
  globs: string[];
  rls: boolean;
  maxTurns: number;
  model?: string;
  staticOnly: boolean;
  inputJson?: string;
  commentOut?: string;
  failOn: "none" | "blocker" | "warning";
}

export const DEFAULT_GLOBS = ["**/drizzle/**/*.sql", "**/migrations/**/*.sql"];
export const MAX_TURNS_MIN = 4;
export const MAX_TURNS_MAX = 20;
export const MAX_TURNS_DEFAULT = 10;

export function parseArgs(argv: string[]): Args {
  const args: Args = {
    repo: process.cwd(),
    base: "origin/main",
    head: "HEAD",
    globs: [],
    rls: true,
    maxTurns: MAX_TURNS_DEFAULT,
    staticOnly: false,
    failOn: "none",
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
      case "--base": args.base = value(); break;
      case "--head": args.head = value(); break;
      case "--glob":
        args.globs.push(...value().split(/[\n,]/).map((g) => g.trim()).filter(Boolean));
        break;
      case "--no-rls": args.rls = false; break;
      case "--max-turns": args.maxTurns = Number(value()); break;
      case "--model": args.model = value(); break;
      case "--static-only": args.staticOnly = true; break;
      case "--input-json": args.inputJson = value(); break;
      case "--comment-out": args.commentOut = value(); break;
      case "--fail-on": {
        const v = value();
        if (v !== "none" && v !== "blocker" && v !== "warning") throw new Error("--fail-on must be none, blocker or warning");
        args.failOn = v;
        break;
      }
      case "-h":
      case "--help": throw new HelpRequested();
      default: throw new Error(`Unknown option: ${flag}`);
    }
  }
  if (args.globs.length === 0) args.globs = [...DEFAULT_GLOBS];
  if (
    !Number.isInteger(args.maxTurns) ||
    args.maxTurns < MAX_TURNS_MIN ||
    args.maxTurns > MAX_TURNS_MAX
  ) {
    throw new Error(`--max-turns must be an integer from ${MAX_TURNS_MIN} to ${MAX_TURNS_MAX}`);
  }
  return args;
}

/** Exit code for --fail-on: 5 when the verdict reaches the threshold. */
export function failExitCode(verdict: Verdict, failOn: Args["failOn"]): number {
  if (failOn === "blocker" && verdict === "blocking") return 5;
  if (failOn === "warning" && verdict !== "safe") return 5;
  return 0;
}

export class HelpRequested extends Error {}

export const HELP = `Usage: migration-review [options]

Review the SQL migrations changed between --base and --head. Static rules run
first and need no API key. Then Claude (Agent SDK, read-only tools) adds context
findings and rollback notes. No database access, no file edits.

Options:
  --repo <path>        Repository to read (default: current directory)
  --base <ref>         Base of the diff, merge-base is used (default: origin/main)
  --head <ref>         Head of the diff (default: HEAD)
  --glob <pattern>     Migration files, repeatable or comma separated
                       (default: ${DEFAULT_GLOBS.join(", ")})
  --no-rls             Skip the Supabase RLS rule (not a Supabase project)
  --max-turns <n>      Agent turn cap, ${MAX_TURNS_MIN}-${MAX_TURNS_MAX} (default: ${MAX_TURNS_DEFAULT})
  --model <id>         Claude model (default: CLI default)
  --static-only        Skip Claude, run only the static rules
  --input-json <file>  Skip Claude and use this answer (for tests and replays)
  --comment-out <file> Write the Markdown PR comment to this file
  --fail-on <level>    none | blocker | warning (default: none)

Output: the report JSON on stdout, logs on stderr.
Exit codes: 0 ok, 1 error, 5 the verdict reached --fail-on.
A Claude failure is not an error: the report then has only static findings.`;
