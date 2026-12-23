// Il pannello «Ricette» della pagina «Agent Factory» (rilascio 8.3b, B4; RILASCIO-8.3-SPEC.md §3.4, §4.3; il contratto in
// RILASCIO-8.3b-CONTRATTO.md §B4), sui dati finti della 8.3b (`valore/fixtures.ts`): si apre con `?apri=ricette` (dal «⋯» e
// dalla campanella `miglioramento`); la descrizione, una riga per ricetta che si apre sul posto (passi con «fisso: l'agente
// non lo salta», use case con la stazione, misure), poi «Da guardare» con la coda «ricetta vecchia» e la coda delle proposte
// di B5. La pagina chiama le due letture con `.catch`, così una che non riesce non la fa cadere. Router e azioni finti; dati
// inventati.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installAppModules } from "../../lib/ai/claude-test-kit.ts";
import type { FactoryCaseRow, FactoryOverview } from "../../lib/db/queries/use-case-factory-line.ts";
import { findHubForbiddenIn } from "../../lib/use-cases/copy-guard.ts";
import type { Station } from "../../lib/use-cases/factory/line.ts";
import type { FactoryImprovementsView, FactoryRecipesView } from "../../lib/use-cases/valore/contract.ts";
import { FIXTURE_CASES, FIXTURE_FAMILY_REPO, FIXTURE_IMPROVEMENTS_VIEW, FIXTURE_RECIPES_VIEW, FIXTURE_WORKSPACE_ID } from "../../lib/use-cases/valore/fixtures.ts";
import { RECIPES_PANEL } from "../../lib/use-cases/valore/vocab.ts";
import { enableTsxImports } from "../use-cases/detail/referent/tsx-test-loader.ts";
import { FACTORY_TEXT } from "./factory-text.ts";
import { FACTORY_PANELS, factoryPanelKeys, factoryPanelOf, factoryScreenModel, recipeMeasureLines, type FactoryScreenModel } from "./factory-view.ts";

const stubAction = (name: string) => `export async function ${name}() { return { ok: false, code: "permesso_negato", message: "no" }; }`;
await installAppModules({
  "next/navigation": `export function useRouter() { return { push() {}, refresh() {}, replace() {} }; }
    export function usePathname() { return "/"; }
    export function useSearchParams() { return new URLSearchParams(); }`,
  sonner: `export const toast = Object.assign(() => {}, { success() {}, error() {} });`,
  "@/lib/actions/ci-keys": ["createCiKeyAction", "rotateCiKeyAction", "revokeCiKeyAction"].map(stubAction).join("\n"),
  "@/lib/actions/use-case-workspace-team": ["addBuilderAction", "removeBuilderAction", "inviteCaseOnlyAction", "resendCaseOnlyInviteAction", "revokeCaseOnlyInviteAction"].map(stubAction).join("\n"),
  "@/lib/actions/workspace-collaboration": ["createWorkspaceInvitationAction"].map(stubAction).join("\n"),
});
await enableTsxImports();
const { FactoryScreen } = await import("./factory-screen.tsx");
const { RecipesPanelBody } = await import("./recipes-panel.tsx");

const WS = FIXTURE_WORKSPACE_ID;
const BASE = `/dashboard/${WS}/agent-factory`;
const NOW = new Date("2027-04-10T10:00:00.000Z");
const R = FACTORY_TEXT.recipes;

const readable = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const render = (element: ReactElement) => readable(renderToStaticMarkup(element));
const visible = (html: string) =>
  html
    .replace(/<span [^>]*class="sr-only"[^>]*>[\s\S]*?<\/span>/g, " ")
    .split(/<[^>]+>/)
    .map((p) => p.trim())
    .filter(Boolean);
