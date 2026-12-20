// B5 «Proposte di miglioramento» (rilascio 8.3b; RILASCIO-8.3-SPEC.md §2.7, §3.3, §4.3, §5.2; il contratto in
// docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5): dal corpo di GitHub solo quello che serve, i rami e le etichette, la coda
// per chi guarda, «Proposte degli ultimi 90 giorni», l'avviso dei 5 giorni lavorativi. Dati inventati, nessun nome vero.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findHubForbiddenIn } from "../copy-guard.ts";
import type { FactoryImprovementRow } from "../valore/rows.ts";
import { FIXTURE_FAMILY_REPO, FIXTURE_IMPROVEMENTS, FIXTURE_IMPROVEMENTS_VIEW, FIXTURE_MODEL_REPO, FIXTURE_CASES } from "../valore/fixtures.ts";
import { IMPROVEMENT_STALE_WORKING_DAYS, IMPROVEMENT_WINDOW_DAYS } from "../valore/vocab.ts";
import { AGENT_FACTORY_TEMPLATE_REPO } from "./line.ts";
import {
  IMPROVEMENT_TEXT,
  classifyImprovement,
  dueForReminder,
  improvementPullRequestOf,
  improvementQueueItems,
  improvementVisibleTo,
  last90,
  looksLikeImprovement,
  recipeKeyFromBranch,
  type ImprovementViewer,
} from "./miglioramenti.ts";

const FAMILY = "Voltaen/esempio-famiglia";
const TITLE = "Titolo con dati del cliente che non si salva";
const BODY = "Corpo con dati del cliente che non si legge";

function payload(over: { number?: number; branch?: string; labels?: unknown[]; state?: "open" | "closed"; draft?: boolean; merged?: boolean; repo?: string; headRepo?: string | null; base?: string; updatedAt?: string; action?: string } = {}) {
  const repo = over.repo ?? FAMILY;
  const closed = over.state === "closed";
  return {
    action: over.action ?? "opened",
    repository: { full_name: repo, default_branch: "main" },
    sender: { login: "persona-che-apre" },
    pull_request: {
      number: over.number ?? 41,
      title: TITLE,
      body: BODY,
      state: over.state ?? "open",
      draft: over.draft === true,
      merged_at: closed && over.merged ? "2027-04-08T12:00:00Z" : null,
      closed_at: closed ? "2027-04-08T12:00:00Z" : null,
      created_at: "2027-04-01T09:00:00Z",
      updated_at: over.updatedAt ?? "2027-04-02T09:00:00Z",
      user: { login: "persona-che-apre" },
      requested_reviewers: [{ login: "persona-che-rivede" }],
      author_association: "MEMBER",
      labels: over.labels ?? [],
      head: { ref: over.branch ?? "migliora/famiglia/regole-prezzo", repo: over.headRepo === null ? null : { full_name: over.headRepo ?? repo } },
      base: { ref: over.base ?? "main" },
    },
  };
}

test("dal corpo di una PR solo repository, numero, ramo, etichette, stato, bozza e date; mai titolo, corpo, autore", () => {
  const pr = improvementPullRequestOf("pull_request", payload({ labels: [{ name: "Miglioramento" }, { name: "miglioramento" }, { name: 7 }, null, { name: "ricetta" }] }));
  assert.ok(pr);
  assert.deepEqual(pr, {
    repo: FAMILY,
    number: 41,
    branch: "migliora/famiglia/regole-prezzo",
    labels: ["miglioramento", "ricetta"],
    state: "aperta",
    draft: false,
    openedAt: "2027-04-01T09:00:00.000Z",
    mergedAt: null,
    closedAt: null,
    updatedAt: "2027-04-02T09:00:00.000Z",
  });
  const all = JSON.stringify(pr);
  for (const secret of [TITLE, BODY, "persona-che-apre", "persona-che-rivede", "MEMBER"]) assert.ok(!all.includes(secret), secret);
});

