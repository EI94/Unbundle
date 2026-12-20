/**
 * I dati finti della 8.3b (B1), per costruire le pagine di B3 e B4 (e provare le viste di B2 e B5) prima che ci siano dati
 * veri. Sintetici, coerenti fra loro e con gli esempi della specifica (RILASCIO-8.3-SPEC.md §4.3): «A marzo l'agente ha
 * lavorato 3.100 richieste», «42 minuti … lo avevi confermato il 12/01», «ce ne vogliono 6», «circa 1.860 ore in meno»,
 * «Marzo: 1.860 ore in meno, confermate il 03/04», «Mantenimento: il più alto tra la stima (1.200 € all'anno) e il costo
 * misurato delle esecuzioni (840 € all'anno)», «Il costo vero è il 40 % sopra la stima da 2 mesi», «2 use case hanno
 * «Rispondi alle richieste in arrivo» v1, c'è la v2», «Proposte degli ultimi 90 giorni: 6, approvate 4».
 *
 * - **Le righe** ({@link FIXTURE_MEASURES}) hanno la forma di `use_case_value_measures` (le scrive B2): ogni pacchetto le
 *   usa nelle sue prove.
 * - **Le viste** ({@link FIXTURE_MEASURED}, {@link FIXTURE_MAINTENANCE}, {@link FIXTURE_RECIPES_VIEW},
 *   {@link FIXTURE_IMPROVEMENTS_VIEW}, {@link FIXTURE_VALUE_TODOS}) sono quello che i conti di B3, B4 e B5 devono dare su questi
 *   dati con le regole del contratto: servono a costruire le pagine prima dei conti, e i conti le ritrovano nelle loro prove.
 *   Se un pacchetto cambia una regola del contratto, aggiorna qui la vista e lo dice.
 * - **Nel database** (`fixtures-sql.ts`, `scripts/use-case-test/seed-valore.mjs`): le stesse righe, con i mesi spostati
 *   verso oggi, su un database di prova; in più (B6) i fatti dell'Agent Factory ({@link FIXTURE_FACTORY}: il repository di
 *   famiglia, le firme del G3, le modifiche unite con le sessioni), perché il pannello «Ricette» abbia le quattro misure.
 *
 * Nessun nome vero: i casi sono `XX-00NN`, i titoli inventati, i repository quelli della fabbrica di prova.
 * Modulo puro.
 */
import type { IsoDate } from "../types.ts";
import type { Station } from "../factory/line.ts";
import type { MaintenanceFigure } from "./misurato.ts";
import type { FactoryImprovementsView, FactoryRecipesView, MeasuredValue, MonthCode, ValueMeasureRow, ValueTodo } from "./contract.ts";
import { RECIPES_PANEL } from "./vocab.ts";

/** Il giorno di «oggi» dei dati finti (a Roma): la finestra del valore misurato è gennaio-marzo 2027. */
export const FIXTURE_TODAY: IsoDate = "2027-04-10";
export const FIXTURE_WORKSPACE_ID = "0b5e0000-0000-4000-8000-000000000001";
/** Il cambio scritto da Lateral Space nel «Programma» dei dati finti. */
export const FIXTURE_USD_EUR_RATE = 0.92;
/** Il costo orario del workspace dei dati finti (`ValueParams.hourlyCostEur`, il predefinito). */
export const FIXTURE_HOURLY_COST_EUR = 35;
/** Il repository di famiglia dei dati finti (della fabbrica di prova, mai di un cliente). */
export const FIXTURE_FAMILY_REPO = "Voltaen/esempio-famiglia";
export const FIXTURE_MODEL_REPO = "Voltaen/agent-factory-modello";

