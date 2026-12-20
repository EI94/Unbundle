/**
 * B4 «Ricette»: il pannello «Ricette» dell'Agent Factory, le misure per ricetta e la coda «ricetta vecchia»
 * (RILASCIO-8.3-SPEC.md §3.4, §4.3 «Agent Factory › Ricette»; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B4).
 * I fatti li legge `loadFactoryRecipes` (`src/lib/db/queries/factory-recipes.ts`); qui le regole, provate in `ricette.test.ts`.
 *
 * - **Le ricette** sono quelle scelte dai progetti dei casi che chi guarda vede (`use_case_projects.recipe_*`, 8.3a; per ogni
 *   caso l'ultima versione del progetto): una riga per chiave, con il nome e i passi della versione più nuova usata da quei
 *   casi. La libreria non si copia in Unbundle (D12): «c'è la v2» si dice rispetto alla versione più nuova fra i casi che chi
 *   guarda vede, mai rispetto a un caso che non vede (scelte 9 e 17 del contratto). Prima la ricetta usata da più casi, poi
 *   per nome; gli use case nell'ordine della pagina.
 * - **Le misure per ricetta** (§3.4.6), solo dentro il workspace e sui casi visibili, mai per persona:
 *   - i giorni dall'approvazione del progetto (la prima) all'esercizio (la firma del G3 o l'ingresso «In rodaggio»): la
 *     mediana, arrotondata al giorno, sui casi arrivati;
 *   - il costo per modifica unita: la spesa delle sessioni dei coding agent legate alle modifiche unite negli ultimi
 *     {@link RECIPE_WINDOW_DAYS} giorni (come la 8.1b) diviso quelle modifiche, solo da {@link RECIPE_MIN_MERGED_PRS} in su
 *     (con meno sarebbe la spesa di una persona);
 *   - «senza correzioni» in esercizio: gli esiti `accettata` e `uguale` sul totale degli esiti, solo da
 *     `AGREEMENT_MIN_OUTCOMES` (20) in su, sulle esecuzioni degli stessi {@link RECIPE_WINDOW_DAYS} giorni;
 *   - il costo per esecuzione: la media di `cost_usd` sulle esecuzioni degli stessi giorni che lo dicono.
 * - **La coda «ricetta vecchia»:** una voce per ricetta con casi a una versione più vecchia, «2 use case hanno «Rispondi alle
 *   richieste in arrivo» v1, c'è la v2: guarda che cosa cambia e decidi nel caso.», con il link al pannello. Decide il team del
 *   caso (§3.4.5): la voce non cambia niente.
 *
 * Modulo puro.
 */
import type { Station } from "./line.ts";
import type { ProjectRecipe } from "../esercizio/inputs.ts";
import { AGREEMENT_MIN_OUTCOMES } from "../esercizio/vocab.ts";
import type { FactoryQueueItem, FactoryRecipeRow, RecipeMeasures } from "../valore/contract.ts";
import { RECIPES_PANEL } from "../valore/vocab.ts";

/** Il costo per modifica unita si dice da tante modifiche unite in su, come `MIN_MERGED_FOR_MEDIAN` della 8.1b. */
export const RECIPE_MIN_MERGED_PRS = 3;
/**
 * Le misure guardano gli ultimi tanti giorni (come le proposte, §2.7): (B6b) le modifiche unite del costo per modifica, e le
 * esecuzioni di «senza correzioni» e del costo per esecuzione.
 */
export const RECIPE_WINDOW_DAYS = 90;

const DAY_MS = 86_400_000;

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

/** I testi della coda «ricetta vecchia» (nella dashboard: «use case»). */
export const RECIPE_QUEUE_TEXT = Object.freeze({
  /** «2 use case hanno «Rispondi alle richieste in arrivo» v1, c'è la v2: guarda che cosa cambia e decidi nel caso.» */
  old: (cases: number, name: string, versions: readonly number[], latest: number) =>
    `${cases === 1 ? "1 use case ha" : `${cases} use case hanno`} «${name}» ${versionList(versions)}, c'è la v${latest}: guarda che cosa cambia e decidi nel caso.`,
});

