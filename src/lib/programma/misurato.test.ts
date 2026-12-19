import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findHubForbiddenIn } from "../use-cases/copy-guard.ts";
import { measuredSourceText, panelValueText, shownPerYear, shownPerYearEur, valueScreenLongText, valueScreenText } from "../use-cases/format.ts";
import { buildLanes, countedEurOf } from "../use-cases/lanes.ts";
import { overviewNumber } from "../use-cases/panoramica.ts";
import type { IsoDate } from "../use-cases/types.ts";
import type { ValuationModel } from "../use-cases/valuation.ts";
import { DEFAULT_VALUE_PARAMS, type MonthCode, type ValueParams } from "../use-cases/value-model.ts";
import { projectHubItem, roadmapTotals, type HubContext, type HubItem, type HubSourceRow } from "../use-cases/views.ts";
import { FIXTURE_USD_EUR_RATE } from "../use-cases/valore/fixtures.ts";
import { NO_PROGRAM_COSTS, programCards, type ProgramExercise } from "./curve.ts";
import { programResults, REVIEW_RATIO } from "./figures.ts";
import { KPI_CATALOG, catalogKpi, kpiRows } from "./kpis.ts";
import { maintenanceText, PROGRAM_TEXT, rateNoteText } from "./text.ts";
import { buildProgramView, snapshotMetrics, type ProgramInput, type ProgramSettings } from "./view.ts";

// B3 «Valore misurato» nel «Programma» (RILASCIO-8.3-SPEC.md §2.6.6-7, §4.3 «Programma», §5.2 «Programma»): le cifre uguali
// tra card, Panoramica e «Programma» con il valore misurato; «di cui misurato»; il KPI nuovo e la metrica nelle fotografie;
// il mantenimento (il più alto); «Da rivedere» con il misurato; nessuna «quota» o «fee». Dati sintetici, codici XX-0000.

const TODAY = "2027-04-10";
const PARAMS: ValueParams = { ...DEFAULT_VALUE_PARAMS, originMonth: "2027-04", dayCostEur: 500, hourlyCostEur: 35, horizonMonths: 12, buildMonths: 2, rampMonths: 1 };
const MODEL: ValuationModel = {
  dimensions: { impact: [{ id: "efficiency" }, { id: "profitability" }], feasibility: [{ id: "effort", direction: "lower_better" }], esg: [] },
  scoringVersion: 2,
};
const CTX: HubContext = { model: MODEL, esgEnabled: false, today: TODAY, valueParams: PARAMS };
const MEASURED = { eurYear: 739_200.4, months: ["2027-01", "2027-02", "2027-03"] as MonthCode[], confirmedOn: "2027-04-03" as IsoDate };

let seq = 0;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Una scheda del database come la legge la pagina (`selectHubRows`), con il valore misurato quando c'è. */
function row(o: Partial<HubSourceRow> = {}): HubSourceRow {
  seq += 1;
  return {
    id: uuid(seq),
    code: `XX-${String(seq).padStart(4, "0")}`,
    title: `Use case di prova ${seq}`,
    description: null,
    origin: "adoption",
    portfolioKind: "use_case_ai",
    status: "implemented",
    portfolioReviewStatus: "scored",
    reviewedBy: null,
    publicNote: null,
    intake: null,
    reviewBy: null,
    targetQuarter: null,
    customScores: null,
    aiSuggestion: null,
    valueEurYear: null,
    costEurOnce: null,
    costBand: null,
    source: "web_proposed",
    aiLab: null,
    submittedAt: new Date("2026-10-01T10:00:00Z"),
    createdAt: new Date("2026-10-01T10:00:00Z"),
    statusChangedAt: new Date("2026-12-01T10:00:00Z"),
    version: 1,
    impactEconomic: null,
    impactTime: null,
    impactQuality: null,
    impactCoordination: null,
    impactSocial: null,
    feasibilityData: null,
    feasibilityWorkflow: null,
    feasibilityRisk: null,
    feasibilityTech: null,
    feasibilityTeam: null,
    esgEnvironmental: null,
    esgSocial: null,
    esgGovernance: null,
    reopenedOn: null,
    realizedOn: "2026-12-01",
    ...o,
  } as HubSourceRow;
}

const item = (o: Partial<HubSourceRow> = {}): HubItem => projectHubItem(row(o), CTX, null);

