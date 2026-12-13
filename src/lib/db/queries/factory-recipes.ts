/**
 * B4 «Ricette»: la lettura del pannello «Ricette» dell'Agent Factory (il contratto in
 * docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B4). Stub di B1: B4 scrive il corpo e la prova sul database.
 *
 * - Solo i casi che la pagina mostra a chi guarda (`FactoryOverview.cases`): mai una ricetta, un codice o una misura di un
 *   caso che chi guarda non vede.
 * - Legge `use_case_projects.recipe_*` (0045) con `to_jsonb(p) ->> 'recipe_key'`, come `use-case-factory.ts`; le sintesi e
 *   gli esiti (0045), le PR e le sessioni (0033, 0031), le firme del G3 (`uc_gate_reviews`). Con la 0045 non pronta: null.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import type { UcExecutor } from "../uc-executor.ts";
import type { Station } from "../../use-cases/factory/line.ts";
import type { FactoryRecipesView } from "../../use-cases/valore/contract.ts";
import { notYet } from "../../use-cases/valore/stub.ts";

export async function loadFactoryRecipes(
  executor: UcExecutor,
  input: { workspaceId: string; cases: ReadonlyArray<{ useCaseId: string; caseId: string; code: string; title: string; station: Station }>; now: Date },
): Promise<FactoryRecipesView | null> {
  return notYet("B4", "loadFactoryRecipes", executor, input);
}
