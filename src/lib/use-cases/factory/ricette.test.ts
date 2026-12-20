// B4 «Ricette» (rilascio 8.3b, RILASCIO-8.3-SPEC.md §3.4.5-6, §4.3; il contratto in RILASCIO-8.3b-CONTRATTO.md §B4): le righe
// del pannello, le misure per ricetta e la coda «ricetta vecchia», dai fatti dei casi che chi guarda vede. Sui dati finti
// della 8.3b (`valore/fixtures.ts`) i conti ritrovano la vista finta del pannello. Mai una persona: tutto per caso e per
// ricetta. Dati inventati.
import test from "node:test";
import assert from "node:assert/strict";
import type { UcExecutor } from "../../db/uc-executor.ts";
import { loadFactoryRecipes } from "../../db/queries/factory-recipes.ts";
import { findHubForbidden } from "../copy-guard.ts";
import { AGREEMENT_MIN_OUTCOMES } from "../esercizio/vocab.ts";
import { FIXTURE_CASES, FIXTURE_RECIPES, FIXTURE_RECIPES_VIEW, FIXTURE_WORKSPACE_ID, type FixtureCode } from "../valore/fixtures.ts";
import { RECIPES_PANEL } from "../valore/vocab.ts";
import { RECIPE_MIN_MERGED_PRS, RECIPE_QUEUE_TEXT, RECIPE_WINDOW_DAYS, oldRecipeQueue, recipeMeasures, recipeRows, type RecipeCaseFacts } from "./ricette.ts";

const DAY = 86_400_000;
const APPROVED = "2026-11-20T10:00:00.000Z";
const after = (days: number, from = APPROVED) => new Date(Date.parse(from) + days * DAY).toISOString();
type Steps = Record<number, ReadonlyArray<{ titolo: string; fisso: boolean }>>;

/** Un caso dei dati finti con la sua ricetta (la copia dei passi del progetto) e i fatti delle misure. */
function facts(code: FixtureCode, over: Partial<RecipeCaseFacts> = {}): RecipeCaseFacts {
  const c = FIXTURE_CASES.find((x) => x.code === code)!;
  const chosen = c.recipe!;
  const recipe = FIXTURE_RECIPES[chosen.key];
  return {
    useCaseId: c.useCaseId,
    caseId: c.caseId,
    code: c.code,
    title: c.title,
    station: c.station,
    recipe: { key: chosen.key, version: chosen.version, name: recipe.name, steps: (recipe.steps as Steps)[chosen.version].map((s) => ({ ...s })) },
    approvedAt: null,
    exerciseSince: null,
    merged: { prs: 0, costUsd: 0 },
    outcomes: { total: 0, clean: 0 },
    runs: { count: 0, costUsd: 0 },
    ...over,
  };
}

/**
 * I fatti dei casi finti con una ricetta, nell'ordine della pagina, scelti perché i conti diano la vista finta del pannello:
 * XX-0049 e XX-0014 in esercizio 30 e 38 giorni dopo l'approvazione (di solito 34), 10 modifiche unite per 42 USD (4,20),
 * 188 esiti senza correzioni su 200 (94 %), 0,80 USD per 200 esecuzioni (0,004). XX-0013 non è ancora arrivato in esercizio,
 * con 10 esiti (sotto i 20): resta solo il costo per modifica unita (3 per 9,30 USD).
 */
const FIXTURE_FACTS: RecipeCaseFacts[] = [
  facts("XX-0049", { approvedAt: APPROVED, exerciseSince: after(30), merged: { prs: 5, costUsd: 21 }, outcomes: { total: 150, clean: 141 }, runs: { count: 150, costUsd: 0.6 } }),
  facts("XX-0013", { approvedAt: APPROVED, merged: { prs: 3, costUsd: 9.3 }, outcomes: { total: 10, clean: 10 } }),
  facts("XX-0014", { approvedAt: APPROVED, exerciseSince: after(38), merged: { prs: 3, costUsd: 12.6 }, outcomes: { total: 50, clean: 47 }, runs: { count: 50, costUsd: 0.2 } }),
  facts("XX-0050", { approvedAt: APPROVED, merged: { prs: 2, costUsd: 8.4 } }),
  facts("XX-0052"),
];

