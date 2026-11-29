import test from "node:test";
import assert from "node:assert/strict";
import { alertThresholdsWith, currentStepFloor, evaluateAlerts, fallsBack, manualOnly, type AlertDecision, type CheckFacts, type JudgeFacts } from "./alerts.ts";
import { EMPTY_COUNTS, type RunCounts } from "./measures.ts";
import { CATALOGUE_ALERT_THRESHOLDS } from "./vocab.ts";

// Gli allarmi dell'esercizio (rilascio 8.3a, RILASCIO-8.3-SPEC.md §2.3): le finestre, i minimi, quando si aprono, quando si
// chiudono da soli e quali solo a mano. Ai gradini 3-4 un critico riporta al gradino 2, mai ferma.

const NOW = new Date("2027-03-12T10:00:00.000Z");
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000);
const T = CATALOGUE_ALERT_THRESHOLDS;

/** Un caso tranquillo: nessuna regola apre. */
function facts(o: Partial<CheckFacts> = {}): CheckFacts {
  return {
    now: NOW,
    step: "2_approva_una_persona",
    recent: { runs: 50, errors: 0 },
    lastHeartbeatAt: minutesAgo(5),
    lastRunAt: minutesAgo(10),
    usualGapMinutes: 20,
    week: { outcomes: 100, clean: 95 },
    judges: [],
    release: null,
    cost: { monthUsd: 10, estimateMonthlyEur: 100, perRun7: 0.01, perRun4w: 0.01 },
    latency: { p95Today: 2000, p95Avg4w: 2000 },
    fallback: { runs: 100, used: 1 },
    ...o,
  };
}

const opened = (d: AlertDecision[]) => d.filter((x) => x.action === "apri").map((x) => (x.action === "apri" ? `${x.kind}:${x.severity}${x.judge ? `:${x.judge}` : ""}` : ""));
const closed = (d: AlertDecision[]) => d.filter((x) => x.action === "chiudi").map((x) => `${x.kind}${x.judge ? `:${x.judge}` : ""}`);
const judge = (o: Partial<JudgeFacts>): JudgeFacts => ({ key: "fonte_prezzo", critical: false, threshold: 0.95, state: "tarato", judged7: 50, passed7: 49, avg4w: 0.97, failsSinceClosed: 0, ...o });

test("un caso tranquillo: nessun allarme si apre e quelli che si chiudono da soli si chiudono", () => {
  const d = evaluateAlerts(facts(), T);
  assert.deepEqual(opened(d), []);
  assert.deepEqual(closed(d), ["errori", "silenzio", "poco_lavoro", "accordo", "costo", "lentezza", "riserva"]);
});

test("errori in aumento: almeno il 5 % delle ultime 50 con almeno 3 errori, critico; si chiude sotto il 2 %", () => {
  assert.deepEqual(opened(evaluateAlerts(facts({ recent: { runs: 50, errors: 3 } }), T)), ["errori:critico"]);
  assert.deepEqual(opened(evaluateAlerts(facts({ recent: { runs: 20, errors: 2 } }), T)), [], "il 10 % ma solo 2 errori");
  const between = evaluateAlerts(facts({ recent: { runs: 50, errors: 1 } }), T);
  assert.ok(!opened(between).includes("errori:critico") && !closed(between).includes("errori"), "fra il 2 e il 5 %: resta com'è");
  const d = evaluateAlerts(facts({ recent: { runs: 50, errors: 4 } }), T).find((x) => x.kind === "errori");
  assert.deepEqual(d, { kind: "errori", judge: null, action: "apri", severity: "critico", facts: { valore: 0.08, soglia: 0.05, finestra: 50 } });
});

test("l'agente non dà segni: solo per chi manda il battito; 45 minuti senza, critico; il primo battito lo chiude", () => {
  assert.deepEqual(opened(evaluateAlerts(facts({ lastHeartbeatAt: minutesAgo(46) }), T)), ["silenzio:critico"]);
  const never = evaluateAlerts(facts({ lastHeartbeatAt: null }), T);
  assert.ok(!opened(never).some((k) => k.startsWith("silenzio")) && !closed(never).includes("silenzio"), "senza battito, Cowork: niente");
  assert.ok(closed(evaluateAlerts(facts({ lastHeartbeatAt: minutesAgo(1) }), T)).includes("silenzio"));
});

