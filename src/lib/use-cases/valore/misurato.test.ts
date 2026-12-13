import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_USD_TO_EUR } from "../esercizio/vocab.ts";
import type { IsoDate } from "../types.ts";
import type { MonthCode, ValueMeasureRow } from "./contract.ts";
import {
  FIXTURE_CASES,
  FIXTURE_MAINTENANCE,
  FIXTURE_MEASURED,
  FIXTURE_MEASURES,
  FIXTURE_MONTHLY_ESTIMATE_EUR,
  FIXTURE_RUN_COSTS_USD,
  FIXTURE_TODAY,
  FIXTURE_USD_EUR_RATE,
  FIXTURE_VALUE_TODOS,
} from "./fixtures.ts";
import { COST_TODO_RATIO, costOverEstimate, costTodoText, effectiveUsdEurRate, maintenanceEstimateEurYear, maintenanceYear, measuredYear, usdToEur } from "./misurato.ts";

// B3 «Valore misurato» (RILASCIO-8.3-SPEC.md §2.6.6-7, §4.3; il contratto §B3): i conti puri del valore misurato, del
// mantenimento, del cambio e del costo sopra la stima. Dati finti di `fixtures.ts` e righe sintetiche: nessun nome.

const uc = (code: string) => FIXTURE_CASES.find((c) => c.code === code)!.useCaseId;
const FIXED_RATE = { rate: FIXTURE_USD_EUR_RATE, fromSettings: true };

/** Una misura sintetica: un beneficio «ore» confermato, con il valore dato. */
function row(over: Partial<ValueMeasureRow> & Pick<ValueMeasureRow, "useCaseId" | "month">): ValueMeasureRow {
  return {
    id: `${over.useCaseId}-${over.month}-${over.benefitKey ?? "tempo"}`,
    workspaceId: "0b5e0000-0000-4000-8000-000000000001",
    benefitKey: "tempo",
    kind: "ore",
    status: "confermata",
    workAlone: 0,
    workChecked: 100,
    minutesBefore: 30,
    minutesBeforeOn: null,
    minutesNow: 5,
    hourlyCostEur: 35,
    valueEur: 1000,
    answerWork: null,
    answerMinutesNow: null,
    answerEur: null,
    requestId: null,
    askedAt: `${over.month}-28T09:00:00.000Z`,
    answeredAt: `${over.month}-28T10:00:00.000Z`,
    ...over,
  };
}

// ─── Il valore misurato all'anno ─────────────────────────────────────

test("il valore misurato dei dati finti: la media dei mesi confermati negli ultimi 3, per 12 (gli esempi della specifica)", () => {
  const measured = measuredYear(FIXTURE_MEASURES, FIXTURE_TODAY);
  assert.deepEqual(
    [...measured.values()].sort((a, b) => a.useCaseId.localeCompare(b.useCaseId)),
    [...FIXTURE_MEASURED].sort((a, b) => a.useCaseId.localeCompare(b.useCaseId)),
  );
  // XX-0049: (60.900 + 58.800 + 65.100) / 3 × 12, «confermato il 03/04»; la correzione di febbraio conta con i suoi numeri.
  assert.deepEqual(measured.get(uc("XX-0049")), { useCaseId: uc("XX-0049"), eurYear: 739_200, months: ["2027-01", "2027-02", "2027-03"], confirmedOn: "2027-04-03" });
  // XX-0012: febbraio «Non so» non conta: 1.200 × 12 su un mese solo.
  assert.deepEqual(measured.get(uc("XX-0012"))?.months, ["2027-03"]);
  // XX-0013 (proposta, senza referente) e XX-0014 (senza risposta e proposta): niente valore misurato, la card resta stimata.
  assert.equal(measured.has(uc("XX-0013")), false);
  assert.equal(measured.has(uc("XX-0014")), false);
});

