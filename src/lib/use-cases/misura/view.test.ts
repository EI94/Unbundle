import test from "node:test";
import assert from "node:assert/strict";
import { cliMeasurePayload, measureBlockView, measurePanelView, monthSummary, referentMeasureView, shownUnit } from "./view.ts";
import { measureCardTexts, parseItNumber, unitSingular, unitWords } from "./page.ts";
import { FIXTURE_CASES, FIXTURE_MEASURES } from "../valore/fixtures.ts";
import type { MonthCode, ValueMeasureRow } from "../valore/contract.ts";
import type { BenefitToMeasure } from "./calc.ts";

// Le viste della misura del mese (B2, RILASCIO-8.3-SPEC.md §4.3 «Testi»): la pagina del referente («caso d'uso»), il pannello
// «Misura del mese» («use case»), la CLI («caso»). I dati finti della 8.3b danno gli esempi della specifica.

const caseOf = (code: string) => FIXTURE_CASES.find((c) => c.code === code)!;
const rowsOf = (code: string) => FIXTURE_MEASURES.filter((m) => m.useCaseId === caseOf(code).useCaseId);
const benefit: BenefitToMeasure = { key: "preparare_risposta", kind: "ore", label: "Preparare la risposta", unit: "richieste", teamMinutes: 40 };
const march = rowsOf("XX-0049").find((m) => m.month === "2027-03")!;
const viewer = { seesEuros: true, canAsk: true, hasReferent: true };
const NOW = new Date("2027-04-10T10:00:00+02:00");

test("il pannello: «Marzo: 1.860 ore in meno, confermate il 03/04», dal mese più recente; gli euro solo a chi li vede", () => {
  const view = measurePanelView(rowsOf("XX-0049"), viewer, NOW);
  assert.ok(view);
  assert.equal(view.title, "Misura del mese");
  assert.deepEqual(
    view.months.map((m) => m.text),
    ["Marzo: 1.860 ore in meno, confermate il 03/04", "Febbraio: 1.680 ore in meno, confermate il 04/03", "Gennaio: 1.740 ore in meno, confermate il 03/02"],
  );
  assert.deepEqual(view.months.map((m) => m.valueEur), [65100, 58800, 60900]);
  assert.deepEqual(view.months.map((m) => [m.status, m.hours, m.confirmedOn, m.canAskAgain]), [
    ["confermata", 1860, "2027-04-03", false],
    ["confermata", 1680, "2027-03-04", false],
    ["confermata", 1740, "2027-02-03", false],
  ]);
  assert.equal(view.noReferent, null);
  const blind = measurePanelView(rowsOf("XX-0049"), { ...viewer, seesEuros: false }, NOW);
  assert.ok(blind?.months.every((m) => m.valueEur === null), "a chi non vede gli euro dello use case, mai gli euro");
  assert.equal(measurePanelView([], viewer, NOW), null);
});

