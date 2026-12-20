/**
 * B3 «Valore misurato»: i conti puri (RILASCIO-8.3-SPEC.md §2.6.6, §2.6.7, §4.3 «Programma» e «La card»; il contratto in
 * docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B3). Le prove: `misurato.test.ts`.
 *
 * - **Il valore misurato all'anno** ({@link measuredYear}): la media dei mesi confermati negli ultimi 3 (i 3 mesi prima del
 *   mese di oggi, a Roma), per 12, a due decimali. Un mese conta se almeno un suo beneficio è `confermata` o `corretta`; il
 *   suo valore è la somma dei `valueEur` di quei benefici («Non so», senza risposta e proposta non aggiungono niente). Una
 *   riga confermata senza valore o senza l'istante della risposta (la 0046 non le permette) non conta: mai un valore
 *   inventato. Dal primo mese confermato prende il posto della stima nella card (la fonte nuova «misurato», per esteso
 *   «misurato in esercizio», prima di «dossier» e «team»): così Panoramica e «Programma» restano uguali alla card (regola
 *   del rilascio 7). (B6b) La media è per mese, non per giorno di lavoro: un mese con l'agente al lavoro solo per una parte
 *   (l'avvio a metà mese, una pausa) conta come un mese intero e abbassa la media; è una scelta, scritta in RUNBOOK §10.32.
 * - **Il mantenimento** ({@link maintenanceYear}) di uno use case in uso: il più alto tra la stima di oggi
 *   ({@link maintenanceEstimateEurYear}: il costo all'anno di «Benefici e costi», o `monthly_cost_eur` del progetto × 12) e
 *   il costo misurato delle esecuzioni (la media dei mesi con esecuzioni negli ultimi 3, per 12, in euro con il cambio,
 *   arrotondato all'euro). A pari vale la stima. Il pannello dice tutti e due. (B6b) Anche qui un mese con esecuzioni solo
 *   per una parte conta come un mese intero.
 * - **Il cambio** ({@link effectiveUsdEurRate}): quello che Lateral Space scrive nel «Programma» (`usd_eur_rate`), oppure il
 *   predefinito della 8.3a (`DEFAULT_USD_TO_EUR`); il pannello dice quale.
 * - **Il costo sopra la stima** ({@link costOverEstimate}): «Il costo vero è il 40 % sopra la stima da 2 mesi» quando gli
 *   ultimi mesi interi, almeno 2 di fila fino al mese scorso, sono oltre la soglia dell'allarme «Costa più del previsto» del
 *   catalogo ({@link COST_TODO_RATIO}, il 120 % della stima): un costo di poco sopra la stima non chiede di rifarla. La
 *   percentuale è quella del mese più recente, arrotondata; i mesi sono quelli della fila.
 *
 * Modulo puro.
 */
import { CATALOGUE_ALERT_THRESHOLDS, DEFAULT_USD_TO_EUR } from "../esercizio/vocab.ts";
import { romeToday } from "../quarter.ts";
import type { IsoDate } from "../types.ts";
import type { MeasuredValue, MonthCode, ValueMeasureRow } from "./contract.ts";
import { CONFIRMED_MEASURE_STATUSES, MEASURED_MONTHS_WINDOW, USD_EUR_RATE_LIMITS } from "./vocab.ts";

// ─── I mesi ──────────────────────────────────────────────────────────

const MONTH_RE = /^([0-9]{4})-(0[1-9]|1[0-2])$/;

function monthIndexOf(month: string): number | null {
  const m = MONTH_RE.exec(month);
  return m ? Number(m[1]) * 12 + (Number(m[2]) - 1) : null;
}

