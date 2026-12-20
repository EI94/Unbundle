/**
 * B2 «Misura del mese»: le viste (il contratto, §B2).
 *
 * - {@link measureBlockView}: il blocco della pagina del referente (`MeasureBlockView` del contratto), da una riga e dal
 *   beneficio dello use case. Mai gli euro del team: al referente solo lavoro, minuti e ore. (B2) {@link referentMeasureView}
 *   aggiunge quello che serve alla pagina: il nome della voce che il referente può leggere, il lavoro diviso (per le ore
 *   mentre scrive i minuti), la sua risposta e se la può ancora dare o cambiare.
 * - {@link measurePanelView}: «Esercizio» › «Misura del mese» nel progetto dell'agente («Marzo: 1.860 ore in meno, confermate
 *   il 03/04 · Febbraio: aspetta la risposta», con «Chiedi di nuovo» a chi può usare «Chiedi al referente»). Ore e stati;
 *   gli euro solo a chi vede già gli euro dello use case. (B6b) Senza referente della misura, la riga che lo dice e, a chi
 *   può chiedere, la prima richiesta del mese che aspetta (`firstAsk`): il referente si sceglie qui, non più dalla scheda.
 * - {@link cliMeasurePayload}: `GET /api/cli/misura` (`CliMisuraResponse`).
 * - (B2) L'unità della voce («richieste») passa lo stesso filtro delle frasi che il referente vede (`shortTextIsShown`, i
 *   controlli dei titoli): se non passa, «volte». Il singolare («per richiesta») è sicuro solo per i plurali in -e: per gli
 *   altri «per volta».
 *
 * Modulo puro.
 */
import type { IsoDate } from "../types.ts";
import { shortTextIsShown } from "../referent/description.ts";
import { checkQuestionTitle } from "../referent/text.ts";
import type { ReferentMeasureView } from "../referent/contract.ts";
import { measureCounts, measureHours, proposedHours, type BenefitToMeasure } from "./calc.ts";
import { dayMonth, decimalIt, intIt, monthName, unitWords } from "./page.ts";
import { MEASURE_TEXT, fillMeasureText } from "./text.ts";
import type { CliMisuraResponse, MeasureBlockView, MonthCode, ValueMeasureRow } from "../valore/contract.ts";
import type { MeasureStatus } from "../valore/vocab.ts";

// ─── I formati ───────────────────────────────────────────────────────

export { dayMonth, decimalIt, intIt, monthName, unitSingular, unitWords } from "./page.ts";

