/**
 * B2 «Misura del mese»: i conti (RILASCIO-8.3-SPEC.md §2.6; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B2).
 * Le funzioni marcate «cucitura» le chiamano anche altri pacchetti: la firma non cambia senza dirlo nel contratto.
 *
 * Le regole (§2.6):
 * - **Il volume viene dalle esecuzioni** del mese (a Roma), in unità di lavoro (`units` della sintesi, o 1 se non c'è):
 *   - **controllato**: le esecuzioni con l'esito della persona `accettata` o `corretta` (a ogni gradino);
 *   - **da solo**: le esecuzioni `fatto` senza l'esito di una persona, ai gradini 3 e 4 (con `step` noto). Prudente: una
 *     sintesi senza gradino (modello 1.6.0) e senza esito non conta, perché non si sa se una persona l'ha vista;
 *   - in ombra (gradino 0, `uguale` o `diversa`) e `rifiutata` non conta: l'agente non ha fatto il lavoro.
 * - **La formula, per un beneficio «ore»:** ore = (da solo × minuti di prima + controllato × max(0, minuti di prima − minuti di
 *   adesso)) / 60; valore = ore × costo orario del workspace. Il tempo di controllo si toglie sempre.
 * - Per un beneficio **«euro»** la cifra la dice il referente, oppure «Non so». I **qualitativi** non si misurano.
 * - **Quali benefici:** `misure.benefici` di `agent.yaml` (le impostazioni di main, `use_case_agent_settings.benefits`); senza,
 *   tutti i benefici «ore» dello use case.
 * - **Quando:** dal primo giorno lavorativo del mese (calendario italiano, `ITALIAN_CALENDAR`) si prepara il mese prima. La
 *   preparazione è idempotente (una riga per use case, mese e beneficio): un giorno di cron saltato si recupera il giorno dopo.
 * - (B2) **Le ore che si sanno:** la proposta di un mese con lavoro controllato e senza i minuti di adesso (la prima volta)
 *   non ha ancora ore né valore: li dà il referente con i minuti. Senza lavoro controllato i minuti di adesso non servono.
 * - (B2) **La risposta** («Sì», «Di meno», «Di più», «Non so», la cifra in euro) riscrive tutte le cifre del referente: vale
 *   l'ultima. Il lavoro corretto («Quante richieste, più o meno?») sostituisce il totale e si divide fra da solo e controllato
 *   nella stessa proporzione; senza lavoro nella proposta conta come controllato (il caso più prudente). «Di meno» e «Di
 *   più» non si salvano (decisione 4 del contratto): contano i numeri.
 *
 * Modulo puro.
 */
import { isWorkingDay } from "../../uc/calendar.ts";
import { romeToday } from "../quarter.ts";
import type { IsoDate } from "../types.ts";
import type { MonthCode, ValueModel } from "../value-model.ts";
import type { HumanOutcome, RunOutcome, Step } from "../esercizio/vocab.ts";
import { BENEFIT_KEY_RE, CONFIRMED_MEASURE_STATUSES, MEASURE_LIMITS, MEASURE_MONTH_RE, type MeasureKind, type MeasureStatus } from "../valore/vocab.ts";
import type { RispondiMisuraBody, ValueMeasureRow } from "../valore/contract.ts";

/**
 * Un'esecuzione del mese, solo quello che serve al volume (nessun testo, nessuna persona). (B2) Può anche essere un gruppo
 * di esecuzioni uguali (lo stesso esito, esito della persona e gradino) con la somma delle loro unità: il volume è lo stesso.
 */
export interface MonthRunFact {
  outcome: RunOutcome;
  humanOutcome: HumanOutcome | null;
  step: Step | null;
  /** `units` della sintesi; null vale 1. */
  units: number | null;
}

/** Il lavoro del mese, in unità: fatto da solo e controllato. */
export interface MonthWork {
  alone: number;
  checked: number;
}