test("sui dati finti le righe, le misure e la coda sono quelle della vista finta del pannello «Ricette»", () => {
  const rows = recipeRows(FIXTURE_FACTS);
  assert.deepEqual(rows, FIXTURE_RECIPES_VIEW.recipes);
  assert.deepEqual(oldRecipeQueue(FIXTURE_WORKSPACE_ID, rows), FIXTURE_RECIPES_VIEW.oldRecipeQueue);
  // La ricetta usata da più casi prima; gli use case nell'ordine della pagina, ognuno con la sua versione e la sua stazione.
  assert.deepEqual(rows.map((r) => `${r.key}@${r.latestVersion}:${r.useCases.map((u) => `${u.code}@${u.version}`).join(",")}`), [
    "rispondi@2:XX-0049@2,XX-0014@1,XX-0050@1,XX-0052@2",
    "leggi-e-prepara@1:XX-0013@1",
  ]);
});

test("le righe: per chiave, con nome e passi della versione più nuova usata; dalla ricetta usata da più casi, poi per nome", () => {
  const renamed = facts("XX-0052", { recipe: { key: "rispondi", version: 3, name: "Rispondi alle richieste", steps: [{ titolo: "Legge la richiesta", fisso: false }, { titolo: "Approvazione o invio, secondo il gradino", fisso: true }] } });
  const other = facts("XX-0050", { recipe: { key: "abbina", version: 1, name: "Abbina e riconcilia", steps: [{ titolo: "Confronta le fonti", fisso: false }] } });
  const rows = recipeRows([facts("XX-0049"), other, renamed, facts("XX-0013")]);
  assert.deepEqual(rows.map((r) => [r.key, r.name, r.latestVersion, r.useCases.length]), [
    ["rispondi", "Rispondi alle richieste", 3, 2],
    // A parità di casi, per nome: «Abbina…» prima di «Leggi…».
    ["abbina", "Abbina e riconcilia", 1, 1],
    ["leggi-e-prepara", "Leggi i documenti e prepara la bozza", 1, 1],
  ]);
  assert.deepEqual(rows[0].steps, [
    { titolo: "Legge la richiesta", fisso: false },
    { titolo: "Approvazione o invio, secondo il gradino", fisso: true },
  ]);
  assert.deepEqual(rows[0].useCases.map((u) => [u.code, u.version, u.station]), [["XX-0049", 2, "esercizio"], ["XX-0052", 3, "impostazione"]]);
  assert.deepEqual(recipeRows([]), []);
});

test("le misure: la mediana dei giorni all'esercizio, sui casi arrivati dopo l'approvazione del progetto", () => {
  const days = (...list: Array<[string | null, string | null]>) =>
    recipeMeasures(list.map(([approvedAt, exerciseSince]) => facts("XX-0049", { approvedAt, exerciseSince }))).daysToExercise;
  assert.equal(days([APPROVED, after(10)], [APPROVED, after(40)], [APPROVED, after(20)]), 20, "dispari: quello in mezzo");
  assert.equal(days([APPROVED, after(10)], [APPROVED, after(21)]), 16, "pari: la media dei due in mezzo, arrotondata");
  assert.equal(days([APPROVED, after(10.4)]), 10, "un caso solo: i suoi giorni");
  assert.equal(days([APPROVED, after(0.3)]), 0, "in meno di un giorno");
  assert.equal(days([APPROVED, null], [null, after(5)]), null, "senza l'approvazione o senza l'esercizio il caso non conta");
  assert.equal(days([APPROVED, after(-3)], [APPROVED, after(12)]), 12, "un esercizio prima dell'approvazione non conta");
  assert.equal(days(), null);
});