const id = (n: number) => `0b5e0000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** I casi dei dati finti, con la stazione della linea e la ricetta del progetto. */
export const FIXTURE_CASES = Object.freeze([
  { code: "XX-0049", useCaseId: id(101), caseId: id(201), title: "Risposte ai preventivi", station: "esercizio", recipe: { key: "rispondi", version: 2 } },
  { code: "XX-0012", useCaseId: id(102), caseId: id(202), title: "Prezzi e sconti", station: "esercizio", recipe: null },
  { code: "XX-0013", useCaseId: id(103), caseId: id(203), title: "Inventario di magazzino", station: "esercizio", recipe: { key: "leggi-e-prepara", version: 1 } },
  { code: "XX-0014", useCaseId: id(104), caseId: id(204), title: "Fatture dei fornitori", station: "esercizio", recipe: { key: "rispondi", version: 1 } },
  { code: "XX-0050", useCaseId: id(105), caseId: id(205), title: "Richieste di assistenza", station: "costruzione", recipe: { key: "rispondi", version: 1 } },
  { code: "XX-0052", useCaseId: id(106), caseId: id(206), title: "Domande sui contratti", station: "impostazione", recipe: { key: "rispondi", version: 2 } },
] as const satisfies ReadonlyArray<{ code: string; useCaseId: string; caseId: string; title: string; station: Station; recipe: { key: string; version: number } | null }>);

export type FixtureCode = (typeof FIXTURE_CASES)[number]["code"];

const caseOf = (code: FixtureCode) => FIXTURE_CASES.find((c) => c.code === code)!;

/** Le ricette dei dati finti (la copia dei passi che i progetti tengono, 8.3a), per versione. */
export const FIXTURE_RECIPES = Object.freeze({
  rispondi: {
    name: "Rispondi alle richieste in arrivo",
    steps: {
      1: [
        { titolo: "Legge la richiesta", fisso: false },
        { titolo: "Controlli sui sistemi", fisso: false },
        { titolo: "Regole «decide una persona»", fisso: true },
        { titolo: "Prepara la risposta", fisso: false },
        { titolo: "Approvazione o invio, secondo il gradino", fisso: true },
      ],
      2: [
        { titolo: "Legge la richiesta", fisso: false },
        { titolo: "Controlli sui sistemi (disponibilità, limiti, orari)", fisso: false },
        { titolo: "Regole «decide una persona»", fisso: true },
        { titolo: "Prepara la risposta con listino e regole", fisso: false },
        { titolo: "Evals del caso e soglie della ricetta", fisso: true },
        { titolo: "Approvazione o invio, secondo il gradino", fisso: true },
      ],
    },
  },
  "leggi-e-prepara": {
    name: "Leggi i documenti e prepara la bozza",
    steps: {
      1: [
        { titolo: "Legge i documenti in arrivo", fisso: false },
        { titolo: "Estrae i campi", fisso: false },
        { titolo: "Regole «decide una persona»", fisso: true },
        { titolo: "Prepara la bozza da approvare", fisso: false },
        { titolo: "Approvazione o invio, secondo il gradino", fisso: true },
      ],
    },
  },
} as const);

const measure = (code: FixtureCode, n: number, m: Omit<ValueMeasureRow, "id" | "workspaceId" | "useCaseId">): ValueMeasureRow => ({
  id: id(300 + n),
  workspaceId: FIXTURE_WORKSPACE_ID,
  useCaseId: caseOf(code).useCaseId,
  ...m,
});

const ORE = { workAlone: 0, minutesBefore: 42, minutesBeforeOn: "2027-01-12" as IsoDate, hourlyCostEur: FIXTURE_HOURLY_COST_EUR, answerEur: null } as const;
const EURO = { workAlone: null, workChecked: null, minutesBefore: null, minutesBeforeOn: null, minutesNow: null, hourlyCostEur: null, answerWork: null, answerMinutesNow: null } as const;

/**
 * Le misure dei dati finti:
 * - XX-0049, «preparare_risposta» (ore, «richieste»): gennaio confermata la prima volta (i minuti di adesso dal referente:
 *   6), febbraio corretta («Di meno»: 2.800 al posto di 3.000), marzo confermata (3.100 richieste, 1.860 ore, il 03/04);
 * - XX-0012, «margine» (euro): febbraio «Non so», marzo 1.200 €;
 * - XX-0013, «contare_righe» (ore): marzo proposta senza richiesta (nessun referente);
 * - XX-0014, «registrare_fattura» (ore): febbraio senza risposta, marzo proposta e chiesta.
 */
export const FIXTURE_MEASURES: readonly ValueMeasureRow[] = Object.freeze([
  measure("XX-0049", 1, {
    ...ORE,
    month: "2027-01" as MonthCode,
    benefitKey: "preparare_risposta",
    kind: "ore",
    status: "confermata",
    workChecked: 2900,
    minutesNow: null,
    valueEur: 60900,
    answerWork: null,
    answerMinutesNow: 6,
    requestId: id(401),
    askedAt: "2027-02-01T09:00:00.000Z",
    answeredAt: "2027-02-03T10:00:00.000Z",
  }),
  measure("XX-0049", 2, {
    ...ORE,
    month: "2027-02" as MonthCode,
    benefitKey: "preparare_risposta",
    kind: "ore",
    status: "corretta",
    workChecked: 3000,
    minutesNow: 6,
    valueEur: 58800,
    answerWork: 2800,
    answerMinutesNow: null,
    requestId: id(402),
    askedAt: "2027-03-01T09:00:00.000Z",
    answeredAt: "2027-03-04T10:00:00.000Z",
  }),
  measure("XX-0049", 3, {
    ...ORE,
    month: "2027-03" as MonthCode,
    benefitKey: "preparare_risposta",
    kind: "ore",
    status: "confermata",
    workChecked: 3100,
    minutesNow: 6,
    valueEur: 65100,
    answerWork: null,
    answerMinutesNow: null,
    requestId: id(403),
    askedAt: "2027-04-01T09:00:00.000Z",
    answeredAt: "2027-04-03T08:30:00.000Z",
  }),
  measure("XX-0012", 4, {
    ...EURO,
    month: "2027-02" as MonthCode,
    benefitKey: "margine",
    kind: "euro",
    status: "non_so",
    valueEur: null,
    answerEur: null,
    requestId: id(404),
    askedAt: "2027-03-01T09:00:00.000Z",
    answeredAt: "2027-03-05T11:00:00.000Z",
  }),
  measure("XX-0012", 5, {
    ...EURO,
    month: "2027-03" as MonthCode,
    benefitKey: "margine",
    kind: "euro",
    status: "confermata",
    valueEur: 1200,
    answerEur: 1200,
    requestId: id(405),
    askedAt: "2027-04-01T09:00:00.000Z",
    answeredAt: "2027-04-02T15:00:00.000Z",
  }),
  measure("XX-0013", 6, {
    ...ORE,
    minutesBeforeOn: null,
    minutesBefore: 20,
    month: "2027-03" as MonthCode,
    benefitKey: "contare_righe",
    kind: "ore",
    status: "proposta",
    workAlone: 400,
    workChecked: 0,
    minutesNow: null,
    valueEur: 4666.67,
    answerWork: null,
    answerMinutesNow: null,
    requestId: null,
    askedAt: null,
    answeredAt: null,
  }),
  measure("XX-0014", 7, {
    ...ORE,
    minutesBefore: 12,
    minutesBeforeOn: "2027-01-20" as IsoDate,
    month: "2027-02" as MonthCode,
    benefitKey: "registrare_fattura",
    kind: "ore",
    status: "senza_risposta",
    workChecked: 900,
    minutesNow: 3,
    valueEur: 4725,
    answerWork: null,
    answerMinutesNow: null,
    requestId: id(407),
    askedAt: "2027-03-01T09:00:00.000Z",
    answeredAt: null,
  }),
  measure("XX-0014", 8, {
    ...ORE,
    minutesBefore: 12,
    minutesBeforeOn: "2027-01-20" as IsoDate,
    month: "2027-03" as MonthCode,
    benefitKey: "registrare_fattura",
    kind: "ore",
    status: "proposta",
    workChecked: 1000,
    minutesNow: 3,
    valueEur: 5250,
    answerWork: null,
    answerMinutesNow: null,
    requestId: id(408),
    askedAt: "2027-04-01T09:00:00.000Z",
    answeredAt: null,
  }),
]);

/** Il valore misurato al {@link FIXTURE_TODAY} (B3, `measuredYear`): gennaio-marzo; XX-0013 e XX-0014 non ne hanno. */
export const FIXTURE_MEASURED: readonly MeasuredValue[] = Object.freeze([
  // (60.900 + 58.800 + 65.100) / 3 × 12
  { useCaseId: caseOf("XX-0049").useCaseId, eurYear: 739_200, months: ["2027-01", "2027-02", "2027-03"] as MonthCode[], confirmedOn: "2027-04-03" as IsoDate },
  // Febbraio «Non so» non conta: 1.200 × 12
  { useCaseId: caseOf("XX-0012").useCaseId, eurYear: 14_400, months: ["2027-03"] as MonthCode[], confirmedOn: "2027-04-02" as IsoDate },
]);

/** Il costo delle esecuzioni per mese, in USD (dalle sintesi della 8.3a): 76,09 USD al cambio 0,92 sono 70 € al mese. */
export const FIXTURE_RUN_COSTS_USD: Readonly<Record<string, ReadonlyArray<{ month: MonthCode; usd: number }>>> = Object.freeze({
  [caseOf("XX-0049").useCaseId]: [
    { month: "2027-01" as MonthCode, usd: 76.09 },
    { month: "2027-02" as MonthCode, usd: 76.09 },
    { month: "2027-03" as MonthCode, usd: 76.09 },
  ],
  [caseOf("XX-0012").useCaseId]: [
    { month: "2027-02" as MonthCode, usd: 76.09 },
    { month: "2027-03" as MonthCode, usd: 76.09 },
  ],
});

/** La stima di esercizio al mese dei progetti (`use_case_projects.monthly_cost_eur`) dei dati finti. */
export const FIXTURE_MONTHLY_ESTIMATE_EUR: Readonly<Record<string, number>> = Object.freeze({
  [caseOf("XX-0049").useCaseId]: 100,
  [caseOf("XX-0012").useCaseId]: 50,
});

/** Il mantenimento (B3, `maintenanceYear`) al {@link FIXTURE_TODAY}: il più alto tra la stima e il costo misurato. */
export const FIXTURE_MAINTENANCE: Readonly<Record<string, MaintenanceFigure>> = Object.freeze({
  // «il più alto tra la stima (1.200 € all'anno) e il costo misurato delle esecuzioni (840 € all'anno)»
  [caseOf("XX-0049").useCaseId]: { estimateEurYear: 1200, measuredEurYear: 840, eurYear: 1200, source: "stima", rate: { rate: FIXTURE_USD_EUR_RATE, fromSettings: true } },
  [caseOf("XX-0012").useCaseId]: { estimateEurYear: 600, measuredEurYear: 840, eurYear: 840, source: "misurato", rate: { rate: FIXTURE_USD_EUR_RATE, fromSettings: true } },
});

const factoryHref = `/dashboard/${FIXTURE_WORKSPACE_ID}/agent-factory?apri=${RECIPES_PANEL}`;
const recipeCase = (code: FixtureCode) => {
  const c = caseOf(code);
  return { useCaseId: c.useCaseId, caseId: c.caseId, code: c.code, title: c.title, station: c.station as Station, version: c.recipe?.version ?? 0 };
};

/** Il pannello «Ricette» (B4, `loadFactoryRecipes`) sui casi dei dati finti. */
export const FIXTURE_RECIPES_VIEW: FactoryRecipesView = Object.freeze({
  recipes: [
    {
      key: "rispondi",
      name: FIXTURE_RECIPES.rispondi.name,
      latestVersion: 2,
      steps: FIXTURE_RECIPES.rispondi.steps[2],
      useCases: [recipeCase("XX-0049"), recipeCase("XX-0014"), recipeCase("XX-0050"), recipeCase("XX-0052")],
      measures: { daysToExercise: 34, costPerMergedPrUsd: 4.2, cleanRatio: 0.94, costPerRunUsd: 0.004 },
    },
    {
      key: "leggi-e-prepara",
      name: FIXTURE_RECIPES["leggi-e-prepara"].name,
      latestVersion: 1,
      steps: FIXTURE_RECIPES["leggi-e-prepara"].steps[1],
      useCases: [recipeCase("XX-0013")],
      measures: { daysToExercise: null, costPerMergedPrUsd: 3.1, cleanRatio: null, costPerRunUsd: null },
    },
  ],
  oldRecipeQueue: [
    {
      key: "ricetta:rispondi",
      text: "2 use case hanno «Rispondi alle richieste in arrivo» v1, c'è la v2: guarda che cosa cambia e decidi nel caso.",
      href: factoryHref,
      external: false,
    },
  ],
});

/** La coda delle proposte (B5, `loadFactoryImprovements`), come la vede Lateral Space. */
export const FIXTURE_IMPROVEMENTS_VIEW: FactoryImprovementsView = Object.freeze({
  items: [
    {
      key: `proposta:${FIXTURE_MODEL_REPO}#43`,
      text: "Ricetta nuova da approvare: «cerca-e-scrivi» (#43).",
      href: `https://github.com/${FIXTURE_MODEL_REPO}/pull/43`,
      external: true,
    },
    {
      key: `proposta:${FIXTURE_MODEL_REPO}#41`,
      text: `Una proposta di miglioramento da rivedere: ${FIXTURE_MODEL_REPO} #41.`,
      href: `https://github.com/${FIXTURE_MODEL_REPO}/pull/41`,
      external: true,
    },
  ],
  last90: { proposed: 6, merged: 4 },
});

