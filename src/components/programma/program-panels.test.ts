import test, { before } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { NO_PROGRAM_COSTS, type ProgramExercise } from "../../lib/programma/curve.ts";
import { buildProgramView, type ProgramView } from "../../lib/programma/view.ts";
import { findHubForbiddenIn } from "../../lib/use-cases/copy-guard.ts";
import type { IsoDate } from "../../lib/use-cases/types.ts";
import { DEFAULT_VALUE_PARAMS, type MonthCode } from "../../lib/use-cases/value-model.ts";
import type { HubItem } from "../../lib/use-cases/views.ts";
import { enableTsxImports } from "../use-cases/detail/referent/tsx-test-loader.ts";

// (8.3b, B3) I pannelli della Home dei revisori con il valore misurato in esercizio (RILASCIO-8.3-SPEC.md §4.3
// «Programma»): «di cui misurato» sotto «Valore già in uso», da dove viene il valore di ogni use case, il mantenimento con il
// cambio, «Valore misurato sul totale» con le due parti, «Da rivedere» con il misurato. I moduli dei campi sono componenti
// vuoti (portano le azioni del server), il resto è quello vero. Dati inventati, codici XX-0000.

type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: { parentURL?: string }, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

const FORMS = ["AsksEditor", "CaseDevControl", "CloseSalButton", "CustomKpiForm", "FactAsk", "FactsEditor", "KeyResultEditor", "KpiCatalog", "KpiEditor", "LsCostsForm", "WeightsForm"];

let panels: typeof import("./program-panels.tsx");
let render: (element: unknown) => string;
let h: (type: unknown, props: unknown) => unknown;

before(async () => {
  await enableTsxImports();
  const forms = `data:text/javascript,${encodeURIComponent(FORMS.map((name) => `export function ${name}() { return null; }`).join("\n"))}`;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "./program-forms" && context.parentURL?.includes("/components/programma/")) return { url: forms, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  panels = await import("./program-panels.tsx");
  const react = await import("react");
  h = (type, props) => react.createElement(type as never, props as never);
  ({ renderToStaticMarkup: render } = (await import("react-dom/server")) as unknown as { renderToStaticMarkup: (element: unknown) => string });
});

const WS = "11111111-1111-4111-8111-111111111111";
const TODAY = "2027-04-10";
const readable = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/ /g, " ");
const textOf = (html: string) => readable(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

let seq = 0;
function hub(o: Partial<HubItem> = {}): HubItem {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    code: `XX-${String(seq).padStart(4, "0")}`,
    title: `Use case ${seq}`,
    origin: "adoption",
    kind: "da_costruire",
    phase: "realizzato",
    subState: "realizzato",
    phaseLabel: "In uso",
    tone: "verde",
    quando: null,
    targetQuarter: null,
    value: { score: null, word: null, source: null, perYear: null },
    cost: null,
    valueModel: null,
    waitingSince: TODAY,
    arrivedOn: TODAY,
    realizedOn: "2026-12-01",
    ...o,
  } as HubItem;
}

const MEASURED = { months: ["2027-01", "2027-02", "2027-03"] as MonthCode[], confirmedOn: "2027-04-03" as IsoDate };
const measuredItem = hub({ value: { score: null, word: null, source: null, perYear: { amount: 739_200, source: "misurato" }, measured: MEASURED } });
const estimatedItem = hub({ value: { score: null, word: null, source: null, perYear: { amount: 10_000, source: "team" } } });
const lowItem = hub({ value: { score: null, word: null, source: null, perYear: { amount: 1_800, source: "misurato" }, measured: { months: ["2027-03"] as MonthCode[], confirmedOn: "2027-04-02" as IsoDate } } });
const runs = (usd: number) => ["2027-01", "2027-02", "2027-03"].map((month) => ({ month: month as MonthCode, usd }));
const EXERCISE: ProgramExercise = {
  rate: { rate: 0.92, fromSettings: true },
  runCostsUsd: new Map([[measuredItem.id, runs(76.09)]]),
  projectMonthlyEur: new Map([
    [measuredItem.id, 100],
    [lowItem.id, 100],
  ]),
};

function view(items: HubItem[], exercise: ProgramExercise | null = EXERCISE): ProgramView {
  return buildProgramView({
    workspaceId: WS,
    companyName: "Cliente Demo",
    today: TODAY,
    items,
    params: { ...DEFAULT_VALUE_PARAMS, originMonth: "2027-04" },
    settings: { employees: 120, employeesSource: "manuale", revenueEur: null, revenueSource: null, costs: { ...NO_PROGRAM_COSTS, caseDev: new Map() }, weights: null, asks: [], lastSalOn: null, updatedAt: null },
    training: null,
    readiness: null,
    goals: [],
    checkins: [],
    krLinks: [],
    kpis: [],
    kpiValues: [],
    snapshots: [],
    viewer: { isLateralSpace: false, canEdit: false },
    exercise,
  });
}

const panel = (v: ProgramView, name: Parameters<typeof panels.PanelBody>[0]["panel"]) => readable(render(h(panels.PanelBody, { panel: name, view: v, open: () => undefined })));

test("«Tutti i numeri»: sotto «Valore già in uso» la seconda riga «di cui misurato», solo se c'è", () => {
  const html = panel(view([measuredItem, estimatedItem]), "numeri");
  assert.ok(textOf(html).includes("Valore già in uso 749.200 € · su 2 use case di cui misurato: 739.200 €"), textOf(html));
  assert.match(html, /<span data-slot="measured-in-use" class="block">di cui misurato: 739\.200 €<\/span>/);
  assert.ok(!panel(view([estimatedItem]), "numeri").includes("di cui misurato"), "senza misure nessuna riga");
});

