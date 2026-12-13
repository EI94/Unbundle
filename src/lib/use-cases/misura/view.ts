/**
 * B2 «Misura del mese»: le viste (il contratto, §B2). Stub di B1: B2 scrive i corpi e le prove.
 *
 * - {@link measureBlockView}: il blocco della pagina del referente (`MeasureBlockView` del contratto), da una riga e dal
 *   beneficio dello use case. Mai gli euro del team: al referente solo lavoro, minuti e ore.
 * - {@link measurePanelView}: «Esercizio» › «Misura del mese» nel progetto dell'agente («Marzo: 1.860 ore in meno, confermate
 *   il 03/04 · Febbraio: aspetta la risposta», con «Chiedi di nuovo» a chi può usare «Chiedi al referente»). Ore e stati;
 *   gli euro solo a chi vede già gli euro dello use case.
 * - {@link cliMeasurePayload}: `GET /api/cli/misura` (`CliMisuraResponse`).
 *
 * Modulo puro.
 */
import type { IsoDate } from "../types.ts";
import type { BenefitToMeasure } from "./calc.ts";
import type { CliMisuraResponse, MeasureBlockView, MonthCode, ValueMeasureRow } from "../valore/contract.ts";
import type { MeasureStatus } from "../valore/vocab.ts";
import { notYet } from "../valore/stub.ts";

export function measureBlockView(row: ValueMeasureRow, benefit: BenefitToMeasure | null): MeasureBlockView {
  return notYet("B2", "measureBlockView", row, benefit);
}

/** Una riga del pannello: un mese, la somma dei suoi benefici. */
export interface MeasurePanelMonth {
  month: MonthCode;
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
  /** «Nessun referente per la misura: indicalo dalla scheda.», o null. */
  noReferent: string | null;
}

export function measurePanelView(rows: readonly ValueMeasureRow[], viewer: { seesEuros: boolean; canAsk: boolean; hasReferent: boolean }, now: Date): MeasurePanelView | null {
  return notYet("B2", "measurePanelView", rows, viewer, now);
}

export function cliMeasurePayload(code: string, month: MonthCode | null, rows: readonly ValueMeasureRow[]): CliMisuraResponse {
  return notYet("B2", "cliMeasurePayload", code, month, rows);
}