test("il pannello: «Febbraio: aspetta la risposta», senza risposta e «Non so» con «Chiedi di nuovo» (a chi può chiedere); senza referente", () => {
  // XX-0014: febbraio senza risposta, marzo proposta e chiesta.
  const view = measurePanelView(rowsOf("XX-0014"), viewer, NOW)!;
  assert.deepEqual(view.months.map((m) => [m.text, m.canAskAgain]), [
    ["Marzo: aspetta la risposta", false],
    ["Febbraio: senza risposta", true],
  ]);
  assert.equal(measurePanelView(rowsOf("XX-0014"), { ...viewer, canAsk: false }, NOW)!.months[1].canAskAgain, false);
  // XX-0012 (euro): febbraio «Non so», marzo confermato senza ore.
  const euro = measurePanelView(rowsOf("XX-0012"), viewer, NOW)!;
  assert.deepEqual(euro.months.map((m) => [m.text, m.valueEur, m.canAskAgain]), [
    ["Marzo: misura confermata il 02/04", 1200, false],
    ["Febbraio: il referente ha risposto «Non so»", null, true],
  ]);
  // XX-0013: nessun referente; marzo non è mai stato chiesto. (B6b) Il referente si sceglie qui: la prima richiesta, a chi
  // può chiedere al referente; con un referente lo chiede il giro del cron.
  const none = measurePanelView(rowsOf("XX-0013"), { ...viewer, hasReferent: false }, NOW)!;
  assert.equal(none.noReferent, "Nessun referente per la misura.");
  // (B6) Marzo non è mai stato chiesto: «da chiedere», non «aspetta la risposta» accanto a «Nessun referente per la misura.».
  assert.deepEqual(none.months.map((m) => [m.text, m.monthLabel]), [["Marzo: da chiedere", "marzo"]]);
  assert.deepEqual(none.firstAsk, { month: "2027-03", monthLabel: "marzo" });
  assert.equal(measurePanelView(rowsOf("XX-0013"), { ...viewer, hasReferent: false, canAsk: false }, NOW)!.firstAsk, null, "a chi non può chiedere solo la riga");
  assert.equal(measurePanelView(rowsOf("XX-0013"), viewer, NOW)!.firstAsk, null);
  // XX-0014: marzo già chiesto, febbraio senza risposta: niente prima richiesta, «Chiedi di nuovo» su febbraio.
  assert.equal(measurePanelView(rowsOf("XX-0014"), { ...viewer, hasReferent: false }, NOW)!.firstAsk, null);
});

test("il mese: conta se almeno un beneficio è confermato o corretto; se no, il più indietro (chi aspetta, poi senza risposta, poi «Non so»)", () => {
  const r = (status: ValueMeasureRow["status"], key: string): ValueMeasureRow => ({ ...march, status, benefitKey: key, answeredAt: status === "confermata" || status === "non_so" ? march.answeredAt : null });
  assert.equal(monthSummary([r("non_so", "a"), r("proposta", "b")]).status, "proposta");
  assert.equal(monthSummary([r("non_so", "a"), r("senza_risposta", "b")]).status, "senza_risposta");
  assert.equal(monthSummary([r("non_so", "a")]).status, "non_so");
  const mixed = monthSummary([r("confermata", "a"), r("senza_risposta", "b")]);
  assert.deepEqual([mixed.counted, mixed.status, mixed.hours], [true, "confermata", 1860], "un beneficio senza risposta non aggiunge niente");
  // Al massimo sei mesi, dal più recente.
  const many = Array.from({ length: 8 }, (_, i) => ({ ...march, id: `x${i}`, month: `2026-${String(i + 1).padStart(2, "0")}` as MonthCode }));
  assert.deepEqual(measurePanelView(many, viewer, NOW)!.months.map((m) => m.month), ["2026-08", "2026-07", "2026-06", "2026-05", "2026-04", "2026-03"]);
});

