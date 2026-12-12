import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { USE_CASE_NOTIFICATION_KINDS_0041 } from "./context-work-ddl.ts";
import {
  ESERCIZIO_ADVISORY_LOCK,
  ESERCIZIO_DDL,
  ESERCIZIO_INDEXES,
  ESERCIZIO_NAMED_CONSTRAINTS,
  ESERCIZIO_NOTICE_KINDS,
  ESERCIZIO_PROBE_SQL,
  ESERCIZIO_ROLLBACK_SWEEP_SQL,
  ESERCIZIO_TABLES,
  EVENTS_ADDED_COLUMNS,
  MISSING_FACTORY_FOR_ESERCIZIO_MESSAGE,
  RECIPE_PROJECT_COLUMNS,
  RECIPE_PROJECT_CONSTRAINTS,
  RELEASE_RE,
  RUN_REF_RE,
  USE_CASE_NOTIFICATION_KINDS_0045,
} from "./use-case-hub-esercizio-ddl.ts";
import { ALERT_KINDS, EVENT_KINDS, EXERCISE_LIMITS, HUMAN_OUTCOMES, RUN_OUTCOMES, STEPS } from "../use-cases/esercizio/vocab.ts";

// Migrazione 0045 e self-heal: «Esercizio» (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2). Le prove sul database
// stanno in src/lib/db/use-case-hub-esercizio.integration.test.ts. ENSURE_VERSION 39 (la 8.0d-2 e le aree sono uscite senza migrazione
// rilascio, che esce prima).

const migration = readFileSync(new URL("../../../drizzle/0045_esercizio.sql", import.meta.url), "utf8");
const ensureSchema = readFileSync(new URL("./ensure-schema.ts", import.meta.url), "utf8");
const doctor = readFileSync(new URL("../../../scripts/use-case-admin/doctor.ts", import.meta.url), "utf8");
const runbook = readFileSync(new URL("../../../docs/casi-duso/RUNBOOK.md", import.meta.url), "utf8");

const normalize = (sql: string) =>
  sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();

function topLevelFunction(source: string, signature: string) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `manca: ${signature}`);
  const end = source.indexOf("\n}\n", start);
  assert.notEqual(end, -1, `fine non trovata: ${signature}`);
  return source.slice(start, end + 2);
}

const PRELUDE = ["SELECT set_config('lock_timeout', '3s', true);", "SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-esercizio-ddl'));"];
const table = (name: string) => ESERCIZIO_DDL.find((s) => s.startsWith(`CREATE TABLE IF NOT EXISTS ${name} (`)) ?? "";

const ddlColumns = (statement: string) =>
  statement
    .slice(statement.indexOf("(") + 1, statement.lastIndexOf(")"))
    .split("\n")
    .map((line) => line.trim().match(/^([a-z_][a-z0-9_]*) (uuid|varchar|char|timestamptz|boolean|integer|smallint|bigint|numeric|jsonb)\b/)?.[1])
    .filter((n): n is string => Boolean(n));

test("0045: le due righe di apertura, poi gli statement del self-heal nello stesso ordine, e nient'altro", () => {
  const body = normalize(migration);
  assert.ok(body.startsWith(normalize(PRELUDE.join("\n"))), "il file comincia con lock_timeout e l'advisory lock");
  assert.equal(ESERCIZIO_ADVISORY_LOCK, "unbundle:use-case-esercizio-ddl");
  let cursor = 0;
  for (const statement of ESERCIZIO_DDL) {
    const found = body.indexOf(normalize(statement), cursor);
    assert.notEqual(found, -1, `manca o è fuori ordine: ${statement.slice(0, 80)}`);
    cursor = found + normalize(statement).length;
  }
  const rest = [...PRELUDE, ...ESERCIZIO_DDL].reduce((text, statement) => text.replace(normalize(statement), ""), body);
  assert.equal(rest.trim(), "");
  assert.match(migration, /psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle\/0045_esercizio\.sql/);
  assert.match(migration, /ENSURE_VERSION 39/);
});

