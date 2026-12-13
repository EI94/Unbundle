/**
 * B5 «Proposte di miglioramento»: le PR delle proposte e delle ricette nuove, la coda, la percentuale, gli avvisi
 * (RILASCIO-8.3-SPEC.md §2.7, §3.3, §4.3; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5). Stub di B1: B5
 * scrive i corpi e le prove (`miglioramenti.test.ts`).
 *
 * - {@link improvementPullRequestOf}: dal corpo di `pull_request` di GitHub solo repository, numero, ramo, etichette, stato,
 *   bozza e date (come `parseGithubEvent` della 8.1b, che le etichette non le legge). Mai titolo, corpo, autore, chi
 *   approva. Le PR da un fork non contano. «Unita» solo nel ramo principale.
 * - {@link classifyImprovement}: che cosa è la PR per la fabbrica (`ImprovementClassification` del contratto): il ramo
 *   `migliora/…` o l'etichetta «miglioramento»; sul repository modello anche `ricetta/<chiave>` o l'etichetta «ricetta».
 * - {@link improvementQueueItems}: la coda (`FactoryQueueItem`): «Ricetta nuova da approvare: «cerca-e-scrivi» (#43).» ·
 *   «Una proposta di miglioramento da rivedere: Voltaen/agent-factory-modello #41.», con il link alla PR fatto da repository
 *   e numero. Solo le PR aperte e non in bozza che chi guarda può vedere: le proposte al modello e le ricette solo a
 *   Lateral Space, quelle di un caso a chi lo costruisce, quelle di una famiglia a chi costruisce un suo caso.
 * - {@link last90}: «Proposte degli ultimi 90 giorni: 6, approvate 4.» (aperte negli ultimi 90 giorni; approvate = unite).
 * - {@link dueForReminder}: le proposte aperte, non in bozza, mai avvisate, ferme da 5 giorni lavorativi (dall'apertura o
 *   dall'ultimo cambio di GitHub): la campanella `miglioramento` una volta a chi lavora sui casi toccati, mai a «chi è di turno».
 *
 * Modulo puro.
 */
import type { FactoryImprovementRow } from "../valore/rows.ts";
import type { FactoryQueueItem, ImprovementClassification, ImprovementPullRequest } from "../valore/contract.ts";
import { notYet } from "../valore/stub.ts";

export function improvementPullRequestOf(event: string, payload: unknown): ImprovementPullRequest | null {
  return notYet("B5", "improvementPullRequestOf", event, payload);
}

/** `repo.template`: è il repository modello (`isTemplateRepo`); `repo.caseCodes`: i casi registrati su quel repository. */
export function classifyImprovement(pr: ImprovementPullRequest, repo: { template: boolean; caseCodes: readonly string[] }): ImprovementClassification | null {
  return notYet("B5", "classifyImprovement", pr, repo);
}

/** Chi guarda la coda: Lateral Space o no, e gli use case che costruisce. */
export interface ImprovementViewer {
  isLateralSpace: boolean;
  builderOf: ReadonlySet<string>;
  /** Per una proposta di famiglia: i repository dei casi che chi guarda costruisce. */
  builderRepos: ReadonlySet<string>;
}

export function improvementQueueItems(rows: readonly FactoryImprovementRow[], viewer: ImprovementViewer): FactoryQueueItem[] {
  return notYet("B5", "improvementQueueItems", rows, viewer);
}

export function last90(rows: readonly FactoryImprovementRow[], viewer: ImprovementViewer, now: Date): { proposed: number; merged: number } | null {
  return notYet("B5", "last90", rows, viewer, now);
}

export function dueForReminder(rows: readonly FactoryImprovementRow[], now: Date): FactoryImprovementRow[] {
  return notYet("B5", "dueForReminder", rows, now);
}
