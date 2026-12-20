/**
 * B4 «Ricette»: la lettura del pannello «Ricette» dell'Agent Factory (il contratto in
 * docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B4; le regole in `src/lib/use-cases/factory/ricette.ts`).
 *
 * - Solo i casi che la pagina mostra a chi guarda (`FactoryOverview.cases`): mai una ricetta, un codice o una misura di un
 *   caso che chi guarda non vede. In più ogni coppia use case-caso deve essere di questo workspace: un caso d'altri passato
 *   per sbaglio non si legge.
 * - Per ogni caso la ricetta dell'ultima versione del progetto (`use_case_projects.recipe_*`, 0045); un caso senza ricetta
 *   non c'è. Poi i fatti delle misure: la prima approvazione del progetto; l'ingresso in esercizio (la firma del G3 in
 *   `uc_gate_reviews`, o il primo passaggio del dossier a «In rodaggio» o oltre in `uc_events`); le modifiche unite e la
 *   spesa delle sessioni legate a loro (0033, 0031, come la 8.1b) e gli esiti e il costo delle esecuzioni (0045), tutti degli
 *   ultimi `RECIPE_WINDOW_DAYS` giorni. Solo conteggi e somme per caso: nessuna colonna sulla persona.
 * - Con la 0045 o la 0046 non pronte (le sonde): null, niente pannello, come dice il RUNBOOK §10.32. Una lettura che non
 *   riesce la ferma la pagina (`.catch`), non qui.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import type { UcExecutor } from "../uc-executor.ts";
import type { Station } from "../../use-cases/factory/line.ts";
import type { FactoryRecipesView } from "../../use-cases/valore/contract.ts";
import { rowDate, rowNumber } from "../../uc/sql/readiness.ts";
import { cast, toStatement, ucSql } from "../../uc/sql/statement.ts";
import { recipeFromRow } from "../../use-cases/esercizio/inputs.ts";
import { CLEAN_OUTCOMES } from "../../use-cases/esercizio/vocab.ts";
import { RECIPE_WINDOW_DAYS, oldRecipeQueue, recipeRows, type RecipeCaseFacts } from "../../use-cases/factory/ricette.ts";
import { esercizioStoreReady } from "./use-case-esercizio-ready.ts";
import { valoreStoreReady } from "./use-case-valore-ready.ts";

/** Le fasi del dossier che dicono «in esercizio»: «In rodaggio» e oltre (la stazione «Esercizio» della linea). */
const EXERCISE_STATES = ["stabilizzazione", "in_esercizio", "misura_roi"];

const count = (v: unknown) => Math.max(0, Math.trunc(rowNumber(v) ?? 0));
const amount = (v: unknown) => Math.max(0, rowNumber(v) ?? 0);
const iso = (v: unknown) => rowDate(v)?.toISOString() ?? null;