test("solo aggiunte: prima le tabelle con le chiavi esterne, poi il progetto, per ultima la campanella; niente di più stretto", () => {
  assert.match(ESERCIZIO_DDL[0], /IF to_regclass\('public\.use_case_projects'\) IS NULL OR to_regclass\('public\.use_case_notifications'\) IS NULL THEN\s+RAISE EXCEPTION/);
  assert.ok(ESERCIZIO_DDL[0].includes(`'${MISSING_FACTORY_FOR_ESERCIZIO_MESSAGE}'`));
  for (const statement of ESERCIZIO_DDL) {
    assert.doesNotMatch(statement, /\bRENAME\b|\bTRUNCATE\b|\bINSERT\b|\bUPDATE\b|\bDELETE FROM\b|ALTER COLUMN|SET NOT NULL|CREATE\s+EXTENSION|CREATE\s+(OR REPLACE\s+)?(FUNCTION|TRIGGER)/i);
  }
  // Il solo DROP è quello del blocco della campanella, che rimette il vincolo più largo con lo stesso nome.
  const drops = ESERCIZIO_DDL.filter((s) => /\bDROP\b/.test(s));
  assert.equal(drops.length, 1);
  assert.match(drops[0], /DROP CONSTRAINT IF EXISTS use_case_notifications_kind_check/);
  const tables = ESERCIZIO_DDL.map((s) => s.match(/^CREATE TABLE IF NOT EXISTS (\w+) \(/)?.[1]).filter(Boolean);
  assert.deepEqual(tables, [...ESERCIZIO_TABLES]);
  const indexes = ESERCIZIO_DDL.map((s) => s.match(/^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+) ON/)?.[1]).filter(Boolean);
  assert.deepEqual(indexes, [...ESERCIZIO_INDEXES]);
  const alters = ESERCIZIO_DDL.filter((s) => s.startsWith("ALTER TABLE"));
  assert.deepEqual(alters, [
    "ALTER TABLE use_case_agent_events ADD COLUMN IF NOT EXISTS unread_by_agent boolean NOT NULL DEFAULT false;",
    "ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_key varchar(40);",
    "ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_version integer;",
    "ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_name varchar(120);",
    "ALTER TABLE use_case_projects ADD COLUMN IF NOT EXISTS recipe_steps jsonb;",
  ]);
  // (Revisione) La colonna dello storico anche con ADD COLUMN IF NOT EXISTS, subito dopo la tabella e con lo stesso tipo: un
  // database con la prima stesura della 0045 la riceve.
  const events = ESERCIZIO_DDL.findIndex((s) => s.startsWith("CREATE TABLE IF NOT EXISTS use_case_agent_events ("));
  assert.equal(ESERCIZIO_DDL[events + 1], alters[0]);
  assert.ok(ESERCIZIO_DDL[events].includes("\n  unread_by_agent boolean NOT NULL DEFAULT false,\n"));
  assert.deepEqual([...EVENTS_ADDED_COLUMNS], ["unread_by_agent"]);
  // L'ordine dei lock: le tabelle nuove (chiavi esterne), poi il progetto, poi la campanella.
  const lastTable = Math.max(...ESERCIZIO_TABLES.map((name) => ESERCIZIO_DDL.findIndex((s) => s.startsWith(`CREATE TABLE IF NOT EXISTS ${name} (`))));
  const firstProject = ESERCIZIO_DDL.findIndex((s) => s.startsWith("ALTER TABLE use_case_projects"));
  const bellLock = ESERCIZIO_DDL.findIndex((s) => s === "SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-alerts-ddl'));");
  assert.ok(lastTable < firstProject && firstProject < bellLock && bellLock === ESERCIZIO_DDL.length - 2);
  assert.match(ESERCIZIO_DDL[ESERCIZIO_DDL.length - 1], /ALTER TABLE use_case_notifications DROP CONSTRAINT IF EXISTS use_case_notifications_kind_check;/);
  // Il vincolo della ricetta si aggiunge solo se il suo nome non c'è: la 0045 due volte non cambia niente.
  const recipe = ESERCIZIO_DDL.find((s) => s.includes("use_case_projects_recipe_check")) ?? "";
  for (const c of RECIPE_PROJECT_CONSTRAINTS) {
    assert.ok(recipe.includes(`IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.use_case_projects'::regclass AND conname = '${c.name}') THEN`), c.name);
  }
});

