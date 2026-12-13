/**
 * B2 «Misura del mese»: le frasi del blocco della misura sulla pagina del referente (`/rispondi/`), dalla vista
 * (`ReferentMeasureView`) e da quello che il referente sta scrivendo (i minuti di adesso, la prima volta). Le usano la pagina
 * (client) e le prove: niente scansione dei testi qui (la fa il server, `view.ts`), solo i numeri e le parole.
 *
 * - «La misura di marzo» · «A marzo l'agente ha lavorato 3.100 richieste.» · «Prima ci volevano 42 minuti per richiesta: lo
 *   avevi confermato il 12/01.» (senza la conferma della 5.1, senza «lo avevi confermato») · «Adesso, per controllare quello
 *   che prepara l'agente, ce ne vogliono 6.» (la prima volta la domanda, con il campo e «Non so») · «Vuol dire circa 1.860 ore
 *   in meno nel mese.» (solo quando le ore si sanno) · «Ti torna?».
 * - Senza lavoro controllato (l'agente ha fatto tutto da solo) i minuti di adesso non servono: la pagina non li chiede.
 * - Un beneficio in euro: «Quanto ha portato questo mese, in euro?» e il campo, con «Non so».
 * - Le risposte già date si leggono in una riga («Hai risposto «Sì». Grazie!») e si cambiano finché il link vale.
 *
 * Modulo puro: si importa anche dai componenti client.
 */
import type { ReferentMeasureView } from "../referent/contract.ts";
import type { MonthCode } from "../valore/contract.ts";
import { MEASURE_TEXT, fillMeasureText } from "./text.ts";

const MONTHS = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"] as const;

/** «marzo». */
export function monthName(month: MonthCode | string): string {
  return MONTHS[Number(String(month).slice(5, 7)) - 1] ?? String(month);
}

/** «03/04» da `AAAA-MM-GG`. */
export function dayMonth(day: string): string {
  return `${day.slice(8, 10)}/${day.slice(5, 7)}`;
}

/** Un intero all'italiana, sempre con il punto delle migliaia: «3.100». */
export function intIt(n: number): string {
  return new Intl.NumberFormat("it-IT", { useGrouping: "always", maximumFractionDigits: 0 }).format(n);
}

/** Un numero con al più due decimali: «42», «12,5». */
export function decimalIt(n: number): string {
  return new Intl.NumberFormat("it-IT", { useGrouping: "always", maximumFractionDigits: 2 }).format(n);
}

/**
 * Il singolare di un'unità al plurale, solo dove è sicuro: la prima parola in -e di un femminile («richieste» → «richiesta»,
 * «pratiche» → «pratica», «righe» → «riga»); mai in -ie («serie»). Altrimenti null: la pagina dice «per volta».
 */
export function unitSingular(unit: string | null): string | null {
  if (!unit) return null;
  const match = /^([A-Za-zÀ-ÿ]+)(.*)$/.exec(unit);
  if (!match) return null;
  const [, word, rest] = match;
  if (word.length < 4 || !/e$/i.test(word) || /ie$/i.test(word)) return null;
  const lower = word.toLowerCase();
  const one = lower.endsWith("che") || lower.endsWith("ghe") ? `${word.slice(0, -2)}a` : `${word.slice(0, -1)}a`;
  return `${one}${rest}`;
}

/** Le due forme dell'unità per le frasi della pagina: «3.100 richieste», «per richiesta»; senza, «volte» e «volta». */
export function unitWords(unit: string | null): { many: string; one: string } {
  if (!unit) return { many: MEASURE_TEXT.page.unitFallback, one: MEASURE_TEXT.page.unitOneFallback };
  return { many: unit, one: unitSingular(unit) ?? MEASURE_TEXT.page.unitOneFallback };
}

/**
 * Un numero scritto dal referente («12», «12,5», «3.100», «3 100»): null se non è un numero. Il punto è delle migliaia quando
 * dopo ci sono tre cifre e nient'altro («3.100»), altrimenti è la virgola dei decimali («12.5»).
 */
export function parseItNumber(raw: string): number | null {
  const clean = raw.replace(/[\s ]/g, "");
  if (!clean) return null;
  let normalized = clean;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(clean)) normalized = clean.replace(/\./g, "").replace(",", ".");
  else if (/^\d+,\d+$/.test(clean)) normalized = clean.replace(",", ".");
  else if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  const n = Number(normalized);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Le ore in meno con il lavoro della vista e i minuti di adesso: la stessa formula del server (`hoursSaved`). */