export async function loadFactoryRecipes(
  executor: UcExecutor,
  input: { workspaceId: string; cases: ReadonlyArray<{ useCaseId: string; caseId: string; code: string; title: string; station: Station }>; now: Date },
): Promise<FactoryRecipesView | null> {
  const [esercizio, valore] = await Promise.all([esercizioStoreReady(executor), valoreStoreReady(executor)]);
  if (!esercizio || !valore) return null;
  if (input.cases.length === 0) return { recipes: [], oldRecipeQueue: [] };
  const ws = cast(input.workspaceId, "uuid");
  const since = cast(new Date(input.now.getTime() - RECIPE_WINDOW_DAYS * 86_400_000).toISOString(), "timestamptz");
  const [rows] = await executor.batch([
    toStatement(ucSql`WITH v AS (
  SELECT x.use_case_id, x.case_id FROM unnest(${cast(input.cases.map((c) => c.useCaseId), "uuid[]")}, ${cast(input.cases.map((c) => c.caseId), "uuid[]")}) AS x(use_case_id, case_id)
  JOIN use_cases u ON u.id = x.use_case_id AND u.workspace_id = ${ws}
  JOIN uc_cases c ON c.id = x.case_id AND c.portfolio_use_case_id = x.use_case_id AND c.workspace_id = ${ws}
), r AS (
  SELECT v.use_case_id, v.case_id, p.recipe_key, p.recipe_version, p.recipe_name, p.recipe_steps FROM v
  CROSS JOIN LATERAL (SELECT p.recipe_key, p.recipe_version, p.recipe_name, p.recipe_steps FROM use_case_projects p
    WHERE p.use_case_id = v.use_case_id AND p.workspace_id = ${ws} AND p.status IN ('in_corso', 'da_approvare', 'approvato')
    ORDER BY p.version DESC LIMIT 1) p
  WHERE p.recipe_key IS NOT NULL
)
SELECT r.use_case_id, r.case_id, r.recipe_key, r.recipe_version, r.recipe_name, r.recipe_steps,
  (SELECT min(p.approved_at) FROM use_case_projects p WHERE p.use_case_id = r.use_case_id AND p.workspace_id = ${ws}) AS approved_at,
  least(
    (SELECT min(coalesce(g.decided_at, g.created_at)) FROM uc_gate_reviews g
      WHERE g.case_id = r.case_id AND g.gate_key = 'G3' AND g.decision IN ('approvato', 'approvato_con_riserva')),
    (SELECT min(e.created_at) FROM uc_events e
      WHERE e.case_id = r.case_id AND e.workspace_id = ${ws} AND e.event_type = 'caso.stato_cambiato' AND e.to_state = ANY(${cast(EXERCISE_STATES, "text[]")}))
  ) AS exercise_since,
  (SELECT count(*) FROM use_case_pull_requests m WHERE m.use_case_id = r.use_case_id AND m.workspace_id = ${ws} AND m.state = 'unita' AND m.merged_at > ${since}) AS merged_prs,
  (SELECT coalesce(sum(s.cost_usd), 0) FROM use_case_build_sessions s WHERE s.use_case_id = r.use_case_id AND s.workspace_id = ${ws} AND (
    EXISTS (SELECT 1 FROM use_case_pull_requests m WHERE m.use_case_id = r.use_case_id AND m.workspace_id = ${ws} AND m.state = 'unita' AND m.merged_at > ${since}
      AND lower(s.pr_url) = lower('https://github.com/' || m.repo || '/pull/' || m.number))
    OR EXISTS (SELECT 1 FROM use_case_pull_requests m JOIN use_case_tasks mt ON mt.id = m.task_id
      WHERE m.use_case_id = r.use_case_id AND m.workspace_id = ${ws} AND m.state = 'unita' AND m.merged_at > ${since} AND s.task_ref = mt.ref))) AS merged_cost,
  k.outcomes, k.clean, k.runs, k.run_cost
FROM r
CROSS JOIN LATERAL (SELECT count(a.human_outcome) AS outcomes, count(*) FILTER (WHERE a.human_outcome = ANY(${cast([...CLEAN_OUTCOMES], "text[]")})) AS clean,
    count(a.cost_usd) AS runs, coalesce(sum(a.cost_usd), 0) AS run_cost
  FROM use_case_agent_runs a WHERE a.use_case_id = r.use_case_id AND a.workspace_id = ${ws} AND a.occurred_at > ${since}) k`),
  ]);
  const byPair = new Map(rows.map((r) => [`${String(r.use_case_id).toLowerCase()}:${String(r.case_id).toLowerCase()}`, r]));
  const facts: RecipeCaseFacts[] = [];
  for (const c of input.cases) {
    const row = byPair.get(`${c.useCaseId.toLowerCase()}:${c.caseId.toLowerCase()}`);
    const recipe = row ? recipeFromRow({ key: row.recipe_key, version: row.recipe_version, name: row.recipe_name, steps: row.recipe_steps }) : null;
    if (!row || !recipe) continue;
    facts.push({
      useCaseId: c.useCaseId,
      caseId: c.caseId,
      code: c.code,
      title: c.title,
      station: c.station,
      recipe,
      approvedAt: iso(row.approved_at),
      exerciseSince: iso(row.exercise_since),
      merged: { prs: count(row.merged_prs), costUsd: amount(row.merged_cost) },
      outcomes: { total: count(row.outcomes), clean: count(row.clean) },
      runs: { count: count(row.runs), costUsd: amount(row.run_cost) },
    });
  }
  const recipes = recipeRows(facts);
  return { recipes, oldRecipeQueue: oldRecipeQueue(input.workspaceId, recipes) };
}
