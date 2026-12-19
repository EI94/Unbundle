/**
 * I dati finti della 8.3b (`fixtures.ts`) nel database (B1): le righe da scrivere su un database di prova perché le pagine di
 * B3 e B4 (e quelle di B2 e B5) abbiano qualcosa da mostrare prima dei dati veri. Li usano la prova sul database
 * (`fixtures.integration.test.ts`) e lo script `scripts/use-case-test/seed-valore.mjs` (solo su un database `hub_…` in
 * locale). Mai su un database vero.
 *
 * - **I mesi si spostano verso oggi:** marzo 2027 dei dati finti diventa il mese prima di `now` (a Roma), e con lui ogni
 *   mese, giorno e istante, così la finestra del valore misurato (i 3 mesi prima di oggi) li vede.
 * - Sugli use case dati, nell'ordine di `FIXTURE_CASES` (al massimo sei; quelli che mancano restano fuori): le misure
 *   (senza richiesta: le richieste dei dati finti non esistono), le sintesi delle esecuzioni dei mesi (volume, esiti e costo
 *   coerenti con le misure), la ricetta e la stima al mese dell'ultimo progetto (o un progetto approvato nuovo), le PR delle
 *   proposte, il cambio nel «Programma».
 * - Si può rilanciare: ogni scrittura salta quello che c'è già (le misure, le sintesi e le PR per chiave), tranne il
 *   progetto e il cambio, che tornano ai valori dei dati finti.
 * - (B6) Dopo, a parte, i fatti dell'Agent Factory ({@link factoryFixtureStatements}): il repository di famiglia di XX-0049,
 *   le firme del G3 e le modifiche unite con le sessioni. A parte perché le prove di B3 e B4 scrivono i loro e contano i
 *   loro numeri; lo script li scrive tutti e due.
 *
 * Modulo puro: costruisce solo statement `{ text, params }`.
 */
import { addDays } from "../../uc/notify/schedule.ts";
import { cast, jsonb, raw, toStatement, ucSql, type UcStatement } from "../../uc/sql/statement.ts";
import { romeToday } from "../quarter.ts";
import type { MonthCode } from "./contract.ts";
import {
  FIXTURE_CASES,
  FIXTURE_FACTORY,
  FIXTURE_FAMILY_REPO,
  FIXTURE_IMPROVEMENTS,
  FIXTURE_MEASURES,
  FIXTURE_MODEL_REPO,
  FIXTURE_MONTHLY_ESTIMATE_EUR,
  FIXTURE_RECIPES,
  FIXTURE_TODAY,
  FIXTURE_USD_EUR_RATE,
  type FixtureCode,
} from "./fixtures.ts";
import { valueMeasureColumns } from "./rows.ts";

export interface FixtureDbTarget {
  workspaceId: string;
  /** Gli use case del database, nell'ordine di `FIXTURE_CASES` (XX-0049, XX-0012, XX-0013, XX-0014, XX-0050, XX-0052). */
  useCaseIds: readonly string[];
  now: Date;
  /** Il repository modello delle PR finte (le PR del modello non hanno workspace): nelle prove uno con un suffisso. */
  modelRepo?: string;
}

const MONTH_RE = /^([0-9]{4})-([0-9]{2})$/;

function monthIndex(month: string): number {
  const m = MONTH_RE.exec(month);
  if (!m) throw new Error(`Mese non valido: ${month}`);
  return Number(m[1]) * 12 + (Number(m[2]) - 1);
}