/** Gli esiti delle persone che dicono che il lavoro è stato controllato (e fatto dall'agente). */
const CHECKED_OUTCOMES: readonly HumanOutcome[] = Object.freeze(["accettata", "corretta"]);
/** I gradini in cui l'agente lavora da solo. */
const ALONE_STEPS: readonly Step[] = Object.freeze(["3_da_solo_con_soglia", "4_da_solo"]);

const unitsOf = (units: number | null) => (units === null ? 1 : Number.isFinite(units) && units > 0 ? Math.floor(units) : 0);
const capWork = (n: number) => Math.min(MEASURE_LIMITS.workMax, Math.max(0, Math.floor(n)));

/** Il lavoro del mese dalle esecuzioni, con le regole di sopra. */
export function monthWork(runs: readonly MonthRunFact[]): MonthWork {
  let alone = 0;
  let checked = 0;
  for (const r of runs) {
    const units = unitsOf(r.units);
    if (r.humanOutcome !== null) {
      if (CHECKED_OUTCOMES.includes(r.humanOutcome)) checked += units;
      continue;
    }
    if (r.outcome === "fatto" && r.step !== null && ALONE_STEPS.includes(r.step)) alone += units;
  }
  return { alone: capWork(alone), checked: capWork(checked) };
}

const nonNegative = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

/** Le ore in meno nel mese per un beneficio «ore» (non arrotondate; mai negative). */
export function hoursSaved(i: { workAlone: number; workChecked: number; minutesBefore: number; minutesNow: number }): number {
  const before = nonNegative(i.minutesBefore);
  const saved = nonNegative(i.workAlone) * before + nonNegative(i.workChecked) * Math.max(0, before - nonNegative(i.minutesNow));
  return saved / 60;
}

/** Il valore del mese in euro: ore × costo orario, a due decimali (come la colonna `value_eur`). */
export function monthValueEur(i: { hours: number; hourlyCostEur: number }): number {
  const value = Math.round(nonNegative(i.hours) * nonNegative(i.hourlyCostEur) * 100) / 100;
  return Math.min(MEASURE_LIMITS.valueEurMax, value);
}

/** Un beneficio da misurare, dalla voce di «Benefici e costi» dello use case. */
export interface BenefitToMeasure {
  key: string;
  kind: MeasureKind;
  /** L'etichetta della voce (nella pagina del referente e nel pannello). */
  label: string;
  /** «richieste»: `unit` della voce, o null («volte»). */
  unit: string | null;
  /** I minuti per volta della stima del team (la riserva quando la 5.1 non li ha confermati). */
  teamMinutes: number | null;
}

/** I benefici da misurare: `misure.benefici` di `agent.yaml` (in quell'ordine), o tutti quelli «ore»; mai i qualitativi. */
export function benefitsToMeasure(model: ValueModel | null, settingsBenefits: readonly string[] | null): BenefitToMeasure[] {
  if (!model) return [];
  const measurable = model.components.filter((c) => (c.kind === "ore" || c.kind === "euro") && BENEFIT_KEY_RE.test(c.key));
  const chosen = settingsBenefits && settingsBenefits.length > 0
    ? [...new Set(settingsBenefits)].map((key) => measurable.find((c) => c.key === key)).filter((c): c is (typeof measurable)[number] => c !== undefined)
    : measurable.filter((c) => c.kind === "ore");
  return chosen.map((c) =>
    c.kind === "ore"
      ? { key: c.key, kind: "ore", label: c.label, unit: c.unit?.trim() ? c.unit.trim() : null, teamMinutes: c.minutesPerUnit }
      : { key: c.key, kind: "euro", label: c.label, unit: null, teamMinutes: null },
  );
}

function monthParts(month: MonthCode): { year: number; month: number } {
  if (!MEASURE_MONTH_RE.test(month)) throw new RangeError(`Mese non valido: ${JSON.stringify(month)}`);
  return { year: Number(month.slice(0, 4)), month: Number(month.slice(5, 7)) };
}

const monthCode = (year: number, month: number) => `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}` as MonthCode;

/** Il mese prima di `month` (`2027-01` → `2026-12`). */
export function previousMonth(month: MonthCode): MonthCode {
  const p = monthParts(month);
  return p.month === 1 ? monthCode(p.year - 1, 12) : monthCode(p.year, p.month - 1);
}