const SETTINGS: ProgramSettings = {
  employees: 120,
  employeesSource: "manuale",
  revenueEur: null,
  revenueSource: null,
  costs: { ...NO_PROGRAM_COSTS, caseDev: new Map() },
  weights: null,
  asks: [],
  lastSalOn: null,
  updatedAt: null,
};

function input(items: HubItem[], over: Partial<ProgramInput> = {}): ProgramInput {
  return {
    workspaceId: "11111111-1111-4111-8111-111111111111",
    companyName: "Azienda Demo",
    today: TODAY,
    items,
    params: PARAMS,
    settings: SETTINGS,
    training: null,
    readiness: null,
    goals: [],
    checkins: [],
    krLinks: [],
    kpis: [],
    kpiValues: [],
    snapshots: [],
    viewer: { isLateralSpace: false, canEdit: true },
    ...over,
  };
}

function exercise(over: Partial<ProgramExercise> = {}): ProgramExercise {
  return { rate: { rate: FIXTURE_USD_EUR_RATE, fromSettings: true }, runCostsUsd: new Map(), projectMonthlyEur: new Map(), ...over };
}

// ─── Le cifre uguali ─────────────────────────────────────────────────

test("le cifre uguali tra card, Panoramica e «Programma»: il misurato prende il posto della stima ovunque, arrotondato una volta", () => {
  const measuredInUse = item({ valueEurYear: 40_000, measured: MEASURED });
  const items = [
    measuredInUse,
    item({ valueEurYear: 12_000.5 }),
    item({ status: "in_progress", valueEurYear: 24_000, realizedOn: null }),
    item({ status: "in_progress", valueEurYear: 9_000, measured: { ...MEASURED, eurYear: 6_000 }, realizedOn: null }),
    item({ status: "accepted", targetQuarter: "2027-Q3", valueEurYear: 5_000, realizedOn: null }),
    item({ status: "proposed", portfolioReviewStatus: "in_review", valueEurYear: 90_000, measured: MEASURED, realizedOn: null }),
  ];
  // La card: la cifra misurata, con la sua fonte e da dove viene.
  assert.equal(valueScreenText(measuredInUse.value), "739.200 €/anno");
  assert.deepEqual(measuredInUse.value.perYear, { amount: 739_200.4, source: "misurato" });
  assert.equal(measuredSourceText(measuredInUse.value.measured), "Misurato in esercizio · media di gennaio–marzo × 12 · confermato il 03/04");
  // La Panoramica: il numero grande e le corsie.
  const expected = 739_200 + 12_001 + 24_000 + 6_000 + 5_000;
  assert.deepEqual(overviewNumber(items), { amountEur: expected, count: 5 });
  assert.deepEqual(roadmapTotals(items).expectedValue, { amountEur: expected, count: 5 });
  const lanes = buildLanes(items, TODAY);
  assert.equal(lanes.lanes.reduce((sum, lane) => sum + countedEurOf(lane.entries.map((e) => e.item)), 0) + countedEurOf(lanes.inProgress) + (lanes.doneCountedEurYear ?? 0), expected);
  // Il «Programma»: risultati, iniziative e curva sulle stesse cifre.
  const view = buildProgramView(input(items));
  assert.equal(view.results.estimated, expected);
  assert.equal(view.results.inUse, 739_200 + 12_001);
  assert.equal(view.initiatives.reduce((sum, r) => sum + r.value, 0), expected);
  const cards = view.initiatives.flatMap((r) => r.cards);
  for (const it of items.filter((i) => i.phase !== "da_valutare")) assert.equal(cards.find((c) => c.id === it.id)?.value, shownPerYearEur(it.value), it.code ?? "");
  // La Home dice lo stesso numero grande.
  assert.equal(programResults(programCards(items, PARAMS, NO_PROGRAM_COSTS, TODAY).cards, { employees: null, revenueEur: null }).estimated, expected);
});