/** Le PR dei dati finti (`factory_improvements`): sei proposte negli ultimi 90 giorni (quattro unite) e una ricetta nuova. */
export const FIXTURE_IMPROVEMENTS = Object.freeze([
  { repo: FIXTURE_MODEL_REPO, number: 41, kind: "miglioramento", scope: "modello", useCase: null, state: "aperta", daysAgo: 6 },
  { repo: FIXTURE_MODEL_REPO, number: 43, kind: "ricetta", scope: "modello", useCase: null, state: "aperta", daysAgo: 2, recipeKey: "cerca-e-scrivi" },
  { repo: FIXTURE_MODEL_REPO, number: 40, kind: "miglioramento", scope: "modello", useCase: null, state: "chiusa", daysAgo: 20 },
  { repo: FIXTURE_MODEL_REPO, number: 38, kind: "miglioramento", scope: "modello", useCase: null, state: "unita", daysAgo: 40 },
  { repo: FIXTURE_MODEL_REPO, number: 39, kind: "miglioramento", scope: "modello", useCase: null, state: "unita", daysAgo: 35 },
  { repo: FIXTURE_FAMILY_REPO, number: 7, kind: "miglioramento", scope: "caso", useCase: "XX-0049", state: "unita", daysAgo: 30 },
  { repo: FIXTURE_FAMILY_REPO, number: 9, kind: "miglioramento", scope: "famiglia", useCase: null, state: "unita", daysAgo: 25 },
] as const satisfies ReadonlyArray<{ repo: string; number: number; kind: string; scope: string; useCase: FixtureCode | null; state: string; daysAgo: number; recipeKey?: string }>);