test("le tabelle: nessuna colonna sulla persona tranne chi ha agito nello storico e chi ha creato o revocato una chiave", () => {
  assert.deepEqual(ddlColumns(table("use_case_agent_keys")), [
    "id",
    "workspace_id",
    "use_case_id",
    "token_hash",
    "token_prefix",
    "replaces_key_id",
    "created_by_user_id",
    "created_at",
    "expires_at",
    "last_used_at",
    "revoked_at",
    "revoked_reason",
    "revoked_by_user_id",
  ]);
  assert.ok(!/\b(token|secret|key|chiave)\s+(text|varchar)/i.test(table("use_case_agent_keys")), "mai una colonna con la chiave");
  for (const name of ["use_case_agent_state", "use_case_agent_settings", "use_case_agent_runs", "use_case_alerts", "use_case_judgments"]) {
    const columns = ddlColumns(table(name));
    assert.ok(columns.length > 5, name);
    assert.deepEqual(
      columns.filter((c) => /user|person|email|name|actor|reviewer|by$/.test(c)),
      [],
      `${name}: nessuna colonna sulla persona`,
    );
  }
  assert.deepEqual(
    ddlColumns(table("use_case_agent_events")).filter((c) => /user|actor/.test(c)),
    ["actor_user_id"],
  );
  assert.match(table("use_case_agent_events"), /CONSTRAINT use_case_agent_events_actor_check CHECK \(side <> 'unbundle' OR actor_user_id IS NULL\)/);
  // Tutto si cancella con lo use case e con il workspace.
  for (const name of ESERCIZIO_TABLES) {
    assert.match(table(name), /\n {2}use_case_id uuid NOT NULL REFERENCES use_cases\(id\) ON DELETE CASCADE,/, name);
    assert.match(table(name), /\n {2}workspace_id uuid NOT NULL REFERENCES workspaces\(id\) ON DELETE CASCADE,/, name);
  }
  // Nessun testo libero dell'agente: le sole colonne di testo libero sono le note delle persone e le impostazioni del team.
  for (const name of ["use_case_agent_runs", "use_case_judgments"]) {
    assert.doesNotMatch(table(name), /\b(text|note|testo|message|prompt|output)\b\s+(text|varchar)/i, name);
  }
});