/** «Marzo», a inizio riga. */
export function monthTitle(month: MonthCode): string {
  const name = monthName(month);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** «marzo 2027». */
export function monthYear(month: MonthCode): string {
  return `${monthName(month)} ${month.slice(0, 4)}`;
}

const ROME_DAY = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Rome" });

/** Il giorno di Roma di un istante ISO, `AAAA-MM-GG`. */
export function romeDayOf(iso: string): IsoDate {
  return ROME_DAY.format(new Date(iso)) as IsoDate;
}

/** Le ore all'intero più vicino (mai negative). */
export function roundHours(hours: number): number {
  return Math.max(0, Math.round(hours));
}

// ─── L'unità della voce ──────────────────────────────────────────────

/** L'unità che il referente può leggere: quella della voce se passa i filtri, altrimenti null («volte»). */
export function shownUnit(unit: string | null | undefined): string | null {
  const clean = typeof unit === "string" ? unit.replace(/\s+/g, " ").trim() : "";
  if (!clean || clean.length > 40 || !shortTextIsShown(clean) || !checkQuestionTitle(clean).ok) return null;
  return clean;
}

// ─── La pagina del referente ─────────────────────────────────────────

/** Il blocco della misura (il contratto): la proposta, mai gli euro del team. */
export function measureBlockView(row: ValueMeasureRow, benefit: BenefitToMeasure | null): MeasureBlockView {
  const ore = row.kind === "ore";
  const hours = proposedHours(row);
  return {
    month: row.month,
    monthLabel: monthName(row.month),
    benefitKey: row.benefitKey,
    kind: row.kind,
    unit: unitWords(shownUnit(benefit?.unit ?? null)).many,
    work: ore ? (row.workAlone ?? 0) + (row.workChecked ?? 0) : null,
    minutesBefore: ore ? row.minutesBefore : null,
    minutesBeforeOn: ore ? row.minutesBeforeOn : null,
    minutesNow: ore ? row.minutesNow : null,
    hours: hours === null ? null : roundHours(hours),
    status: row.status,
  };
}

/**
 * (B2) Il blocco per la pagina del referente: il blocco del contratto, il nome della voce (solo se passa i controlli dei
 * titoli: altrimenti null e la pagina non lo dice), il lavoro diviso per le ore mentre scrive i minuti, la sua risposta e se
 * la può dare o cambiare (`open`: la richiesta è attiva e la misura non è chiusa).
 */
export function referentMeasureView(row: ValueMeasureRow, benefit: BenefitToMeasure | null, o: { label: string | null; open: boolean }): ReferentMeasureView {
  const block = measureBlockView(row, benefit);
  const answered = row.status === "confermata" || row.status === "corretta" || row.status === "non_so";
  return {
    ...block,
    label: o.label,
    workAlone: row.kind === "ore" ? (row.workAlone ?? 0) : 0,
    workChecked: row.kind === "ore" ? (row.workChecked ?? 0) : 0,
    answer: answered ? { status: row.status as "confermata" | "corretta" | "non_so", work: row.answerWork, minutesNow: row.answerMinutesNow, eur: row.answerEur } : null,
    open: o.open && row.status !== "senza_risposta",
  };
}

// ─── «Esercizio» › «Misura del mese» ─────────────────────────────────

/** Una riga del pannello: un mese, la somma dei suoi benefici. */
export interface MeasurePanelMonth {
  month: MonthCode;
  /** (B6b) «marzo»: il mese nelle frasi del selettore. */
  monthLabel: string;
  /** «Marzo: 1.860 ore in meno, confermate il 03/04» oppure «Febbraio: aspetta la risposta». */
  text: string;
  /** Lo stato del mese: `confermata` se almeno un beneficio conta, se no il più indietro. */
  status: MeasureStatus;
  hours: number | null;
  /** Solo a chi vede gli euro dello use case. */
  valueEur: number | null;
  confirmedOn: IsoDate | null;
  /** «Chiedi di nuovo»: un mese senza risposta (o «Non so»), a chi può usare «Chiedi al referente». */
  canAskAgain: boolean;
}

export interface MeasurePanelView {
  title: string;
  /** Dal mese più recente, al massimo 6. */
  months: MeasurePanelMonth[];
  /** «Nessun referente per la misura.», o null. */
  noReferent: string | null;
  /**
   * (B6b) La prima richiesta, a chi può usare «Chiedi al referente»: lo use case non ha un referente della misura e un mese
   * aspetta di essere chiesto (righe «proposta» mai chieste). Il pulsante bordato «Indica il referente» apre il selettore.
   */
  firstAsk: { month: MonthCode; monthLabel: string } | null;
}

/** I mesi del pannello, al massimo. */
export const MEASURE_PANEL_MONTHS = 6;

/** Il più indietro fra gli stati senza una risposta che conta: chi aspetta, poi chi non ha avuto risposta, poi «Non so». */
const BEHIND: readonly MeasureStatus[] = ["proposta", "senza_risposta", "non_so"];

/** I mesi delle righe, dal più recente. */
function monthsOf(rows: readonly ValueMeasureRow[]): Array<{ month: MonthCode; rows: ValueMeasureRow[] }> {
  const map = new Map<string, ValueMeasureRow[]>();
  for (const r of rows) map.set(r.month, [...(map.get(r.month) ?? []), r]);
  return [...map.entries()].sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0)).map(([month, list]) => ({ month: month as MonthCode, rows: list }));
}

/** (B2) Il riepilogo di un mese: che cosa conta, le ore, il valore, il giorno dell'ultima risposta che conta. */
export function monthSummary(rows: readonly ValueMeasureRow[]): { counted: boolean; status: MeasureStatus; hours: number | null; valueEur: number | null; confirmedOn: IsoDate | null } {
  const counted = rows.filter(measureCounts);
  if (counted.length > 0) {
    const hours = counted.map(measureHours).filter((h): h is number => h !== null);
    const values = counted.map((r) => r.valueEur).filter((v): v is number => v !== null);
    const answered = counted.map((r) => r.answeredAt).filter((a): a is string => a !== null).sort();
    return {
      counted: true,
      status: "confermata",
      hours: hours.length ? hours.reduce((s, h) => s + h, 0) : null,
      valueEur: values.length ? Math.round(values.reduce((s, v) => s + v, 0) * 100) / 100 : null,
      confirmedOn: answered.length ? romeDayOf(answered[answered.length - 1]) : null,
    };
  }
  const status = BEHIND.find((s) => rows.some((r) => r.status === s)) ?? "proposta";
  return { counted: false, status, hours: null, valueEur: null, confirmedOn: null };
}

/**
 * (B6) Un mese che nessuno ha ancora chiesto: le sue misure da rispondere non hanno né una richiesta né il giorno della domanda
 * (nessun referente, o il giro del cron non l'ha ancora chiesto). Si dice «da chiedere», non «aspetta la risposta».
 */
function neverAsked(rows: readonly ValueMeasureRow[]): boolean {
  const open = rows.filter((r) => r.status === "proposta");
  return open.length > 0 && open.every((r) => r.requestId === null && r.askedAt === null);
}