test("la CLI: «XX-0049 · marzo 2027: 1.860 ore in meno, confermate il 03/04», le misure del mese, mai euro; il mese chiesto o l'ultimo", () => {
  const payload = cliMeasurePayload("XX-0049", null, rowsOf("XX-0049"));
  assert.equal(payload.mese, "2027-03");
  assert.deepEqual(payload.misure, [
    {
      beneficio: "preparare_risposta",
      tipo: "ore",
      stato: "confermata",
      lavoro: { daSolo: 0, controllato: 3100 },
      minuti: { prima: 42, adesso: 6 },
      ore: 1860,
      chiesta: "2027-04-01",
      risposta: "2027-04-03",
    },
  ]);
  assert.equal(payload.testo, "XX-0049 · marzo 2027: 1.860 ore in meno, confermate il 03/04\n  preparare_risposta · confermata · 3.100 unità · 42 → 6 minuti · 1.860 ore");
  const feb = cliMeasurePayload("XX-0049", "2027-02" as MonthCode, rowsOf("XX-0049"));
  assert.equal(feb.misure[0].stato, "corretta");
  assert.equal(feb.misure[0].ore, 1680);
  assert.equal(cliMeasurePayload("XX-0014", null, rowsOf("XX-0014")).testo.split("\n")[0], "XX-0014 · marzo 2027: aspetta la risposta");
  assert.equal(cliMeasurePayload("XX-0013", null, rowsOf("XX-0013")).testo.split("\n")[0], "XX-0013 · marzo 2027: da chiedere");
  assert.equal(cliMeasurePayload("XX-0012", "2027-02" as MonthCode, rowsOf("XX-0012")).testo, "XX-0012 · febbraio 2027: il referente ha risposto «Non so»\n  margine · «Non so»");
  assert.deepEqual(cliMeasurePayload("XX-0050", null, []), { caso: "XX-0050", mese: null, misure: [], testo: "XX-0050: ancora nessuna misura del mese." });
  assert.equal(cliMeasurePayload("XX-0049", "2026-01" as MonthCode, rowsOf("XX-0049")).testo, "XX-0049: ancora nessuna misura del mese.");
  // Mai euro, mai «caso d'uso» né «use case».
  for (const code of ["XX-0049", "XX-0012", "XX-0013", "XX-0014"]) {
    const text = JSON.stringify(cliMeasurePayload(code, null, rowsOf(code)));
    // Il tipo «euro» del beneficio sì (è il contratto), la cifra mai.
    assert.doesNotMatch(text, /€|valueEur|use case|caso d'uso|65100|1200/i, code);
  }
});

test("il blocco della pagina: lavoro, minuti, ore; mai gli euro; l'unità solo se si può mostrare", () => {
  assert.deepEqual(measureBlockView(march, benefit), {
    month: "2027-03",
    monthLabel: "marzo",
    benefitKey: "preparare_risposta",
    kind: "ore",
    unit: "richieste",
    work: 3100,
    minutesBefore: 42,
    minutesBeforeOn: "2027-01-12",
    minutesNow: 6,
    hours: 1860,
    status: "confermata",
  });
  assert.doesNotMatch(JSON.stringify(measureBlockView(march, benefit)), /65100|35/, "mai il valore né il costo orario");
  assert.equal(measureBlockView(march, null).unit, "volte");
  assert.equal(measureBlockView({ ...march, minutesNow: null }, benefit).hours, null, "le ore solo con i minuti di adesso");
  assert.equal(shownUnit("richieste"), "richieste");
  assert.equal(shownUnit("  pratiche   di   rimborso "), "pratiche di rimborso");
  assert.equal(shownUnit("mario.rossi@example.com"), null, "un indirizzo non si mostra");
  assert.equal(shownUnit("100 € l'una"), null, "un importo non si mostra");
  assert.equal(shownUnit(""), null);
  const euro = rowsOf("XX-0012")[1];
  assert.deepEqual([measureBlockView(euro, null).work, measureBlockView(euro, null).minutesBefore, measureBlockView(euro, null).hours], [null, null, null]);
});

test("le frasi della pagina: la specifica, parola per parola; la prima volta la domanda dei minuti e le ore mentre li scrive", () => {
  const view = referentMeasureView({ ...march, status: "proposta", answeredAt: null }, benefit, { label: "Preparare la risposta", open: true });
  const t = measureCardTexts(view, { typed: null, showLabel: false });
  assert.deepEqual([t.title, t.worked, t.before, t.now, t.askNow, t.hours, t.question, t.euro, t.answered, t.label], [
    "La misura di marzo",
    "A marzo l'agente ha lavorato 3.100 richieste.",
    "Prima ci volevano 42 minuti per richiesta: lo avevi confermato il 12/01.",
    "Adesso, per controllare quello che prepara l'agente, ce ne vogliono 6.",
    null,
    "Vuol dire circa 1.860 ore in meno nel mese.",
    "Ti torna?",
    null,
    null,
    null,
  ]);
  assert.deepEqual([t.howMany, t.minutesNow, t.footer], ["Quante richieste, più o meno?", "Quanti minuti per richiesta, adesso?", "Le tue risposte servono solo a misurare questo caso d'uso."]);
  // La prima volta: la domanda, e le ore solo con i minuti scritti.
  const first = referentMeasureView({ ...march, status: "proposta", minutesNow: null, minutesBeforeOn: null, answeredAt: null }, benefit, { label: null, open: true });
  const before = measureCardTexts(first, { typed: null, showLabel: true });
  assert.deepEqual([before.before, before.now, before.askNow, before.hours, before.label], [
    "Prima ci volevano 42 minuti per richiesta.",
    null,
    "Adesso, quanti minuti servono per controllare quello che prepara l'agente?",
    null,
    null,
  ]);
  assert.equal(measureCardTexts(first, { typed: 6, showLabel: true }).hours, "Vuol dire circa 1.860 ore in meno nel mese.");
  // Tutto da solo: niente minuti di adesso.
  const alone = measureCardTexts(referentMeasureView({ ...march, workAlone: 400, workChecked: 0, minutesBefore: 20, minutesNow: null, status: "proposta", answeredAt: null }, benefit, { label: null, open: true }), { typed: null, showLabel: false });
  assert.deepEqual([alone.now, alone.askNow, alone.hours], [null, null, "Vuol dire circa 133 ore in meno nel mese."]);
  // In euro.
  const euroView = referentMeasureView(rowsOf("XX-0012")[1], null, { label: "Margine", open: true });
  const e = measureCardTexts(euroView, { typed: null, showLabel: true });
  assert.deepEqual([e.worked, e.question, e.euro, e.label, e.answered], [null, null, "Quanto ha portato questo mese, in euro?", "Margine", "Hai risposto 1.200 €. Grazie!"]);
  // Le risposte già date.
  const answered = (over: Partial<ValueMeasureRow>) => measureCardTexts(referentMeasureView({ ...march, ...over }, benefit, { label: null, open: true }), { typed: null, showLabel: false }).answered;
  assert.equal(answered({ status: "confermata" }), "Hai risposto «Sì». Grazie!");
  assert.equal(answered({ status: "corretta", answerWork: 2800, answerMinutesNow: 4.5 }), "Hai corretto i numeri: 2.800 richieste, 4,5 minuti per richiesta. Grazie!");
  assert.equal(answered({ status: "non_so" }), "Hai risposto «Non so». Grazie!");
  assert.equal(answered({ status: "proposta", answeredAt: null }), null);
  // Fuori dalla dashboard «caso d'uso», mai «use case».
  for (const text of Object.values(t)) if (typeof text === "string") assert.doesNotMatch(text, /use case/i);
});

test("la vista della pagina: la risposta e se si può dare; una misura senza risposta (chiusa) non si cambia", () => {
  const v = referentMeasureView({ ...march, status: "corretta", answerWork: 2800 }, benefit, { label: "Preparare la risposta", open: true });
  assert.deepEqual([v.answer, v.open, v.workAlone, v.workChecked, v.label], [{ status: "corretta", work: 2800, minutesNow: null, eur: null }, true, 0, 3100, "Preparare la risposta"]);
  assert.equal(referentMeasureView({ ...march, status: "senza_risposta", answeredAt: null }, benefit, { label: null, open: true }).open, false);
  assert.equal(referentMeasureView({ ...march, status: "proposta", answeredAt: null }, benefit, { label: null, open: false }).open, false);
  assert.doesNotMatch(JSON.stringify(v), /65100|hourly|valueEur/);
});

test("l'unità: il singolare solo dove è sicuro; i numeri scritti all'italiana", () => {
  assert.deepEqual(["richieste", "fatture", "pratiche", "righe", "richieste di preventivo", "ordini", "serie", "email", "PEC", null].map((u) => unitSingular(u)), [
    "richiesta",
    "fattura",
    "pratica",
    "riga",
    "richiesta di preventivo",
    null,
    null,
    null,
    null,
    null,
  ]);
  assert.deepEqual(unitWords("ordini"), { many: "ordini", one: "volta" });
  assert.deepEqual(unitWords(null), { many: "volte", one: "volta" });
  assert.deepEqual(["12", "12,5", "3.100", "3 100", "1.234.567", "12.5", "", "abc", "-3", "1,2,3"].map(parseItNumber), [12, 12.5, 3100, 3100, 1234567, 12.5, null, null, null, null]);
});