test("meno lavoro del solito: il battito c'è, ma nessuna esecuzione da 3 volte il solito, mai meno di 6 ore; da guardare", () => {
  assert.deepEqual(opened(evaluateAlerts(facts({ lastRunAt: minutesAgo(5 * 60) }), T)), [], "5 ore: sotto le 6");
  assert.deepEqual(opened(evaluateAlerts(facts({ lastRunAt: minutesAgo(7 * 60) }), T)), ["poco_lavoro:da_guardare"]);
  assert.deepEqual(opened(evaluateAlerts(facts({ lastRunAt: minutesAgo(7 * 60), usualGapMinutes: 180 }), T)), [], "di solito una ogni 3 ore: il limite è 9 ore");
  assert.deepEqual(opened(evaluateAlerts(facts({ lastRunAt: minutesAgo(7 * 60), lastHeartbeatAt: minutesAgo(60) }), T)), ["silenzio:critico"], "senza battito è l'altro allarme");
});

test("i giudici: un critico che boccia apre a ogni bocciatura e si chiude solo a mano; non tarato, da guardare", () => {
  assert.deepEqual(opened(evaluateAlerts(facts({ judges: [judge({ critical: true, failsSinceClosed: 2 })] }), T)), ["giudice_critico:critico:fonte_prezzo"]);
  assert.deepEqual(opened(evaluateAlerts(facts({ judges: [judge({ critical: true, failsSinceClosed: 1, state: "nuovo" })] }), T)), ["giudice_critico:da_guardare:fonte_prezzo"]);
  assert.ok(!closed(evaluateAlerts(facts({ judges: [judge({ critical: true, failsSinceClosed: 0 })] }), T)).includes("giudice_critico:fonte_prezzo"), "mai chiuso da solo");
  assert.equal(manualOnly("giudice_critico"), true);
  assert.equal(manualOnly("errori"), false);
});

test("un giudice trova più errori: solo tarato; sotto la sua soglia, o giù di 5 punti sulla media; per giudice", () => {
  assert.deepEqual(opened(evaluateAlerts(facts({ judges: [judge({ passed7: 45 })] }), T)), ["giudice:da_guardare:fonte_prezzo"], "90 %: sotto il 95 %");
  assert.deepEqual(opened(evaluateAlerts(facts({ judges: [judge({ threshold: 0.8, passed7: 45, avg4w: 0.98 })] }), T)), ["giudice:da_guardare:fonte_prezzo"], "giù di 8 punti");
  assert.deepEqual(opened(evaluateAlerts(facts({ judges: [judge({ passed7: 45, state: "da_tarare" })] }), T)), [], "non tarato: niente");
  assert.deepEqual(closed(evaluateAlerts(facts({ judges: [judge({ key: "tono" })] }), T)).filter((k) => k.startsWith("giudice")), ["giudice:tono"]);
});

test("dopo il rilascio: critico per gli errori, se no da guardare; si chiude quando il rilascio nuovo rientra", () => {
  const prev: RunCounts = { ...EMPTY_COUNTS, runs: 400, errors: 4, outcomes: 100, clean: 95 };
  const bad: RunCounts = { ...EMPTY_COUNTS, runs: 100, errors: 9 };
  const d = evaluateAlerts(facts({ release: { current: "abcdef0123456789", currentCounts: bad, previousCounts: prev } }), T).find((x) => x.kind === "dopo_rilascio");
  assert.deepEqual(d, { kind: "dopo_rilascio", judge: null, action: "apri", severity: "critico", facts: { rilascio: "abcdef0", peggio: ["errori"] } });
  const slower: RunCounts = { ...EMPTY_COUNTS, runs: 100, errors: 1, outcomes: 30, clean: 24 };
  assert.ok(opened(evaluateAlerts(facts({ release: { current: "abcdef0", currentCounts: slower, previousCounts: prev } }), T)).includes("dopo_rilascio:da_guardare"));
  const fine: RunCounts = { ...EMPTY_COUNTS, runs: 100, errors: 1 };
  assert.ok(closed(evaluateAlerts(facts({ release: { current: "abcdef0", currentCounts: fine, previousCounts: prev } }), T)).includes("dopo_rilascio"));
  const early = evaluateAlerts(facts({ release: { current: "abcdef0", currentCounts: { ...bad, runs: 10 }, previousCounts: prev } }), T);
  assert.ok(!early.some((x) => x.kind === "dopo_rilascio"), "con poche esecuzioni non si decide");
});