/** Il pannello; null senza misure. */
export function measurePanelView(rows: readonly ValueMeasureRow[], viewer: { seesEuros: boolean; canAsk: boolean; hasReferent: boolean }, now: Date): MeasurePanelView | null {
  void now;
  if (rows.length === 0) return null;
  const P = MEASURE_TEXT.panel;
  const months = monthsOf(rows)
    .slice(0, MEASURE_PANEL_MONTHS)
    .map(({ month, rows: list }): MeasurePanelMonth => {
      const s = monthSummary(list);
      const Mese = monthTitle(month);
      const giorno = s.confirmedOn ? dayMonth(s.confirmedOn) : "";
      const text = s.counted
        ? s.hours !== null
          ? fillMeasureText(P.confirmed, { Mese, ore: intIt(roundHours(s.hours)), giorno })
          : fillMeasureText(P.confirmedNoHours, { Mese, giorno })
        : fillMeasureText(s.status === "senza_risposta" ? P.unanswered : s.status === "non_so" ? P.dontKnow : neverAsked(list) ? P.notAsked : P.waiting, { Mese });
      return {
        month,
        monthLabel: monthName(month),
        text,
        status: s.status,
        hours: s.hours === null ? null : roundHours(s.hours),
        valueEur: viewer.seesEuros ? s.valueEur : null,
        confirmedOn: s.confirmedOn,
        canAskAgain: viewer.canAsk && !s.counted && (s.status === "senza_risposta" || s.status === "non_so"),
      };
    });
  // (B6b) Il mese più recente con righe mai chieste: aspetta un referente (il giro del cron lo chiede appena ce n'è uno).
  const waiting = viewer.hasReferent || !viewer.canAsk ? null : (monthsOf(rows).find(({ rows: list }) => list.some((r) => r.status === "proposta" && r.requestId === null && r.askedAt === null))?.month ?? null);
  return {
    title: P.title,
    months,
    noReferent: viewer.hasReferent ? null : P.noReferent,
    firstAsk: waiting ? { month: waiting, monthLabel: monthName(waiting) } : null,
  };
}

// ─── `GET /api/cli/misura` ───────────────────────────────────────────

/** La risposta della CLI: il mese chiesto (o l'ultimo con una misura), le misure, il blocco da stampare. Mai euro. */
export function cliMeasurePayload(code: string, month: MonthCode | null, rows: readonly ValueMeasureRow[]): CliMisuraResponse {
  const C = MEASURE_TEXT.cli;
  const latest = rows.reduce<MonthCode | null>((best, r) => (best === null || r.month > best ? r.month : best), null);
  const chosen = month ?? latest;
  const list = chosen ? rows.filter((r) => r.month === chosen) : [];
  if (!chosen || list.length === 0) return { caso: code, mese: chosen, misure: [], testo: fillMeasureText(C.none, { codice: code }) };
  const misure = list.map((r) => {
    const hours = measureHours(r);
    return {
      beneficio: r.benefitKey,
      tipo: r.kind,
      stato: r.status,
      lavoro: r.kind === "ore" ? { daSolo: r.workAlone ?? 0, controllato: r.workChecked ?? 0 } : null,
      minuti: r.kind === "ore" ? { prima: r.minutesBefore, adesso: r.answerMinutesNow ?? r.minutesNow } : null,
      ore: hours === null ? null : roundHours(hours),
      chiesta: r.askedAt ? romeDayOf(r.askedAt) : null,
      risposta: r.answeredAt ? romeDayOf(r.answeredAt) : null,
    };
  });
  const s = monthSummary(list);
  const giorno = s.confirmedOn ? dayMonth(s.confirmedOn) : "";
  const stato = s.counted
    ? s.hours !== null
      ? fillMeasureText(C.confirmed, { ore: intIt(roundHours(s.hours)), giorno })
      : fillMeasureText(C.confirmedNoHours, { giorno })
    : s.status === "senza_risposta"
      ? C.unanswered
      : s.status === "non_so"
        ? C.dontKnow
        : neverAsked(list)
          ? C.notAsked
          : C.waiting;
  const lines = [fillMeasureText(C.head, { codice: code, mese: monthYear(chosen), stato })];
  for (const m of misure) {
    const detail =
      m.lavoro && m.minuti
        ? ` · ${intIt(m.lavoro.daSolo + m.lavoro.controllato)} unità · ${m.minuti.prima === null ? "?" : decimalIt(m.minuti.prima)} → ${m.minuti.adesso === null ? "?" : decimalIt(m.minuti.adesso)} minuti${m.ore === null ? "" : ` · ${intIt(m.ore)} ore`}`
        : "";
    lines.push(fillMeasureText(C.benefit, { beneficio: m.beneficio, stato: C.status[m.stato], dettaglio: detail }));
  }
  return { caso: code, mese: chosen, misure, testo: lines.join("\n") };
}