test("(B6b) un valore misurato a 0 € è una misura ovunque: la card, il pannello, la Panoramica e il «Programma» dicono 0 €, misurato", () => {
  // Una card stimata a 40.000 € e misurata a 0.
  const zero = item({ valueEurYear: 40_000, measured: { ...MEASURED, eurYear: 0 } });
  const other = item({ valueEurYear: 10_000 });
  assert.deepEqual(zero.value.perYear, { amount: 0, source: "misurato" });
  assert.deepEqual(shownPerYear(zero.value), { amount: 0, source: "misurato" }, "una cifra a schermo, con la sua fonte");
  assert.equal(shownPerYearEur(zero.value), 0);
  assert.equal(valueScreenText(zero.value), "0 €/anno");
  assert.equal(valueScreenLongText(zero.value), "0 € all'anno");
  assert.equal(panelValueText(zero.value), "Valore 0 € l'anno");
  // Lo 0 del team resta «nessuna cifra».
  assert.equal(shownPerYear(item({ valueEurYear: 0 }).value), null);
  // La Panoramica e il «Programma» contano la misura: le stesse cifre e gli stessi use case.
  assert.deepEqual(overviewNumber([zero, other]), { amountEur: 10_000, count: 2 });
  const view = buildProgramView(input([zero, other]));
  assert.deepEqual([view.results.estimated, view.results.estimatedCount, view.results.inUse, view.results.inUseCount], [10_000, 2, 10_000, 2]);
  const card = view.initiatives.flatMap((r) => r.cards).find((c) => c.id === zero.id)!;
  assert.equal(card.value, 0);
  assert.deepEqual(card.measured, { months: MEASURED.months, confirmedOn: MEASURED.confirmedOn });
  assert.equal(measuredSourceText(card.measured), "Misurato in esercizio · media di gennaio–marzo × 12 · confermato il 03/04");
  assert.equal(view.costs.coverage.counted, 2, "uno use case con una misura ha un valore");
  // Lo zero da solo non fa un numero grande: né nella Panoramica né nella Home.
  assert.equal(overviewNumber([zero]), null);
  assert.equal(buildProgramView(input([zero])).results.estimated, 0);
});

// ─── «Di cui misurato», il KPI, le fotografie ────────────────────────

test("«di cui misurato» e il KPI «Valore misurato in esercizio»: gli use case in uso con la misura confermata; nelle fotografie", () => {
  const items = [
    item({ valueEurYear: 40_000, measured: MEASURED }),
    item({ valueEurYear: 10_000 }),
    // In realizzazione (il rodaggio): la card è misurata, ma non è ancora «in uso».
    item({ status: "in_progress", valueEurYear: 9_000, measured: { ...MEASURED, eurYear: 6_000 }, realizedOn: null }),
  ];
  const view = buildProgramView(input(items));
  assert.equal(view.results.inUse, 739_200 + 10_000);
  assert.equal(view.results.measuredInUse, 739_200, "«di cui misurato: 739.200 €»");
  assert.equal(PROGRAM_TEXT.ofWhichMeasured(view.results.measuredInUse), "di cui misurato: 739.200 €");
  assert.equal(view.metrics.valore_misurato_esercizio, 739_200);
  // «Valore misurato sul totale»: il misurato in esercizio più la realizzazione, sul valore all'anno; il pannello dice i due,
  // (B6b) solo quelli che ci sono.
  assert.deepEqual(view.measuredParts, { esercizio: 739_200, realizzazione: 0 });
  assert.equal(PROGRAM_TEXT.measuredSplit(739_200, 0), "misurato in esercizio 739.200 €");
  assert.equal(PROGRAM_TEXT.measuredSplit(0, 52_000), "dalla realizzazione 52.000 €");
  assert.equal(PROGRAM_TEXT.measuredSplit(739_200, 52_000), "misurato in esercizio 739.200 € · dalla realizzazione 52.000 €");
  assert.equal(view.metrics.valore_misurato_pct, (739_200 / (739_200 + 10_000 + 6_000)) * 100);
  // Il KPI nuovo del catalogo: «Risultato», automatico, con la nota della specifica.
  const kpi = catalogKpi("valore_misurato_esercizio");
  assert.deepEqual(kpi && { label: kpi.label, unit: kpi.unit, kind: kpi.kind, source: kpi.source, metric: kpi.metric, hint: kpi.hint }, {
    label: "Valore misurato in esercizio",
    unit: "€",
    kind: "risultato",
    source: "automatico",
    metric: "valore_misurato_esercizio",
    hint: "Dagli use case in uso, con la misura confermata dal referente.",
  });
  assert.ok(KPI_CATALOG.findIndex((k) => k.key === "valore_misurato_esercizio") < KPI_CATALOG.findIndex((k) => k.key === "valore_misurato_pct"));
  const stored = [{ id: "k1", key: "valore_misurato_esercizio", label: kpi!.label, unit: "€", kind: "risultato" as const, source: "automatico" as const, formula: null, base: null, target: null, direction: "su" as const, keyResultId: null, position: 0 }];
  const history = [{ period: "2027-03", metrics: { valore_misurato_esercizio: 500_000 } }];
  const [row0] = kpiRows(stored, [], view.metrics, history);
  assert.deepEqual([row0.now, row0.history], [739_200, [{ period: "2027-03", value: 500_000 }]]);
  // La fotografia del mese porta la metrica nuova.
  assert.equal(snapshotMetrics(view).valore_misurato_esercizio, 739_200);
  // Senza misure: zero, e nessun «di cui».
  const plain = buildProgramView(input([item({ valueEurYear: 10_000 })]));
  assert.equal(plain.results.measuredInUse, 0);
  assert.equal(plain.metrics.valore_misurato_esercizio, 0);
  assert.equal(plain.metrics.valore_misurato_pct, 0);
});

