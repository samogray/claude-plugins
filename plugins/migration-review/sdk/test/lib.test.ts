import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  escapeText,
  failExitCode,
  globToRegExp,
  journalFindings,
  lineAt,
  maskSql,
  mergeFindings,
  parseArgs,
  parseNameStatus,
  renderComment,
  runStaticChecks,
  selectMigrations,
  splitStatements,
  validateAgainstSchema,
  verdictOf,
  type ClaudeAnswer,
  type MigrationInput,
} from "../src/lib.js";

const schema = JSON.parse(
  readFileSync(
    new URL("../../skills/migration-review/references/migration-review.schema.json", import.meta.url),
    "utf8",
  ),
);

const rules = (files: MigrationInput[], rls = true) =>
  runStaticChecks(files, { rls }).map((f) => `${f.rule}@${f.line ?? "-"}`).sort();

const added = (content: string, path = "drizzle/0001_x.sql"): MigrationInput => ({ path, status: "A", content });

test("glob matches root and nested migration folders", () => {
  const re = globToRegExp("**/drizzle/**/*.sql");
  assert.ok(re.test("drizzle/0001_init.sql"));
  assert.ok(re.test("packages/db/drizzle/0001_init.sql"));
  assert.ok(re.test("drizzle/sub/0001.sql"));
  assert.ok(!re.test("drizzle/meta/_journal.json"));
  assert.ok(!re.test("src/drizzle.sql"));
  assert.ok(globToRegExp("supabase/migrations/*.sql").test("supabase/migrations/20260101_a.sql"));
});

test("name-status parses renames and selects migrations", () => {
  const files = parseNameStatus("A\tdrizzle/0002_b.sql\nM\tsrc/a.ts\nR100\tdrizzle/0001_a.sql\tdrizzle/0001_c.sql\n");
  assert.deepEqual(files[2], { status: "R", path: "drizzle/0001_c.sql", oldPath: "drizzle/0001_a.sql" });
  assert.deepEqual(selectMigrations(files, ["**/drizzle/**/*.sql"]).map((f) => f.path), [
    "drizzle/0002_b.sql",
    "drizzle/0001_c.sql",
  ]);
});

test("masking hides comments, strings and dollar bodies but keeps lines", () => {
  const sql = "-- DROP TABLE a;\nINSERT INTO t VALUES ('drop table x; it''s ok');\nCREATE FUNCTION f() RETURNS void AS $$ BEGIN DROP TABLE y; END $$ LANGUAGE plpgsql;\nDROP TABLE z;";
  const masked = maskSql(sql);
  assert.equal(masked.length, sql.length);
  assert.equal(masked.split("\n").length, sql.split("\n").length);
  assert.deepEqual(rules([added(sql)]), ["drop-table@4"]);
  assert.equal(splitStatements(masked).length, 3);
  assert.equal(lineAt(sql, sql.indexOf("DROP TABLE z")), 4);
});

test("destructive statements are blockers with lines", () => {
  const sql = [
    'ALTER TABLE "users" DROP COLUMN "age";',
    "--> statement-breakpoint",
    'DROP TABLE "posts" CASCADE;',
    "TRUNCATE logs;",
  ].join("\n");
  assert.deepEqual(rules([added(sql)]), ["drop-column@1", "drop-table@3", "truncate@4"]);
});

test("type change, rename, set not null and drop index are warnings", () => {
  const sql = [
    'ALTER TABLE "users" ALTER COLUMN "age" SET DATA TYPE bigint;',
    'ALTER TABLE "users" RENAME COLUMN "name" TO "full_name";',
    'ALTER TABLE "users" ALTER COLUMN "email" SET NOT NULL;',
    'DROP INDEX IF EXISTS "users_email_idx";',
  ].join("\n");
  assert.deepEqual(rules([added(sql)]), ["alter-column-type@1", "drop-other@4", "rename@2", "set-not-null@3"]);
});

test("NOT NULL column needs a default", () => {
  assert.deepEqual(rules([added('ALTER TABLE "users" ADD COLUMN "locale" text NOT NULL;')]), [
    "add-not-null-without-default@1",
  ]);
  assert.deepEqual(rules([added("ALTER TABLE users ADD COLUMN locale text DEFAULT 'en' NOT NULL;")]), []);
  assert.deepEqual(rules([added("ALTER TABLE users ADD CONSTRAINT c CHECK (a IS NOT NULL);")]), []);
  assert.deepEqual(
    rules([added("ALTER TABLE users ADD COLUMN a int DEFAULT 1 NOT NULL,\n  ADD COLUMN b int NOT NULL;")]),
    ["add-not-null-without-default@2"],
  );
});

test("RLS is checked across files and only for the public schema", () => {
  const create = added('CREATE TABLE IF NOT EXISTS "public"."notes" ("id" uuid PRIMARY KEY);', "drizzle/0001_a.sql");
  const enable = added('ALTER TABLE "notes" ENABLE ROW LEVEL SECURITY;', "drizzle/0002_b.sql");
  assert.deepEqual(rules([create]), ["table-without-rls@1"]);
  assert.deepEqual(rules([create, enable]), []);
  assert.deepEqual(rules([create], false), []);
  assert.deepEqual(rules([added("CREATE TABLE private.audit (id int);")]), []);
});

test("index without CONCURRENTLY only on existing tables", () => {
  assert.deepEqual(rules([added('CREATE INDEX "users_email_idx" ON "users" USING btree ("email");')]), [
    "index-without-concurrently@1",
  ]);
  assert.deepEqual(rules([added("CREATE INDEX CONCURRENTLY i ON users (email);")]), []);
  const sameFile = "CREATE TABLE t (id int);\nALTER TABLE t ENABLE ROW LEVEL SECURITY;\nCREATE INDEX i ON t (id);";
  assert.deepEqual(rules([added(sameFile)]), []);
});