/** (B2) Il mese dopo `month` (`2026-12` → `2027-01`). */
export function nextMonth(month: MonthCode): MonthCode {
  const p = monthParts(month);
  return p.month === 12 ? monthCode(p.year + 1, 1) : monthCode(p.year, p.month + 1);
}

/** (B2) Il mese di oggi a Roma. */
export function romeMonth(now: Date): MonthCode {
  return romeToday(now).slice(0, 7) as MonthCode;
}

/** Il primo giorno lavorativo di un mese, a Roma (calendario italiano). */
export function firstWorkingDayOfMonth(month: MonthCode): IsoDate {
  monthParts(month);
  for (let day = 1; day <= 31; day++) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    if (isWorkingDay(date)) return date as IsoDate;
  }
  // Un mese ha sempre un giorno lavorativo: qui non si arriva.
  throw new RangeError(`Nessun giorno lavorativo in ${month}`);
}

/** Il mese da preparare adesso: il mese prima, dal primo giorno lavorativo del mese di oggi in poi; prima, null. */
export function monthToPrepare(now: Date): MonthCode | null {
  const today = romeToday(now);
  const month = today.slice(0, 7) as MonthCode;
  return today >= firstWorkingDayOfMonth(month) ? previousMonth(month) : null;
}

/** I numeri e lo stato dopo una risposta del referente, o il motivo per cui la risposta non vale (campo e regola). */
export type AnswerOutcome =
  | {
      ok: true;
      status: MeasureStatus;
      valueEur: number | null;
      hours: number | null;
      answerWork: number | null;
      answerMinutesNow: number | null;
      answerEur: number | null;
    }
  | { ok: false; field: string; message: string };

/** (B2) Le cifre «ore» di una riga: il lavoro, i minuti e il costo orario, come numeri. */
interface HoursFigures {
  alone: number;
  checked: number;
  before: number;
  hourly: number;
}

function figuresOf(row: ValueMeasureRow): HoursFigures {
  return { alone: row.workAlone ?? 0, checked: row.workChecked ?? 0, before: row.minutesBefore ?? 0, hourly: row.hourlyCostEur ?? 0 };
}

/** (B2) Le ore con il lavoro (anche corretto) e i minuti di adesso; null se servono i minuti di adesso e non ci sono. */
function hoursOf(f: HoursFigures, minutesNow: number | null, answerWork: number | null): number | null {
  const total = f.alone + f.checked;
  let alone = f.alone;
  let checked = f.checked;
  if (answerWork !== null) {
    if (total > 0) {
      alone = (f.alone * answerWork) / total;
      checked = (f.checked * answerWork) / total;
    } else {
      alone = 0;
      checked = answerWork;
    }
  }
  if (checked > 0 && minutesNow === null) return null;
  return hoursSaved({ workAlone: alone, workChecked: checked, minutesBefore: f.before, minutesNow: minutesNow ?? 0 });
}

/**
 * (B2) Le ore della proposta: il lavoro e i minuti proposti. null per un beneficio «euro», o finché mancano i minuti di
 * adesso (la prima volta, con lavoro controllato).
 */
export function proposedHours(row: ValueMeasureRow): number | null {
  if (row.kind !== "ore") return null;
  return hoursOf(figuresOf(row), row.minutesNow, null);
}

/** (B2) Il valore della proposta, in euro a due decimali; null come `proposedHours`. */
export function proposedValueEur(row: ValueMeasureRow): number | null {
  const hours = proposedHours(row);
  return hours === null ? null : monthValueEur({ hours, hourlyCostEur: row.hourlyCostEur ?? 0 });
}

/** (B2) La riga conta per il valore misurato: «Sì», o i numeri corretti. */
export function measureCounts(row: Pick<ValueMeasureRow, "status">): boolean {
  return CONFIRMED_MEASURE_STATUSES.includes(row.status);
}

/**
 * (B2) Le ore che valgono adesso: quelle della risposta per una riga che conta, altrimenti quelle della proposta. null per un
 * beneficio «euro» o quando non si sanno.
 */