function monthOf(index: number): MonthCode {
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}` as MonthCode;
}

/** Quanti mesi spostare i dati finti perché il mese di {@link FIXTURE_TODAY} sia il mese di `now` (a Roma). */
export function fixtureMonthShift(now: Date): number {
  return monthIndex(romeToday(now).slice(0, 7)) - monthIndex(FIXTURE_TODAY.slice(0, 7));
}

/** Un mese dei dati finti, spostato. */
export function shiftMonth(month: string, shift: number): MonthCode {
  return monthOf(monthIndex(month) + shift);
}

/** Un giorno `AAAA-MM-GG` dei dati finti, spostato di `shift` mesi (il giorno resta, al più l'ultimo del mese). */
export function shiftDay(day: string, shift: number): string {
  const month = shiftMonth(day.slice(0, 7), shift);
  const last = Number(addDays(`${shiftMonth(day.slice(0, 7), shift + 1)}-01`, -1).slice(8, 10));
  return `${month}-${String(Math.min(Number(day.slice(8, 10)), last)).padStart(2, "0")}`;
}

/** Un istante ISO dei dati finti, spostato di `shift` mesi (l'ora resta). */
export function shiftInstant(iso: string, shift: number): string {
  return `${shiftDay(iso.slice(0, 10), shift)}${iso.slice(10)}`;
}

/** Le sintesi finte di un caso in un mese: quante, quante unità ognuna, quante accettate e corrette, il costo dell'una. */
interface RunPlan {
  code: FixtureCode;
  month: string;
  runs: number;
  units: number | null;
  step: "2_approva_una_persona" | "3_da_solo_con_soglia";
  accepted: number;
  corrected: number;
  costUsd: number;
}

/** Le sintesi coerenti con le misure (il lavoro) e con il costo per mese (`FIXTURE_RUN_COSTS_USD`: 76,09 USD). */
const RUN_PLANS: readonly RunPlan[] = [
  // XX-0049: lavoro controllato 2.900, 3.000, 3.100 (50 esecuzioni, 47 accettate e 3 corrette: 94 % senza correzioni).
  { code: "XX-0049", month: "2027-01", runs: 50, units: 58, step: "2_approva_una_persona", accepted: 47, corrected: 3, costUsd: 76.09 / 50 },
  { code: "XX-0049", month: "2027-02", runs: 50, units: 60, step: "2_approva_una_persona", accepted: 47, corrected: 3, costUsd: 76.09 / 50 },
  { code: "XX-0049", month: "2027-03", runs: 50, units: 62, step: "2_approva_una_persona", accepted: 47, corrected: 3, costUsd: 76.09 / 50 },
  // XX-0012: un beneficio «euro»: il costo, 70 € al mese contro la stima di 50.
  { code: "XX-0012", month: "2027-02", runs: 20, units: null, step: "3_da_solo_con_soglia", accepted: 0, corrected: 0, costUsd: 76.09 / 20 },
  { code: "XX-0012", month: "2027-03", runs: 20, units: null, step: "3_da_solo_con_soglia", accepted: 0, corrected: 0, costUsd: 76.09 / 20 },
  // XX-0013: 400 unità fatte da solo a marzo.
  { code: "XX-0013", month: "2027-03", runs: 20, units: 20, step: "3_da_solo_con_soglia", accepted: 0, corrected: 0, costUsd: 0.05 },
  // XX-0014: 900 e 1.000 unità controllate.
  { code: "XX-0014", month: "2027-02", runs: 30, units: 30, step: "2_approva_una_persona", accepted: 30, corrected: 0, costUsd: 0.05 },
  { code: "XX-0014", month: "2027-03", runs: 40, units: 25, step: "2_approva_una_persona", accepted: 40, corrected: 0, costUsd: 0.05 },
];

/** L'approvazione dei progetti che i dati finti creano (la prima versione, «approvato»), con i mesi spostati. */
export function fixtureApprovedAt(shift: number): string {
  return `${shiftDay("2026-11-20", shift)}T10:00:00.000Z`;
}

/** Gli use case del database per codice dei casi finti (nell'ordine di `FIXTURE_CASES`; quelli che mancano restano fuori). */
function targetUseCases(t: FixtureDbTarget): Map<FixtureCode, string> {
  const out = new Map<FixtureCode, string>();
  FIXTURE_CASES.forEach((c, i) => {
    const target = t.useCaseIds[i];
    if (target) out.set(c.code, target);
  });
  return out;
}

/** Gli statement dei dati finti per un workspace di prova, in quest'ordine: misure, sintesi, progetti, PR, cambio. */
export function valueFixtureStatements(t: FixtureDbTarget): UcStatement[] {
  const shift = fixtureMonthShift(t.now);
  const ws = cast(t.workspaceId, "uuid");
  const useCaseOf = targetUseCases(t);
  const fixtureCodeOf = new Map<string, FixtureCode>(FIXTURE_CASES.map((c) => [c.useCaseId, c.code]));
  const statements: UcStatement[] = [];

  for (const m of FIXTURE_MEASURES) {
    const code = fixtureCodeOf.get(m.useCaseId);
    const useCaseId = code ? useCaseOf.get(code) : undefined;
    if (!useCaseId) continue;
    statements.push(
      toStatement(ucSql`INSERT INTO use_case_value_measures (workspace_id, use_case_id, month, benefit_key, kind, status, work_alone, work_checked, minutes_before,
  minutes_before_on, minutes_now, hourly_cost_eur, value_eur, answer_work, answer_minutes_now, answer_eur, request_id, asked_at, answered_at)