test(`le misure: il costo per modifica unita è la media sulle modifiche unite, da ${RECIPE_MIN_MERGED_PRS} in su; il costo per esecuzione la media`, () => {
  const cost = (...merged: Array<[number, number]>) => recipeMeasures(merged.map(([prs, costUsd]) => facts("XX-0049", { merged: { prs, costUsd } }))).costPerMergedPrUsd;
  assert.equal(RECIPE_MIN_MERGED_PRS, 3, "come la 8.1b: con meno sarebbe la spesa di una persona");
  assert.equal(cost([2, 8.4]), null, "2 modifiche unite: niente");
  assert.equal(cost([2, 8.4], [1, 4.2]), 4.2, "3 modifiche unite fra due casi");
  assert.equal(cost([3, 10]), 3.33, "due decimali");
  assert.equal(cost([5, 0]), null, "senza spesa delle sessioni: niente");
  const perRun = (...runs: Array<[number, number]>) => recipeMeasures(runs.map(([count, costUsd]) => facts("XX-0049", { runs: { count, costUsd } }))).costPerRunUsd;
  assert.equal(perRun([150, 0.6], [50, 0.2]), 0.004);
  assert.equal(perRun([3, 0.01]), 0.003333, "sei decimali, come le sintesi");
  assert.equal(perRun([0, 0]), null, "senza esecuzioni con un costo: niente");
  assert.equal(RECIPE_WINDOW_DAYS, 90, "le modifiche unite e le esecuzioni degli ultimi 90 giorni, come le proposte");
});

test(`le misure: «senza correzioni» solo da ${AGREEMENT_MIN_OUTCOMES} esiti in su, sommati sui casi della ricetta`, () => {
  const clean = (...outcomes: Array<[number, number]>) => recipeMeasures(outcomes.map(([total, c]) => facts("XX-0049", { outcomes: { total, clean: c } }))).cleanRatio;
  assert.equal(clean([19, 19]), null, "19 esiti: sarebbe il voto di poche persone");
  assert.equal(clean([20, 19]), 0.95, "da 20 si dice");
  assert.equal(clean([12, 12], [8, 7]), 0.95, "anche sommando due casi");
  assert.equal(clean([150, 141], [50, 47]), 0.94);
  assert.equal(clean([0, 0]), null);
  // Le misure dicono solo numeri della ricetta: nessun campo per persona.
  assert.deepEqual(Object.keys(recipeMeasures(FIXTURE_FACTS)).sort(), ["cleanRatio", "costPerMergedPrUsd", "costPerRunUsd", "daysToExercise"]);
});

test("la coda «ricetta vecchia»: una voce per ricetta con casi indietro, con il link al pannello «Ricette»", () => {
  const rows = recipeRows([
    facts("XX-0049"),
    facts("XX-0014"),
    facts("XX-0050", { recipe: { ...facts("XX-0050").recipe, version: 2 } }),
    facts("XX-0013"),
  ]);
  const queue = oldRecipeQueue(FIXTURE_WORKSPACE_ID, rows);
  assert.deepEqual(queue, [
    {
      key: "ricetta:rispondi",
      text: "1 use case ha «Rispondi alle richieste in arrivo» v1, c'è la v2: guarda che cosa cambia e decidi nel caso.",
      href: `/dashboard/${FIXTURE_WORKSPACE_ID}/agent-factory?apri=${RECIPES_PANEL}`,
      external: false,
    },
  ]);
  // Più versioni indietro; tutti alla più nuova: niente.
  const mixed = recipeRows([
    facts("XX-0049", { recipe: { ...facts("XX-0049").recipe, version: 3 } }),
    facts("XX-0014"),
    facts("XX-0050", { recipe: { ...facts("XX-0050").recipe, version: 2 } }),
    facts("XX-0052", { recipe: { ...facts("XX-0052").recipe, version: 1 } }),
  ]);
  assert.equal(oldRecipeQueue(FIXTURE_WORKSPACE_ID, mixed)[0].text, "3 use case hanno «Rispondi alle richieste in arrivo» v1 o v2, c'è la v3: guarda che cosa cambia e decidi nel caso.");
  assert.equal(RECIPE_QUEUE_TEXT.old(4, "Abbina", [1, 2, 3], 4), "4 use case hanno «Abbina» v1, v2 o v3, c'è la v4: guarda che cosa cambia e decidi nel caso.");
  assert.deepEqual(oldRecipeQueue(FIXTURE_WORKSPACE_ID, recipeRows([facts("XX-0049"), facts("XX-0052")])), []);
  // L'id del workspace va nell'indirizzo com'è, codificato.
  assert.equal(oldRecipeQueue("a b", rows)[0].href, `/dashboard/a%20b/agent-factory?apri=${RECIPES_PANEL}`);
});

