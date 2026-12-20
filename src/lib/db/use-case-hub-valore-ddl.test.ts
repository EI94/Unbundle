import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { USE_CASE_NOTIFICATION_KINDS_0045 } from "./use-case-hub-esercizio-ddl.ts";
import {
  MISSING_FOR_VALORE_MESSAGE,
  PROGRAM_RATE_COLUMNS,
  PROGRAM_RATE_CONSTRAINTS,
  USE_CASE_NOTIFICATION_KINDS_0046,
  VALORE_ADVISORY_LOCK,
  VALORE_DDL,
  VALORE_INDEXES,
  VALORE_NAMED_CONSTRAINTS,
  VALORE_NOTICE_KINDS,
  VALORE_PROBE_SQL,
  VALORE_ROLLBACK_REVOKE_SQL,
  VALORE_ROLLBACK_SWEEP_SQL,
  VALORE_TABLES,
} from "./use-case-hub-valore-ddl.ts";
import {
  ANSWERED_MEASURE_STATUSES,
  BENEFIT_KEY_RE,
  CONFIRMED_MEASURE_STATUSES,
  IMPROVEMENT_KINDS,
  IMPROVEMENT_REPO_RE,
  IMPROVEMENT_SCOPES,
  IMPROVEMENT_STATES,
  MEASURE_KINDS,
  MEASURE_LIMITS,
  MEASURE_MONTH_RE,
  MEASURE_STATUSES,
} from "../use-cases/valore/vocab.ts";

// Migrazione 0046 e self-heal: «Valore e ricette» (rilascio 8.3b, docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.3). Le prove sul
// database stanno in src/lib/db/use-case-hub-valore.integration.test.ts. ENSURE_VERSION 40: la 0045 (8.3a) ha preso il 39.

const migration = readFileSync(new URL("../../../drizzle/0046_valore_e_ricette.sql", import.meta.url), "utf8");
const ensureSchema = readFileSync(new URL("./ensure-schema.ts", import.meta.url), "utf8");
const doctor = readFileSync(new URL("../../../scripts/use-case-admin/doctor.ts", import.meta.url), "utf8");
const runbook = readFileSync(new URL("../../../docs/casi-duso/RUNBOOK.md", import.meta.url), "utf8");
const vercel = JSON.parse(readFileSync(new URL("../../../vercel.json", import.meta.url), "utf8")) as { git?: { deploymentEnabled?: Record<string, boolean> } };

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

const PRELUDE = ["SELECT set_config('lock_timeout', '3s', true);", "SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-valore-ddl'));"];
const table = (name: string) => VALORE_DDL.find((s) => s.startsWith(`CREATE TABLE IF NOT EXISTS ${name} (`)) ?? "";

const ddlColumns = (statement: string) =>
  statement
    .slice(statement.indexOf("(") + 1, statement.lastIndexOf(")"))
    .split("\n")
    .map((line) => line.trim().match(/^([a-z_][a-z0-9_]*) (uuid|varchar|char|timestamptz|boolean|integer|smallint|bigint|numeric|jsonb|date)\b/)?.[1])
    .filter((n): n is string => Boolean(n));

test("0046: le due righe di apertura, poi gli statement del self-heal nello stesso ordine, e nient'altro", () => {
  const body = normalize(migration);
  assert.ok(body.startsWith(normalize(PRELUDE.join("\n"))), "il file comincia con lock_timeout e l'advisory lock");
  assert.equal(VALORE_ADVISORY_LOCK, "unbundle:use-case-valore-ddl");
  let cursor = 0;
  for (const statement of VALORE_DDL) {
    const found = body.indexOf(normalize(statement), cursor);
    assert.notEqual(found, -1, `manca o è fuori ordine: ${statement.slice(0, 80)}`);
    cursor = found + normalize(statement).length;
  }
  const rest = [...PRELUDE, ...VALORE_DDL].reduce((text, statement) => text.replace(normalize(statement), ""), body);
  assert.equal(rest.trim(), "");
  assert.match(migration, /psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle\/0046_valore_e_ricette\.sql/);
  assert.match(migration, /dopo la 0045, ENSURE_VERSION 40/);
});

