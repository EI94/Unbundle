/**
 * B2 «Misura del mese»: i corpi delle richieste (il contratto, §B2). Stub di B1: B2 scrive i corpi e le prove.
 *
 * - `POST /api/rispondi/[token]/misura` ({@link parseMeasureAnswer}): un oggetto stretto (un campo fuori elenco è un errore),
 *   `mese` `AAAA-MM`, `beneficio` come `BENEFIT_KEY_RE`, `risposta` fra `si`, `meno`, `piu`, `non_so`, `euro`; i numeri
 *   nei limiti di `MEASURE_LIMITS` (lavoro intero da 0 a 100.000.000, minuti da 0 a 100.000 con due decimali, euro da 0 a
 *   1.000.000.000); con `meno` o `piu` almeno uno fra `lavoro` e `minutiAdesso`; con `euro` la cifra.
 * - `GET /api/cli/misura?caso=&mese=` ({@link parseMeasureMonth}): `mese` facoltativo, `AAAA-MM`, mai nel futuro.
 * - Mai testo libero: la risposta del referente è fatta solo di tocchi e numeri.
 *
 * Modulo puro.
 */
import type { Parsed } from "../esercizio/inputs.ts";
import type { MonthCode, RispondiMisuraBody } from "../valore/contract.ts";
import { notYet } from "../valore/stub.ts";

/** Il corpo di `POST /api/rispondi/[token]/misura`, o il campo e la regola (in italiano, da mostrare com'è). */
export function parseMeasureAnswer(body: unknown): Parsed<RispondiMisuraBody> {
  return notYet("B2", "parseMeasureAnswer", body);
}

/** `mese` di `GET /api/cli/misura`: null se manca (l'ultimo mese con una misura), un errore se non è un mese passato. */
export function parseMeasureMonth(raw: string | null, now: Date): Parsed<MonthCode | null> {
  return notYet("B2", "parseMeasureMonth", raw, now);
}
