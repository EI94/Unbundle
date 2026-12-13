/**
 * B5 «Proposte di miglioramento»: i testi della coda nelle «Ricette» dell'Agent Factory (RILASCIO-8.3-SPEC.md §4.3; il
 * contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5 e §6, scelte 7 e 19). Dashboard: «use case», mai «fabbrica».
 *
 * A parte da `miglioramenti.ts` perché li usa anche il componente della coda, che può stare in un componente client: qui
 * niente `node:crypto` (lo porta `github.ts`, che `miglioramenti.ts` importa).
 *
 * Modulo puro: import relativi `.ts`.
 */
import { IMPROVEMENT_WINDOW_DAYS } from "../valore/vocab.ts";
import { FORMAT } from "../esercizio/text.ts";

export const IMPROVEMENT_TEXT = Object.freeze({
  /** «Ricetta nuova da approvare: «cerca-e-scrivi» (#43).»: la chiave, mai il titolo della PR. */
  recipe: (key: string, number: number) => `Ricetta nuova da approvare: «${key}» (#${number}).`,
  /** «Una proposta di miglioramento da rivedere: Voltaen/agent-factory-modello #41.» */
  proposal: (repo: string, number: number) => `Una proposta di miglioramento da rivedere: ${repo} #${number}.`,
  /** «Proposte degli ultimi 90 giorni: 6, approvate 4.» */
  last90: (proposed: number, merged: number) => `Proposte degli ultimi ${IMPROVEMENT_WINDOW_DAYS} giorni: ${FORMAT.int(proposed)}, approvate ${FORMAT.int(merged)}.`,
  /** Per i lettori di schermo, accanto a un link verso GitHub. */
  external: "si apre su GitHub, in una nuova scheda",
});

/** Il link di una voce: solo una PR su GitHub (la vista lo fa da repository e numero, mai dal corpo di GitHub). */
export const GITHUB_PULL_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}\/pull\/[1-9][0-9]{0,8}$/;
