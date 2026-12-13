/**
 * B3 «Valore misurato»: i conti puri (RILASCIO-8.3-SPEC.md §2.6.6, §2.6.7, §4.3 «Programma» e «La card»; il contratto in
 * docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B3). Stub di B1: B3 scrive i corpi e le prove (`misurato.test.ts`).
 *
 * - **Il valore misurato all'anno** ({@link measuredYear}): la media dei mesi confermati negli ultimi 3 (i 3 mesi prima del
 *   mese di oggi, a Roma), per 12. Un mese conta se almeno un suo beneficio è `confermata` o `corretta`; il suo valore è la
 *   somma dei `valueEur` di quei benefici. Dal primo mese confermato prende il posto della stima nella card (la fonte nuova
 *   «misurato», per esteso «misurato in esercizio», prima di «dossier» e «team»): così Panoramica e «Programma» restano
 *   uguali alla card (regola del rilascio 7).
 * - **Il mantenimento** ({@link maintenanceYear}) di uno use case in uso: il più alto tra la stima di oggi (il costo
 *   all'anno di «Benefici e costi», o `monthly_cost_eur` del progetto × 12) e il costo misurato delle esecuzioni (la media
 *   dei mesi con esecuzioni negli ultimi 3, per 12, in euro con il cambio). Il pannello dice tutti e due.
 * - **Il cambio** ({@link effectiveUsdEurRate}): quello che Lateral Space scrive nel «Programma» (`usd_eur_rate`), oppure il
 *   predefinito della 8.3a (`DEFAULT_USD_TO_EUR`); il pannello dice quale.
 * - **Il costo sopra la stima** ({@link costOverEstimate}): «Il costo vero è il 40 % sopra la stima da 2 mesi» quando gli
 *   ultimi 2 mesi interi sono sopra la stima del progetto (la percentuale del mese più recente, arrotondata).
 *
 * Modulo puro.
 */
import type { IsoDate } from "../types.ts";
import type { MeasuredValue, MonthCode, ValueMeasureRow } from "./contract.ts";
import { notYet } from "./stub.ts";

/** Il valore misurato di ogni use case che ne ha uno, dalle sue righe (di qualunque mese: si guardano solo gli ultimi 3). */
export function measuredYear(rows: readonly ValueMeasureRow[], today: IsoDate): Map<string, MeasuredValue> {
  return notYet("B3", "measuredYear", rows, today);
}

/** Il cambio da usare: quello del «Programma», o quello predefinito della 8.3a. */
export function effectiveUsdEurRate(stored: number | null): { rate: number; fromSettings: boolean } {
  return notYet("B3", "effectiveUsdEurRate", stored);
}

/** Da USD a euro, a due decimali. */
export function usdToEur(usd: number, rate: number): number {
  return notYet("B3", "usdToEur", usd, rate);
}

/** Il mantenimento di uno use case in uso, con le due cifre che il pannello dice. */
export interface MaintenanceFigure {
  /** La stima di oggi, euro all'anno; null senza stima. */
  estimateEurYear: number | null;
  /** Il costo misurato delle esecuzioni, euro all'anno; null senza esecuzioni negli ultimi 3 mesi. */
  measuredEurYear: number | null;
  /** Il più alto dei due (0 senza nessuno dei due). */
  eurYear: number;
  source: "stima" | "misurato" | null;
  rate: { rate: number; fromSettings: boolean };
}

export function maintenanceYear(i: { estimateEurYear: number | null; runCostUsdByMonth: ReadonlyArray<{ month: MonthCode; usd: number }>; today: IsoDate; rate: { rate: number; fromSettings: boolean } }): MaintenanceFigure {
  return notYet("B3", "maintenanceYear", i);
}

/** «Il costo vero è il 40 % sopra la stima da 2 mesi»: la percentuale e i mesi, o null. */
export function costOverEstimate(i: { estimateMonthlyEur: number | null; runCostEurByMonth: ReadonlyArray<{ month: MonthCode; eur: number }>; today: IsoDate }): { pct: number; months: number } | null {
  return notYet("B3", "costOverEstimate", i);
}