test("permissive policy is a warning", () => {
  const sql = "CREATE POLICY p ON notes FOR SELECT TO anon USING (true);";
  assert.deepEqual(rules([added(sql)]), ["permissive-rls-policy@1"]);
  assert.deepEqual(rules([added("CREATE POLICY p ON notes USING (auth.uid() = user_id);")]), []);
});

test("edited, renamed or deleted base migrations are blockers", () => {
  const out = runStaticChecks(
    [
      { path: "drizzle/0001_a.sql", status: "M", content: "SELECT 1;" },
      { path: "drizzle/0002_b.sql", status: "D", content: null },
    ],
    { rls: true },
  );
  assert.deepEqual(out.map((f) => `${f.rule}:${f.severity}`), [
    "edited-applied-migration:blocker",
    "edited-applied-migration:blocker",
  ]);
});

test("old SQL in a changed base migration is not checked again", () => {
  const edited = { path: "drizzle/0000_init.sql", status: "M", content: "CREATE TABLE users (id int);\n-- edit" };
  const index = added("CREATE INDEX i ON users (id);");
  assert.deepEqual(rules([edited, index]), ["edited-applied-migration@-", "index-without-concurrently@1"]);
});

test("Drizzle journal must match the SQL files", () => {
  const journal = { entries: [{ tag: "0000_init" }, { tag: "0001_lost" }] };
  const out = journalFindings("drizzle", journal, ["0000_init.sql", "0002_new.sql"], ["0002_new.sql"]);
  assert.deepEqual(out.map((f) => f.file).sort(), ["drizzle/0002_new.sql", "drizzle/meta/_journal.json"]);
  assert.deepEqual(journalFindings("drizzle", { nope: 1 }, [], ["a.sql"]), []);
});

const answer: ClaudeAnswer = {
  summary: "The column is still used in the tRPC router.",
  migrations: [
    {
      file: "drizzle/0001_x.sql",
      rollback_notes: "Not reversible: the column data is deleted.",
      findings: [
        {
          rule: "dropped-column-still-used",
          severity: "blocker",
          line: 1,
          summary: "users.age is still read in src/server/users.ts.",
          why: "Old code fails during the deploy.",
          suggestion: "Remove the reads first.",
        },
        { rule: "drop-column", severity: "blocker", line: 1, summary: "dup", why: "dup", suggestion: "dup" },
      ],
    },
    { file: "src/other.sql", rollback_notes: "", findings: [] },
  ],
};

test("schema accepts the answer and rejects bad findings", () => {
  assert.equal(validateAgainstSchema(schema, answer).ok, true);
  const bad = { summary: "", migrations: [{ file: "a", rollback_notes: "", findings: [{ rule: "Bad Rule", severity: "high" }] }] };
  const r = validateAgainstSchema(schema, bad);
  assert.equal(r.ok, false);
  if (!r.ok) assert.ok(r.errors.length >= 3, r.errors.join("\n"));
});

test("merge keeps static findings, dedupes and drops unknown files", () => {
  const files = [{ status: "A", path: "drizzle/0001_x.sql" }];
  const stat = runStaticChecks([added('ALTER TABLE "users" DROP COLUMN "age";')], { rls: true });
  const m = mergeFindings(stat, answer, files);
  assert.deepEqual(m.findings.map((f) => `${f.rule}:${f.source}`), [
    "drop-column:static",
    "dropped-column-still-used:claude",
  ]);
  assert.deepEqual(m.dropped, ["src/other.sql"]);
  assert.equal(m.rollback.length, 1);
  assert.equal(verdictOf(m.findings), "blocking");
  assert.equal(verdictOf([]), "safe");
});

test("comment escapes model text and has the marker", () => {
  assert.equal(escapeText("<b>@team | x</b>"), "&lt;b&gt;@​team \\| x&lt;/b&gt;");
  const text = renderComment({
    verdict: "needs-attention",
    summary: "Ping @samogray <!-- migration-review -->",
    base: "a".repeat(40),
    head: "b".repeat(40),
    files: [{ status: "A", path: "drizzle/0001_x.sql" }],
    findings: [],
    rollback: [],
    claude: "failed: timeout",
  });
  assert.ok(text.startsWith("<!-- migration-review -->\n"));
  assert.equal(text.split("<!-- migration-review -->").length, 2, "the marker must appear once");
  assert.match(text, /🟡 needs attention/);
  assert.match(text, /Claude review failed: timeout/);
  assert.ok(!text.includes("@samogray"));
});

test("args: defaults, globs, caps and fail-on", () => {
  const a = parseArgs([]);
  assert.equal(a.maxTurns, 10);
  assert.equal(a.globs.length, 2);
  assert.deepEqual(parseArgs(["--glob", "db/*.sql, x/**/*.sql"]).globs, ["db/*.sql", "x/**/*.sql"]);
  assert.throws(() => parseArgs(["--max-turns", "50"]), /4 to 20/);
  assert.throws(() => parseArgs(["--fail-on", "all"]), /none, blocker/);
  assert.equal(failExitCode("blocking", "blocker"), 5);
  assert.equal(failExitCode("needs-attention", "blocker"), 0);
  assert.equal(failExitCode("needs-attention", "warning"), 5);
  assert.equal(failExitCode("blocking", "none"), 0);
});