function monthOfIndex(index: number): MonthCode {
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}` as MonthCode;
}

/**
 * I mesi interi prima del mese di `today` (a Roma), dal più recente: `count` mesi. Con `today` il 10 aprile 2027 e
 * `count` 3: marzo, febbraio, gennaio.
 */
export function wholeMonthsBefore(today: IsoDate, count: number = MEASURED_MONTHS_WINDOW): MonthCode[] {
  const current = monthIndexOf(today.slice(0, 7));
  if (current === null) return [];
  return Array.from({ length: Math.max(0, count) }, (_, i) => monthOfIndex(current - 1 - i));
}

/** A due decimali, la metà in su lontano dallo zero, con una tolleranza per le code della virgola mobile. */
function cents(n: number): number {
  return (Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-6)) / 100;
}

/** All'euro, come `roundAmount` di `format.ts`. */
function euros(n: number): number {
  return Math.sign(n) * Math.round(Math.abs(n) + 1e-9);
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

// ─── Il valore misurato ──────────────────────────────────────────────

/** Il valore misurato di ogni use case che ne ha uno, dalle sue righe (di qualunque mese: si guardano solo gli ultimi 3). */
export function measuredYear(rows: readonly ValueMeasureRow[], today: IsoDate): Map<string, MeasuredValue> {
  const window = new Set<string>(wholeMonthsBefore(today));
  const byCase = new Map<string, Map<MonthCode, { value: number; answeredAt: string }>>();
  for (const r of rows) {
    if (!CONFIRMED_MEASURE_STATUSES.includes(r.status) || !window.has(r.month)) continue;
    if (!finite(r.valueEur) || r.valueEur < 0 || !r.answeredAt || Number.isNaN(Date.parse(r.answeredAt))) continue;
    const months = byCase.get(r.useCaseId) ?? new Map<MonthCode, { value: number; answeredAt: string }>();
    const prev = months.get(r.month);
    const answeredAt = prev && Date.parse(prev.answeredAt) > Date.parse(r.answeredAt) ? prev.answeredAt : r.answeredAt;
    months.set(r.month, { value: (prev?.value ?? 0) + r.valueEur, answeredAt });
    byCase.set(r.useCaseId, months);
  }
  const out = new Map<string, MeasuredValue>();
  for (const [useCaseId, months] of byCase) {
    const list = [...months.entries()].sort(([a], [b]) => a.localeCompare(b));
    const total = list.reduce((sum, [, m]) => sum + m.value, 0);
    const latest = list.reduce((at, [, m]) => (Date.parse(m.answeredAt) > Date.parse(at) ? m.answeredAt : at), list[0][1].answeredAt);
    out.set(useCaseId, {
      useCaseId,
      eurYear: cents((total / list.length) * 12),
      months: list.map(([month]) => month),
      confirmedOn: romeToday(new Date(latest)),
    });
  }
  return out;
}

// ─── Il cambio ───────────────────────────────────────────────────────

/** Il cambio da usare: quello del «Programma», o quello predefinito della 8.3a. */
export function effectiveUsdEurRate(stored: number | null): { rate: number; fromSettings: boolean } {
  if (finite(stored) && stored >= USD_EUR_RATE_LIMITS.min && stored <= USD_EUR_RATE_LIMITS.max) return { rate: stored, fromSettings: true };
  return { rate: DEFAULT_USD_TO_EUR, fromSettings: false };
}

/** Da USD a euro, a due decimali. */
export function usdToEur(usd: number, rate: number): number {
  return cents(usd * rate);
}

// ─── Il mantenimento ─────────────────────────────────────────────────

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

/**
 * La stima del mantenimento all'anno: il costo all'anno di «Benefici e costi» quando c'è (più di zero), altrimenti la stima
 * al mese del progetto approvato × 12; null senza nessuna delle due.
 */
export function maintenanceEstimateEurYear(i: { modelRunEurYear: number | null; projectMonthlyEur: number | null }): number | null {
  if (finite(i.modelRunEurYear) && i.modelRunEurYear > 0) return i.modelRunEurYear;
  if (finite(i.projectMonthlyEur) && i.projectMonthlyEur >= 0) return i.projectMonthlyEur * 12;
  return null;
}

export function maintenanceYear(i: { estimateEurYear: number | null; runCostUsdByMonth: ReadonlyArray<{ month: MonthCode; usd: number }>; today: IsoDate; rate: { rate: number; fromSettings: boolean } }): MaintenanceFigure {
  const window = new Set<string>(wholeMonthsBefore(i.today));
  const usdByMonth = new Map<string, number>();
  for (const c of i.runCostUsdByMonth) {
    if (!window.has(c.month) || !finite(c.usd) || c.usd < 0) continue;
    usdByMonth.set(c.month, (usdByMonth.get(c.month) ?? 0) + c.usd);
  }
  const measuredEurYear = usdByMonth.size ? euros(([...usdByMonth.values()].reduce((s, v) => s + v, 0) / usdByMonth.size) * i.rate.rate * 12) : null;
  const estimateEurYear = finite(i.estimateEurYear) && i.estimateEurYear >= 0 ? i.estimateEurYear : null;
  const source = measuredEurYear !== null && (estimateEurYear === null || measuredEurYear > estimateEurYear) ? "misurato" : estimateEurYear !== null ? "stima" : null;
  return {
    estimateEurYear,
    measuredEurYear,
    eurYear: Math.max(estimateEurYear ?? 0, measuredEurYear ?? 0),
    source,
    rate: i.rate,
  };
}

// ─── Il costo sopra la stima ─────────────────────────────────────────

/** Oltre quante volte la stima un mese è «sopra la stima»: la soglia dell'allarme «Costa più del previsto» del catalogo. */
export const COST_TODO_RATIO = CATALOGUE_ALERT_THRESHOLDS.costoStima;

/** Da quanti mesi interi di fila, al minimo, il costo sopra la stima diventa una voce di «Da fare per te». */
export const COST_TODO_MONTHS = 2;

/** «Il costo vero è il 40 % sopra la stima da 2 mesi»: la percentuale e i mesi, o null. */
export function costOverEstimate(i: { estimateMonthlyEur: number | null; runCostEurByMonth: ReadonlyArray<{ month: MonthCode; eur: number }>; today: IsoDate }): { pct: number; months: number } | null {
  const estimate = i.estimateMonthlyEur;
  if (!finite(estimate) || estimate <= 0) return null;
  const eurByMonth = new Map<string, number>();
  for (const c of i.runCostEurByMonth) if (finite(c.eur)) eurByMonth.set(c.month, (eurByMonth.get(c.month) ?? 0) + c.eur);
  const lookback = Math.max(COST_TODO_MONTHS, i.runCostEurByMonth.length);
  let months = 0;
  for (const month of wholeMonthsBefore(i.today, lookback)) {
    const eur = eurByMonth.get(month);
    if (eur === undefined || !(eur > estimate * COST_TODO_RATIO)) break;
    months += 1;
  }
  if (months < COST_TODO_MONTHS) return null;
  const last = eurByMonth.get(wholeMonthsBefore(i.today, 1)[0]) as number;
  return { pct: Math.round((last / estimate - 1) * 100), months };
}

/** Il testo della voce `valore_costo`, senza il codice del caso (la pagina lo scrive in grigio). */
export function costTodoText(over: { pct: number; months: number }): string {
  return `Il costo vero è il ${over.pct} % sopra la stima da ${over.months} mesi: rivedi il costo al mese nel progetto.`;
}
