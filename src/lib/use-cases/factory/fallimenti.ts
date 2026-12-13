/**
 * B5 «Proposte di miglioramento»: i fallimenti di un caso per la skill `/agent-factory:migliora` (RILASCIO-8.3-SPEC.md §2.7;
 * il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5). Stub di B1: B5 scrive i corpi e le prove.
 *
 * - `GET /api/cli/esercizio?caso=&fallimenti=N` (`CliFallimentiResponse` del contratto): solo conteggi e codici degli ultimi
 *   N giorni (1-90, 30 se `fallimenti` c'è senza numero): esecuzioni ed errori, esiti delle persone, giudici e criteri che
 *   non passano, regole scattate, allarmi, gruppi delle evals di main sotto soglia (8.2a). Mai testi, mai una persona.
 * - Il suggerimento (§2.7, «Da fare per te» `valore_migliora`): «37 fallimenti dello stesso giudice in 2 settimane: lancia
 *   /agent-factory:migliora.» La soglia la decide B5 (proposta: almeno 20 giudizi bocciati dello stesso giudice negli ultimi
 *   14 giorni, una voce per caso, il giudice con più bocciati).
 *
 * Modulo puro.
 */
import type { IsoDate } from "../types.ts";
import type { AlertKind, AlertSeverity } from "../esercizio/vocab.ts";
import type { CliFallimentiResponse } from "../valore/contract.ts";
import type { Parsed } from "../esercizio/inputs.ts";
import { notYet } from "../valore/stub.ts";

/** I fatti letti da `loadCaseFailures` (solo conteggi). */
export interface CaseFailureFacts {
  from: IsoDate;
  to: IsoDate;
  runs: { total: number; errors: number; toPerson: number };
  outcomes: { total: number; corrected: number; rejected: number; different: number };
  judges: Array<{ judge: string; judgments: number; failed: number; critical: boolean; criteria: Array<{ criterion: string; failed: number }> }>;
  rules: { runs: number; fired: number };
  alerts: Array<{ kind: AlertKind; severity: AlertSeverity; judge: string | null; open: boolean; occurrences: number }>;
  evals: { commit: string | null; groups: Array<{ group: string; quality: number; threshold: number | null; below: boolean }> } | null;
  /** I giudizi bocciati per giudice negli ultimi 14 giorni, per il suggerimento. */
  recentJudgeFailures: Array<{ judge: string; failed: number }>;
}

/** `fallimenti` della rotta: null senza il parametro (la risposta della 8.3a), il numero di giorni, o l'errore. */
export function parseFailuresDays(raw: string | null): Parsed<number | null> {
  return notYet("B5", "parseFailuresDays", raw);
}

/** Il suggerimento di lanciare `/agent-factory:migliora`, o null. */
export function miglioraSuggestion(facts: Pick<CaseFailureFacts, "recentJudgeFailures">): { judge: string; failures: number; days: number; text: string } | null {
  return notYet("B5", "miglioraSuggestion", facts);
}

export function failuresPayload(code: string, facts: CaseFailureFacts, days: number): CliFallimentiResponse {
  return notYet("B5", "failuresPayload", code, facts, days);
}
