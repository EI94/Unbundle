/**
 * B3 «Valore misurato»: le letture del valore misurato, del costo delle esecuzioni e del cambio, e la scrittura del cambio
 * (RILASCIO-8.3-SPEC.md §2.6.6-7, §4.3; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B3). Le prove sul
 * database: `use-case-valore.integration.test.ts`.
 *
 * - Legge `use_case_value_measures` (la scrive solo B2) con `valueMeasureColumns` di `valore/rows.ts`, solo `confermata` e
 *   `corretta` degli ultimi 3 mesi interi, solo per gli use case dati: chi chiama passa solo quelli che chi guarda vede già
 *   con gli euro (i revisori; mai i contributori).
 * - Legge `program_settings.usd_eur_rate` solo con la sonda della 0046 vera (`valoreStoreReady`), e anche allora con
 *   `to_jsonb(s) ->> 'usd_eur_rate'`: il codice di prima e `db.select().from(programSettings)` non conoscono la colonna, che
 *   **non** va in `schema.ts` (un deploy senza la 0046 la chiederebbe e la pagina cadrebbe).
 * - Il cambio lo scrive solo Lateral Space (`isLateralSpace`), da 0 a 10 escluso lo zero, sei decimali; null torna al
 *   predefinito della 8.3a. Lo usa anche l'allarme «Costa più del previsto» della 8.3a (`use-case-esercizio-check.ts`).
 * - Il costo delle esecuzioni viene dalle sintesi della 8.3a (`use_case_agent_runs.cost_usd`, la 0045): un mese conta se
 *   almeno un'esecuzione ha un costo. Le letture che lo chiedono guardano anche `esercizioStoreReady`.
 * - Nessuna lettura raggruppa o ordina per persona: solo per use case e per mese.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import type { UcExecutor } from "../uc-executor.ts";
import type { Result } from "../../uc/types.ts";
import { cast, raw, toStatement, ucSql } from "../../uc/sql/statement.ts";
import { rowNumber, rowString } from "../../uc/sql/readiness.ts";
import { romeToday } from "../../use-cases/quarter.ts";
import type { IsoDate } from "../../use-cases/types.ts";
import type { MeasuredValue, MonthCode, ValueTodo, ValueTodoInput } from "../../use-cases/valore/contract.ts";
import { costOverEstimate, costTodoText, effectiveUsdEurRate, maintenanceEstimateEurYear, measuredYear, usdToEur, wholeMonthsBefore } from "../../use-cases/valore/misurato.ts";
import { valueMeasureColumns, valueMeasureFromRow } from "../../use-cases/valore/rows.ts";
import { CONFIRMED_MEASURE_STATUSES, MEASURED_MONTHS_WINDOW, USD_EUR_RATE_LIMITS } from "../../use-cases/valore/vocab.ts";
import { parseValueModel } from "../../use-cases/value-model.ts";
import { esercizioStoreReady } from "./use-case-esercizio-ready.ts";
import { valoreStoreReady } from "./use-case-valore-ready.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Solo UUID validi, in minuscolo, una volta. */
function uuids(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))];
}

/** L'inizio di un mese a Roma, come istante: `('2027-03-01'::timestamp AT TIME ZONE 'Europe/Rome')`. */
function romeMonthStart(month: MonthCode) {
  return ucSql`(${cast(`${month}-01`, "date")}::timestamp AT TIME ZONE 'Europe/Rome')`;
}

// ─── Il valore misurato ──────────────────────────────────────────────

