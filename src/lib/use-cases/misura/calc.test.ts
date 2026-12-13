import test from "node:test";
import assert from "node:assert/strict";
import {
  ANSWER_REFUSALS,
  answerFigures,
  benefitsToMeasure,
  firstWorkingDayOfMonth,
  hoursSaved,
  measureCounts,
  measureHours,
  monthToPrepare,
  monthValueEur,
  monthWork,
  nextMonth,
  previousMonth,
  proposedHours,
  proposedValueEur,
  type MonthRunFact,
} from "./calc.ts";
import { parseValueModel } from "../value-model.ts";
import { FIXTURE_MEASURES } from "../valore/fixtures.ts";
import type { MonthCode, ValueMeasureRow } from "../valore/contract.ts";

// La misura del mese (B2, RILASCIO-8.3-SPEC.md §2.6; il contratto §B2, scelte 5 e 6): il volume dalle esecuzioni, la formula,
// le risposte del referente, il primo giorno lavorativo. Dati inventati: i casi sono `XX-0049`.

const run = (over: Partial<MonthRunFact> = {}): MonthRunFact => ({ outcome: "fatto", humanOutcome: null, step: "2_approva_una_persona", units: null, ...over });

test("il volume: controllato con «accettata» e «corretta» a ogni gradino, da solo ai gradini 3-4 senza esito; le unità, o 1", () => {
  assert.deepEqual(monthWork([]), { alone: 0, checked: 0 });
  // Controllato: gli esiti che dicono che il lavoro dell'agente è stato usato, a qualunque gradino e con qualunque esito della sintesi.
  assert.deepEqual(monthWork([run({ humanOutcome: "accettata" }), run({ humanOutcome: "corretta", units: 4 }), run({ humanOutcome: "accettata", step: "1_propone", outcome: "passato_a_una_persona" })]), { alone: 0, checked: 6 });
  // Rifiutata, in ombra (uguale, diversa): non conta.
  assert.deepEqual(monthWork([run({ humanOutcome: "rifiutata" }), run({ humanOutcome: "uguale", step: "0_ombra" }), run({ humanOutcome: "diversa", step: "0_ombra" })]), { alone: 0, checked: 0 });
  // Da solo: «fatto», senza esito, ai gradini 3 e 4.
  assert.deepEqual(monthWork([run({ step: "3_da_solo_con_soglia", units: 20 }), run({ step: "4_da_solo" })]), { alone: 21, checked: 0 });
  // Prudente: senza gradino (modello 1.6.0) e senza esito non conta; ai gradini 0-2 senza esito nemmeno; e nemmeno un errore.
  assert.deepEqual(monthWork([run({ step: null }), run({ step: "2_approva_una_persona" }), run({ step: "3_da_solo_con_soglia", outcome: "errore" }), run({ step: "4_da_solo", outcome: "passato_a_una_persona" })]), {
    alone: 0,
    checked: 0,
  });
  // Unità a zero: niente; negative o non numeri: niente; null: una.
  assert.deepEqual(monthWork([run({ humanOutcome: "accettata", units: 0 }), run({ humanOutcome: "accettata", units: -3 }), run({ humanOutcome: "accettata", units: Number.NaN }), run({ humanOutcome: "accettata", units: null })]), { alone: 0, checked: 1 });
  // I dati finti: 47 accettate e 3 corrette da 58 unità sono 2.900 controllate (XX-0049 a gennaio).
  assert.deepEqual(monthWork([run({ humanOutcome: "accettata", units: 58 * 47 }), run({ humanOutcome: "corretta", units: 58 * 3 })]), { alone: 0, checked: 2900 });
});

test("la formula: da solo × minuti di prima, più controllato × (prima − adesso); il tempo di controllo si toglie sempre", () => {
  // L'esempio della specifica: 3.100 richieste controllate, 42 minuti prima, 6 adesso: 1.860 ore.
  assert.equal(hoursSaved({ workAlone: 0, workChecked: 3100, minutesBefore: 42, minutesNow: 6 }), 1860);
  // Da solo: tutto il tempo di prima.
  assert.equal(hoursSaved({ workAlone: 120, workChecked: 0, minutesBefore: 30, minutesNow: 99 }), 60);
  // Il controllo che dura più del lavoro di prima non dà ore negative.
  assert.equal(hoursSaved({ workAlone: 0, workChecked: 100, minutesBefore: 5, minutesNow: 9 }), 0);
  assert.equal(hoursSaved({ workAlone: 60, workChecked: 60, minutesBefore: 10, minutesNow: 4 }), 16);
  // Il valore: ore × costo orario, a due decimali.
  assert.equal(monthValueEur({ hours: 1860, hourlyCostEur: 35 }), 65100);
  assert.equal(monthValueEur({ hours: 400 / 3, hourlyCostEur: 35 }), 4666.67);
  assert.equal(monthValueEur({ hours: -2, hourlyCostEur: 35 }), 0);
  assert.equal(monthValueEur({ hours: 1e12, hourlyCostEur: 10_000 }), 1_000_000_000, "al più il limite della colonna");
});