test("una PR da un fork, un evento che non è una PR o un corpo strano non contano", () => {
  assert.equal(improvementPullRequestOf("pull_request", payload({ headRepo: "Altri/esempio-famiglia" })), null, "fork");
  assert.equal(improvementPullRequestOf("pull_request", payload({ headRepo: null })), null, "il fork cancellato");
  for (const event of ["push", "issues", "issue_comment", "ping", "pull_request_review"]) assert.equal(improvementPullRequestOf(event, payload()), null, event);
  assert.equal(improvementPullRequestOf("pull_request", null), null);
  assert.equal(improvementPullRequestOf("pull_request", { action: "opened", repository: { full_name: FAMILY } }), null);
  assert.equal(improvementPullRequestOf("pull_request", payload({ number: 0 })), null);
  assert.equal(improvementPullRequestOf("pull_request", payload({ repo: "non un repository" })), null);
});

test("«unita» solo nel ramo principale; chiusa senza unire; le etichette troppe o troppo lunghe si scartano", () => {
  const merged = improvementPullRequestOf("pull_request", payload({ state: "closed", merged: true, action: "closed" }));
  assert.deepEqual([merged?.state, merged?.mergedAt, merged?.closedAt], ["unita", "2027-04-08T12:00:00.000Z", "2027-04-08T12:00:00.000Z"]);
  const stacked = improvementPullRequestOf("pull_request", payload({ state: "closed", merged: true, action: "closed", base: "migliora/famiglia/altro" }));
  assert.deepEqual([stacked?.state, stacked?.mergedAt], ["chiusa", null], "unita in un altro ramo: non è approvata");
  const closed = improvementPullRequestOf("pull_request", payload({ state: "closed", action: "closed" }));
  assert.deepEqual([closed?.state, closed?.mergedAt], ["chiusa", null]);
  const many = improvementPullRequestOf("pull_request", payload({ labels: [...Array.from({ length: 80 }, (_, i) => ({ name: `etichetta-${i}` })), { name: "x".repeat(200) }] }));
  assert.ok(many && many.labels.length <= 50 && many.labels.every((l) => l.length <= 50));
});

const pr = (over: Parameters<typeof payload>[0] = {}) => improvementPullRequestOf("pull_request", payload(over))!;
const family = (codes: string[] = ["XX-0049", "XX-0050"]) => ({ template: false, caseCodes: codes });
const TEMPLATE = { template: true, caseCodes: [] };