export function liveHours(m: Pick<ReferentMeasureView, "workAlone" | "workChecked" | "minutesBefore">, minutesNow: number | null): number | null {
  const before = m.minutesBefore ?? 0;
  if (m.workChecked > 0 && minutesNow === null) return null;
  return (m.workAlone * before + m.workChecked * Math.max(0, before - (minutesNow ?? 0))) / 60;
}

/** Le frasi del blocco, nell'ordine della pagina. `typed`: i minuti di adesso che il referente sta scrivendo (la prima volta). */
export interface MeasureCardTexts {
  title: string;
  /** Il nome della voce, quando la pagina ne mostra più d'una. */
  label: string | null;
  worked: string | null;
  before: string | null;
  /** «Adesso … ce ne vogliono 6.»; null quando si chiedono (`askNow`) o non servono. */
  now: string | null;
  /** La prima volta, con lavoro controllato: la domanda dei minuti di adesso, con il campo e «Non so». */
  askNow: string | null;
  hours: string | null;
  question: string | null;
  euro: string | null;
  howMany: string;
  minutesNow: string;
  /** La risposta già data, in una riga; null senza. */
  answered: string | null;
  footer: string;
}

export function measureCardTexts(m: ReferentMeasureView, o: { typed: number | null; showLabel: boolean }): MeasureCardTexts {
  const P = MEASURE_TEXT.page;
  const words = unitWords(m.kind === "ore" ? m.unit : null);
  const mese = m.monthLabel || monthName(m.month);
  const ore = m.kind === "ore";
  const askNow = ore && m.minutesNow === null && m.workChecked > 0;
  const minutesForHours = askNow ? o.typed : m.minutesNow;
  const hours = ore ? liveHours(m, minutesForHours) : null;
  const before = ore && m.minutesBefore !== null
    ? m.minutesBeforeOn
      ? fillMeasureText(P.before, { minuti: decimalIt(m.minutesBefore), unita_una: words.one, giorno: dayMonth(m.minutesBeforeOn) })
      : fillMeasureText(P.beforeTeam, { minuti: decimalIt(m.minutesBefore), unita_una: words.one })
    : null;
  return {
    title: fillMeasureText(P.title, { mese }),
    label: o.showLabel ? m.label : null,
    worked: ore && m.work !== null ? fillMeasureText(P.worked, { mese, n: intIt(m.work), unita: words.many }) : null,
    before,
    now: ore && !askNow && m.minutesNow !== null && m.workChecked > 0 ? fillMeasureText(P.now, { minuti: decimalIt(m.minutesNow) }) : null,
    askNow: askNow ? P.nowAsk : null,
    hours: hours === null ? null : fillMeasureText(P.hours, { ore: intIt(Math.max(0, Math.round(hours))) }),
    question: ore ? P.question : null,
    euro: ore ? null : P.euro,
    howMany: fillMeasureText(P.howMany, { unita: words.many }),
    minutesNow: fillMeasureText(P.minutesNow, { unita_una: words.one }),
    answered: answeredLine(m, words),
    footer: P.footer,
  };
}

/** La risposta già data: «Hai risposto «Sì». Grazie!», i numeri corretti, «Non so», la cifra in euro. */
function answeredLine(m: ReferentMeasureView, words: { many: string; one: string }): string | null {
  const P = MEASURE_TEXT.page;
  const a = m.answer;
  if (!a) return null;
  if (a.status === "non_so") return P.answeredDontKnow;
  if (m.kind === "euro") return a.eur === null ? P.answeredYes : fillMeasureText(P.answeredEuro, { euro: decimalIt(a.eur) });
  if (a.status === "confermata") return P.answeredYes;
  const numbers = [
    a.work === null ? null : fillMeasureText(P.fixWork, { n: intIt(a.work), unita: words.many }),
    a.minutesNow === null ? null : fillMeasureText(P.fixMinutes, { minuti: decimalIt(a.minutesNow), unita_una: words.one }),
  ].filter((x): x is string => x !== null);
  return fillMeasureText(P.answeredFix, { numeri: numbers.join(", ") });
}