test("i dati finti della 8.3b tornano con la formula: le ore e il valore di ogni misura, «1.860 ore» a marzo", () => {
  for (const m of FIXTURE_MEASURES) {
    if (m.kind === "euro") {
      assert.equal(measureHours(m), null, m.id);
      continue;
    }
    if (m.valueEur === null) continue;
    const hours = measureHours(m);
    assert.ok(hours !== null, m.id);
    assert.equal(monthValueEur({ hours, hourlyCostEur: m.hourlyCostEur ?? 0 }), m.valueEur, `${m.id} ${m.month} ${m.status}`);
  }
  const march = FIXTURE_MEASURES.find((m) => m.month === "2027-03" && m.benefitKey === "preparare_risposta")!;
  assert.equal(measureHours(march), 1860);
  // XX-0013 lavora da solo: le ore si sanno anche senza i minuti di adesso.
  const alone = FIXTURE_MEASURES.find((m) => m.benefitKey === "contare_righe")!;
  assert.equal(proposedValueEur(alone), 4666.67);
});

const ore = (over: Partial<ValueMeasureRow> = {}): ValueMeasureRow => ({
  id: "0b5e0000-0000-4000-8000-000000000901",
  workspaceId: "0b5e0000-0000-4000-8000-000000000001",
  useCaseId: "0b5e0000-0000-4000-8000-000000000101",
  month: "2027-03" as MonthCode,
  benefitKey: "preparare_risposta",
  kind: "ore",
  status: "proposta",
  workAlone: 0,
  workChecked: 3100,
  minutesBefore: 42,
  minutesBeforeOn: "2027-01-12",
  minutesNow: 6,
  hourlyCostEur: 35,
  valueEur: 65100,
  answerWork: null,
  answerMinutesNow: null,
  answerEur: null,
  requestId: null,
  askedAt: null,
  answeredAt: null,
  ...over,
});
const euro = (over: Partial<ValueMeasureRow> = {}): ValueMeasureRow =>
  ore({ benefitKey: "margine", kind: "euro", workAlone: null, workChecked: null, minutesBefore: null, minutesBeforeOn: null, minutesNow: null, hourlyCostEur: null, valueEur: null, ...over });

test("la proposta: le ore si sanno con i minuti di adesso, o senza lavoro controllato; la prima volta con controllo no", () => {
  assert.equal(proposedHours(ore()), 1860);
  assert.equal(proposedHours(ore({ minutesNow: null })), null, "la prima volta il referente dice i minuti");
  assert.equal(proposedValueEur(ore({ minutesNow: null })), null);
  assert.equal(proposedHours(ore({ minutesNow: null, workAlone: 30, workChecked: 0, minutesBefore: 20 })), 10);
  assert.equal(proposedHours(euro()), null);
  assert.equal(measureCounts(ore({ status: "confermata" })) && measureCounts(ore({ status: "corretta" })), true);
  assert.equal([ore(), ore({ status: "non_so" }), ore({ status: "senza_risposta" })].some(measureCounts), false);
});

test("«Sì»: confermata; la prima volta con i minuti di adesso (obbligatori se c'è lavoro controllato); dopo, i minuti proposti", () => {
  const first = ore({ minutesNow: null, workChecked: 2900, valueEur: null });
  assert.deepEqual(answerFigures(first, { mese: "2027-01" as MonthCode, beneficio: "preparare_risposta", risposta: "si" }), { ok: false, field: "minutiAdesso", message: ANSWER_REFUSALS.minutiAdesso });
  // Gennaio dei dati finti: 2.900 controllate, 42 → 6 minuti: 1.740 ore, 60.900 €.
  assert.deepEqual(answerFigures(first, { mese: "2027-01" as MonthCode, beneficio: "preparare_risposta", risposta: "si", minutiAdesso: 6 }), {
    ok: true,
    status: "confermata",
    valueEur: 60900,
    hours: 1740,
    answerWork: null,
    answerMinutesNow: 6,
    answerEur: null,
  });
  // Marzo: i minuti proposti (6) valgono; i minuti mandati con «Sì» non cambiano niente.
  const march = answerFigures(ore(), { mese: "2027-03" as MonthCode, beneficio: "preparare_risposta", risposta: "si", minutiAdesso: 1 });
  assert.deepEqual(march, { ok: true, status: "confermata", valueEur: 65100, hours: 1860, answerWork: null, answerMinutesNow: null, answerEur: null });
  // Tutto da solo: i minuti di adesso non servono.
  const alone = answerFigures(ore({ workAlone: 400, workChecked: 0, minutesBefore: 20, minutesNow: null, minutesBeforeOn: null }), { mese: "2027-03" as MonthCode, beneficio: "contare_righe", risposta: "si" });
  assert.deepEqual(alone.ok && [alone.status, alone.valueEur, alone.answerMinutesNow], ["confermata", 4666.67, null]);
});