test("«In uso»: di cui misurato, da dove viene il valore di ogni use case, il mantenimento, la media e il cambio", () => {
  const text = textOf(panel(view([measuredItem, estimatedItem]), "in_uso"));
  assert.ok(text.includes("Di cui misurato in esercizio 739.200 €"), text);
  assert.ok(text.includes("Misurato in esercizio · media di gennaio–marzo × 12 · confermato il 03/04"), text);
  // (B6b) «Stimato · nessuna misura confermata» solo dove una misura può arrivare: con l'agente al lavoro.
  assert.ok(!text.includes("Stimato · nessuna misura confermata"), "senza un agente al lavoro non c'è niente da misurare");
  const atWork = hub({ value: { score: null, word: null, source: null, perYear: { amount: 10_000, source: "team" } }, dossier: { caseId: "caso-1", code: "XX-0099", status: "in_esercizio", readiness: null } });
  const rodaggio = hub({ phase: "in_realizzazione", subState: "dossier", phaseLabel: "In realizzazione", realizedOn: null, value: { score: null, word: null, source: null, perYear: { amount: 5_000, source: "team" } }, dossier: { caseId: "caso-2", code: "XX-0098", status: "stabilizzazione", readiness: null } });
  const working = textOf(panel(view([atWork, rodaggio], null), "in_uso"));
  assert.equal(working.split("Stimato · nessuna misura confermata").length - 1, 1, working);
  assert.ok(textOf(panel(view([atWork, rodaggio], null), "in_realizzazione")).includes("Stimato · nessuna misura confermata"), "anche in rodaggio");
  assert.ok(!textOf(panel(view([hub({ dossier: { caseId: "caso-3", code: "XX-0097", status: "sospeso", readiness: null } })], null), "in_uso")).includes("Stimato"), "un agente sospeso non lavora");
  assert.ok(text.includes("Mantenimento: il più alto tra la stima (1.200 € all'anno) e il costo misurato delle esecuzioni (840 € all'anno)."), text);
  assert.ok(text.includes("Il valore misurato è la media dei mesi confermati dal referente negli ultimi 3, per 12."));
  assert.ok(text.includes("Le esecuzioni costano in dollari: in euro al cambio di 0,92 € per dollaro, scritto da Lateral Space."));
  assert.deepEqual(findHubForbiddenIn([text], "area"), []);
  assert.doesNotMatch(text, /\bquota\b|\bfee\b|fabbric/i);
  // Senza l'esercizio (la 0046 non pronta): niente mantenimento nuovo, niente cambio.
  const before = textOf(panel(view([estimatedItem], null), "in_uso"));
  assert.ok(!before.includes("Mantenimento:") && !before.includes("cambio"), before);
});

test("(B6b) il mantenimento di un agente al lavoro da questo mese: le esecuzioni contano dal mese prossimo, mai «nessuna esecuzione misurata»", () => {
  const fresh = hub({ value: { score: null, word: null, source: null, perYear: { amount: 10_000, source: "team" } } });
  const exercise: ProgramExercise = { ...EXERCISE, runCostsUsd: new Map(), projectMonthlyEur: new Map([[fresh.id, 100]]), runningNow: new Set([fresh.id]) };
  const text = textOf(panel(view([fresh], exercise), "in_uso"));
  assert.ok(text.includes("Mantenimento: la stima (1.200 € all'anno); le esecuzioni di questo mese contano dal mese prossimo."), text);
  assert.ok(!text.includes("nessuna esecuzione misurata"), text);
  // Senza esecuzioni, nemmeno questo mese: lo dice.
  const idle = textOf(panel(view([fresh], { ...exercise, runningNow: new Set() }), "in_uso"));
  assert.ok(idle.includes("Mantenimento: la stima (1.200 € all'anno); nessuna esecuzione misurata negli ultimi 3 mesi."), idle);
});

test("(B6b) «In uso»: una misura di 0 € dice da dove viene, come ogni misura", () => {
  const zero = hub({ value: { score: null, word: null, source: null, perYear: { amount: 0, source: "misurato" }, measured: { ...MEASURED, estimate: { amount: 40_000, source: "team" } } } });
  const text = textOf(panel(view([zero], null), "in_uso"));
  assert.ok(text.includes("Valore all'anno: 0 €"), text);
  assert.ok(text.includes("Misurato in esercizio · media di gennaio–marzo × 12 · confermato il 03/04"), text);
  assert.ok(!text.includes("Stimato"), text);
});

test("«Valore all'anno»: «Valore misurato sul totale» con le parti che ci sono, in esercizio e dalla realizzazione", () => {
  const text = textOf(panel(view([measuredItem, estimatedItem]), "valore"));
  const pct = ((739_200 / 749_200) * 100).toLocaleString("it-IT", { maximumFractionDigits: 0 });
  assert.ok(text.includes(`Valore misurato sul totale ${pct} % · misurato in esercizio 739.200 €`), text);
  // (B6b) Una parte a zero non si scrive: niente «dalla realizzazione 0 €».
  assert.ok(!text.includes("dalla realizzazione"), text);
  assert.ok(!text.includes("nella realizzazione"), "la riga di prima non c'è più");
});

test("«Da rivedere»: il valore misurato lo dice", () => {
  const v = view([lowItem, estimatedItem]);
  assert.deepEqual(v.review.map((r) => [r.code, r.measured]), [[lowItem.code, true]]);
  const text = textOf(panel(v, "rivedere"));
  assert.ok(text.includes("1.800 € all'anno, misurato in esercizio, per 1.200 € di mantenimento: 1,5 € per ogni euro."), text);
});