test("solo aggiunte: prima le tabelle con le chiavi esterne, poi il «Programma», per ultima la campanella; niente di più stretto", () => {
  assert.match(VALORE_DDL[0], /IF to_regclass\('public\.use_case_agent_runs'\) IS NULL OR to_regclass\('public\.program_settings'\) IS NULL OR to_regclass\('public\.use_case_referent_requests'\) IS NULL/);
  assert.ok(VALORE_DDL[0].includes(`'${MISSING_FOR_VALORE_MESSAGE}'`));
  for (const statement of VALORE_DDL) {
    assert.doesNotMatch(statement, /\bRENAME\b|\bTRUNCATE\b|\bINSERT\b|\bUPDATE\b|\bDELETE FROM\b|ALTER COLUMN|SET NOT NULL|CREATE\s+EXTENSION|CREATE\s+(OR REPLACE\s+)?(FUNCTION|TRIGGER)/i);
  }
  // Il solo DROP è quello del blocco della campanella, che rimette il vincolo più largo con lo stesso nome.
  const drops = VALORE_DDL.filter((s) => /\bDROP\b/.test(s));
  assert.equal(drops.length, 1);
  assert.match(drops[0], /DROP CONSTRAINT IF EXISTS use_case_notifications_kind_check/);
  const tables = VALORE_DDL.map((s) => s.match(/^CREATE TABLE IF NOT EXISTS (\w+) \(/)?.[1]).filter(Boolean);
  assert.deepEqual(tables, [...VALORE_TABLES]);
  const indexes = VALORE_DDL.map((s) => s.match(/^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\w+) ON/)?.[1]).filter(Boolean);
  assert.deepEqual(indexes, [...VALORE_INDEXES]);
  const alters = VALORE_DDL.filter((s) => s.startsWith("ALTER TABLE"));
  assert.deepEqual(alters, ["ALTER TABLE program_settings ADD COLUMN IF NOT EXISTS usd_eur_rate numeric(10,6);"]);
  assert.deepEqual([...PROGRAM_RATE_COLUMNS], ["usd_eur_rate"]);
  // L'ordine dei lock: le tabelle nuove (chiavi esterne), poi il «Programma», poi la campanella.
  const lastTable = Math.max(...VALORE_TABLES.map((name) => VALORE_DDL.findIndex((s) => s.startsWith(`CREATE TABLE IF NOT EXISTS ${name} (`))));
  const program = VALORE_DDL.findIndex((s) => s.startsWith("ALTER TABLE program_settings"));
  const bellLock = VALORE_DDL.findIndex((s) => s === "SELECT pg_advisory_xact_lock(hashtext('unbundle:use-case-alerts-ddl'));");
  assert.ok(lastTable < program && program < bellLock && bellLock === VALORE_DDL.length - 2);
  assert.match(VALORE_DDL[VALORE_DDL.length - 1], /ALTER TABLE use_case_notifications DROP CONSTRAINT IF EXISTS use_case_notifications_kind_check;/);
  // Il vincolo del cambio si aggiunge solo se il suo nome non c'è: la 0046 due volte non cambia niente.
  const rate = VALORE_DDL.find((s) => s.includes("program_settings_usd_eur_rate_check")) ?? "";
  for (const c of PROGRAM_RATE_CONSTRAINTS) {
    assert.ok(rate.includes(`IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.program_settings'::regclass AND conname = '${c.name}') THEN`), c.name);
  }
  assert.match(rate, /CHECK \(usd_eur_rate IS NULL OR \(usd_eur_rate > 0 AND usd_eur_rate <= 10\)\)/);
});