test("i rami e le etichette: «migliora/…» o «miglioramento»; sul modello anche «ricetta/<chiave>» (la chiave dal ramo)", () => {
  // Il modello: miglioramento o ricetta, sempre ambito «modello».
  assert.deepEqual(classifyImprovement(pr({ repo: AGENT_FACTORY_TEMPLATE_REPO, branch: "migliora/modello/standard" }), TEMPLATE), { kind: "miglioramento", scope: "modello", caseCode: null, recipeKey: null });
  assert.deepEqual(classifyImprovement(pr({ repo: AGENT_FACTORY_TEMPLATE_REPO, branch: "aggiorna/catalogo", labels: [{ name: "miglioramento" }] }), TEMPLATE), {
    kind: "miglioramento",
    scope: "modello",
    caseCode: null,
    recipeKey: null,
  });
  assert.deepEqual(classifyImprovement(pr({ repo: AGENT_FACTORY_TEMPLATE_REPO, branch: "ricetta/cerca-e-scrivi", labels: [{ name: "ricetta" }] }), TEMPLATE), {
    kind: "ricetta",
    scope: "modello",
    caseCode: null,
    recipeKey: "cerca-e-scrivi",
  });
  assert.equal(classifyImprovement(pr({ repo: AGENT_FACTORY_TEMPLATE_REPO, branch: "ricetta/cerca-e-scrivi/bozza-2" }), TEMPLATE)?.recipeKey, "cerca-e-scrivi", "la chiave è il primo pezzo");
  assert.equal(classifyImprovement(pr({ repo: AGENT_FACTORY_TEMPLATE_REPO, branch: "nuova-ricetta", labels: [{ name: "ricetta" }] }), TEMPLATE), null, "l'etichetta senza una chiave dal ramo");
  assert.equal(classifyImprovement(pr({ repo: AGENT_FACTORY_TEMPLATE_REPO, branch: "ricetta/9-non-valida" }), TEMPLATE), null, "una chiave che non è una chiave");
  assert.equal(
    classifyImprovement(pr({ repo: AGENT_FACTORY_TEMPLATE_REPO, branch: "ricetta/9-non-valida", labels: [{ name: "miglioramento" }] }), TEMPLATE)?.kind,
    "miglioramento",
    "con l'etichetta resta una proposta",
  );
  assert.equal(classifyImprovement(pr({ repo: AGENT_FACTORY_TEMPLATE_REPO, branch: "main-fix" }), TEMPLATE), null);

  // Una famiglia: il caso dal ramo, se è registrato su quel repository; altrimenti la famiglia. Mai una ricetta.
  assert.deepEqual(classifyImprovement(pr({ branch: "migliora/xx-0049/regola-sconto" }), family()), { kind: "miglioramento", scope: "caso", caseCode: "XX-0049", recipeKey: null });
  assert.deepEqual(classifyImprovement(pr({ branch: "Migliora/XX-0050" }), family()), { kind: "miglioramento", scope: "caso", caseCode: "XX-0050", recipeKey: null }, "maiuscole e senza breve");
  assert.deepEqual(classifyImprovement(pr({ branch: "migliora/xx-0099/regola" }), family()), { kind: "miglioramento", scope: "famiglia", caseCode: null, recipeKey: null }, "un caso che lì non c'è");
  assert.equal(classifyImprovement(pr({ branch: "migliora/famiglia/rubrica" }), family())?.scope, "famiglia");
  assert.deepEqual(classifyImprovement(pr({ branch: "xx-0049/t-3-risposta", labels: [{ name: "Miglioramento" }] }), family()), { kind: "miglioramento", scope: "caso", caseCode: "XX-0049", recipeKey: null }, "l'etichetta sul ramo di un compito");
  assert.equal(classifyImprovement(pr({ branch: "ricetta/cerca-e-scrivi", labels: [{ name: "ricetta" }] }), family()), null, "le ricette nuove solo sul modello");
  assert.equal(classifyImprovement(pr({ branch: "xx-0049/t-3-risposta" }), family()), null, "una PR di un compito non è una proposta");
  assert.equal(classifyImprovement(pr({ branch: "feature/migliora/x" }), family()), null, "il prefisso solo all'inizio");
  // (B6b, dalle prove del revisore) Un codice vuoto è la famiglia; un'etichetta con maiuscole e spazi vale lo stesso.
  assert.deepEqual(classifyImprovement(pr({ branch: "migliora//x" }), family()), { kind: "miglioramento", scope: "famiglia", caseCode: null, recipeKey: null });
  assert.deepEqual(classifyImprovement(pr({ branch: "MIGLIORA/xx-0049/a" }), family()), { kind: "miglioramento", scope: "caso", caseCode: "XX-0049", recipeKey: null });
  const spaced = pr({ branch: "xx-0049/t-1", labels: [{ name: " MIGLIORAMENTO " }] });
  assert.deepEqual(spaced.labels, ["miglioramento"]);
  assert.deepEqual(classifyImprovement(spaced, family()), { kind: "miglioramento", scope: "caso", caseCode: "XX-0049", recipeKey: null });
});

test("prima del database: sembra una proposta? (per dire «riprova» solo quando serve)", () => {
  assert.equal(looksLikeImprovement(pr({ branch: "migliora/xx-0049/a" }), false), true);
  assert.equal(looksLikeImprovement(pr({ branch: "xx-0049/t-1", labels: [{ name: "miglioramento" }] }), false), true);
  assert.equal(looksLikeImprovement(pr({ branch: "ricetta/cerca-e-scrivi" }), false), false, "una ricetta solo sul modello");
  assert.equal(looksLikeImprovement(pr({ branch: "ricetta/cerca-e-scrivi" }), true), true);
  assert.equal(looksLikeImprovement(pr({ branch: "xx-0049/t-1" }), true), false);
  assert.equal(recipeKeyFromBranch("ricetta/leggi-e-prepara"), "leggi-e-prepara");
  assert.equal(recipeKeyFromBranch("Ricetta/Abbina"), "abbina");
  assert.equal(recipeKeyFromBranch("ricetta/"), null);
  assert.equal(recipeKeyFromBranch("ricette/abbina"), null);
});

// ─── La coda, la percentuale, l'avviso ───────────────────────────────