test("i testi della coda parlano come la dashboard: «use case», mai «caso d'uso» né «fabbrica»", () => {
  const texts = [
    ...oldRecipeQueue(FIXTURE_WORKSPACE_ID, recipeRows(FIXTURE_FACTS)).map((q) => q.text),
    RECIPE_QUEUE_TEXT.old(1, "Cerca e scrivi", [1], 2),
    RECIPE_QUEUE_TEXT.old(2, "Cerca e scrivi", [1, 2], 3),
  ];
  for (const text of texts) assert.deepEqual(findHubForbidden(text, "area"), [], text);
});

// ─── La lettura (`loadFactoryRecipes`), senza database: le sonde e i casi ───

/** Un esecutore finto: risponde alle sonde (0045 e 0046) e registra ogni altra lettura. */
function fakeExecutor(ready: { esercizio: boolean; valore: boolean } | "guasto") {
  const reads: string[] = [];
  const executor: UcExecutor = {
    async batch(statements) {
      return statements.map((s) => {
        if (ready === "guasto") throw new Error("database giù");
        if (/AS ready$/.test(s.text.trim())) {
          const probe = s.text.includes("use_case_value_measures") ? ready.valore : ready.esercizio;
          return [{ ready: probe }];
        }
        reads.push(s.text);
        return [];
      });
    },
  };
  return { executor, reads };
}

const ONE_CASE = [{ useCaseId: FIXTURE_CASES[0].useCaseId, caseId: FIXTURE_CASES[0].caseId, code: "XX-0049", title: "Risposte ai preventivi", station: "esercizio" as const }];

test("la lettura: senza la 0045 o la 0046 (o con le sonde guaste) niente pannello; senza casi nessuna lettura delle tabelle", async () => {
  const now = new Date("2027-04-10T10:00:00Z");
  for (const ready of [{ esercizio: false, valore: true }, { esercizio: true, valore: false }, "guasto" as const]) {
    const { executor, reads } = fakeExecutor(ready);
    assert.equal(await loadFactoryRecipes(executor, { workspaceId: FIXTURE_WORKSPACE_ID, cases: ONE_CASE, now }), null, JSON.stringify(ready));
    assert.deepEqual(reads, [], "nessuna lettura delle tabelle");
  }
  const { executor, reads } = fakeExecutor({ esercizio: true, valore: true });
  assert.deepEqual(await loadFactoryRecipes(executor, { workspaceId: FIXTURE_WORKSPACE_ID, cases: [], now }), { recipes: [], oldRecipeQueue: [] });
  assert.deepEqual(reads, [], "nessun caso visibile: nessuna lettura");
  // Con un caso visibile: una lettura sola, con gli id dei casi come parametri (mai nel testo).
  const { executor: one, reads: oneReads } = fakeExecutor({ esercizio: true, valore: true });
  assert.deepEqual(await loadFactoryRecipes(one, { workspaceId: FIXTURE_WORKSPACE_ID, cases: ONE_CASE, now }), { recipes: [], oldRecipeQueue: [] });
  assert.equal(oneReads.length, 1);
  assert.ok(!oneReads[0].includes(FIXTURE_CASES[0].useCaseId) && !oneReads[0].includes(FIXTURE_WORKSPACE_ID));
});