// ─── Il mantenimento ─────────────────────────────────────────────────

test("il mantenimento di uno use case in uso: il più alto tra la stima e il costo misurato delle esecuzioni; il pannello dice i due e il cambio", () => {
  const estimateOnly = item({ valueEurYear: 40_000 });
  const higherMeasured = item({ valueEurYear: 40_000 });
  const lowerMeasured = item({ valueEurYear: 40_000 });
  const building = item({ status: "in_progress", valueEurYear: 20_000, realizedOn: null });
  const key = (i: HubItem) => i.id.toLowerCase();
  const runs = (usd: number) => ["2027-01", "2027-02", "2027-03"].map((month) => ({ month: month as MonthCode, usd }));
  const ex = exercise({
    // 76,09 USD al mese a 0,92: 840 € all'anno.
    runCostsUsd: new Map([
      [key(higherMeasured), runs(76.09)],
      [key(lowerMeasured), runs(76.09)],
      [key(building), runs(500)],
    ]),
    projectMonthlyEur: new Map([
      [key(estimateOnly), 100],
      [key(higherMeasured), 50],
      [key(lowerMeasured), 100],
      [key(building), 10],
    ]),
  });
  const view = buildProgramView(input([estimateOnly, higherMeasured, lowerMeasured, building], { exercise: ex }));
  const card = (i: HubItem) => view.initiatives.flatMap((r) => r.cards).find((c) => c.id === i.id)!;
  assert.deepEqual(card(estimateOnly).maintenance, { estimateEurYear: 1_200, measuredEurYear: null, eurYear: 1_200, source: "stima", rate: ex.rate });
  assert.deepEqual(card(higherMeasured).maintenance, { estimateEurYear: 600, measuredEurYear: 840, eurYear: 840, source: "misurato", rate: ex.rate });
  assert.deepEqual(card(lowerMeasured).maintenance, { estimateEurYear: 1_200, measuredEurYear: 840, eurYear: 1_200, source: "stima", rate: ex.rate });
  assert.deepEqual([card(estimateOnly).run, card(higherMeasured).run, card(lowerMeasured).run], [1_200, 840, 1_200]);
  // Solo per gli use case in uso: uno in realizzazione tiene il costo all'anno della card.
  assert.equal(card(building).maintenance, null);
  assert.equal(card(building).run, 0);
  assert.equal(view.costs.runInUse, 1_200 + 840 + 1_200);
  // Le parole del pannello (la specifica: «1.200 € … 840 €») e il cambio.
  assert.equal(maintenanceText(card(lowerMeasured).maintenance!), "Mantenimento: il più alto tra la stima (1.200 € all'anno) e il costo misurato delle esecuzioni (840 € all'anno).");
  assert.equal(maintenanceText(card(estimateOnly).maintenance!), "Mantenimento: la stima (1.200 € all'anno); nessuna esecuzione misurata negli ultimi 3 mesi.");
  assert.equal(maintenanceText({ ...card(higherMeasured).maintenance!, estimateEurYear: null }), "Mantenimento: il costo misurato delle esecuzioni (840 € all'anno).");
  // (B6b) Un agente al lavoro da questo mese: le sue esecuzioni contano a mese finito, non «nessuna esecuzione».
  assert.equal(card(estimateOnly).runningNow, false);
  const running = buildProgramView(input([estimateOnly], { exercise: { ...ex, runningNow: new Set([key(estimateOnly)]) } }));
  const fresh = running.initiatives.flatMap((r) => r.cards)[0];
  assert.equal(fresh.runningNow, true);
  assert.equal(maintenanceText(fresh.maintenance!, { runningNow: fresh.runningNow }), "Mantenimento: la stima (1.200 € all'anno); le esecuzioni di questo mese contano dal mese prossimo.");
  assert.equal(maintenanceText({ estimateEurYear: null, measuredEurYear: null }, { runningNow: true }), "Mantenimento: nessuna stima; le esecuzioni di questo mese contano dal mese prossimo.");
  assert.equal(rateNoteText(ex.rate), "Le esecuzioni costano in dollari: in euro al cambio di 0,92 € per dollaro, scritto da Lateral Space.");
  assert.equal(rateNoteText({ rate: 0.92, fromSettings: false }), "Le esecuzioni costano in dollari: in euro al cambio predefinito di 0,92 € per dollaro.");
  assert.deepEqual(view.exercise, { rate: ex.rate });
  // Senza l'esercizio (la 0046 o la 0045 non pronte): il mantenimento di prima, nessuna cifra nuova.
  const before = buildProgramView(input([estimateOnly, higherMeasured]));
  assert.ok(before.initiatives.flatMap((r) => r.cards).every((c) => c.maintenance === null && c.run === 0));
  assert.equal(before.exercise, null);
});