test("i CHECK sono il vocabolario: gradini, esiti, eventi, allarmi; un allarme aperto per caso, tipo e giudice", () => {
  const state = table("use_case_agent_state");
  for (const step of STEPS) assert.ok(state.includes(`'${step}'`), step);
  const runs = table("use_case_agent_runs");
  for (const o of RUN_OUTCOMES) assert.ok(runs.includes(`'${o}'`), o);
  for (const o of HUMAN_OUTCOMES) assert.ok(runs.includes(`'${o}'`), o);
  for (const k of EVENT_KINDS) assert.ok(table("use_case_agent_events").includes(`'${k}'`), k);
  for (const k of ALERT_KINDS) {
    assert.ok(table("use_case_alerts").includes(`'${k}'`), k);
    assert.ok(k.length <= EXERCISE_LIMITS.alertKind, k);
  }
  for (const k of EVENT_KINDS) assert.ok(k.length <= EXERCISE_LIMITS.eventKind, k);
  assert.ok(ESERCIZIO_DDL.includes("CREATE UNIQUE INDEX IF NOT EXISTS use_case_alerts_open_unique ON use_case_alerts (use_case_id, kind, coalesce(judge, '')) WHERE status = 'aperto';"));
  assert.ok(ESERCIZIO_DDL.includes("CREATE UNIQUE INDEX IF NOT EXISTS use_case_agent_runs_ref_unique ON use_case_agent_runs (use_case_id, run_ref) WHERE run_ref IS NOT NULL;"));
  assert.match(table("use_case_judgments"), /CONSTRAINT use_case_judgments_run_judge_unique UNIQUE \(use_case_id, run_ref, judge\)/);
  // Un gradino chiesto alla volta: una colonna sola nello stato.
  assert.equal((state.match(/requested_step varchar/g) ?? []).length, 1);
  assert.match(state, /CONSTRAINT use_case_agent_state_judges_check CHECK \(NOT judges_on OR judges_cap_usd IS NOT NULL\)/, "i giudici si accendono solo con il tetto");
  assert.match(state, /judges_on boolean NOT NULL DEFAULT false,/, "i giudici partono spenti");
  assert.ok(RUN_REF_RE.test("3f2b9c1e-5d6a-4f0b-9c1e-0a1b2c3d4e5f") && !RUN_REF_RE.test("corto") && !RUN_REF_RE.test("con spazio dentro"));
  assert.ok(RELEASE_RE.test("a1b2c3d") && RELEASE_RE.test("a".repeat(40)) && !RELEASE_RE.test("A1B2C3D") && !RELEASE_RE.test("a1b2c3"));
});

test("la campanella: gli otto tipi nuovi, al massimo 16 caratteri, dopo quelli della 0041", () => {
  assert.deepEqual([...ESERCIZIO_NOTICE_KINDS], ["allarme", "agente_fermo", "agente_acceso", "gradino_pronto", "gradino_chiesto", "gradino_nuovo", "gradino_modifica", "prova_finita"]);
  for (const kind of ESERCIZIO_NOTICE_KINDS) assert.ok(kind.length <= 16, kind);
  assert.deepEqual([...USE_CASE_NOTIFICATION_KINDS_0045], [...USE_CASE_NOTIFICATION_KINDS_0041, ...ESERCIZIO_NOTICE_KINDS]);
  const widening = ESERCIZIO_DDL[ESERCIZIO_DDL.length - 1];
  for (const kind of USE_CASE_NOTIFICATION_KINDS_0045) assert.ok(widening.includes(`'${kind}'`), kind);
  assert.equal(ESERCIZIO_ROLLBACK_SWEEP_SQL, `DELETE FROM use_case_notifications WHERE kind IN (${ESERCIZIO_NOTICE_KINDS.map((k) => `'${k}'`).join(", ")});`);
});

test("la sonda copre ogni tabella, indice, vincolo con nome, colonna della ricetta e dello storico e tipo della campanella", () => {
  for (const name of ESERCIZIO_TABLES) assert.ok(ESERCIZIO_PROBE_SQL.includes(`to_regclass('public.${name}') IS NOT NULL`), name);
  for (const name of ESERCIZIO_INDEXES) assert.ok(ESERCIZIO_PROBE_SQL.includes(`to_regclass('public.${name}') IS NOT NULL`), name);
  for (const column of RECIPE_PROJECT_COLUMNS) assert.ok(ESERCIZIO_PROBE_SQL.includes(`'${column}'`), column);
  // (Revisione) Un database con la prima stesura della 0045 (lo storico senza `unread_by_agent`) non passa la sonda.
  assert.ok(
    ESERCIZIO_PROBE_SQL.includes(
      `WHERE table_schema = 'public' AND table_name = 'use_case_agent_events' AND column_name IN ('unread_by_agent')\n  ) = ${EVENTS_ADDED_COLUMNS.length}\n`,
    ),
    ESERCIZIO_PROBE_SQL,
  );
  for (const kind of ESERCIZIO_NOTICE_KINDS) assert.ok(ESERCIZIO_PROBE_SQL.includes(`'''${kind}'''`), kind);
  // Ogni vincolo con nome della migrazione è nell'elenco della sonda, e viceversa.
  const named = new Set([...migration.matchAll(/CONSTRAINT (use_case_(?:agent_\w+|alerts_\w+|judgments_\w+|projects_recipe_check))/g)].map((m) => m[1]));
  assert.deepEqual([...named].sort(), [...ESERCIZIO_NAMED_CONSTRAINTS].sort());
  assert.match(ESERCIZIO_PROBE_SQL, new RegExp(`\\) = ${ESERCIZIO_NAMED_CONSTRAINTS.length}\\n`));
});