VALUES (${ws}, ${cast(useCaseId, "uuid")}, ${cast(shiftMonth(m.month, shift), "text")}, ${cast(m.benefitKey, "text")}, ${cast(m.kind, "text")}, ${cast(m.status, "text")},
  ${cast(m.workAlone, "int")}, ${cast(m.workChecked, "int")}, ${cast(m.minutesBefore, "numeric")}, ${cast(m.minutesBeforeOn ? shiftDay(m.minutesBeforeOn, shift) : null, "date")},
  ${cast(m.minutesNow, "numeric")}, ${cast(m.hourlyCostEur, "numeric")}, ${cast(m.valueEur, "numeric")}, ${cast(m.answerWork, "int")}, ${cast(m.answerMinutesNow, "numeric")},
  ${cast(m.answerEur, "numeric")}, NULL, ${cast(m.askedAt ? shiftInstant(m.askedAt, shift) : null, "timestamptz")}, ${cast(m.answeredAt ? shiftInstant(m.answeredAt, shift) : null, "timestamptz")})
ON CONFLICT (use_case_id, month, benefit_key) DO NOTHING`),
    );
  }

  for (const p of RUN_PLANS) {
    const useCaseId = useCaseOf.get(p.code);
    if (!useCaseId) continue;
    const month = shiftMonth(p.month, shift);
    const start = cast(`${month}-01T09:00:00.000Z`, "timestamptz");
    statements.push(
      toStatement(ucSql`INSERT INTO use_case_agent_runs (workspace_id, use_case_id, run_ref, outcome, duration_ms, cost_usd, occurred_at, step, units, human_outcome, human_outcome_at)
SELECT ${ws}, ${cast(useCaseId, "uuid")}, ${cast(`fx-${p.code.toLowerCase()}-${month}-`, "text")} || lpad(g::text, 4, '0'), 'fatto', 1200,
  round(${cast(p.costUsd, "numeric")}, 6), ${start} + ((g % 26) * interval '1 day'), ${cast(p.step, "text")}, ${cast(p.units, "int")},
  CASE WHEN g <= ${cast(p.accepted, "int")} THEN 'accettata' WHEN g <= ${cast(p.accepted + p.corrected, "int")} THEN 'corretta' END,
  CASE WHEN g <= ${cast(p.accepted + p.corrected, "int")} THEN ${start} + ((g % 26) * interval '1 day') + interval '2 hours' END
FROM generate_series(1, ${cast(p.runs, "int")}) AS g
ON CONFLICT (use_case_id, run_ref) WHERE run_ref IS NOT NULL DO NOTHING`),
    );
  }

  const approvedAt = cast(fixtureApprovedAt(shift), "timestamptz");
  for (const c of FIXTURE_CASES) {
    const useCaseId = useCaseOf.get(c.code);
    if (!useCaseId) continue;
    const recipe = c.recipe ? { key: c.recipe.key, version: c.recipe.version, ...recipeOf(c.recipe.key, c.recipe.version) } : null;
    const estimate = FIXTURE_MONTHLY_ESTIMATE_EUR[c.useCaseId] ?? null;
    if (!recipe && estimate === null) continue;
    const uc = cast(useCaseId, "uuid");
    const set = recipe
      ? ucSql`recipe_key = ${cast(recipe.key, "text")}, recipe_version = ${cast(recipe.version, "int")}, recipe_name = ${cast(recipe.name, "text")}, recipe_steps = ${jsonb(recipe.steps)}`
      : raw("recipe_key = NULL, recipe_version = NULL, recipe_name = NULL, recipe_steps = NULL");
    statements.push(
      toStatement(ucSql`WITH latest AS (
  SELECT p.id FROM use_case_projects p WHERE p.use_case_id = ${uc} AND p.workspace_id = ${ws} ORDER BY p.version DESC LIMIT 1
), upd AS (
  UPDATE use_case_projects p SET ${set}, monthly_cost_eur = coalesce(${cast(estimate, "numeric")}, p.monthly_cost_eur), updated_at = now()
  FROM latest WHERE p.id = latest.id RETURNING p.id
)
INSERT INTO use_case_projects (use_case_id, workspace_id, version, status, approved_at, monthly_cost_eur, recipe_key, recipe_version, recipe_name, recipe_steps)
SELECT ${uc}, ${ws}, 1, 'approvato', ${approvedAt}, ${cast(estimate, "numeric")}, ${cast(recipe?.key ?? null, "text")}, ${cast(recipe?.version ?? null, "int")},
  ${cast(recipe?.name ?? null, "text")}, ${recipe ? jsonb(recipe.steps) : raw("NULL::jsonb")}
