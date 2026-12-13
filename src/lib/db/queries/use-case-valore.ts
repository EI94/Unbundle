/**
 * B3 «Valore misurato»: le letture del valore misurato, del costo delle esecuzioni e del cambio, e la scrittura del cambio
 * (RILASCIO-8.3-SPEC.md §2.6.6-7, §4.3; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B3). Stub di B1: B3
 * scrive i corpi e le prove sul database.
 *
 * - Legge `use_case_value_measures` (la scrive solo B2) con `valueMeasureColumns` di `valore/rows.ts`, solo `confermata` e
 *   `corretta` degli ultimi 3 mesi, solo per gli use case che chi guarda vede già con gli euro.
 * - Legge `program_settings.usd_eur_rate` solo con la sonda della 0046 vera (`valoreStoreReady`): il codice di prima e
 *   `db.select().from(programSettings)` non conoscono la colonna, che **non** va in `schema.ts` (un deploy senza la 0046 la
 *   chiederebbe e la pagina cadrebbe). Si legge in SQL: `to_jsonb(s) ->> 'usd_eur_rate'`.
 * - Il cambio lo scrive solo Lateral Space (`isLateralSpace`), da 0 a 10 escluso lo zero, sei decimali; null torna al
 *   predefinito della 8.3a. Lo usa anche l'allarme «Costa più del previsto» della 8.3a (`use-case-esercizio-check.ts`).
 *
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import type { UcExecutor } from "../uc-executor.ts";
import type { Result } from "../../uc/types.ts";
import type { IsoDate } from "../../use-cases/types.ts";
import type { MeasuredValue, MonthCode, ValueTodo, ValueTodoInput } from "../../use-cases/valore/contract.ts";
import { notYet, stubbed } from "../../use-cases/valore/stub.ts";

/** Il valore misurato degli use case dati (di un workspace); vuota con la 0046 non pronta. */
export async function readMeasuredValues(executor: UcExecutor, workspaceId: string, useCaseIds: readonly string[], today: IsoDate): Promise<Map<string, MeasuredValue>> {
  return notYet("B3", "readMeasuredValues", executor, workspaceId, useCaseIds, today);
}

/** Il costo delle esecuzioni per mese (USD, dalle sintesi della 8.3a), degli use case dati, negli ultimi `months` mesi interi. */
export async function readRunCostsUsd(executor: UcExecutor, workspaceId: string, useCaseIds: readonly string[], months: number, today: IsoDate): Promise<Map<string, Array<{ month: MonthCode; usd: number }>>> {
  return notYet("B3", "readRunCostsUsd", executor, workspaceId, useCaseIds, months, today);
}

/** Il cambio scritto nel «Programma» del workspace (null: il predefinito); null anche con la 0046 non pronta. */
export async function readUsdEurRate(executor: UcExecutor, workspaceId: string): Promise<number | null> {
  return notYet("B3", "readUsdEurRate", executor, workspaceId);
}

/** Il cambio, solo da Lateral Space. */
export async function saveUsdEurRate(executor: UcExecutor, actor: { userId: string; isLateralSpace: boolean }, workspaceId: string, rate: number | null): Promise<Result<true>> {
  return notYet("B3", "saveUsdEurRate", executor, actor, workspaceId, rate);
}

/**
 * Cucitura con B4: la voce `valore_costo` di «Da fare per te», al responsabile del caso. Risponde `[]` con la 0046 o la 0045
 * non pronte. Stub neutro finché B3 non la scrive.
 */
export async function costTodos(executor: UcExecutor, input: ValueTodoInput): Promise<ValueTodo[]> {
  stubbed(executor, input);
  return [];
}