test("le tabelle: nessuna colonna sulla persona e nessun testo libero; tutto se ne va con lo use case e con il workspace", () => {
  assert.deepEqual(ddlColumns(table("use_case_value_measures")), [
    "id",
    "workspace_id",
    "use_case_id",
    "month",
    "benefit_key",
    "kind",
    "status",
    "work_alone",
    "work_checked",
    "minutes_before",
    "minutes_before_on",
    "minutes_now",
    "hourly_cost_eur",
    "value_eur",
    "answer_work",
    "answer_minutes_now",
    "answer_eur",
    "request_id",
    "asked_at",
    "answered_at",
    "created_at",
    "updated_at",
  ]);
  assert.deepEqual(ddlColumns(table("factory_improvements")), [
    "id",
    "kind",
    "scope",
    "workspace_id",
    "use_case_id",
    "repo",
    "number",
    "recipe_key",
    "state",
    "draft",
    "opened_at",
    "merged_at",
    "closed_at",
    "gh_updated_at",
    "reminded_at",
    "created_at",
    "updated_at",
  ]);
  for (const name of VALORE_TABLES) {
    const columns = ddlColumns(table(name));
    // Art. 15.4 e §2.7: mai chi ha risposto, mai chi ha aperto o approvato una PR.
    assert.deepEqual(
      columns.filter((c) => /user|person|email|name|actor|author|reviewer|by$|login|sender/.test(c)),
      [],
      `${name}: nessuna colonna sulla persona`,
    );
    // Nessun testo libero: niente titoli, corpi o note (solo numeri, codici e date).
    assert.deepEqual(
      columns.filter((c) => /title|body|text|note|comment|message|label|description/.test(c)),
      [],
      `${name}: nessun testo libero`,
    );
  }
  const measures = table("use_case_value_measures");
  assert.match(measures, /\n {2}use_case_id uuid NOT NULL REFERENCES use_cases\(id\) ON DELETE CASCADE,/);
  assert.match(measures, /\n {2}workspace_id uuid NOT NULL REFERENCES workspaces\(id\) ON DELETE CASCADE,/);
  // Accanto alla richiesta, come la conferma della 5.1: una richiesta cancellata lascia la misura senza richiesta.
  assert.match(measures, /\n {2}request_id uuid REFERENCES use_case_referent_requests\(id\) ON DELETE SET NULL,/);
  const improvements = table("factory_improvements");
  // Una proposta al modello non ha workspace: gli altri sì, e se ne vanno con il workspace e con lo use case.
  assert.match(improvements, /\n {2}workspace_id uuid REFERENCES workspaces\(id\) ON DELETE CASCADE,/);
  assert.match(improvements, /\n {2}use_case_id uuid REFERENCES use_cases\(id\) ON DELETE CASCADE,/);
  assert.match(improvements, /CONSTRAINT factory_improvements_where_check CHECK \(\(scope = 'modello'\) = \(workspace_id IS NULL\) AND \(scope = 'caso'\) = \(use_case_id IS NOT NULL\)\)/);
  assert.match(improvements, /CONSTRAINT factory_improvements_recipe_check CHECK \(\(kind = 'ricetta'\) = \(recipe_key IS NOT NULL\) AND \(kind <> 'ricetta' OR scope = 'modello'\)\)/);
});