export function measureHours(row: ValueMeasureRow): number | null {
  if (row.kind !== "ore") return null;
  if (!measureCounts(row)) return proposedHours(row);
  return hoursOf(figuresOf(row), row.answerMinutesNow ?? row.minutesNow, row.answerWork);
}

const fail = (field: string, message: string): AnswerOutcome => ({ ok: false, field, message });

/** I testi dei rifiuti di `answerFigures`: il campo e la regola, in italiano. */
export const ANSWER_REFUSALS = Object.freeze({
  oreSoltanto: "risposta: per questa misura «Sì», «Di meno», «Di più» o «Non so».",
  euroSoltanto: "risposta: per questa misura la cifra in euro, oppure «Non so».",
  minutiAdesso: "minutiAdesso: servono i minuti di adesso, oppure «Non so».",
  numeri: "lavoro: con «Di meno» o «Di più» servono il lavoro o i minuti di adesso.",
});

/**
 * La risposta su una misura proposta: «Sì» (`confermata`, la prima volta con i minuti di adesso), «Di meno» o «Di più»
 * (`corretta`, con il lavoro e/o i minuti giusti: il lavoro corretto sostituisce il totale e si divide fra da solo e
 * controllato nella stessa proporzione), «Non so» (`non_so`), la cifra di un beneficio «euro» (`confermata`).
 */
export function answerFigures(row: ValueMeasureRow, answer: RispondiMisuraBody): AnswerOutcome {
  if (answer.risposta === "non_so") {
    // «Non so»: le cifre del referente si tolgono; il valore torna quello della proposta (non conta).
    return { ok: true, status: "non_so", valueEur: row.kind === "ore" ? proposedValueEur(row) : null, hours: null, answerWork: null, answerMinutesNow: null, answerEur: null };
  }
  if (row.kind === "euro") {
    if (answer.risposta !== "euro") return fail("risposta", ANSWER_REFUSALS.euroSoltanto);
    const eur = Math.min(MEASURE_LIMITS.valueEurMax, Math.round(nonNegative(answer.euro) * 100) / 100);
    return { ok: true, status: "confermata", valueEur: eur, hours: null, answerWork: null, answerMinutesNow: null, answerEur: eur };
  }
  if (answer.risposta === "euro") return fail("risposta", ANSWER_REFUSALS.oreSoltanto);
  const f = figuresOf(row);
  const needsMinutes = row.minutesNow === null && f.checked > 0;
  if (answer.risposta === "si") {
    // I minuti di adesso dal referente solo la prima volta: dopo, «Sì» conferma quelli proposti.
    const given = row.minutesNow === null && answer.minutiAdesso !== undefined ? answer.minutiAdesso : null;
    if (needsMinutes && given === null) return fail("minutiAdesso", ANSWER_REFUSALS.minutiAdesso);
    const hours = hoursOf(f, given ?? row.minutesNow, null) ?? 0;
    return { ok: true, status: "confermata", valueEur: monthValueEur({ hours, hourlyCostEur: f.hourly }), hours, answerWork: null, answerMinutesNow: given, answerEur: null };
  }
  const work = answer.lavoro ?? null;
  const minutes = answer.minutiAdesso ?? null;
  if (work === null && minutes === null) return fail("lavoro", ANSWER_REFUSALS.numeri);
  // Con il lavoro corretto serve comunque il tempo di controllo, se la proposta non lo ha.
  const checkedAfter = work === null ? f.checked : f.alone + f.checked > 0 ? (f.checked * work) / (f.alone + f.checked) : work;
  if (minutes === null && row.minutesNow === null && checkedAfter > 0) return fail("minutiAdesso", ANSWER_REFUSALS.minutiAdesso);
  const answerWork = work === null ? null : capWork(work);
  const hours = hoursOf(f, minutes ?? row.minutesNow, answerWork) ?? 0;
  return { ok: true, status: "corretta", valueEur: monthValueEur({ hours, hourlyCostEur: f.hourly }), hours, answerWork, answerMinutesNow: minutes, answerEur: null };
}