WHERE NOT EXISTS (SELECT 1 FROM latest)`),
    );
  }

  const modelRepo = t.modelRepo ?? FIXTURE_MODEL_REPO;
  for (const p of FIXTURE_IMPROVEMENTS) {
    const useCaseId = p.useCase ? useCaseOf.get(p.useCase) : null;
    if (p.useCase && !useCaseId) continue;
    const model = p.scope === "modello";
    const repo = model ? modelRepo : p.repo;
    const opened = cast(new Date(t.now.getTime() - p.daysAgo * 86_400_000).toISOString(), "timestamptz");
    const ended = p.state === "aperta" ? raw("NULL::timestamptz") : ucSql`${opened} + interval '3 days'`;
    const merged = p.state === "unita" ? ucSql`${opened} + interval '3 days'` : raw("NULL::timestamptz");
    const recipeKey = "recipeKey" in p ? p.recipeKey : null;
    const conflict = model ? raw("(lower(repo), number) WHERE workspace_id IS NULL") : raw("(workspace_id, lower(repo), number) WHERE workspace_id IS NOT NULL");
    statements.push(
      toStatement(ucSql`INSERT INTO factory_improvements (kind, scope, workspace_id, use_case_id, repo, number, recipe_key, state, opened_at, merged_at, closed_at, gh_updated_at)
VALUES (${cast(p.kind, "text")}, ${cast(p.scope, "text")}, ${model ? raw("NULL::uuid") : ws}, ${cast(useCaseId ?? null, "uuid")}, ${cast(repo, "text")}, ${cast(p.number, "int")},
  ${cast(recipeKey, "text")}, ${cast(p.state, "text")}, ${opened}, ${merged}, ${ended}, ${opened})
ON CONFLICT ${conflict} DO NOTHING`),
    );
  }

  statements.push(
    toStatement(ucSql`INSERT INTO program_settings (workspace_id, usd_eur_rate) VALUES (${ws}, ${cast(FIXTURE_USD_EUR_RATE, "numeric")})
ON CONFLICT (workspace_id) DO UPDATE SET usd_eur_rate = EXCLUDED.usd_eur_rate, updated_at = now()`),
  );
  return statements;
}

/**
 * (B6) I fatti dell'Agent Factory dei dati finti (`FIXTURE_FACTORY`), dopo {@link valueFixtureStatements}: con questi il
 * pannello «Ricette» ha le quattro misure, e la coda delle proposte dice «6, approvate 4» a Lateral Space che costruisce
 * XX-0049. In quest'ordine:
 * - il repository di famiglia registrato per i casi di `familyCases` (`use_case_repos`, la cartella `casi/<codice>`);
 * - le firme del G3 sui dossier che ci sono, una per caso: una riga di `uc_gate_reviews` già decisa, come quelle della
 *   8.3a (`fonte: fabbrica`, nessuna persona nella firma), tanti giorni dopo la prima approvazione del progetto, mai dopo
 *   `now`. Lo stato del dossier non cambia;
 * - le modifiche unite (`use_case_pull_requests`, sul repository di famiglia) e per ognuna la sessione di un coding agent
 *   legata dall'indirizzo della PR (`use_case_build_sessions`), con la spesa dei dati finti.
 * Si può rilanciare: ogni scrittura salta quello che c'è già (la riga del repository, un G3 già firmato, le PR e le
 * sessioni per chiave).
 */
export function factoryFixtureStatements(t: FixtureDbTarget): UcStatement[] {
  const shift = fixtureMonthShift(t.now);
  const ws = cast(t.workspaceId, "uuid");
  const now = cast(t.now.toISOString(), "timestamptz");
  const useCaseOf = targetUseCases(t);
  const repo = cast(FIXTURE_FAMILY_REPO, "text");
  const statements: UcStatement[] = [];

  for (const code of FIXTURE_FACTORY.familyCases) {
    const useCaseId = useCaseOf.get(code);
    if (!useCaseId) continue;
    statements.push(
      toStatement(ucSql`INSERT INTO use_case_repos (use_case_id, workspace_id, repo, folder)