const NOW = new Date("2027-04-10T08:00:00.000Z");
const W = "0b5e0000-0000-4000-8000-000000000001";
const UC49 = "0b5e0000-0000-4000-8000-000000000101";
const UC50 = "0b5e0000-0000-4000-8000-000000000105";
const daysAgo = (n: number, from: Date = NOW) => new Date(from.getTime() - n * 86_400_000).toISOString();
let nextId = 0;

function row(over: Partial<FactoryImprovementRow> & Pick<FactoryImprovementRow, "scope" | "number">): FactoryImprovementRow {
  const model = over.scope === "modello";
  return {
    id: `0b5e0000-0000-4000-8000-${String(900 + ++nextId).padStart(12, "0")}`,
    kind: "miglioramento",
    workspaceId: model ? null : W,
    useCaseId: null,
    repo: model ? AGENT_FACTORY_TEMPLATE_REPO : FAMILY,
    recipeKey: null,
    state: "aperta",
    draft: false,
    openedAt: daysAgo(3),
    mergedAt: null,
    closedAt: null,
    ghUpdatedAt: null,
    remindedAt: null,
    ...over,
  };
}

const LS_ONLY: ImprovementViewer = { isLateralSpace: true, builderOf: new Set(), builderRepos: new Set() };
const LS_BUILDER: ImprovementViewer = { isLateralSpace: true, builderOf: new Set([UC49]), builderRepos: new Set([FAMILY.toLowerCase()]) };
const OUTSIDE_BUILDER: ImprovementViewer = { isLateralSpace: false, builderOf: new Set([UC49]), builderRepos: new Set([FAMILY.toLowerCase()]) };
const OTHER_FAMILY: ImprovementViewer = { isLateralSpace: false, builderOf: new Set(["0b5e0000-0000-4000-8000-000000000777"]), builderRepos: new Set(["voltaen/altra-famiglia"]) };

test("la coda per chi guarda: il modello e le ricette solo a Lateral Space, un caso a chi lo costruisce, una famiglia a chi costruisce un suo caso", () => {
  const model = row({ scope: "modello", number: 41 });
  const recipe = row({ scope: "modello", number: 43, kind: "ricetta", recipeKey: "cerca-e-scrivi", openedAt: daysAgo(2) });
  const ofCase = row({ scope: "caso", number: 7, useCaseId: UC49 });
  const ofOtherCase = row({ scope: "caso", number: 8, useCaseId: UC50 });
  const ofFamily = row({ scope: "famiglia", number: 9, repo: "voltaen/ESEMPIO-famiglia" });
  const rows = [model, recipe, ofCase, ofOtherCase, ofFamily];
  const keys = (viewer: ImprovementViewer) => improvementQueueItems(rows, viewer).map((i) => i.key);
  assert.deepEqual(keys(LS_ONLY), [`proposta:${AGENT_FACTORY_TEMPLATE_REPO}#43`, `proposta:${AGENT_FACTORY_TEMPLATE_REPO}#41`]);
  // Prima le ricette; poi chi aspetta da più tempo (qui tutte dallo stesso istante: il repository, poi il numero).
  assert.deepEqual(keys(LS_BUILDER), [
    `proposta:${AGENT_FACTORY_TEMPLATE_REPO}#43`,
    `proposta:${AGENT_FACTORY_TEMPLATE_REPO}#41`,
    `proposta:${FAMILY}#7`,
    "proposta:voltaen/ESEMPIO-famiglia#9",
  ]);
  assert.deepEqual(keys(OUTSIDE_BUILDER), [`proposta:${FAMILY}#7`, "proposta:voltaen/ESEMPIO-famiglia#9"], "chi costruisce da fuori: mai il modello");
  assert.deepEqual(keys(OTHER_FAMILY), [], "chi costruisce un'altra famiglia non vede niente");
  assert.equal(improvementVisibleTo(ofOtherCase, LS_BUILDER), false, "un altro caso della stessa famiglia no");
  const [first] = improvementQueueItems(rows, LS_ONLY);
  assert.deepEqual(first, { key: `proposta:${AGENT_FACTORY_TEMPLATE_REPO}#43`, text: "Ricetta nuova da approvare: «cerca-e-scrivi» (#43).", href: `https://github.com/${AGENT_FACTORY_TEMPLATE_REPO}/pull/43`, external: true });
  assert.deepEqual(improvementQueueItems([model], LS_ONLY)[0].text, `Una proposta di miglioramento da rivedere: ${AGENT_FACTORY_TEMPLATE_REPO} #41.`);
});