function filledButtons(html: string): string[] {
  return [...html.matchAll(/<(?:a|button)\b[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => tag.includes('data-slot="button"') && (/class="([^"]*)"/.exec(tag)?.[1].split(/\s+/) ?? []).includes("bg-primary"));
}

/** I casi dei dati finti come righe della pagina: la stazione dei dati finti, tutti nella stessa famiglia. */
const CASES: FactoryCaseRow[] = FIXTURE_CASES.map((c) => ({
  useCaseId: c.useCaseId,
  caseId: c.caseId,
  code: c.code,
  title: c.title,
  station: c.station as Station,
  nextStep: "Tutto in ordine",
  tasks: { total: 0, open: 0, inProgress: 0, inReview: 0, done: 0, cancelled: 0 },
  sessions: { count: 0, tokens: 0, costUsd: 0, lastAt: null },
  prs: { open: 0, merged: 0, medianDays: null, costPerPrUsd: null, tokensPerPr: null },
  repo: FIXTURE_FAMILY_REPO,
  mine: true,
  evals: null,
  benches: [],
}));

function overview(): Pick<FactoryOverview, "cases" | "families" | "todos" | "queue"> {
  return { cases: CASES, families: [{ repo: FIXTURE_FAMILY_REPO, templateVersion: "1.14.0", commonVersion: null, cases: CASES }], todos: [], queue: [] };
}

function model(o: { manager?: boolean; recipes?: FactoryRecipesView | null; improvements?: FactoryImprovementsView | null } = {}): FactoryScreenModel {
  return factoryScreenModel({
    workspaceId: WS,
    manager: o.manager ?? true,
    overview: overview(),
    ciTodos: [],
    palette: null,
    station: null,
    clientName: "Cliente di prova",
    now: NOW,
    recipes: o.recipes === undefined ? FIXTURE_RECIPES_VIEW : o.recipes,
    improvements: o.improvements === undefined ? FIXTURE_IMPROVEMENTS_VIEW : o.improvements,
  });
}

const screen = (m: FactoryScreenModel) => render(createElement(FactoryScreen, { model: m, initialPanel: null, builders: null, ciRows: {} }));

test("il pannello «Ricette»: una riga per ricetta; passi, use case con la stazione e la versione, misure a parole", () => {
  const panel = model().recipes;
  assert.ok(panel);
  assert.deepEqual(panel.recipes.map((r) => r.row), ["Rispondi alle richieste in arrivo · v2 · 4 use case", "Leggi i documenti e prepara la bozza · v1 · 1 use case"]);
  const [rispondi, leggi] = panel.recipes;
  assert.deepEqual(
    rispondi.steps.filter((s) => s.fixed).map((s) => `${s.n}. ${s.title}`),
    ["3. Regole «decide una persona»", "5. Evals del caso e soglie della ricetta", "6. Approvazione o invio, secondo il gradino"],
  );
  assert.equal(rispondi.steps.length, 6);
  assert.deepEqual(
    rispondi.useCases.map((u) => [u.code, u.title, u.fact]),
    [
      ["XX-0049", "Risposte ai preventivi", "In uso · v2"],
      ["XX-0014", "Fatture dei fornitori", "In uso · v1"],
      ["XX-0050", "Richieste di assistenza", "In costruzione · v1"],
      ["XX-0052", "Domande sui contratti", "In impostazione · v2"],
    ],
  );
  assert.equal(rispondi.useCases[1].href, `/dashboard/${WS}/casi-duso/${FIXTURE_CASES[3].caseId}/costruzione`, "la costruzione del caso, dove si decide");
  assert.deepEqual(rispondi.measures, [
    "Dall'approvazione del progetto all'esercizio: di solito 34 giorni",
    "Costo per modifica unita: in media 4,20 USD",
    "In esercizio: senza correzioni 94 %",
    "Costo per esecuzione: in media 0,004 USD",
  ]);
  assert.deepEqual(leggi.measures, ["Costo per modifica unita: in media 3,10 USD"]);
  assert.equal(rispondi.anchor, "ricetta-rispondi");
  // La coda: prima «ricetta vecchia» (apre la sua ricetta), poi le proposte di B5 così come sono.
  assert.deepEqual(panel.oldRecipes, [{ key: "ricetta:rispondi", recipeKey: "rispondi", anchor: "ricetta-rispondi", text: FIXTURE_RECIPES_VIEW.oldRecipeQueue[0].text }]);
  assert.equal(panel.improvements, FIXTURE_IMPROVEMENTS_VIEW);
  assert.deepEqual([panel.hasQueue, panel.hasContent], [true, true]);
  // Le misure: «di solito» con i giorni giusti; nessuna misura, nessuna riga.
  assert.equal(recipeMeasureLines({ daysToExercise: 0, costPerMergedPrUsd: null, cleanRatio: null, costPerRunUsd: null })[0], "Dall'approvazione del progetto all'esercizio: di solito meno di un giorno");
  assert.equal(recipeMeasureLines({ daysToExercise: 1, costPerMergedPrUsd: null, cleanRatio: null, costPerRunUsd: null })[0], "Dall'approvazione del progetto all'esercizio: di solito 1 giorno");
  assert.deepEqual(recipeMeasureLines({ daysToExercise: null, costPerMergedPrUsd: null, cleanRatio: null, costPerRunUsd: null }), []);
});

test("il pannello si apre con `?apri=ricette` quando c'è la lettura; la voce «Ricette» nel «⋯» solo con qualcosa da mostrare", () => {
  const keys = factoryPanelKeys(model({ manager: false }));
  assert.equal(FACTORY_PANELS.recipes, RECIPES_PANEL);
  assert.equal(factoryPanelOf(keys, RECIPES_PANEL), RECIPES_PANEL, "anche a chi costruisce, sui suoi casi");
  // Senza la lettura (la 0045 o la 0046 non pronte): niente pannello, niente «⋯».
  const none = model({ manager: false, recipes: null, improvements: null });
  assert.equal(none.recipes, null);
  assert.equal(factoryPanelOf(factoryPanelKeys(none), RECIPES_PANEL), null);
  assert.doesNotMatch(screen(none), /Altre azioni dell'Agent Factory/);
  // Chi costruisce, con delle ricette: il «⋯» c'è, con «Ricette».
  assert.match(screen(model({ manager: false })), /aria-label="Altre azioni dell'Agent Factory"/);
  // Letto ma vuoto (nessuna ricetta, niente da guardare): il link della campanella apre il pannello, il «⋯» non lo mostra.
  const empty = model({ manager: false, recipes: { recipes: [], oldRecipeQueue: [] }, improvements: null });
  assert.deepEqual([empty.recipes?.hasContent, factoryPanelOf(factoryPanelKeys(empty), RECIPES_PANEL)], [false, RECIPES_PANEL]);
  assert.doesNotMatch(screen(empty), /Altre azioni dell'Agent Factory/);
  // Solo le proposte (B5), senza la lettura delle ricette: il pannello c'è, con la coda.
  const onlyProposals = model({ recipes: null });
  assert.deepEqual([onlyProposals.recipes?.recipes.length, onlyProposals.recipes?.hasQueue], [0, true]);
  const source = readFileSync(new URL("./factory-screen.tsx", import.meta.url), "utf8");
  assert.match(source, /model\.recipes\?\.hasContent \? \[\{ label: T\.menu\.recipes, onSelect: \(\) => open\(FACTORY_PANELS\.recipes\) \}\]/);
  assert.match(source, /panel === FACTORY_PANELS\.recipes && model\.recipes \? <RecipesPanelBody panel=\{model\.recipes\} \/> : null/);
});

test("il corpo del pannello: la descrizione, le righe chiuse che si aprono sul posto, «Da guardare» con la coda «ricetta vecchia»", () => {
  const panel = model().recipes!;
  const html = render(createElement(RecipesPanelBody, { panel }));
  assert.ok(html.includes(R.lead));
  assert.equal(R.lead, "Come si costruiscono gli use case di questo cliente: passi fissi, componenti e soglie. Si cambiano con una pull request sul modello, approvata da un'altra persona di Lateral Space.");
  // Due ricette: chiuse, con il nome e i dettagli nascosti finché non si aprono.
  assert.equal([...html.matchAll(/aria-expanded="false"/g)].length, 2);
  assert.match(html, /<button type="button" aria-expanded="false" aria-controls="ricetta-rispondi-dettagli"[^>]*>[\s\S]*?Rispondi alle richieste in arrivo · v2 · 4 use case/);
  assert.match(html, /<div id="ricetta-rispondi-dettagli" hidden=""/);
  for (const text of ["Passi", "Use case", "Misure", "fisso: l'agente non lo salta", "Dall'approvazione del progetto all'esercizio: di solito 34 giorni"]) assert.ok(html.includes(text), text);
  assert.equal([...html.matchAll(/fisso: l'agente non lo salta/g)].length, 3 + 2, "i tre passi fissi della v2 di «Rispondi» e i due di «Leggi»");
  assert.match(html, /<a [^>]*href="\/dashboard\/[^"]+\/casi-duso\/[^"]+\/costruzione"[^>]*>[\s\S]*?XX-0049/);
  // «Da guardare»: la riga «ricetta vecchia» apre la sua ricetta, sul posto.
  assert.match(html, /<h3 id="ricette-da-guardare"[^>]*>Da guardare<\/h3>/);
  assert.match(html, /<button type="button" aria-controls="ricetta-rispondi-dettagli"[^>]*><span[^>]*>2 use case hanno «Rispondi alle richieste in arrivo» v1, c'è la v2: guarda che cosa cambia e decidi nel caso\.<\/span><svg[^>]*aria-hidden="true"[\s\S]*?<\/svg><\/button>/);
  assert.equal(filledButtons(html).length, 0, "nessun pulsante pieno nel pannello");
  assert.doesNotMatch(html, /fabbrica/i);
  assert.deepEqual(findHubForbiddenIn(visible(html), "area"), []);
  // Una ricetta sola: già aperta. Nessuna ricetta: la frase che lo dice.
  const one = render(createElement(RecipesPanelBody, { panel: { ...panel, recipes: panel.recipes.slice(1), oldRecipes: [], improvements: null, hasQueue: false } }));
  assert.match(one, /aria-expanded="true"/);
  assert.doesNotMatch(one, /<div id="ricetta-leggi-e-prepara-dettagli" hidden=""/);
  assert.doesNotMatch(one, /Da guardare/, "senza niente da guardare, niente sezione");
  const empty = render(createElement(RecipesPanelBody, { panel: { recipes: [], oldRecipes: [], improvements: null, hasQueue: false, hasContent: false } }));
  assert.ok(empty.includes(R.empty));
});

test("i testi della 8.3b nella pagina: niente «fabbrica» né «caso d'uso», «modifica» al posto di «PR»", () => {
  const texts = JSON.stringify({ recipes: FACTORY_TEXT.recipes, menu: FACTORY_TEXT.menu });
  assert.doesNotMatch(texts, /fabbrica|caso d'uso|\bPR\b/i);
  const lines = [R.lead, R.empty, R.steps, R.fixed, R.useCases, R.measures, R.noMeasures, R.queue, R.row("Cerca e scrivi", 1, 1), R.caseFact("In uso", 2), ...recipeMeasureLines({ daysToExercise: 34, costPerMergedPrUsd: 4.2, cleanRatio: 0.94, costPerRunUsd: 0.004 })];
  assert.deepEqual(findHubForbiddenIn(lines, "area"), []);
  assert.equal(R.row("Cerca e scrivi", 1, 1), "Cerca e scrivi · v1 · 1 use case");
});

test("la pagina chiama le ricette e le proposte con `.catch`: una lettura che non riesce non la fa cadere", () => {
  const page = readFileSync(new URL("../../app/(dashboard)/dashboard/[workspaceId]/agent-factory/page.tsx", import.meta.url), "utf8");
  assert.match(page, /loadFactoryRecipes\(executor, \{[^}]*\}\)\s*\.catch\(/);
  assert.match(page, /loadFactoryImprovements\(executor, \{[\s\S]*?\}\)\s*\.catch\(/);
  assert.match(page, /recipes,\s*improvements,/);
  assert.doesNotMatch(page, /fabbrica/i);
  assert.equal(`${BASE}?apri=${RECIPES_PANEL}`, FIXTURE_RECIPES_VIEW.oldRecipeQueue[0].href, "la campanella e la coda portano allo stesso pannello");
});

test("(B4↔B5) la pagina passa alle proposte Lateral Space dall'e-mail verificata, non il manager, e chi costruisce anche da fuori", () => {
  const page = readFileSync(new URL("../../app/(dashboard)/dashboard/[workspaceId]/agent-factory/page.tsx", import.meta.url), "utf8");
  // Lateral Space è `viewer.isLateralSpace`: l'e-mail verificata nei domini di Lateral Space (`viewerFromSession`).
  assert.match(page, /const viewer = viewerFromSession\(session\.user, access\.role\);/);
  const improvements = /loadFactoryImprovements\(executor, \{([\s\S]*?)\}\)\s*\.catch\(/.exec(page)?.[1] ?? "";
  assert.match(improvements, /\bisLateralSpace: viewer\.isLateralSpace\b/);
  assert.match(improvements, /\bbuilderOf: new Set\(view\.builderOf\)/);
  assert.match(improvements, /\bcases: proposalCases\b/);
  assert.match(improvements, /\bnow\b/);
  assert.doesNotMatch(improvements, /lsManager|seeAll|manager/, "le proposte al modello sono di Lateral Space, non solo del manager");
  // I casi delle proposte sono quelli della pagina, con il loro repository (per le proposte di una famiglia).
  assert.match(page, /const proposalCases = view\.cases\.map\(\(c\) => \(\{ useCaseId: c\.useCaseId, caseId: c\.caseId, code: c\.code, repo: c\.repo \}\)\);/);
  // `improvementTodos` (B5) riceve `builderOf` dentro `loadFactoryOverview`: chi costruisce lo dice il predicato con i domini
  // di Lateral Space (chi costruisce da fuori compreso), con lo stesso istante della pagina.
  const overview = /loadFactoryOverview\(executor, \{([^}]*)\}\)/.exec(page)?.[1] ?? "";
  assert.match(overview, /\blsDomains\b/);
  assert.match(overview, /\bnow\b/);
  assert.ok(page.indexOf("const now = new Date();") < page.indexOf("loadFactoryOverview(executor"), "un istante solo per la pagina");
});

test("(B4↔B5) la coda delle proposte sta sotto «Da guardare»: niente titolo suo, nessun pulsante pieno, niente quando non ha voci", () => {
  const base = model().recipes!;
  const html = render(createElement(RecipesPanelBody, { panel: base }));
  // Dentro la sezione «Da guardare» (il titolo di B4), dopo la coda «ricetta vecchia»: le voci di B5, poi la riga dei 90 giorni.
  const queue = /<section aria-labelledby="ricette-da-guardare"[^>]*data-slot="factory-recipes-queue"[^>]*>([\s\S]*)<\/section>/.exec(html)?.[1] ?? "";
  assert.match(queue, /^<h3 id="ricette-da-guardare"[^>]*>Da guardare<\/h3>/);
  const proposals = /<div data-slot="proposte"[^>]*>([\s\S]*?)<\/div>/.exec(queue)?.[1] ?? "";
  assert.ok(proposals, "la coda di B5 sta nella sezione di B4");
  assert.ok(queue.indexOf("ricetta-rispondi-dettagli") < queue.indexOf('data-slot="proposte"'), "prima «ricetta vecchia», poi le proposte");
  assert.doesNotMatch(proposals, /<h[1-6]\b/, "nessun titolo suo");
  assert.doesNotMatch(proposals, /<button\b/, "nessun pulsante: si approvano su GitHub");
  for (const item of FIXTURE_IMPROVEMENTS_VIEW.items) assert.ok(proposals.includes(`data-proposta="${item.key}"`), item.key);
  assert.ok(proposals.includes("Proposte degli ultimi 90 giorni: 6, approvate 4."));
  assert.equal(filledButtons(html).length, 0);
  // Ogni ricetta: la sua riga (h3) e «Passi», «Use case», «Misure» (h4); poi «Da guardare». Nessun altro titolo.
  assert.equal([...html.matchAll(/<h[1-6]\b/g)].length, base.recipes.length * 4 + 1);

  // Senza voci la coda di B5 non disegna niente (nemmeno la riga dei 90 giorni): per B4 non c'è niente da guardare, e senza
  // la coda «ricetta vecchia» la sezione «Da guardare» non c'è. Il pannello si apre lo stesso (`?apri=ricette`).
  for (const improvements of [null, { items: [], last90: null }, { items: [], last90: { proposed: 6, merged: 4 } }] satisfies Array<FactoryImprovementsView | null>) {
    const recipes = { recipes: [], oldRecipeQueue: [] };
    const m = model({ manager: false, recipes, improvements });
    assert.ok(m.recipes, JSON.stringify(improvements));
    assert.deepEqual([m.recipes.hasQueue, m.recipes.hasContent], [false, false], JSON.stringify(improvements));
    assert.equal(factoryPanelOf(factoryPanelKeys(m), RECIPES_PANEL), RECIPES_PANEL, "il link della campanella apre il pannello");
    const body = render(createElement(RecipesPanelBody, { panel: m.recipes }));
    assert.doesNotMatch(body, /Da guardare|data-slot="factory-recipes-queue"|data-slot="proposte"|Proposte degli ultimi/);
    assert.doesNotMatch(screen(m), /Altre azioni dell'Agent Factory/, "nel «⋯» niente «Ricette» senza niente da mostrare");
  }
  // Con le ricette e una coda di B5 senza voci: le ricette sì, «Da guardare» no.
  const onlyRecipes = model({ improvements: { items: [], last90: { proposed: 6, merged: 4 } }, recipes: { ...FIXTURE_RECIPES_VIEW, oldRecipeQueue: [] } }).recipes!;
  assert.deepEqual([onlyRecipes.hasQueue, onlyRecipes.hasContent], [false, true]);
  assert.doesNotMatch(render(createElement(RecipesPanelBody, { panel: onlyRecipes })), /Da guardare/);
});

test("(B4↔B5) le proposte al modello: il pannello mostra la coda di B5 così com'è, senza aggiungere né togliere niente", () => {
  // La coda di chi non è di Lateral Space (B5 la legge senza il modello): una proposta di un caso, niente del modello.
  const fromOutside: FactoryImprovementsView = {
    items: [{ key: `proposta:${FIXTURE_FAMILY_REPO}#77`, text: `Una proposta di miglioramento da rivedere: ${FIXTURE_FAMILY_REPO} #77.`, href: `https://github.com/${FIXTURE_FAMILY_REPO}/pull/77`, external: true }],
    last90: { proposed: 2, merged: 2 },
  };
  for (const improvements of [FIXTURE_IMPROVEMENTS_VIEW, fromOutside]) {
    const panel = model({ manager: false, improvements }).recipes!;
    assert.equal(panel.improvements, improvements);
    const html = render(createElement(RecipesPanelBody, { panel }));
    const shown = [...html.matchAll(/data-proposta="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(shown, improvements.items.map((i) => i.key));
  }
  // Il pannello non nomina il repository modello da sé: lo fa solo con le voci di B5.
  const outside = render(createElement(RecipesPanelBody, { panel: model({ manager: false, improvements: fromOutside }).recipes! }));
  assert.doesNotMatch(outside, /agent-factory-modello/);
});