test("la finestra: i 3 mesi prima del mese di oggi (a Roma); il mese di oggi e il quarto prima no; anche a cavallo dell'anno", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const rows = [
    row({ useCaseId: id, month: "2026-09" as MonthCode, valueEur: 9_999 }),
    row({ useCaseId: id, month: "2026-10" as MonthCode, valueEur: 1_000 }),
    row({ useCaseId: id, month: "2026-12" as MonthCode, valueEur: 2_000 }),
    row({ useCaseId: id, month: "2027-01" as MonthCode, valueEur: 7_777, answeredAt: "2027-01-10T10:00:00.000Z" }),
  ];
  const got = measuredYear(rows, "2027-01-15" as IsoDate).get(id);
  // Ottobre e dicembre (novembre non c'è): (1.000 + 2.000) / 2 × 12.
  assert.deepEqual(got, { useCaseId: id, eurYear: 18_000, months: ["2026-10", "2026-12"], confirmedOn: "2026-12-28" });
  assert.equal(measuredYear(rows, "2027-04-01" as IsoDate).has(id), true, "gennaio entra ad aprile");
  assert.equal(measuredYear(rows, "2027-05-01" as IsoDate).has(id), false, "a maggio la finestra è febbraio-aprile");
});

test("un mese conta con almeno un beneficio «Sì» o corretto, e vale la somma dei suoi benefici confermati; «Non so» e senza risposta no", () => {
  const id = "22222222-2222-4222-8222-222222222222";
  const rows = [
    row({ useCaseId: id, month: "2027-03" as MonthCode, benefitKey: "tempo", valueEur: 1_500 }),
    row({ useCaseId: id, month: "2027-03" as MonthCode, benefitKey: "margine", kind: "euro", status: "corretta", valueEur: 500, answerEur: 500, workAlone: null, workChecked: null, minutesBefore: null, minutesNow: null, hourlyCostEur: null }),
    row({ useCaseId: id, month: "2027-03" as MonthCode, benefitKey: "errori", status: "non_so", valueEur: 9_000, answeredAt: "2027-04-09T10:00:00.000Z" }),
    row({ useCaseId: id, month: "2027-02" as MonthCode, status: "proposta", valueEur: 9_000, answeredAt: null }),
    row({ useCaseId: id, month: "2027-01" as MonthCode, status: "senza_risposta", valueEur: 9_000, answeredAt: null }),
  ];
  // Marzo: 1.500 + 500; febbraio e gennaio non contano. «Non so» non sposta nemmeno il giorno della conferma.
  assert.deepEqual(measuredYear(rows, "2027-04-10" as IsoDate).get(id), { useCaseId: id, eurYear: 24_000, months: ["2027-03"], confirmedOn: "2027-03-28" });
  assert.equal(measuredYear(rows.slice(2), "2027-04-10" as IsoDate).has(id), false, "senza un mese confermato la card resta alla stima");
});

test("«confermato il»: l'ultima risposta che conta, nel giorno di Roma; mai un valore inventato", () => {
  const id = "33333333-3333-4333-8333-333333333333";
  // Il 2 aprile alle 23:30 UTC a Roma è già il 3.
  const late = row({ useCaseId: id, month: "2027-03" as MonthCode, answeredAt: "2027-04-02T23:30:00.000Z" });
  assert.equal(measuredYear([late], "2027-04-10" as IsoDate).get(id)?.confirmedOn, "2027-04-03");
  // Una riga confermata senza valore o senza istante (la 0046 non lo permette) non conta.
  const broken = [row({ useCaseId: id, month: "2027-02" as MonthCode, valueEur: null }), row({ useCaseId: id, month: "2027-01" as MonthCode, answeredAt: null })];
  assert.equal(measuredYear(broken, "2027-04-10" as IsoDate).has(id), false);
  assert.equal(measuredYear([], "2027-04-10" as IsoDate).size, 0);
});

// ─── Il cambio ───────────────────────────────────────────────────────