test("nella coda solo le PR aperte e non in bozza; prima le ricette, poi chi aspetta da più tempo", () => {
  const rows = [
    row({ scope: "modello", number: 50, draft: true }),
    row({ scope: "modello", number: 51, state: "unita", mergedAt: daysAgo(1), closedAt: daysAgo(1) }),
    row({ scope: "modello", number: 52, state: "chiusa", closedAt: daysAgo(1) }),
    row({ scope: "modello", number: 53, openedAt: daysAgo(1) }),
    row({ scope: "modello", number: 54, openedAt: daysAgo(9) }),
    row({ scope: "modello", number: 55, kind: "ricetta", recipeKey: "abbina", openedAt: daysAgo(1) }),
  ];
  assert.deepEqual(
    improvementQueueItems(rows, LS_ONLY).map((i) => i.key.split("#")[1]),
    ["55", "54", "53"],
  );
});

test("la percentuale: «Proposte degli ultimi 90 giorni: 6, approvate 4.» (aperte negli ultimi 90 giorni, approvate = unite, senza le ricette)", () => {
  const rows = [
    row({ scope: "modello", number: 1, openedAt: daysAgo(IMPROVEMENT_WINDOW_DAYS) }),
    row({ scope: "modello", number: 2, openedAt: new Date(NOW.getTime() - IMPROVEMENT_WINDOW_DAYS * 86_400_000 - 1).toISOString(), state: "unita", mergedAt: daysAgo(80), closedAt: daysAgo(80) }),
    row({ scope: "modello", number: 3, state: "unita", mergedAt: daysAgo(1), closedAt: daysAgo(1) }),
    row({ scope: "modello", number: 4, kind: "ricetta", recipeKey: "abbina", state: "unita", mergedAt: daysAgo(1), closedAt: daysAgo(1) }),
    row({ scope: "modello", number: 5, draft: true }),
    row({ scope: "caso", number: 6, useCaseId: UC49, state: "unita", mergedAt: daysAgo(1), closedAt: daysAgo(1) }),
    row({ scope: "caso", number: 7, useCaseId: UC50, state: "chiusa", closedAt: daysAgo(1) }),
  ];
  assert.deepEqual(last90(rows, LS_ONLY, NOW), { proposed: 3, merged: 1 }, "il giorno 90 entra, quello prima no; la ricetta no; la bozza sì");
  assert.deepEqual(last90(rows, LS_BUILDER, NOW), { proposed: 4, merged: 2 }, "più il caso che costruisce");
  assert.deepEqual(last90(rows, OUTSIDE_BUILDER, NOW), { proposed: 1, merged: 1 }, "da fuori: solo il suo caso");
  assert.equal(last90(rows, OTHER_FAMILY, NOW), null, "senza proposte: niente riga");
  assert.equal(IMPROVEMENT_TEXT.last90(6, 4), "Proposte degli ultimi 90 giorni: 6, approvate 4.");
});

test("i dati finti: la coda e «6, approvate 4» come li vede Lateral Space che costruisce XX-0049", () => {
  const xx0049 = FIXTURE_CASES.find((c) => c.code === "XX-0049")!.useCaseId;
  const rows = FIXTURE_IMPROVEMENTS.map((p) =>
    row({
      scope: p.scope as FactoryImprovementRow["scope"],
      number: p.number,
      kind: p.kind as FactoryImprovementRow["kind"],
      repo: p.repo,
      workspaceId: p.scope === "modello" ? null : W,
      useCaseId: p.useCase ? xx0049 : null,
      recipeKey: "recipeKey" in p ? p.recipeKey : null,
      state: p.state as FactoryImprovementRow["state"],
      openedAt: daysAgo(p.daysAgo),
      mergedAt: p.state === "unita" ? daysAgo(p.daysAgo - 3) : null,
      closedAt: p.state === "aperta" ? null : daysAgo(p.daysAgo - 3),
    }),
  );
  const viewer: ImprovementViewer = { isLateralSpace: true, builderOf: new Set([xx0049]), builderRepos: new Set([FIXTURE_FAMILY_REPO.toLowerCase()]) };
  assert.equal(FIXTURE_MODEL_REPO, AGENT_FACTORY_TEMPLATE_REPO);
  assert.deepEqual({ items: improvementQueueItems(rows, viewer), last90: last90(rows, viewer, NOW) }, FIXTURE_IMPROVEMENTS_VIEW);
});