/**
 * (B6) I fatti dell'Agent Factory dei dati finti, per il pannello «Ricette» e la coda delle proposte su un database di prova
 * (`factoryFixtureStatements` di `fixtures-sql.ts`):
 * - XX-0049 registrato sul repository di famiglia: chi lo costruisce vede la proposta #9 della famiglia, e Lateral Space
 *   legge «Proposte degli ultimi 90 giorni: 6, approvate 4.»;
 * - le firme del G3, tanti giorni dopo la prima approvazione del progetto: «di solito 34 giorni» (la mediana di 30 e 38);
 * - le modifiche unite, ognuna con la sessione di un coding agent legata dall'indirizzo della PR: «Rispondi» 10 a 4,20 USD,
 *   «Leggi i documenti» 3 a 3,10 USD («Costo per modifica unita»).
 */
export const FIXTURE_FACTORY = Object.freeze({
  familyCases: ["XX-0049"] as readonly FixtureCode[],
  g3: [
    { code: "XX-0049", days: 30 },
    { code: "XX-0014", days: 38 },
  ] as ReadonlyArray<{ code: FixtureCode; days: number }>,
  merged: [
    { code: "XX-0049", numbers: [11, 12, 13, 14, 15], costUsd: 4.2 },
    { code: "XX-0014", numbers: [21, 22, 23], costUsd: 4.2 },
    { code: "XX-0050", numbers: [31, 32], costUsd: 4.2 },
    { code: "XX-0013", numbers: [51, 52, 53], costUsd: 3.1 },
  ] as ReadonlyArray<{ code: FixtureCode; numbers: readonly number[]; costUsd: number }>,
});