test("i CHECK sono il vocabolario: stati, tipi, ambiti, mesi, chiavi; una misura per use case, mese e beneficio; una riga per PR", () => {
  const measures = table("use_case_value_measures");
  for (const s of MEASURE_STATUSES) assert.ok(measures.includes(`'${s}'`), s);
  for (const k of MEASURE_KINDS) assert.ok(measures.includes(`'${k}'`), k);
  assert.match(measures, /status varchar\(14\) NOT NULL DEFAULT 'proposta'/);
  assert.ok(MEASURE_STATUSES.every((s) => s.length <= 14));
  assert.match(measures, /CONSTRAINT use_case_value_measures_unique UNIQUE \(use_case_id, month, benefit_key\)/);
  assert.match(measures, new RegExp(`\\(status IN \\(${ANSWERED_MEASURE_STATUSES.map((s) => `'${s}'`).join(", ")}\\)\\) = \\(answered_at IS NOT NULL\\)`));
  assert.match(measures, new RegExp(`status NOT IN \\(${CONFIRMED_MEASURE_STATUSES.map((s) => `'${s}'`).join(", ")}\\) OR \\(value_eur IS NOT NULL`));
  assert.ok(measures.includes(`CHECK (work_alone IS NULL OR work_alone BETWEEN 0 AND ${MEASURE_LIMITS.workMax})`));
  assert.ok(measures.includes(`CHECK (minutes_now IS NULL OR minutes_now BETWEEN 0 AND ${MEASURE_LIMITS.minutesMax})`));
  assert.ok(measures.includes(`CHECK (value_eur IS NULL OR value_eur BETWEEN 0 AND ${MEASURE_LIMITS.valueEurMax})`));
  assert.ok(MEASURE_MONTH_RE.test("2027-03") && !MEASURE_MONTH_RE.test("2027-13") && !MEASURE_MONTH_RE.test("2027-3") && !MEASURE_MONTH_RE.test("2027-03-01"));
  assert.ok(BENEFIT_KEY_RE.test("preparare_risposta") && BENEFIT_KEY_RE.test("tempo-1") && !BENEFIT_KEY_RE.test("-tempo") && !BENEFIT_KEY_RE.test("a".repeat(41)));
  const improvements = table("factory_improvements");
  for (const k of IMPROVEMENT_KINDS) assert.ok(improvements.includes(`'${k}'`), k);
  for (const s of IMPROVEMENT_SCOPES) assert.ok(improvements.includes(`'${s}'`), s);
  for (const s of IMPROVEMENT_STATES) assert.ok(improvements.includes(`'${s}'`), s);
  // (B6b) Una riga per PR come la cercano le letture e `ON CONFLICT` (`factory-improvements.ts`): il repository in minuscolo.
  // I nomi non sono quelli di prova della 0046 mai uscita (su `repo`): un database con quelli trova la sonda falsa e il
  // self-heal aggiunge questi, senza un DROP.
  assert.ok(VALORE_DDL.includes("CREATE UNIQUE INDEX IF NOT EXISTS factory_improvements_client_pr_unique ON factory_improvements (workspace_id, lower(repo), number) WHERE workspace_id IS NOT NULL;"));
  assert.ok(VALORE_DDL.includes("CREATE UNIQUE INDEX IF NOT EXISTS factory_improvements_model_pr_unique ON factory_improvements (lower(repo), number) WHERE workspace_id IS NULL;"));
  for (const old of ["factory_improvements_client_unique", "factory_improvements_model_unique"]) {
    assert.ok(!VALORE_DDL.some((s) => s.includes(old)) && !(VALORE_INDEXES as readonly string[]).includes(old), old);
  }
  assert.deepEqual(VALORE_DDL.filter((s) => /^CREATE UNIQUE INDEX/.test(s) && !/\blower\(repo\)/.test(s)), [], "ogni indice unico delle proposte è su lower(repo)");
  assert.ok(IMPROVEMENT_REPO_RE.test("Voltaen/agent-factory-modello") && !IMPROVEMENT_REPO_RE.test("https://github.com/a/b") && !IMPROVEMENT_REPO_RE.test("solo-nome"));
});

test("la campanella: i tre tipi nuovi, al massimo 16 caratteri, dopo quelli della 0045; il ritorno indietro li toglie", () => {
  // (B6b) `misura_non_so`: la risposta «Non so» ha il suo testo (non porta un valore misurato).
  assert.deepEqual([...VALORE_NOTICE_KINDS], ["misura", "miglioramento", "misura_non_so"]);
  for (const kind of VALORE_NOTICE_KINDS) assert.ok(kind.length <= 16, kind);
  assert.deepEqual([...USE_CASE_NOTIFICATION_KINDS_0046], [...USE_CASE_NOTIFICATION_KINDS_0045, ...VALORE_NOTICE_KINDS]);
  const widening = VALORE_DDL[VALORE_DDL.length - 1];
  for (const kind of USE_CASE_NOTIFICATION_KINDS_0046) assert.ok(widening.includes(`'${kind}'`), kind);
  assert.equal(VALORE_ROLLBACK_SWEEP_SQL, "DELETE FROM use_case_notifications WHERE kind IN ('misura', 'miglioramento', 'misura_non_so');");
});