test("«Di meno» e «Di più»: corretta, con il lavoro (diviso nella stessa proporzione) e/o i minuti giusti; i numeri contano", () => {
  // Febbraio dei dati finti: 2.800 al posto di 3.000, 6 minuti proposti: 58.800 €.
  const feb = answerFigures(ore({ workChecked: 3000 }), { mese: "2027-02" as MonthCode, beneficio: "preparare_risposta", risposta: "meno", lavoro: 2800 });
  assert.deepEqual(feb, { ok: true, status: "corretta", valueEur: 58800, hours: 1680, answerWork: 2800, answerMinutesNow: null, answerEur: null });
  // Solo i minuti: 3.100 × (42 − 12) / 60 = 1.550 ore.
  const minutes = answerFigures(ore(), { mese: "2027-03" as MonthCode, beneficio: "preparare_risposta", risposta: "meno", minutiAdesso: 12 });
  assert.deepEqual(minutes.ok && [minutes.hours, minutes.valueEur, minutes.answerMinutesNow, minutes.answerWork], [1550, 54250, 12, null]);
  // Il lavoro corretto si divide fra da solo e controllato: 100 da solo e 300 controllati, «sono 800» → 200 e 600.
  const split = answerFigures(ore({ workAlone: 100, workChecked: 300, minutesBefore: 30, minutesNow: 10 }), { mese: "2027-03" as MonthCode, beneficio: "x", risposta: "piu", lavoro: 800 });
  assert.equal(split.ok && split.hours, (200 * 30 + 600 * 20) / 60);
  // «Di più» con meno ore della proposta: contano i numeri (la scelta non si salva).
  const odd = answerFigures(ore(), { mese: "2027-03" as MonthCode, beneficio: "preparare_risposta", risposta: "piu", lavoro: 10 });
  assert.equal(odd.ok && odd.hours, 6);
  // Senza minuti proposti (la prima volta) e con lavoro controllato servono i minuti.
  assert.deepEqual(answerFigures(ore({ minutesNow: null }), { mese: "2027-03" as MonthCode, beneficio: "preparare_risposta", risposta: "meno", lavoro: 2000 }), {
    ok: false,
    field: "minutiAdesso",
    message: ANSWER_REFUSALS.minutiAdesso,
  });
  // Senza lavoro nella proposta, il lavoro corretto conta come controllato (il caso più prudente).
  const none = answerFigures(ore({ workChecked: 0, workAlone: 0, minutesNow: 2 }), { mese: "2027-03" as MonthCode, beneficio: "preparare_risposta", risposta: "piu", lavoro: 60 });
  assert.equal(none.ok && none.hours, 40);
  assert.deepEqual(answerFigures(ore(), { mese: "2027-03" as MonthCode, beneficio: "preparare_risposta", risposta: "meno" }), { ok: false, field: "lavoro", message: ANSWER_REFUSALS.numeri });
});

test("«Non so» e gli euro: «Non so» toglie le cifre del referente e torna al valore della proposta; la cifra in euro conferma", () => {
  const dunno = answerFigures(ore({ status: "corretta", answerWork: 2000, valueEur: 1 }), { mese: "2027-03" as MonthCode, beneficio: "preparare_risposta", risposta: "non_so" });
  assert.deepEqual(dunno, { ok: true, status: "non_so", valueEur: 65100, hours: null, answerWork: null, answerMinutesNow: null, answerEur: null });
  assert.deepEqual(answerFigures(euro(), { mese: "2027-03" as MonthCode, beneficio: "margine", risposta: "non_so" }), { ok: true, status: "non_so", valueEur: null, hours: null, answerWork: null, answerMinutesNow: null, answerEur: null });
  // «Quanto ha portato questo mese, in euro?»: 1.200 €.
  assert.deepEqual(answerFigures(euro(), { mese: "2027-03" as MonthCode, beneficio: "margine", risposta: "euro", euro: 1200 }), { ok: true, status: "confermata", valueEur: 1200, hours: null, answerWork: null, answerMinutesNow: null, answerEur: 1200 });
  assert.equal(answerFigures(euro(), { mese: "2027-03" as MonthCode, beneficio: "margine", risposta: "euro", euro: 12.345 }).ok && (answerFigures(euro(), { mese: "2027-03" as MonthCode, beneficio: "margine", risposta: "euro", euro: 12.345 }) as { valueEur: number }).valueEur, 12.35);
  // Le risposte di un'altra forma.
  assert.deepEqual(answerFigures(euro(), { mese: "2027-03" as MonthCode, beneficio: "margine", risposta: "si" }), { ok: false, field: "risposta", message: ANSWER_REFUSALS.euroSoltanto });
  assert.deepEqual(answerFigures(ore(), { mese: "2027-03" as MonthCode, beneficio: "preparare_risposta", risposta: "euro", euro: 5 }), { ok: false, field: "risposta", message: ANSWER_REFUSALS.oreSoltanto });
});