test("l'avviso: una proposta aperta, non in bozza, di un caso o di una famiglia, ferma da 5 giorni lavorativi, una volta", () => {
  // Lunedì 12/04/2027 alle 10 di Roma; il quinto giorno lavorativo dopo è lunedì 19/04.
  const opened = "2027-04-12T08:00:00.000Z";
  const at = (iso: string) => new Date(iso);
  const base = { scope: "famiglia" as const, openedAt: opened };
  const fresh = row({ ...base, number: 1 });
  assert.deepEqual(dueForReminder([fresh], at("2027-04-16T16:00:00.000Z")), [], "venerdì: 4 giorni lavorativi");
  assert.deepEqual(dueForReminder([fresh], at("2027-04-18T16:00:00.000Z")), [], "domenica: ancora 4");
  assert.deepEqual(dueForReminder([fresh], at("2027-04-19T04:30:00.000Z")).map((r) => r.number), [1], "lunedì all'alba: 5");
  const later = at("2027-04-19T04:30:00.000Z");
  const cases = [
    row({ ...base, number: 2, remindedAt: "2027-04-19T04:00:00.000Z" }),
    row({ ...base, number: 3, draft: true }),
    row({ ...base, number: 4, state: "chiusa", closedAt: "2027-04-13T09:00:00.000Z" }),
    row({ number: 5, scope: "modello", openedAt: opened }),
    row({ ...base, number: 6, ghUpdatedAt: "2027-04-15T09:00:00.000Z" }),
    row({ number: 7, scope: "caso", useCaseId: UC49, openedAt: opened }),
    row({ ...base, number: 8, kind: "ricetta", recipeKey: "abbina" }),
  ];
  assert.deepEqual(dueForReminder(cases, later).map((r) => r.number), [7], "già avvisata, bozza, chiusa, del modello, cambiata giovedì, ricetta: no");
  // Le feste di Roma non contano: aperta mercoledì 24/03/2027, con Pasquetta (29/03) in mezzo il quinto è giovedì 01/04.
  const easter = row({ ...base, number: 9, openedAt: "2027-03-24T09:00:00.000Z" });
  assert.deepEqual(dueForReminder([easter], at("2027-03-31T16:00:00.000Z")), [], "mercoledì 31: 4, Pasquetta non conta");
  assert.deepEqual(dueForReminder([easter], at("2027-04-01T04:30:00.000Z")).map((r) => r.number), [9]);
  assert.equal(IMPROVEMENT_STALE_WORKING_DAYS, 5);
});

test("i testi della coda parlano come la dashboard: mai «fabbrica», nessuna persona", () => {
  const texts = [IMPROVEMENT_TEXT.recipe("cerca-e-scrivi", 43), IMPROVEMENT_TEXT.proposal(FAMILY, 41), IMPROVEMENT_TEXT.last90(6, 4), IMPROVEMENT_TEXT.external];
  assert.deepEqual(findHubForbiddenIn(texts, "area"), []);
});

test("(B6b) il cron dell'esercizio: prima le e-mail d'allarme, poi gli avvisi delle proposte", () => {
  // Le e-mail d'allarme hanno fretta e la funzione ha 120 secondi: un giro lungo di avvisi non le deve lasciare fuori. Gli
  // avvisi che non partono oggi partono domani (una volta sola: `reminded_at`).
  const route = readFileSync(new URL("../../../app/api/cron/esercizio/route.ts", import.meta.url), "utf8");
  const emails = route.indexOf("await dispatchDue({ caseId });");
  const reminders = route.indexOf("await runImprovementReminders(executor, ");
  assert.ok(emails > 0 && reminders > 0, "i due passi ci sono");
  assert.ok(emails < reminders, "le e-mail prima degli avvisi");
  assert.equal(route.indexOf("await runImprovementReminders(", reminders + 1), -1, "gli avvisi una volta sola");
});