/** «Da fare per te» della 8.3b sui dati finti: una voce per tipo, con il testo della specifica. */
export const FIXTURE_VALUE_TODOS: readonly ValueTodo[] = Object.freeze([
  {
    kind: "valore_misura",
    useCaseId: caseOf("XX-0014").useCaseId,
    text: "La misura di febbraio non ha risposta da 2 mesi: chiedila di nuovo, o cambia referente.",
    button: "Chiedi di nuovo la misura",
    href: `/dashboard/${FIXTURE_WORKSPACE_ID}/casi-duso/${caseOf("XX-0014").caseId}/costruzione#misura`,
  },
  {
    kind: "valore_referente",
    useCaseId: caseOf("XX-0013").useCaseId,
    text: "Nessun referente per la misura: indicalo in «Misura del mese».",
    button: "Indica il referente",
    href: `/dashboard/${FIXTURE_WORKSPACE_ID}/casi-duso/${caseOf("XX-0013").caseId}/costruzione#misura`,
  },
  {
    kind: "valore_costo",
    useCaseId: caseOf("XX-0012").useCaseId,
    text: "Il costo vero è il 40 % sopra la stima da 2 mesi: rivedi il costo al mese nel progetto.",
    button: "Rivedi il progetto",
    href: `/dashboard/${FIXTURE_WORKSPACE_ID}/casi-duso/${caseOf("XX-0012").caseId}/costruzione#progetto-titolo`,
  },
  {
    kind: "valore_migliora",
    useCaseId: caseOf("XX-0014").useCaseId,
    text: "37 fallimenti dello stesso giudice in 2 settimane: lancia /agent-factory:migliora.",
    button: "Lancia «migliora»",
    href: `/dashboard/${FIXTURE_WORKSPACE_ID}/casi-duso/${caseOf("XX-0014").caseId}/costruzione#esercizio`,
    count: 37,
  },
]);
