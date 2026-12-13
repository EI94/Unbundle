/**
 * B2 «Misura del mese»: i conti (RILASCIO-8.3-SPEC.md §2.6; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B2).
 * Stub di B1: le firme sono quelle del contratto; B2 scrive i corpi e le prove (`calc.test.ts`). Le funzioni marcate
 * «cucitura» le chiamano anche altri pacchetti: la firma non cambia senza dirlo nel contratto.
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
 *
 * Modulo puro.
 */
import type { IsoDate } from "../types.ts";
import type { MonthCode, ValueModel } from "../value-model.ts";
import type { HumanOutcome, RunOutcome, Step } from "../esercizio/vocab.ts";
import type { MeasureKind, MeasureStatus } from "../valore/vocab.ts";
import type { RispondiMisuraBody, ValueMeasureRow } from "../valore/contract.ts";
import { notYet } from "../valore/stub.ts";

/** Un'esecuzione del mese, solo quello che serve al volume (nessun testo, nessuna persona). */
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

/** Il lavoro del mese dalle esecuzioni, con le regole di sopra. */
export function monthWork(runs: readonly MonthRunFact[]): MonthWork {
  return notYet("B2", "monthWork", runs);
}

/** Le ore in meno nel mese per un beneficio «ore» (non arrotondate; mai negative). */
export function hoursSaved(i: { workAlone: number; workChecked: number; minutesBefore: number; minutesNow: number }): number {
  return notYet("B2", "hoursSaved", i);
}

/** Il valore del mese in euro: ore × costo orario, a due decimali (come la colonna `value_eur`). */
export function monthValueEur(i: { hours: number; hourlyCostEur: number }): number {
  return notYet("B2", "monthValueEur", i);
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
  return notYet("B2", "benefitsToMeasure", model, settingsBenefits);
}

/** Il mese prima di `month` (`2027-01` → `2026-12`). */
export function previousMonth(month: MonthCode): MonthCode {
  return notYet("B2", "previousMonth", month);
}

/** Il primo giorno lavorativo di un mese, a Roma (calendario italiano). */
export function firstWorkingDayOfMonth(month: MonthCode): IsoDate {
  return notYet("B2", "firstWorkingDayOfMonth", month);
}

/** Il mese da preparare adesso: il mese prima, dal primo giorno lavorativo del mese di oggi in poi; prima, null. */
export function monthToPrepare(now: Date): MonthCode | null {
  return notYet("B2", "monthToPrepare", now);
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

/**
 * La risposta su una misura proposta: «Sì» (`confermata`, la prima volta con i minuti di adesso), «Di meno» o «Di più»
 * (`corretta`, con il lavoro e/o i minuti giusti: il lavoro corretto sostituisce il totale e si divide fra da solo e
 * controllato nella stessa proporzione), «Non so» (`non_so`), la cifra di un beneficio «euro» (`confermata`).
 */
export function answerFigures(row: ValueMeasureRow, answer: RispondiMisuraBody): AnswerOutcome {
  return notYet("B2", "answerFigures", row, answer);
}