// ─── Lo sviluppo di Lateral Space e il canone ────────────────────────

test("(B6b) lo sviluppo di Lateral Space e il canone restano sulla stima: la misura non li sposta", () => {
  // La decisione: lo sviluppo è una percentuale del valore prospettico (rilascio 7). Al 15 % sulla stima di 40.000 € fa
  // 6.000 €, anche con il valore misurato a 739.200 €.
  const estimated = item({ valueEurYear: 40_000 });
  const measured = item({ valueEurYear: 40_000, measured: MEASURED });
  const dev = (i: HubItem) => {
    const settings: ProgramSettings = { ...SETTINGS, costs: { ...SETTINGS.costs, devPct: 15, caseDev: new Map([[i.id.toLowerCase(), { mode: "percentuale" as const, amountEur: null }]]) } };
    const view = buildProgramView(input([i], { settings, viewer: { isLateralSpace: true, canEdit: true } }));
    const card = view.initiatives.flatMap((r) => r.cards)[0];
    return { value: card.value, lsDev: card.lsDev, oneoff: card.oneoff, ls: view.ls?.caseDev[0].lsDev, cost: view.curve.base.cost.at(-1) };
  };
  const before = dev(estimated);
  assert.deepEqual([before.value, before.lsDev, before.oneoff, before.ls], [40_000, 6_000, 6_000, 6_000]);
  const after = dev(measured);
  assert.deepEqual([after.value, after.lsDev, after.oneoff, after.ls], [739_200, 6_000, 6_000, 6_000]);
  assert.equal(after.cost, before.cost, "il costo della curva non cambia con la misura");
  // La stima è la cifra che la card avrebbe senza la misura: qui quella del team.
  assert.deepEqual(measured.value.measured?.estimate, { amount: 40_000, source: "team" });
  // Il canone si divide sulla stima: 30.000 € e 10.000 € fanno tre quarti e un quarto, anche con la prima misurata a 90.000 €.
  const a = item({ valueEurYear: 30_000, measured: { ...MEASURED, eurYear: 90_000 } });
  const b = item({ valueEurYear: 10_000 });
  const support: ProgramSettings = { ...SETTINGS, costs: { ...SETTINGS.costs, supportMonthEur: 4_000, supportFrom: "2027-01", supportTo: null } };
  const ls = buildProgramView(input([a, b], { settings: support, viewer: { isLateralSpace: true, canEdit: true } }));
  const year = (i: HubItem) => ls.initiatives.flatMap((r) => r.cards).find((c) => c.id === i.id)?.supportYear;
  assert.deepEqual([year(a), year(b)], [36_000, 12_000]);
});

// ─── «Da rivedere» ───────────────────────────────────────────────────