test("accordo sotto la soglia del gradino di adesso (gradini 1-2), da 20 esiti della settimana in su", () => {
  assert.equal(currentStepFloor("1_propone"), 0.85);
  assert.equal(currentStepFloor("2_approva_una_persona"), 0.9);
  assert.equal(currentStepFloor("0_ombra"), null);
  assert.equal(currentStepFloor("3_da_solo_con_soglia"), null);
  assert.deepEqual(opened(evaluateAlerts(facts({ week: { outcomes: 40, clean: 34 } }), T)), ["accordo:da_guardare"]);
  assert.deepEqual(opened(evaluateAlerts(facts({ week: { outcomes: 19, clean: 10 } }), T)), [], "con meno di 20 esiti non si dice");
  assert.deepEqual(opened(evaluateAlerts(facts({ step: "3_da_solo_con_soglia", week: { outcomes: 40, clean: 20 } }), T)), [], "ai gradini 3-4 le persone non vedono le uscite");
  assert.deepEqual(opened(evaluateAlerts(facts({ week: { outcomes: 40, clean: 34 } }), T, 0.8)), [], "la soglia di agent.yaml");
});

test("costa più del previsto: il mese oltre il 120 % della stima, o il costo per esecuzione oltre il doppio della media", () => {
  const over = evaluateAlerts(facts({ cost: { monthUsd: 200, estimateMonthlyEur: 100, perRun7: 0.01, perRun4w: 0.01 } }), T).find((x) => x.kind === "costo");
  assert.deepEqual(over, { kind: "costo", judge: null, action: "apri", severity: "da_guardare", facts: { valore: 184, soglia: 120 } });
  assert.deepEqual(opened(evaluateAlerts(facts({ cost: { monthUsd: 10, estimateMonthlyEur: null, perRun7: 0.05, perRun4w: 0.02 } }), T)), ["costo:da_guardare"]);
  assert.deepEqual(opened(evaluateAlerts(facts({ cost: { monthUsd: 10, estimateMonthlyEur: 100, perRun7: 0.03, perRun4w: 0.02 } }), T)), []);
});

test("più lento del solito e la riserva: oltre il doppio del p95; oltre il 10 % con la riserva, si chiude sotto il 5 %", () => {
  assert.deepEqual(opened(evaluateAlerts(facts({ latency: { p95Today: 4500, p95Avg4w: 2000 } }), T)), ["lentezza:da_guardare"]);
  assert.deepEqual(opened(evaluateAlerts(facts({ fallback: { runs: 100, used: 11 } }), T)), ["riserva:da_guardare"]);
  const between = evaluateAlerts(facts({ fallback: { runs: 100, used: 7 } }), T);
  assert.ok(!opened(between).includes("riserva:da_guardare") && !closed(between).includes("riserva"), "fra il 5 e il 10 %: resta com'è");
});

test("le soglie di agent.yaml cambiano solo quelle che dice; un critico ai gradini 3-4 riporta al 2, mai ferma", () => {
  const t = alertThresholdsWith({ errori: 0.1, silenzioMinuti: 90 });
  assert.equal(t.errori, 0.1);
  assert.equal(t.silenzioMinuti, 90);
  assert.equal(t.erroriMinimo, CATALOGUE_ALERT_THRESHOLDS.erroriMinimo);
  assert.deepEqual(opened(evaluateAlerts(facts({ recent: { runs: 50, errors: 4 }, lastHeartbeatAt: minutesAgo(60) }), t)), [], "8 % sotto il 10 %, 60 minuti sotto i 90");
  assert.deepEqual(alertThresholdsWith(null), { ...CATALOGUE_ALERT_THRESHOLDS });
  assert.equal(fallsBack("3_da_solo_con_soglia", "critico"), "2_approva_una_persona");
  assert.equal(fallsBack("4_da_solo", "critico"), "2_approva_una_persona");
  assert.equal(fallsBack("4_da_solo", "da_guardare"), null);
  assert.equal(fallsBack("2_approva_una_persona", "critico"), null);
});

test("(revisione) «Accordo sotto la soglia» con la soglia del gradino di adesso, anche quella di gradini.soglie", () => {
  assert.equal(currentStepFloor("2_approva_una_persona", { "2_approva_una_persona": { ratio: 0.8 } }), 0.8);
  assert.equal(currentStepFloor("1_propone", { "2_approva_una_persona": { ratio: 0.8 } }), 0.85, "solo la soglia del gradino di adesso");
  assert.equal(currentStepFloor("3_da_solo_con_soglia", { "3_da_solo_con_soglia": { ratio: 0.99 } }), null, "ai gradini 3-4 no");
  const f = facts({ week: { outcomes: 40, clean: 34 } });
  assert.deepEqual(opened(evaluateAlerts(f, T, currentStepFloor(f.step, { "2_approva_una_persona": { ratio: 0.8 } }))), []);
});