test("il ritorno indietro: le richieste vive con la sola misura si revocano in un blocco solo, con link, coda e misure", () => {
  const sql = VALORE_ROLLBACK_REVOKE_SQL;
  assert.ok(sql.startsWith("DO $$") && sql.endsWith("END $$;"), "un solo statement: una transazione");
  assert.equal((sql.match(/\$\$/g) ?? []).length, 2);
  // Solo le richieste vive che portano la misura e nient'altro: nessuna domanda, nessuna conferma del referente.
  assert.match(sql, /WHERE r\.status = 'inviata'\s+AND EXISTS \(SELECT 1 FROM use_case_value_measures m WHERE m\.request_id = r\.id\)/);
  assert.match(sql, /AND NOT EXISTS \(SELECT 1 FROM use_case_referent_request_items i WHERE i\.request_id = r\.id\)/);
  assert.match(sql, /AND NOT EXISTS \(SELECT 1 FROM use_case_referent_checks k WHERE k\.request_id = r\.id\)/);
  assert.match(sql, /SET status = 'revocata', revoked_at = now\(\), revoked_reason = 'revisore', version = r\.version \+ 1/);
  assert.match(sql, /UPDATE use_case_referent_tokens SET revoked_at = now\(\) WHERE request_id = ANY \(ids\) AND revoked_at IS NULL;/);
  assert.match(sql, /UPDATE use_case_referent_emails SET status = 'annullata', cancel_reason = 'revocata'/);
  assert.match(sql, /UPDATE use_case_referent_email_items SET state = 'tolta', drop_reason = 'revocata'/);
  assert.match(sql, /cancel_reason = 'nessuna_voce'/);
  assert.match(sql, /UPDATE use_case_value_measures SET status = 'senza_risposta', updated_at = now\(\) WHERE request_id = ANY \(ids\) AND status = 'proposta';/);
  // (B6b) Nelle richieste che restano vive le novità in coda non contano più la misura: restano le domande aggiunte dalla
  // nascita dell'e-mail (dopo il primo invio) e il filo; senza, la voce si toglie. Solo per ridurre: si può rilanciare.
  assert.match(sql, /least\(it\.new_questions, it\.clarifications \+ it\.replies \+ \(SELECT count\(\*\) FROM use_case_referent_request_items qi\s+WHERE qi\.request_id = r\.id AND qi\.added_at >= e\.created_at AND qi\.added_at > r\.sent_at\)\) AS n/);
  assert.match(sql, /WHERE it\.kind = 'nuove' AND it\.state = 'in_coda' AND e\.status IN \('in_coda', 'errore'\)\s+AND EXISTS \(SELECT 1 FROM use_case_value_measures m WHERE m\.request_id = r\.id AND m\.asked_at >= e\.created_at AND m\.asked_at > r\.sent_at\)/);
  assert.match(sql, /drop_reason = CASE WHEN kept\.n > 0 THEN NULL ELSE 'solo_misura' END\s+FROM kept WHERE it\.email_id = kept\.email_id AND it\.request_id = kept\.request_id AND kept\.n < it\.new_questions;/);
  assert.match(sql, /AND \(y\.request_id = ANY \(ids\) OR y\.drop_reason = 'solo_misura'\)\);/);
  assert.ok(sql.indexOf("'solo_misura' END") < sql.indexOf("cancel_reason = 'nessuna_voce'"), "prima le voci, poi i promemoria rimasti senza");
  // Nessun dato cancellato: si revoca e si annulla, le righe restano.
  assert.doesNotMatch(sql, /\bDELETE\b|\bDROP\b|\bTRUNCATE\b/);
});