test("«Da rivedere» con il valore misurato: rende meno di 2 € per euro di mantenimento con i numeri veri, non con la stima", () => {
  // La stima dice 40.000 € all'anno per 1.200 € di mantenimento (33 €): non da rivedere. Misurato: 1.800 € per 1.200 €.
  const measuredLow = item({ valueEurYear: 40_000, measured: { ...MEASURED, eurYear: 1_800 } });
  const estimated = item({ valueEurYear: 40_000 });
  const ex = exercise({ projectMonthlyEur: new Map([[measuredLow.id.toLowerCase(), 100], [estimated.id.toLowerCase(), 100]]) });
  const view = buildProgramView(input([measuredLow, estimated], { exercise: ex }));
  assert.deepEqual(view.review.map((r) => [r.id, r.value, r.run, r.ratio, r.measured]), [[measuredLow.id, 1_800, 1_200, 1.5, true]]);
  assert.ok(view.review[0].ratio < REVIEW_RATIO);
  assert.equal(view.metrics.agenti_da_rivedere, 1);
  // Senza la misura, lo stesso use case non è da rivedere.
  const estimateOnly = buildProgramView(input([item({ valueEurYear: 40_000 })], { exercise: ex }));
  assert.deepEqual(estimateOnly.review, []);
  // Il costo misurato delle esecuzioni sopra la stima porta da rivedere anche con il valore stimato.
  const costly = item({ valueEurYear: 2_000 });
  const pricey = buildProgramView(
    input([costly], { exercise: exercise({ runCostsUsd: new Map([[costly.id.toLowerCase(), ["2027-01", "2027-02", "2027-03"].map((month) => ({ month: month as MonthCode, usd: 100 }))]]), projectMonthlyEur: new Map([[costly.id.toLowerCase(), 10]]) }) }),
  );
  assert.deepEqual(pricey.review.map((r) => [r.value, r.run]), [[2_000, 1_104]]);
});

// ─── Le parole ───────────────────────────────────────────────────────

test("con il valore misurato la pagina non dice mai «quota», «fee» o «fabbrica»; il cambio non è un'impostazione del cliente", () => {
  const measuredInUse = item({ valueEurYear: 40_000, measured: MEASURED });
  const ex = exercise({ runCostsUsd: new Map([[measuredInUse.id.toLowerCase(), [{ month: "2027-03" as MonthCode, usd: 80 }]]]), projectMonthlyEur: new Map([[measuredInUse.id.toLowerCase(), 100]]) });
  const client = buildProgramView(input([measuredInUse], { exercise: ex }));
  const json = JSON.stringify(client);
  assert.doesNotMatch(json, /\bquota\b|\bfee\b|proposta a valore/i);
  assert.equal(client.ls, null, "il modulo del cambio solo a Lateral Space");
  const ls = buildProgramView(input([measuredInUse], { exercise: ex, viewer: { isLateralSpace: true, canEdit: true } }));
  assert.deepEqual(ls.ls?.usdEurRate, ex.rate);
  const texts = [
    PROGRAM_TEXT.ofWhichMeasured(739_200),
    maintenanceText(client.initiatives[0].cards[0].maintenance!),
    rateNoteText(ex.rate),
    rateNoteText({ rate: 0.92, fromSettings: false }),
    PROGRAM_TEXT.measuredSplit(739_200, 1_000),
    PROGRAM_TEXT.rateLabel,
    PROGRAM_TEXT.rateHint(0.92),
    catalogKpi("valore_misurato_esercizio")!.hint,
    catalogKpi("valore_misurato_pct")!.hint,
  ];
  assert.deepEqual(findHubForbiddenIn(texts, "area"), []);
  for (const text of texts) assert.doesNotMatch(text, /\bquota\b|\bfee\b|fabbric/i, text);
});

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = join(dir, name);
    return statSync(join(ROOT, path)).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

test("il codice del valore misurato e del cambio non dice «quota», «fee» o «fabbrica»", () => {
  const scope = [...files("src/lib/use-cases/valore").filter((p) => /misurato/.test(p)), "src/lib/db/queries/use-case-valore.ts", "src/lib/actions/use-case-program.ts"];
  assert.equal(scope.length, 3);
  for (const path of scope) {
    const code = readFileSync(join(ROOT, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\bquota\b|\bfee\b|\bfabbric(?:a|he)\b/i, path);
  }
});
