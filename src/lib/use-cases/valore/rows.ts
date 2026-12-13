/**
 * Le righe delle due tabelle della 0046 lette in un modo solo (8.3b, B1): la stessa lista di colonne e la stessa conversione
 * per chi scrive la misura (B2), chi la legge per il valore misurato (B3) e chi tiene le proposte (B5). I numeric arrivano
 * dal driver come testo: qui diventano numeri; le date restano `AAAA-MM-GG`, gli istanti ISO.
 *
 * Modulo puro: niente database, niente rete; si usa con `raw(valueMeasureColumns("m"))` dentro una `ucSql`.
 */
import { rowBool, rowDate, rowNumber, rowString } from "../../uc/sql/readiness.ts";
import type { IsoDate } from "../types.ts";
import type { MonthCode } from "../value-model.ts";
import type { ValueMeasureRow } from "./contract.ts";
import {
  IMPROVEMENT_KINDS,
  IMPROVEMENT_SCOPES,
  IMPROVEMENT_STATES,
  MEASURE_KINDS,
  MEASURE_STATUSES,
  type ImprovementKind,
  type ImprovementScope,
  type ImprovementState,
  type MeasureKind,
  type MeasureStatus,
} from "./vocab.ts";

/** Solo un alias semplice: va nel testo SQL così com'è. */
const ALIAS_RE = /^[a-z][a-z0-9_]{0,19}$/;

function alias(a: string): string {
  if (!ALIAS_RE.test(a)) throw new Error(`Alias non valido: ${a}`);
  return a;
}

/** Le colonne di `use_case_value_measures` per {@link valueMeasureFromRow}, con l'alias della tabella. */
export function valueMeasureColumns(a = "m"): string {
  const t = alias(a);
  return [
    `${t}.id`,
    `${t}.workspace_id`,
    `${t}.use_case_id`,
    `${t}.month`,
    `${t}.benefit_key`,
    `${t}.kind`,
    `${t}.status`,
    `${t}.work_alone`,
    `${t}.work_checked`,
    `${t}.minutes_before`,
    `to_char(${t}.minutes_before_on,'YYYY-MM-DD') AS minutes_before_on`,
    `${t}.minutes_now`,
    `${t}.hourly_cost_eur`,
    `${t}.value_eur`,
    `${t}.answer_work`,
    `${t}.answer_minutes_now`,
    `${t}.answer_eur`,
    `${t}.request_id`,
    `${t}.asked_at`,
    `${t}.answered_at`,
  ].join(", ");
}

const iso = (v: unknown) => rowDate(v)?.toISOString() ?? null;
const oneOf = <T extends string>(values: readonly T[], v: unknown): T | null => (typeof v === "string" && (values as readonly string[]).includes(v) ? (v as T) : null);

/** Una riga letta con {@link valueMeasureColumns}; null se non ha la forma della 0046 (mai un valore inventato). */
export function valueMeasureFromRow(r: Record<string, unknown>): ValueMeasureRow | null {
  const id = rowString(r.id);
  const workspaceId = rowString(r.workspace_id);
  const useCaseId = rowString(r.use_case_id);
  const month = rowString(r.month);
  const benefitKey = rowString(r.benefit_key);
  const kind = oneOf<MeasureKind>(MEASURE_KINDS, r.kind);
  const status = oneOf<MeasureStatus>(MEASURE_STATUSES, r.status);
  if (!id || !workspaceId || !useCaseId || !month || !benefitKey || !kind || !status) return null;
  const day = rowString(r.minutes_before_on);
  return {
    id: id.toLowerCase(),
    workspaceId: workspaceId.toLowerCase(),
    useCaseId: useCaseId.toLowerCase(),
    month: month as MonthCode,
    benefitKey,
    kind,
    status,
    workAlone: rowNumber(r.work_alone),
    workChecked: rowNumber(r.work_checked),
    minutesBefore: rowNumber(r.minutes_before),
    minutesBeforeOn: day && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day) ? (day as IsoDate) : null,
    minutesNow: rowNumber(r.minutes_now),
    hourlyCostEur: rowNumber(r.hourly_cost_eur),
    valueEur: rowNumber(r.value_eur),
    answerWork: rowNumber(r.answer_work),
    answerMinutesNow: rowNumber(r.answer_minutes_now),
    answerEur: rowNumber(r.answer_eur),
    requestId: rowString(r.request_id)?.toLowerCase() ?? null,
    askedAt: iso(r.asked_at),
    answeredAt: iso(r.answered_at),
  };
}

/** Una riga di `factory_improvements` (B5 la scrive e la legge). Mai chi ha aperto o approvato la PR: non c'è. */
export interface FactoryImprovementRow {
  id: string;
  kind: ImprovementKind;
  scope: ImprovementScope;
  workspaceId: string | null;
  useCaseId: string | null;
  repo: string;
  number: number;
  recipeKey: string | null;
  state: ImprovementState;
  draft: boolean;
  openedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  ghUpdatedAt: string | null;
  remindedAt: string | null;
}

/** Le colonne di `factory_improvements` per {@link improvementFromRow}, con l'alias della tabella. */
export function improvementColumns(a = "f"): string {
  const t = alias(a);
  return ["id", "kind", "scope", "workspace_id", "use_case_id", "repo", "number", "recipe_key", "state", "draft", "opened_at", "merged_at", "closed_at", "gh_updated_at", "reminded_at"]
    .map((c) => `${t}.${c}`)
    .join(", ");
}

/** Una riga letta con {@link improvementColumns}; null se non ha la forma della 0046. */
export function improvementFromRow(r: Record<string, unknown>): FactoryImprovementRow | null {
  const id = rowString(r.id);
  const kind = oneOf<ImprovementKind>(IMPROVEMENT_KINDS, r.kind);
  const scope = oneOf<ImprovementScope>(IMPROVEMENT_SCOPES, r.scope);
  const state = oneOf<ImprovementState>(IMPROVEMENT_STATES, r.state);
  const repo = rowString(r.repo);
  const number = rowNumber(r.number);
  const openedAt = iso(r.opened_at);
  if (!id || !kind || !scope || !state || !repo || number === null || !openedAt) return null;
  return {
    id: id.toLowerCase(),
    kind,
    scope,
    workspaceId: rowString(r.workspace_id)?.toLowerCase() ?? null,
    useCaseId: rowString(r.use_case_id)?.toLowerCase() ?? null,
    repo,
    number,
    recipeKey: rowString(r.recipe_key),
    state,
    draft: rowBool(r.draft),
    openedAt,
    mergedAt: iso(r.merged_at),
    closedAt: iso(r.closed_at),
    ghUpdatedAt: iso(r.gh_updated_at),
    remindedAt: iso(r.reminded_at),
  };
}