test("il self-heal: dopo la 0044, mai da un'anteprima, non fatale, riprova dopo 5 minuti, nella sonda; ENSURE_VERSION 39", () => {
  // (8.3b) La 0046 porta ENSURE_VERSION a 40 e viene dopo: qui «almeno 39» e «dopo la 0044».
  assert.ok(Number(ensureSchema.match(/const ENSURE_VERSION = (\d+);/)?.[1]) >= 39, "ENSURE_VERSION almeno 39");
  const runOnce = topLevelFunction(ensureSchema, "async function runOnce(): Promise<void> {");
  assert.ok(runOnce.indexOf("await runAirEmailDdlSafely();") < runOnce.indexOf("await runEsercizioDdlSafely();"), "dopo la 0044");
  const safely = topLevelFunction(ensureSchema, "async function runEsercizioDdlSafely(): Promise<void> {");
  assert.match(safely, /if \(process\.env\.VERCEL_ENV === "preview"\) return;/);
  assert.match(safely, /esercizioDdlFailedAt = Date\.now\(\);/);
  const run = topLevelFunction(ensureSchema, "export async function runEsercizioDdl(statements: readonly string[] = ESERCIZIO_DDL): Promise<void> {");
  assert.match(run, /SELECT set_config\('lock_timeout', '3s', true\)/);
  assert.match(run, /pg_advisory_xact_lock\(hashtext\('\$\{ESERCIZIO_ADVISORY_LOCK\}'\)\)/);
  const ensure = topLevelFunction(ensureSchema, "export async function ensureDbSchema(): Promise<void> {");
  assert.match(ensure, /esercizioDdlFailedAt !== null && Date\.now\(\) - esercizioDdlFailedAt >= REFERENTS_DDL_RETRY_MS/);
  assert.match(ensureSchema, /AND \$\{sql\.raw\(ESERCIZIO_PROBE_SQL\)\}/);
});

test("use-case-admin doctor dice migrazione0045, solo da leggere", () => {
  assert.match(doctor, /import \{ ESERCIZIO_PROBE_SQL \} from "\.\.\/\.\.\/src\/lib\/db\/use-case-hub-esercizio-ddl\.ts";/);
  assert.match(doctor, /const m0045 = \(await ctx\.db\.read\(`SELECT \$\{ESERCIZIO_PROBE_SQL\} AS ok`\)\)\[0\]\?\.ok === true;/);
  assert.match(doctor, /migrazione0045: m0045,/);
});

test("RUNBOOK §10.29: la 0045 dal self-heal, la sonda, a mano solo di riserva, il ritorno indietro con la pulizia della campanella", () => {
  const start = runbook.indexOf("### 10.29 ");
  assert.notEqual(start, -1, "manca §10.29");
  const next = runbook.indexOf("\n### ", start + 1);
  const section = runbook.slice(start, next === -1 ? undefined : next);
  assert.match(section, /0045/);
  assert.match(section, /`ENSURE_VERSION` 39/);
  assert.match(section, /`migrazione0045: true`/);
  assert.match(section, /psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle\/0045_esercizio\.sql/);
  assert.ok(section.includes(ESERCIZIO_ROLLBACK_SWEEP_SQL), "la pulizia della campanella, come nella specifica");
  assert.match(section, /Mai drizzle-kit, mai `db:push`/);
  assert.match(section, /AGENT_FACTORY_SPENTO=1/);
});