test("la sonda copre ogni tabella, indice, vincolo con nome, la colonna del cambio e i tipi della campanella", () => {
  for (const name of VALORE_TABLES) assert.ok(VALORE_PROBE_SQL.includes(`to_regclass('public.${name}') IS NOT NULL`), name);
  for (const name of VALORE_INDEXES) assert.ok(VALORE_PROBE_SQL.includes(`to_regclass('public.${name}') IS NOT NULL`), name);
  assert.ok(
    VALORE_PROBE_SQL.includes(`WHERE table_schema = 'public' AND table_name = 'program_settings' AND column_name IN ('usd_eur_rate')\n  ) = ${PROGRAM_RATE_COLUMNS.length}\n`),
    VALORE_PROBE_SQL,
  );
  for (const kind of VALORE_NOTICE_KINDS) assert.ok(VALORE_PROBE_SQL.includes(`'''${kind}'''`), kind);
  // Ogni vincolo con nome della migrazione è nell'elenco della sonda, e viceversa.
  const named = new Set([...migration.matchAll(/CONSTRAINT ((?:use_case_value_measures|factory_improvements)_\w+|program_settings_usd_eur_rate_check)/g)].map((m) => m[1]));
  assert.deepEqual([...named].sort(), [...VALORE_NAMED_CONSTRAINTS].sort());
  assert.match(VALORE_PROBE_SQL, new RegExp(`\\) = ${VALORE_NAMED_CONSTRAINTS.length}\\n`));
});