SELECT u.id, u.workspace_id, ${repo}, ${cast(`casi/${code.toLowerCase()}`, "text")} FROM use_cases u WHERE u.id = ${cast(useCaseId, "uuid")} AND u.workspace_id = ${ws}
ON CONFLICT (use_case_id, repo, folder) DO NOTHING`),
    );
  }

  const approvedAt = cast(fixtureApprovedAt(shift), "timestamptz");
  for (const g of FIXTURE_FACTORY.g3) {
    const useCaseId = useCaseOf.get(g.code);
    if (!useCaseId) continue;
    statements.push(
      toStatement(ucSql`INSERT INTO uc_gate_reviews (case_id, gate_key, computed, catalog_revision, summary_text_hash, decision, approvals, proposed_at, decided_at)
SELECT c.id, 'G3', ${jsonb({ fonte: "fabbrica", gate: "G3", datiFinti: true })}, c.catalog_revision,
  encode(sha256(convert_to('dati finti 8.3b, G3 di ' || c.id::text, 'UTF8')), 'hex'), 'approvato', '[]'::jsonb, s.at, s.at
FROM uc_cases c
CROSS JOIN LATERAL (SELECT least(${now}, coalesce((SELECT min(p.approved_at) FROM use_case_projects p WHERE p.use_case_id = c.portfolio_use_case_id AND p.workspace_id = c.workspace_id), ${approvedAt})
  + make_interval(days => ${cast(g.days, "int")})) AS at) s
WHERE c.portfolio_use_case_id = ${cast(useCaseId, "uuid")} AND c.workspace_id = ${ws}
  AND NOT EXISTS (SELECT 1 FROM uc_gate_reviews x WHERE x.case_id = c.id AND x.gate_key = 'G3' AND x.decision IN ('approvato', 'approvato_con_riserva'))`),
    );
  }

  for (const m of FIXTURE_FACTORY.merged) {
    const useCaseId = useCaseOf.get(m.code);
    if (!useCaseId) continue;
    const uc = cast(useCaseId, "uuid");
    const numbers = cast(m.numbers.map(String), "text[]");
    const merged = ucSql`${now} - interval '28 days'`;
    statements.push(
      toStatement(ucSql`INSERT INTO use_case_pull_requests (use_case_id, workspace_id, repo, number, branch, state, opened_at, merged_at, closed_at, gh_updated_at)
SELECT ${uc}, ${ws}, ${repo}, n::int, ${cast(`fx-${m.code.toLowerCase()}-`, "text")} || n, 'unita', ${now} - interval '30 days', ${merged}, ${merged}, ${merged}
FROM unnest(${numbers}) AS n
ON CONFLICT (workspace_id, repo, number) DO NOTHING`),
      toStatement(ucSql`INSERT INTO use_case_build_sessions (use_case_id, workspace_id, session_key, harness, cost_usd, duration_seconds, outcome, pr_url, ended_at)
SELECT ${uc}, ${ws}, encode(sha256(convert_to('dati finti 8.3b, sessione di ' || ${uc}::text || ' #' || n, 'UTF8')), 'hex'), 'claude_code', ${cast(m.costUsd, "numeric")}, 900, 'pr',
  'https://github.com/' || ${repo} || '/pull/' || n, ${merged}
FROM unnest(${numbers}) AS n
ON CONFLICT (use_case_id, session_key) DO NOTHING`),
    );
  }
  return statements;
}

function recipeOf(key: string, version: number): { name: string; steps: ReadonlyArray<{ titolo: string; fisso: boolean }> } {
  const recipe = FIXTURE_RECIPES[key as keyof typeof FIXTURE_RECIPES];
  const steps = recipe ? (recipe.steps as Record<number, ReadonlyArray<{ titolo: string; fisso: boolean }>>)[version] : undefined;
  if (!recipe || !steps) throw new Error(`Ricetta finta sconosciuta: ${key}@${version}`);
  return { name: recipe.name, steps };
}

/** Le misure dei dati finti scritte su un workspace, per rileggerle con `valueMeasureFromRow`. */
export function fixtureMeasuresReadSql(workspaceId: string): UcStatement {
  return toStatement(ucSql`SELECT ${raw(valueMeasureColumns("m"))} FROM use_case_value_measures m WHERE m.workspace_id = ${cast(workspaceId, "uuid")} ORDER BY m.use_case_id, m.month, m.benefit_key`);
}