test("il cambio: quello scritto da Lateral Space, altrimenti il predefinito della 8.3a; uno fuori dai limiti vale il predefinito", () => {
  assert.deepEqual(effectiveUsdEurRate(0.95), { rate: 0.95, fromSettings: true });
  assert.deepEqual(effectiveUsdEurRate(null), { rate: DEFAULT_USD_TO_EUR, fromSettings: false });
  for (const bad of [0, -1, 10.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.deepEqual(effectiveUsdEurRate(bad), { rate: DEFAULT_USD_TO_EUR, fromSettings: false }, String(bad));
  assert.equal(DEFAULT_USD_TO_EUR, 0.92);
});

test("da USD a euro, a due decimali: 76,09 USD al cambio 0,92 sono 70 €", () => {
  assert.equal(usdToEur(76.09, 0.92), 70);
  assert.equal(usdToEur(1, 0.925), 0.93);
  assert.equal(usdToEur(1.005, 1), 1.01, "la coda della virgola mobile non sposta il centesimo");
  assert.equal(usdToEur(0, 0.92), 0);
});

// ─── Il mantenimento ─────────────────────────────────────────────────

test("il mantenimento dei dati finti: il più alto tra la stima e il costo misurato delle esecuzioni («1.200 € … 840 €»)", () => {
  for (const [useCaseId, expected] of Object.entries(FIXTURE_MAINTENANCE)) {
    const got = maintenanceYear({
      estimateEurYear: FIXTURE_MONTHLY_ESTIMATE_EUR[useCaseId] * 12,
      runCostUsdByMonth: FIXTURE_RUN_COSTS_USD[useCaseId],
      today: FIXTURE_TODAY,
      rate: FIXED_RATE,
    });
    assert.deepEqual(got, expected, useCaseId);
  }
});

test("il mantenimento: senza esecuzioni la stima; senza stima il costo misurato; senza nessuno dei due zero; solo i 3 mesi interi prima di oggi", () => {
  const runs = [
    { month: "2027-03" as MonthCode, usd: 100 },
    { month: "2027-02" as MonthCode, usd: 50 },
    // Il mese di oggi (a metà) e il quarto prima non contano.
    { month: "2027-04" as MonthCode, usd: 10_000 },
    { month: "2026-12" as MonthCode, usd: 10_000 },
  ];
  const rate = { rate: 1, fromSettings: false };
  const today = "2027-04-10" as IsoDate;
  assert.deepEqual(maintenanceYear({ estimateEurYear: 600, runCostUsdByMonth: [], today, rate }), { estimateEurYear: 600, measuredEurYear: null, eurYear: 600, source: "stima", rate });
  // (100 + 50) / 2 × 12 = 900 al cambio 1.
  assert.deepEqual(maintenanceYear({ estimateEurYear: null, runCostUsdByMonth: runs, today, rate }), { estimateEurYear: null, measuredEurYear: 900, eurYear: 900, source: "misurato", rate });
  assert.deepEqual(maintenanceYear({ estimateEurYear: 900, runCostUsdByMonth: runs, today, rate }).source, "stima", "a pari, la stima");
  assert.deepEqual(maintenanceYear({ estimateEurYear: null, runCostUsdByMonth: [], today, rate }), { estimateEurYear: null, measuredEurYear: null, eurYear: 0, source: null, rate });
  // Il cambio scritto cambia il costo misurato.
  assert.equal(maintenanceYear({ estimateEurYear: null, runCostUsdByMonth: runs, today, rate: { rate: 0.5, fromSettings: true } }).measuredEurYear, 450);
});

test("la stima del mantenimento: il costo all'anno di «Benefici e costi», altrimenti la stima al mese del progetto × 12", () => {
  assert.equal(maintenanceEstimateEurYear({ modelRunEurYear: 1_500, projectMonthlyEur: 100 }), 1_500);
  assert.equal(maintenanceEstimateEurYear({ modelRunEurYear: 0, projectMonthlyEur: 100 }), 1_200);
  assert.equal(maintenanceEstimateEurYear({ modelRunEurYear: null, projectMonthlyEur: 100 }), 1_200);
  assert.equal(maintenanceEstimateEurYear({ modelRunEurYear: null, projectMonthlyEur: null }), null);
  assert.equal(maintenanceEstimateEurYear({ modelRunEurYear: 0, projectMonthlyEur: null }), null);
});

// ─── Il costo sopra la stima ─────────────────────────────────────────

test("il costo sopra la stima dei dati finti: «Il costo vero è il 40 % sopra la stima da 2 mesi» (la voce `valore_costo`)", () => {
  const id = uc("XX-0012");
  const eur = FIXTURE_RUN_COSTS_USD[id].map((c) => ({ month: c.month, eur: usdToEur(c.usd, FIXTURE_USD_EUR_RATE) }));
  const over = costOverEstimate({ estimateMonthlyEur: FIXTURE_MONTHLY_ESTIMATE_EUR[id], runCostEurByMonth: eur, today: FIXTURE_TODAY });
  assert.deepEqual(over, { pct: 40, months: 2 });
  const todo = FIXTURE_VALUE_TODOS.find((t) => t.kind === "valore_costo")!;
  assert.equal(costTodoText(over!), todo.text);
  // XX-0049 costa 70 € al mese contro una stima di 100: niente voce.
  const xx49 = FIXTURE_RUN_COSTS_USD[uc("XX-0049")].map((c) => ({ month: c.month, eur: usdToEur(c.usd, FIXTURE_USD_EUR_RATE) }));
  assert.equal(costOverEstimate({ estimateMonthlyEur: FIXTURE_MONTHLY_ESTIMATE_EUR[uc("XX-0049")], runCostEurByMonth: xx49, today: FIXTURE_TODAY }), null);
});

test("il costo sopra la stima: gli ultimi mesi interi di fila oltre la soglia di «Costa più del previsto»; un mese solo, un buco o la stima che manca no", () => {
  const today = "2027-04-10" as IsoDate;
  const m = (month: string, eur: number) => ({ month: month as MonthCode, eur });
  assert.equal(COST_TODO_RATIO, 1.2, "la soglia dell'allarme «Costa più del previsto» (catalogo)");
  // Tre mesi di fila: «da 3 mesi», la percentuale dell'ultimo.
  assert.deepEqual(costOverEstimate({ estimateMonthlyEur: 100, runCostEurByMonth: [m("2027-01", 130), m("2027-02", 150), m("2027-03", 161)], today }), { pct: 61, months: 3 });
  // Solo l'ultimo mese sopra: non basta.
  assert.equal(costOverEstimate({ estimateMonthlyEur: 100, runCostEurByMonth: [m("2027-02", 100), m("2027-03", 200)], today }), null);
  // Un mese senza esecuzioni rompe la fila.
  assert.equal(costOverEstimate({ estimateMonthlyEur: 100, runCostEurByMonth: [m("2027-01", 200), m("2027-03", 200)], today }), null);
  // Il mese di oggi non conta: non è intero.
  assert.equal(costOverEstimate({ estimateMonthlyEur: 100, runCostEurByMonth: [m("2027-03", 200), m("2027-04", 200)], today }), null);
  // Sopra la stima ma entro la soglia (110 %): niente voce, come l'allarme.
  assert.equal(costOverEstimate({ estimateMonthlyEur: 100, runCostEurByMonth: [m("2027-02", 110), m("2027-03", 110)], today }), null);
  // Senza stima, o una stima a zero: niente.
  assert.equal(costOverEstimate({ estimateMonthlyEur: null, runCostEurByMonth: [m("2027-02", 200), m("2027-03", 200)], today }), null);
  assert.equal(costOverEstimate({ estimateMonthlyEur: 0, runCostEurByMonth: [m("2027-02", 200), m("2027-03", 200)], today }), null);
});

// ─── Il cambio non va in `schema.ts` (contratto §6, scelta 10) ───────

test("il cambio non sta in `schema.ts`: `db.select().from(programSettings)` lo chiederebbe anche senza la 0046", () => {
  const schema = readFileSync(new URL("../../db/schema.ts", import.meta.url), "utf8");
  assert.doesNotMatch(schema, /usd_eur_rate|usdEurRate/);
});