/** Il valore misurato degli use case dati (di un workspace); vuota con la 0046 non pronta. */
export async function readMeasuredValues(executor: UcExecutor, workspaceId: string, useCaseIds: readonly string[], today: IsoDate): Promise<Map<string, MeasuredValue>> {
  const ids = uuids(useCaseIds);
  if (!UUID.test(workspaceId) || ids.length === 0 || !(await valoreStoreReady(executor))) return new Map();
  const months = wholeMonthsBefore(today, MEASURED_MONTHS_WINDOW);
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT ${raw(valueMeasureColumns("m"))} FROM use_case_value_measures m
WHERE m.workspace_id = ${cast(workspaceId, "uuid")} AND m.use_case_id = ANY(${cast(ids, "uuid[]")})
  AND m.status = ANY(${cast([...CONFIRMED_MEASURE_STATUSES], "text[]")}) AND m.month = ANY(${cast(months, "text[]")})
ORDER BY m.use_case_id, m.month, m.benefit_key`),
  ]);
  return measuredYear(
    rows.map((r) => valueMeasureFromRow(r)).filter((r) => r !== null),
    today,
  );
}

// ─── Il costo delle esecuzioni ───────────────────────────────────────

/** Il costo delle esecuzioni per mese (USD, dalle sintesi della 8.3a), degli use case dati, negli ultimi `months` mesi interi. */
export async function readRunCostsUsd(executor: UcExecutor, workspaceId: string, useCaseIds: readonly string[], months: number, today: IsoDate): Promise<Map<string, Array<{ month: MonthCode; usd: number }>>> {
  const ids = uuids(useCaseIds);
  const window = wholeMonthsBefore(today, Math.max(0, Math.min(24, Math.floor(months))));
  if (!UUID.test(workspaceId) || ids.length === 0 || window.length === 0 || !(await esercizioStoreReady(executor))) return new Map();
  const [rows] = await executor.batch([runCostsSql(workspaceId, ids, window, today)]);
  return runCostsFrom(rows);
}

function runCostsSql(workspaceId: string, ids: readonly string[], window: readonly MonthCode[], today: IsoDate) {
  const first = window[window.length - 1];
  const current = today.slice(0, 7) as MonthCode;
  return toStatement(ucSql`SELECT r.use_case_id, to_char(r.occurred_at AT TIME ZONE 'Europe/Rome', 'YYYY-MM') AS month, sum(r.cost_usd)::float8 AS usd
FROM use_case_agent_runs r
WHERE r.workspace_id = ${cast(workspaceId, "uuid")} AND r.use_case_id = ANY(${cast([...ids], "uuid[]")}) AND r.cost_usd IS NOT NULL
  AND r.occurred_at >= ${romeMonthStart(first)} AND r.occurred_at < ${romeMonthStart(current)}
GROUP BY 1, 2 ORDER BY 1, 2`);
}

function runCostsFrom(rows: readonly Record<string, unknown>[]): Map<string, Array<{ month: MonthCode; usd: number }>> {
  const out = new Map<string, Array<{ month: MonthCode; usd: number }>>();
  for (const r of rows) {
    const useCaseId = rowString(r.use_case_id)?.toLowerCase();
    const month = rowString(r.month);
    const usd = rowNumber(r.usd);
    if (!useCaseId || !month || usd === null) continue;
    out.set(useCaseId, [...(out.get(useCaseId) ?? []), { month: month as MonthCode, usd }]);
  }
  return out;
}

// ─── Il cambio ───────────────────────────────────────────────────────

/** Il cambio scritto in una riga di `program_settings` letta con `to_jsonb`; null se non c'è o non è valido. */
function rateFrom(row: Record<string, unknown> | undefined): number | null {
  const rate = rowNumber(row?.rate);
  return rate !== null && rate >= USD_EUR_RATE_LIMITS.min && rate <= USD_EUR_RATE_LIMITS.max ? rate : null;
}

function rateSql(workspaceId: string) {
  return toStatement(ucSql`SELECT to_jsonb(s) ->> 'usd_eur_rate' AS rate FROM program_settings s WHERE s.workspace_id = ${cast(workspaceId, "uuid")}`);
}

/** Il cambio scritto nel «Programma» del workspace (null: il predefinito); null anche con la 0046 non pronta. */
export async function readUsdEurRate(executor: UcExecutor, workspaceId: string): Promise<number | null> {
  if (!UUID.test(workspaceId) || !(await valoreStoreReady(executor))) return null;
  const [rows] = await executor.batch([rateSql(workspaceId)]);
  return rateFrom(rows[0]);
}

/** Gli errori del cambio, in italiano semplice. */
export const RATE_ERRORS = Object.freeze({
  denied: "Il cambio lo scrive solo Lateral Space.",
  invalid: `Scrivi un cambio più di zero e al massimo ${USD_EUR_RATE_LIMITS.max}, per esempio 0,92.`,
  unavailable: "Il cambio non è ancora disponibile: riprova tra qualche minuto.",
  retry: "Il cambio non è stato salvato. Riprova tra poco.",
});

/** Il cambio da scrivere: null (torna al predefinito), oppure un numero da 0 a 10 escluso lo zero, a sei decimali. */
export function normalizedUsdEurRate(rate: number | null): { ok: true; value: number | null } | { ok: false } {
  if (rate === null) return { ok: true, value: null };
  if (typeof rate !== "number" || !Number.isFinite(rate)) return { ok: false };
  const value = Math.round(rate * 10 ** USD_EUR_RATE_LIMITS.scale) / 10 ** USD_EUR_RATE_LIMITS.scale;
  return value >= USD_EUR_RATE_LIMITS.min && value <= USD_EUR_RATE_LIMITS.max ? { ok: true, value } : { ok: false };
}

/** Il cambio, solo da Lateral Space. */
export async function saveUsdEurRate(executor: UcExecutor, actor: { userId: string; isLateralSpace: boolean }, workspaceId: string, rate: number | null): Promise<Result<true>> {
  if (actor.isLateralSpace !== true || !UUID.test(actor.userId) || !UUID.test(workspaceId)) return { ok: false, code: "permesso_mancante", message: RATE_ERRORS.denied };
  const parsed = normalizedUsdEurRate(rate);
  if (!parsed.ok) return { ok: false, code: "dati_non_validi", message: RATE_ERRORS.invalid };
  if (!(await valoreStoreReady(executor))) return { ok: false, code: "non_disponibile", message: RATE_ERRORS.unavailable };
  await executor.batch([
    toStatement(ucSql`INSERT INTO program_settings (workspace_id, usd_eur_rate, updated_at, updated_by_user_id)
VALUES (${cast(workspaceId, "uuid")}, ${cast(parsed.value, "numeric")}, now(), ${cast(actor.userId, "uuid")})
ON CONFLICT (workspace_id) DO UPDATE SET usd_eur_rate = EXCLUDED.usd_eur_rate, updated_at = now(), updated_by_user_id = EXCLUDED.updated_by_user_id`),
  ]);
  return { ok: true, value: true };
}

// ─── L'esercizio nel «Programma» ─────────────────────────────────────

/** L'esercizio degli use case per il «Programma» (`ProgramExercise` di `programma/curve.ts`). */
export interface ProgramExerciseRead {
  rate: { rate: number; fromSettings: boolean };
  /** id dello use case (minuscolo) → il costo delle esecuzioni per mese, in USD, dei 3 mesi interi prima di oggi. */
  runCostsUsd: Map<string, Array<{ month: MonthCode; usd: number }>>;
  /** id dello use case (minuscolo) → la stima al mese dell'ultimo progetto approvato, in euro. */
  projectMonthlyEur: Map<string, number>;
}

/** La stima al mese dell'ultimo progetto approvato di ogni use case dato (la 0030). */
function projectEstimatesSql(workspaceId: string, ids: readonly string[]) {
  return toStatement(ucSql`SELECT DISTINCT ON (p.use_case_id) p.use_case_id, p.monthly_cost_eur::float8 AS monthly
FROM use_case_projects p
WHERE p.workspace_id = ${cast(workspaceId, "uuid")} AND p.use_case_id = ANY(${cast([...ids], "uuid[]")}) AND p.status = 'approvato'
ORDER BY p.use_case_id, p.version DESC`);
}

function projectEstimatesFrom(rows: readonly Record<string, unknown>[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const useCaseId = rowString(r.use_case_id)?.toLowerCase();
    const monthly = rowNumber(r.monthly);
    if (useCaseId && monthly !== null && monthly >= 0) out.set(useCaseId, monthly);
  }
  return out;
}

/**
 * Il cambio, il costo delle esecuzioni e la stima dei progetti degli use case dati, in una lettura sola: per il
 * mantenimento del «Programma». null con la 0046 o la 0045 non pronte: il mantenimento resta quello di prima.
 */
export async function readProgramExercise(executor: UcExecutor, workspaceId: string, useCaseIds: readonly string[], today: IsoDate): Promise<ProgramExerciseRead | null> {
  if (!UUID.test(workspaceId)) return null;
  if (!(await valoreStoreReady(executor)) || !(await esercizioStoreReady(executor))) return null;
  const ids = uuids(useCaseIds);
  if (ids.length === 0) {
    const [rate] = await executor.batch([rateSql(workspaceId)]);
    return { rate: effectiveUsdEurRate(rateFrom(rate[0])), runCostsUsd: new Map(), projectMonthlyEur: new Map() };
  }
  const window = wholeMonthsBefore(today, MEASURED_MONTHS_WINDOW);
  const [rate, runs, projects] = await executor.batch([rateSql(workspaceId), runCostsSql(workspaceId, ids, window, today), projectEstimatesSql(workspaceId, ids)]);
  return { rate: effectiveUsdEurRate(rateFrom(rate[0])), runCostsUsd: runCostsFrom(runs), projectMonthlyEur: projectEstimatesFrom(projects) };
}

// ─── «Da fare per te»: il costo sopra la stima ───────────────────────

/** Il verbo breve della voce `valore_costo`. */
export const COST_TODO_BUTTON = "Aggiorna la stima";

/**
 * Cucitura con B4: la voce `valore_costo` di «Da fare per te», al responsabile del caso (`ls_lead` nel dossier dello use
 * case): «Il costo vero è il 40 % sopra la stima da 2 mesi: aggiorna «Benefici e costi».» quando gli ultimi mesi interi, due
 * o più di fila, costano oltre la soglia di «Costa più del previsto» (`costOverEstimate`). La stima è quella del
 * mantenimento: il costo all'anno di «Benefici e costi», altrimenti la stima al mese del progetto approvato. Solo i casi di
 * `input.cases`. Risponde `[]` con la 0046 o la 0045 non pronte.
 */
export async function costTodos(executor: UcExecutor, input: ValueTodoInput): Promise<ValueTodo[]> {
  const ids = uuids(input.cases.map((c) => c.useCaseId));
  if (!UUID.test(input.workspaceId) || !UUID.test(input.userId) || ids.length === 0) return [];
  if (!(await valoreStoreReady(executor)) || !(await esercizioStoreReady(executor))) return [];
  const ws = cast(input.workspaceId, "uuid");
  const [leadRows] = await executor.batch([
    toStatement(ucSql`SELECT DISTINCT c.portfolio_use_case_id AS use_case_id FROM uc_case_members m JOIN uc_cases c ON c.id = m.case_id
WHERE c.workspace_id = ${ws} AND c.portfolio_use_case_id = ANY(${cast(ids, "uuid[]")}) AND m.user_id = ${cast(input.userId, "uuid")} AND m.role = 'ls_lead'`),
  ]);
  const led = uuids(leadRows.map((r) => rowString(r.use_case_id) ?? ""));
  if (led.length === 0) return [];
  const today = romeToday(input.now);
  const window = wholeMonthsBefore(today, MEASURED_MONTHS_WINDOW);
  const [rate, runs, projects, models] = await executor.batch([
    rateSql(input.workspaceId),
    runCostsSql(input.workspaceId, led, window, today),
    projectEstimatesSql(input.workspaceId, led),
    toStatement(ucSql`SELECT u.id AS use_case_id, u.value_model FROM use_cases u WHERE u.workspace_id = ${ws} AND u.id = ANY(${cast(led, "uuid[]")})`),
  ]);
  const usdEur = effectiveUsdEurRate(rateFrom(rate[0])).rate;
  const runCosts = runCostsFrom(runs);
  const project = projectEstimatesFrom(projects);
  const modelRun = new Map<string, number | null>(models.map((r) => [String(r.use_case_id).toLowerCase(), parseValueModel(r.value_model)?.costs?.runCostEurYear ?? null]));
  const out: ValueTodo[] = [];
  for (const useCaseId of led) {
    const estimateEurYear = maintenanceEstimateEurYear({ modelRunEurYear: modelRun.get(useCaseId) ?? null, projectMonthlyEur: project.get(useCaseId) ?? null });
    const over = costOverEstimate({
      estimateMonthlyEur: estimateEurYear === null ? null : estimateEurYear / 12,
      runCostEurByMonth: (runCosts.get(useCaseId) ?? []).map((c) => ({ month: c.month, eur: usdToEur(c.usd, usdEur) })),
      today,
    });
    if (!over) continue;
    const original = input.cases.find((c) => c.useCaseId.toLowerCase() === useCaseId)?.useCaseId ?? useCaseId;
    out.push({
      kind: "valore_costo",
      useCaseId: original,
      text: costTodoText(over),
      button: COST_TODO_BUTTON,
      href: `/dashboard/${input.workspaceId}/use-cases/${original}?capitolo=valore`,
    });
  }
  return out;
}