test("le ore che valgono: della risposta per una riga che conta, della proposta per le altre", () => {
  assert.equal(measureHours(ore({ status: "confermata", answerMinutesNow: null })), 1860);
  assert.equal(measureHours(ore({ status: "corretta", answerWork: 2800, workChecked: 3000 })), 1680);
  assert.equal(measureHours(ore({ status: "confermata", minutesNow: null, answerMinutesNow: 6, workChecked: 2900 })), 1740);
  assert.equal(measureHours(ore({ status: "non_so" })), 1860, "«Non so» non conta: le ore della proposta");
});

const model = (components: unknown[]) =>
  parseValueModel({ v: 1, primary: "tempo", components: [{ key: "base", lever: "tempo", label: "Base", confidence: "ipotesi", kind: "ore", volumeYear: 1, minutesPerUnit: 1, automatablePct: 50 }, ...components] });

test("i benefici da misurare: `misure.benefici` nel loro ordine (anche «euro»), altrimenti tutti quelli «ore»; mai i qualitativi", () => {
  const m = model([
    { key: "preparare_risposta", lever: "tempo", label: "Preparare la risposta", confidence: "ipotesi", kind: "ore", volumeYear: 36000, unit: "richieste", minutesPerUnit: 42, automatablePct: 80 },
    { key: "margine", lever: "ricavi", label: "Margine", confidence: "ipotesi", kind: "euro", eurYear: 12000 },
    { key: "qualita", lever: "qualita", label: "Risposte migliori", confidence: "ipotesi", kind: "qualitativo" },
  ]);
  assert.ok(m);
  assert.deepEqual(
    benefitsToMeasure(m, null).map((b) => [b.key, b.kind, b.unit, b.teamMinutes]),
    [
      ["base", "ore", null, 1],
      ["preparare_risposta", "ore", "richieste", 42],
    ],
  );
  assert.deepEqual(benefitsToMeasure(m, ["margine", "qualita", "preparare_risposta", "manca", "margine"]).map((b) => [b.key, b.kind, b.label]), [
    ["margine", "euro", "Margine"],
    ["preparare_risposta", "ore", "Preparare la risposta"],
  ]);
  assert.deepEqual(benefitsToMeasure(m, []).map((b) => b.key), ["base", "preparare_risposta"], "un elenco vuoto vale come nessun elenco");
  assert.deepEqual(benefitsToMeasure(null, ["base"]), []);
});

test("i mesi: il mese prima e dopo; il primo giorno lavorativo (calendario italiano); il mese da preparare da quel giorno", () => {
  assert.equal(previousMonth("2027-01" as MonthCode), "2026-12");
  assert.equal(previousMonth("2027-04" as MonthCode), "2027-03");
  assert.equal(nextMonth("2026-12" as MonthCode), "2027-01");
  assert.throws(() => previousMonth("2027-13" as MonthCode));
  // Gennaio 2027: il 1° è festa (Capodanno, venerdì), poi il fine settimana: lunedì 4.
  assert.equal(firstWorkingDayOfMonth("2027-01" as MonthCode), "2027-01-04");
  // Novembre 2026: il 1° è domenica (e Ognissanti): lunedì 2.
  assert.equal(firstWorkingDayOfMonth("2026-11" as MonthCode), "2026-11-02");
  // Maggio 2027: il 1° è sabato (Festa del lavoro): lunedì 3.
  assert.equal(firstWorkingDayOfMonth("2027-05" as MonthCode), "2027-05-03");
  // Aprile 2027: giovedì 1.
  assert.equal(firstWorkingDayOfMonth("2027-04" as MonthCode), "2027-04-01");
  // Prima del primo giorno lavorativo niente; da lì il mese prima, a Roma.
  assert.equal(monthToPrepare(new Date("2027-01-03T10:00:00+01:00")), null);
  assert.equal(monthToPrepare(new Date("2027-01-04T00:30:00+01:00")), "2026-12");
  assert.equal(monthToPrepare(new Date("2027-01-03T23:30:00Z")), "2026-12", "a Roma è già il 4");
  assert.equal(monthToPrepare(new Date("2027-01-20T10:00:00+01:00")), "2026-12", "un cron saltato si recupera dopo");
  assert.equal(monthToPrepare(new Date("2027-04-01T09:00:00+02:00")), "2027-03");
});