/** «v1», «v1 o v2», «v1, v2 o v3». */
function versionList(versions: readonly number[]): string {
  const labels = versions.map((v) => `v${v}`);
  return labels.length > 1 ? `${labels.slice(0, -1).join(", ")} o ${labels.at(-1)}` : (labels[0] ?? "");
}

function sum(cases: readonly RecipeCaseFacts[], of: (c: RecipeCaseFacts) => number): number {
  return cases.reduce((total, c) => {
    const value = of(c);
    return total + (Number.isFinite(value) ? value : 0);
  }, 0);
}
const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Le misure di una ricetta, sui suoi casi. */
export function recipeMeasures(cases: readonly RecipeCaseFacts[]): RecipeMeasures {
  const days = cases.flatMap((c) => {
    const span = (Date.parse(c.exerciseSince ?? "") - Date.parse(c.approvedAt ?? "")) / DAY_MS;
    return Number.isFinite(span) && span >= 0 ? [span] : [];
  });
  const prs = sum(cases, (c) => c.merged.prs);
  const prCost = sum(cases, (c) => c.merged.costUsd);
  const outcomes = sum(cases, (c) => c.outcomes.total);
  const clean = sum(cases, (c) => c.outcomes.clean);
  const runs = sum(cases, (c) => c.runs.count);
  const runCost = sum(cases, (c) => c.runs.costUsd);
  return {
    daysToExercise: days.length ? Math.round(median(days)) : null,
    costPerMergedPrUsd: prs >= RECIPE_MIN_MERGED_PRS && prCost > 0 ? round(prCost / prs, 2) : null,
    cleanRatio: outcomes >= AGREEMENT_MIN_OUTCOMES ? clean / outcomes : null,
    costPerRunUsd: runs > 0 ? round(runCost / runs, 6) : null,
  };
}

/** Le righe del pannello, dalla ricetta usata da più casi. */
export function recipeRows(cases: readonly RecipeCaseFacts[]): FactoryRecipeRow[] {
  const byKey = new Map<string, RecipeCaseFacts[]>();
  for (const c of cases) byKey.set(c.recipe.key, [...(byKey.get(c.recipe.key) ?? []), c]);
  const rows = [...byKey.entries()].map(([key, list]): FactoryRecipeRow => {
    const latestVersion = Math.max(...list.map((c) => c.recipe.version));
    // Il nome e i passi: la copia del primo caso (nell'ordine della pagina) alla versione più nuova.
    const latest = list.find((c) => c.recipe.version === latestVersion)!.recipe;
    return {
      key,
      name: latest.name,
      latestVersion,
      steps: latest.steps.map((s) => ({ titolo: s.titolo, fisso: s.fisso })),
      useCases: list.map((c) => ({ useCaseId: c.useCaseId, caseId: c.caseId, code: c.code, title: c.title, station: c.station, version: c.recipe.version })),
      measures: recipeMeasures(list),
    };
  });
  return rows.sort((a, b) => b.useCases.length - a.useCases.length || a.name.localeCompare(b.name, "it") || a.key.localeCompare(b.key));
}

/** La coda «ricetta vecchia». */
export function oldRecipeQueue(workspaceId: string, rows: readonly FactoryRecipeRow[]): FactoryQueueItem[] {
  const href = `/dashboard/${encodeURIComponent(workspaceId)}/agent-factory?apri=${RECIPES_PANEL}`;
  return rows.flatMap((r) => {
    const behind = r.useCases.filter((u) => u.version < r.latestVersion);
    if (behind.length === 0) return [];
    const versions = [...new Set(behind.map((u) => u.version))].sort((a, b) => a - b);
    return [{ key: `ricetta:${r.key}`, text: RECIPE_QUEUE_TEXT.old(behind.length, r.name, versions, r.latestVersion), href, external: false }];
  });
}