test("il self-heal: dopo la 0045, per ultima, mai da un'anteprima, non fatale, riprova dopo 5 minuti, nella sonda; ENSURE_VERSION 40", () => {
  assert.ok(Number(ensureSchema.match(/const ENSURE_VERSION = (\d+);/)?.[1]) >= 40, "ENSURE_VERSION almeno 40");
  assert.match(ensureSchema, /import \{ VALORE_ADVISORY_LOCK, VALORE_DDL, VALORE_PROBE_SQL \} from "\.\/use-case-hub-valore-ddl\.ts";/);
  const runOnce = topLevelFunction(ensureSchema, "async function runOnce(): Promise<void> {");
  assert.ok(runOnce.indexOf("await runEsercizioDdlSafely();") < runOnce.indexOf("await runValoreDdlSafely();"), "dopo la 0045");
  assert.ok(!runOnce.includes("await runValoreDdl();"), "la 0046 passa solo dalla versione che non lancia");
  const safely = topLevelFunction(ensureSchema, "async function runValoreDdlSafely(): Promise<void> {");
  assert.match(safely, /^async function runValoreDdlSafely\(\): Promise<void> \{\s+if \(process\.env\.VERCEL_ENV === "preview"\) return;/);
  assert.match(safely, /try \{\s+await runValoreDdl\(\);\s+valoreDdlFailedAt = null;\s+\} catch \(err\) \{\s+valoreDdlFailedAt = Date\.now\(\);/);
  assert.ok(!/\bthrow\b/.test(safely), "nessun rilancio");
  assert.match(safely, /0046 self-heal failed/);
  const run = topLevelFunction(ensureSchema, "export async function runValoreDdl(statements: readonly string[] = VALORE_DDL): Promise<void> {");
  assert.match(run, /SELECT set_config\('lock_timeout', '3s', true\)/);
  assert.match(run, /pg_advisory_xact_lock\(hashtext\('\$\{VALORE_ADVISORY_LOCK\}'\)\)/);
  const ensure = topLevelFunction(ensureSchema, "export async function ensureDbSchema(): Promise<void> {");
  assert.match(ensure, /valoreDdlFailedAt !== null && Date\.now\(\) - valoreDdlFailedAt >= REFERENTS_DDL_RETRY_MS/);
  assert.match(ensure, /ensurePromise = ensurePromise\.then\(runValoreDdlSafely\);/);
  assert.match(ensureSchema, /AND \$\{sql\.raw\(ESERCIZIO_PROBE_SQL\)\}\n\s+AND \$\{sql\.raw\(VALORE_PROBE_SQL\)\}/);
});

test("use-case-admin doctor dice migrazione0046, solo da leggere", () => {
  assert.match(doctor, /import \{ VALORE_PROBE_SQL \} from "\.\.\/\.\.\/src\/lib\/db\/use-case-hub-valore-ddl\.ts";/);
  assert.match(doctor, /const m0046 = \(await ctx\.db\.read\(`SELECT \$\{VALORE_PROBE_SQL\} AS ok`\)\)\[0\]\?\.ok === true;/);
  assert.match(doctor, /migrazione0046: m0046,/);
});

test("RUNBOOK §10.32: la 0046 dal self-heal, la sonda, a mano solo di riserva, il ritorno indietro con la revoca e la pulizia", () => {
  const start = runbook.indexOf("### 10.32 ");
  assert.notEqual(start, -1, "manca §10.32");
  const next = runbook.indexOf("\n### ", start + 1);
  const section = runbook.slice(start, next === -1 ? undefined : next);
  assert.match(section, /0046/);
  assert.match(section, /`ENSURE_VERSION` 40/);
  assert.match(section, /`migrazione0046: true`/);
  assert.match(section, /psql --no-psqlrc --single-transaction --set=ON_ERROR_STOP=1 -f drizzle\/0046_valore_e_ricette\.sql/);
  assert.ok(section.includes(VALORE_ROLLBACK_REVOKE_SQL), "la revoca delle richieste con la sola misura, come nella specifica");
  assert.ok(section.includes(VALORE_ROLLBACK_SWEEP_SQL), "la pulizia della campanella, come nella specifica");
  assert.ok(section.indexOf(VALORE_ROLLBACK_REVOKE_SQL) < section.indexOf(VALORE_ROLLBACK_SWEEP_SQL), "prima la revoca, poi la campanella");
  assert.ok(section.indexOf(VALORE_ROLLBACK_SWEEP_SQL) < section.indexOf("Promote del deploy di prima"), "poi il Promote");
  assert.match(section, /Mai drizzle-kit, mai `db:push`/);
  // (B6b) La revoca si rilancia subito dopo il Promote: fino al Promote il cron o «Chiedi di nuovo» possono fare una richiesta
  // nuova con la sola misura. Le richieste con la sola misura già completate restano.
  const rollback = section.slice(section.indexOf("**Ritorno indietro:**"), section.indexOf("**Variabili:**"));
  assert.match(rollback, /^1\. Prima di premere il Promote, e di nuovo subito dopo,/m);
  assert.match(rollback, /un giro del cron dei referenti o un «Chiedi di nuovo»/);
  assert.match(rollback, /Le richieste con la sola misura già completate restano/);
  assert.match(rollback, /^3\. Promote del deploy di prima, un passo su Vercel\. Subito dopo, di nuovo il passo 1 e il passo 2\./m);
  // (B6b) «Nessuna risposta» solo con qualcosa di aperto oltre alla misura; la prima misura conta dal primo «In rodaggio».
  assert.match(section, /né «Nessuna risposta» all'ultimo promemoria \(nemmeno una richiesta con domande, quando resta aperta solo la misura\)/);
  assert.match(section, /dossier «In rodaggio» prima delle sintesi di prova di dicembre: contano dal primo «In rodaggio»/);
  // (B6) La sezione intera: che cosa cambia per pacchetto, prima e dopo il deploy, i rischi che restano.
  for (const part of ["**Che cosa cambia:**", "**Prima del deploy:**", "**Ritorno indietro:**", "**Dopo il deploy, a mano**", "**Rischi residui:**"]) assert.ok(section.includes(part), part);
  for (const pkg of ["(B2)", "(B3)", "(B4)", "(B5)"]) assert.ok(section.includes(pkg), pkg);
  // Quello che si guarda dopo il deploy: i conteggi dei due cron, i log della pagina.
  for (const name of ["measuresPrepared", "measureRequests", "measuresJoined", "measuresNoReferent", "measuresUnanswered", "improvementsReminded", "improvementErrors", "ricette_non_lette", "proposte_non_lette", "voci_valore_non_lette"]) {
    assert.ok(section.includes(name), name);
  }
  // (B6b) Le consegne vecchie rimandate da GitHub: sempre anche l'ultima di ogni PR.
  assert.match(section, /si rimanda sempre anche l'ultima di ogni PR/);
  assert.doesNotMatch(section, /### 10\.31 /, "la 8.3b è la §10.32: la §10.31 è il rilascio Slack");
});

test("(B6b) RUNBOOK §10.32, il valore misurato: quanti use case in uso il mantenimento nuovo tocca, prima del deploy; i mesi a metà", () => {
  const start = runbook.indexOf("### 10.32 ");
  const next = runbook.indexOf("\n### ", start + 1);
  const section = runbook.slice(start, next === -1 ? undefined : next);
  // B3-4: il fatto del 20/12 e la lettura per contarli, in sola lettura, solo conteggi.
  assert.match(section, /20\/12\/2026[^\n]*0 use case «In uso»/);
  const before = section.slice(section.indexOf("**Prima del deploy:**"), section.indexOf("**Ritorno indietro:**"));
  const sizing = /```sql\n(SELECT count\(\*\) AS in_uso[\s\S]*?)\n```/.exec(before)?.[1] ?? "";
  assert.ok(sizing, "la lettura che conta gli use case in uso sta in «Prima del deploy»");
  assert.match(sizing, /^SELECT /);
  assert.doesNotMatch(sizing, /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|GRANT)\b/i, "solo lettura");
  assert.doesNotMatch(sizing, /\b(title|name|email|code)\b/i, "solo conteggi: mai un nome o un codice di un cliente");
  for (const column of ["u.status = 'implemented'", "p.status = 'approvato'", "p.monthly_cost_eur", "use_case_agent_runs"]) assert.ok(sizing.includes(column), column);
  // B3-9: un mese con l'agente al lavoro solo per una parte conta come un mese intero.
  assert.match(section, /conta come un mese intero/);
});

test("(B6b) RUNBOOK §10.32, la misura: il referente della misura si sceglie in «Misura del mese», e c'è la campanella del «Non so»", () => {
  const start = runbook.indexOf("### 10.32 ");
  const next = runbook.indexOf("\n### ", start + 1);
  const section = runbook.slice(start, next === -1 ? undefined : next);
  const changes = section.slice(section.indexOf("**Che cosa cambia:**"), section.indexOf("**Migrazione 0046"));
  // B2-1: dopo l'avvio della realizzazione il referente della misura si sceglie in «Misura del mese», non nella scheda.
  assert.match(changes, /La misura va al referente della misura/);
  assert.match(changes, /lo si sceglie in «Misura del mese» \(«Indica il referente»/);
  assert.match(changes, /`valore_referente` \(nessun referente: porta a «Misura del mese»\)/);
  // B2-9: tre tipi nuovi della campanella, anche nella migrazione e nella prova dopo il deploy.
  assert.match(changes, /Tre tipi nuovi[^\n]*`misura_non_so`/);
  assert.match(section, /i tipi `misura`, `misura_non_so` e `miglioramento` della campanella/);
  const after = section.slice(section.indexOf("**La prima misura"), section.indexOf("**Rischi residui:**"));
  assert.match(after, /«Indica il referente»/);
  assert.match(after, /`misura_non_so`/);
});

test("vercel.json: il ramo della 8.3b e i rami dei pacchetti non si pubblicano (le anteprime usano il database di produzione)", () => {
  const off = vercel.git?.deploymentEnabled ?? {};
  for (const branch of ["feat/rilascio-8-3b", "feat/8-3b-misura", "feat/8-3b-valore", "feat/8-3b-ricette", "feat/8-3b-miglioramenti"]) {
    assert.equal(off[branch], false, branch);
  }
});
