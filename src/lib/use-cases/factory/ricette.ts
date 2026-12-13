/**
 * B4 «Ricette»: il pannello «Ricette» dell'Agent Factory, le misure per ricetta e la coda «ricetta vecchia»
 * (RILASCIO-8.3-SPEC.md §3.4, §4.3 «Agent Factory › Ricette»; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B4).
 * Stub di B1: B4 scrive i corpi e le prove (`ricette.test.ts`).
 *
 * - Le ricette sono quelle scelte dai progetti dei casi che chi guarda vede (`use_case_projects.recipe_*`, 8.3a): per
 *   chiave, con la versione più nuova usata nel workspace. La libreria non si copia in Unbundle (D12): «c'è la v2» si dice
 *   rispetto alla versione più nuova usata in questo workspace.
 * - Le misure per ricetta (§3.4.6), solo dentro il workspace e sui casi visibili, mai per persona: i giorni
 *   dall'approvazione del progetto all'esercizio (la firma del G3, `uc_gate_reviews`, o l'ingresso «In rodaggio»; la
 *   mediana), il costo per PR unita (le sessioni dei coding agent delle PR unite, come la 8.1b; la media), «senza correzioni»
 *   in esercizio (gli esiti `accettata` e `uguale` sul totale degli esiti, solo da `AGREEMENT_MIN_OUTCOMES` in su), il costo
 *   per esecuzione (la media di `cost_usd`).
 * - La coda: «2 use case hanno «Rispondi alle richieste in arrivo» v1, c'è la v2: guarda che cosa cambia e decidi nel caso.»
 *   (una voce per ricetta con casi indietro; il link al pannello della ricetta).
 *
 * Modulo puro.
 */
import type { Station } from "./line.ts";
import type { ProjectRecipe } from "../esercizio/inputs.ts";
import type { FactoryQueueItem, FactoryRecipeRow, RecipeMeasures } from "../valore/contract.ts";
import { notYet } from "../valore/stub.ts";

/** Un caso visibile con la sua ricetta e i fatti delle misure (letti da `loadFactoryRecipes`). */
export interface RecipeCaseFacts {
  useCaseId: string;
  caseId: string;
  code: string;
  title: string;
  station: Station;
  recipe: ProjectRecipe;
  /** L'approvazione del progetto (ISO), o null. */
  approvedAt: string | null;
  /** L'ingresso in esercizio (ISO): la firma del G3, o null se il caso non c'è ancora arrivato. */
  exerciseSince: string | null;
  merged: { prs: number; costUsd: number };
  outcomes: { total: number; clean: number };
  runs: { count: number; costUsd: number };
}

/** Le righe del pannello, dalla ricetta usata da più casi. */
export function recipeRows(cases: readonly RecipeCaseFacts[]): FactoryRecipeRow[] {
  return notYet("B4", "recipeRows", cases);
}

/** Le misure di una ricetta, sui suoi casi. */
export function recipeMeasures(cases: readonly RecipeCaseFacts[]): RecipeMeasures {
  return notYet("B4", "recipeMeasures", cases);
}

/** La coda «ricetta vecchia». */
export function oldRecipeQueue(workspaceId: string, rows: readonly FactoryRecipeRow[]): FactoryQueueItem[] {
  return notYet("B4", "oldRecipeQueue", workspaceId, rows);
}
