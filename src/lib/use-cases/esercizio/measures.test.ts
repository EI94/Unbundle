import test from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_COUNTS,
  RELEASE_MIN_RUNS,
  judgeAgreesWithOutcome,
  judgeCalibration,
  nextStep,
  readinessSnapshot,
  releaseRegression,
  shownQuality,
  stepReadiness,
  stepThresholdFor,
  trialVerdict,
  weeklyStreak,
  windowNumbers,
  type RunCounts,
  type WeekFacts,
} from "./measures.ts";
import { CATALOGUE_ALERT_THRESHOLDS, TRIAL_MIN_RUNS } from "./vocab.ts";

// Le misure dell'esercizio (rilascio 8.3a, RILASCIO-8.3-SPEC.md §2.2, §2.4): i quattro numeri, le settimane sopra la soglia
// per salire, la taratura dei giudici, la prova al 10 % e il confronto tra due rilasci. Solo conteggi per caso.

const counts = (o: Partial<RunCounts>): RunCounts => ({ ...EMPTY_COUNTS, ...o });
const week = (outcomes: number, clean: number, autoJudged = 0, autoPassed = 0): WeekFacts => ({ outcomes, clean, autoJudged, autoPassed });
const NOW = new Date("2027-03-12T10:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

test("i quattro numeri: gradini 0-2 «senza correzioni» sugli esiti, gradini 3-4 «fatte da solo»; il costo per esecuzione", () => {
  const c = counts({ runs: 200, done: 150, toPerson: 40, errors: 10, outcomes: 50, clean: 46, costSum: 2, costRuns: 100 });
  assert.deepEqual(windowNumbers(c, "2_approva_una_persona"), { runs: 200, quality: 0.92, qualityKind: "senza_correzioni", outcomes: 50, toPerson: 0.2, costPerRunUsd: 0.02 });
  const solo = windowNumbers(c, "3_da_solo_con_soglia");
  assert.equal(solo.qualityKind, "da_solo");
  assert.equal(solo.quality, 0.75);
  assert.deepEqual(windowNumbers(EMPTY_COUNTS, "0_ombra"), { runs: 0, quality: null, qualityKind: "senza_correzioni", outcomes: 0, toPerson: null, costPerRunUsd: null });
});

test("«senza correzioni» si dice solo da 20 esiti in su: con meno sarebbe il voto di poche persone", () => {
  assert.equal(shownQuality(windowNumbers(counts({ runs: 30, outcomes: 19, clean: 19 }), "1_propone")), null);
  assert.equal(shownQuality(windowNumbers(counts({ runs: 30, outcomes: 20, clean: 19 }), "1_propone")), 0.95);
  assert.equal(shownQuality(windowNumbers(counts({ runs: 5, done: 5 }), "4_da_solo")), 1, "«fatte da solo» non dipende dagli esiti");
});

test("le soglie: il catalogo, poi agent.yaml; il gradino dopo, nessuno dopo il 4", () => {
  assert.deepEqual(stepThresholdFor("2_approva_una_persona", undefined), { ratio: 0.9, weeks: 2, minimum: 100, calmWeeks: 0, judgesCalibrated: false });
  assert.deepEqual(stepThresholdFor("3_da_solo_con_soglia", { ratio: 0.97, weeks: 6 }), { ratio: 0.97, weeks: 6, minimum: 200, calmWeeks: 2, judgesCalibrated: true });
  assert.equal(nextStep("0_ombra"), "1_propone");
  assert.equal(nextStep("3_da_solo_con_soglia"), "4_da_solo");
  assert.equal(nextStep("4_da_solo"), null);
});

test("le settimane di fila sopra la soglia, dalla più recente: una sotto, o senza esiti, interrompe la fila", () => {
  assert.equal(weeklyStreak([week(60, 58), week(60, 57), week(60, 50), week(60, 59)], "2_approva_una_persona", 0.9), 2);
  assert.equal(weeklyStreak([week(0, 0), week(60, 58)], "2_approva_una_persona", 0.9), 0, "una settimana senza esiti interrompe");
  // Per il gradino 4 contano i giudici sul lavoro fatto da solo, non gli esiti.
  assert.equal(weeklyStreak([week(0, 0, 100, 98), week(0, 0, 100, 97)], "4_da_solo", 0.97), 2);
});

test("pronto per il gradino 2: due settimane sopra il 90 %, almeno 100 esiti; per il gradino 1 una volta sola sul totale", () => {
  const ready = stepReadiness({ step: "1_propone", weeks: [week(60, 56), week(60, 55)], overrides: {}, lastCriticalAt: null, judgesCalibrated: false, now: NOW });
  assert.equal(ready.to, "2_approva_una_persona");
  assert.equal(ready.weeksAbove, 2);
  assert.equal(ready.total, 120);
  assert.equal(ready.ready, true);
  const few = stepReadiness({ step: "1_propone", weeks: [week(40, 38), week(40, 38)], overrides: {}, lastCriticalAt: null, judgesCalibrated: false, now: NOW });
  assert.equal(few.ready, false, "80 esiti: sotto il minimo");
  const one = stepReadiness({ step: "1_propone", weeks: [week(60, 56), week(60, 50)], overrides: {}, lastCriticalAt: null, judgesCalibrated: false, now: NOW });
  assert.equal(one.ready, false, "una settimana sola sopra la soglia");
  // Dall'ombra: il totale delle settimane guardate, una volta sola.
  const shadow = stepReadiness({ step: "0_ombra", weeks: [week(30, 28), week(40, 34), week(40, 34)], overrides: {}, lastCriticalAt: null, judgesCalibrated: false, now: NOW });
  assert.equal(shadow.to, "1_propone");
  assert.equal(shadow.total, 110);
  assert.equal(Math.round((shadow.now ?? 0) * 1000) / 1000, 0.873);
  assert.equal(shadow.ready, true);
  // agent.yaml cambia la soglia (con una PR).
  const stricter = stepReadiness({ step: "1_propone", weeks: [week(60, 56), week(60, 55)], overrides: { "2_approva_una_persona": { ratio: 0.95 } }, lastCriticalAt: null, judgesCalibrated: false, now: NOW });
  assert.equal(stricter.ready, false);
});

test("pronto per il gradino 3: anche nessun allarme critico da 2 settimane e i giudici tarati", () => {
  const weeks = [week(60, 59), week(60, 59), week(60, 58), week(60, 58)];
  const base = { step: "2_approva_una_persona" as const, weeks, overrides: {}, now: NOW };
  assert.equal(stepReadiness({ ...base, lastCriticalAt: null, judgesCalibrated: true }).ready, true);
  const recent = stepReadiness({ ...base, lastCriticalAt: daysAgo(10), judgesCalibrated: true });
  assert.equal(recent.calm, false);
  assert.equal(recent.ready, false);
  assert.equal(stepReadiness({ ...base, lastCriticalAt: daysAgo(15), judgesCalibrated: true }).ready, true);
  const untuned = stepReadiness({ ...base, lastCriticalAt: null, judgesCalibrated: false });
  assert.equal(untuned.judgesOk, false);
  assert.equal(untuned.ready, false);
  assert.equal(stepReadiness({ ...base, step: "4_da_solo", lastCriticalAt: null, judgesCalibrated: true }).to, null, "al gradino 4 non si sale più");
});

test("la fotografia della richiesta: le misure che vede l'AI Board, arrotondate", () => {
  const r = stepReadiness({ step: "1_propone", weeks: [week(60, 56), week(60, 55)], overrides: {}, lastCriticalAt: null, judgesCalibrated: false, now: NOW });
  const snap = readinessSnapshot(r, windowNumbers(counts({ runs: 300, outcomes: 60, clean: 56 }), "1_propone"));
  assert.deepEqual(snap, { verso: "2_approva_una_persona", soglia: 0.9, settimane: 2, minimo: 100, adesso: 0.933, settimaneSopra: 2, totale: 120, senzaAllarmi: true, giudiciTarati: true, pronto: true, esecuzioni7: 300, qualita7: 0.933 });
});

test("i giudici: «nuovo» sotto i 20 confronti, «tarato» dal 90 % d'accordo, «da tarare» sotto", () => {
  assert.deepEqual(judgeCalibration([]), { state: "nuovo", agreement: null, count: 0 });
  assert.equal(judgeCalibration(Array(19).fill(true)).state, "nuovo");
  assert.deepEqual(judgeCalibration([...Array(18).fill(true), false, false]), { state: "tarato", agreement: 0.9, count: 20 });
  assert.equal(judgeCalibration([...Array(17).fill(true), false, false, false]).state, "da_tarare");
  // Solo gli ultimi 20: un vecchio disaccordo esce dalla finestra.
  assert.equal(judgeCalibration([...Array(20).fill(true), ...Array(10).fill(false)]).state, "tarato");
  // L'accordo con l'esito della persona: passa e accettata (o uguale), oppure boccia e corretta, rifiutata, diversa.
  assert.equal(judgeAgreesWithOutcome(true, "accettata"), true);
  assert.equal(judgeAgreesWithOutcome(true, "uguale"), true);
  assert.equal(judgeAgreesWithOutcome(false, "corretta"), true);
  assert.equal(judgeAgreesWithOutcome(false, "diversa"), true);
  assert.equal(judgeAgreesWithOutcome(true, "rifiutata"), false);
  assert.equal(judgeAgreesWithOutcome(false, "accettata"), false);
});

test("la prova al 10 %: in corso fino a 200 esecuzioni per braccio; conviene se rende uguale e costa almeno il 10 % in meno", () => {
  const arm = (runs: number, clean: number, cost: number, errors = 0) => counts({ runs, outcomes: runs, clean, costSum: cost * runs, costRuns: runs, errors });
  assert.deepEqual(trialVerdict(arm(500, 450, 0.02), arm(TRIAL_MIN_RUNS - 1, 180, 0.01), "1_propone"), { kind: "in_corso", baseRuns: 500, trialRuns: 199 });
  const cheaper = trialVerdict(arm(1000, 900, 0.02), arm(200, 178, 0.015), "1_propone");
  assert.equal(cheaper.kind, "conviene", "1 punto sotto, il 25 % in meno");
  assert.ok("costChange" in cheaper && Math.round((cheaper.costChange ?? 0) * 100) === -25);
  assert.equal(trialVerdict(arm(1000, 900, 0.02), arm(200, 170, 0.01), "1_propone").kind, "non_conviene", "5 punti sotto: no, anche se costa meno");
  assert.equal(trialVerdict(arm(1000, 900, 0.02), arm(200, 180, 0.019), "1_propone").kind, "non_conviene", "uguale ma solo il 5 % in meno");
  assert.equal(trialVerdict(arm(1000, 900, 0.02), arm(200, 190, 0.02), "1_propone").kind, "conviene", "5 punti sopra, senza costare di più");
  assert.equal(trialVerdict(arm(1000, 900, 0.02), arm(200, 190, 0.02, 20), "1_propone").kind, "non_conviene", "più errori: no");
  // Il verdetto è stabile: le stesse misure danno lo stesso verdetto.
  assert.deepEqual(trialVerdict(arm(1000, 900, 0.02), arm(200, 178, 0.015), "1_propone"), cheaper);
});

test("dopo il rilascio: confronta solo con abbastanza esecuzioni; errori, accordo, giudici, costo e tempi peggiori", () => {
  const t = CATALOGUE_ALERT_THRESHOLDS;
  const before = counts({ runs: 400, errors: 4, outcomes: 100, clean: 95, judged: 50, judgedPassed: 49, costSum: 4, costRuns: 400, p95Ms: 2000 });
  assert.deepEqual(releaseRegression(counts({ runs: RELEASE_MIN_RUNS - 1, errors: 10 }), before, t), { ready: false, worse: [] });
  assert.deepEqual(releaseRegression(counts({ runs: 100, errors: 1, outcomes: 30, clean: 29, judged: 25, judgedPassed: 25, costSum: 1, costRuns: 100, p95Ms: 2100 }), before, t), { ready: true, worse: [] });
  const worse = releaseRegression(counts({ runs: 100, errors: 8, outcomes: 30, clean: 24, judged: 25, judgedPassed: 20, costSum: 3, costRuns: 100, p95Ms: 5000 }), before, t);
  assert.deepEqual(worse, { ready: true, worse: ["errori", "accordo", "giudici", "costo", "tempi"] });
  // Errori sopra la soglia ma come prima: non è il rilascio.
  const same = releaseRegression(counts({ runs: 100, errors: 6 }), counts({ runs: 100, errors: 6 }), t);
  assert.deepEqual(same.worse, []);
});

test("(revisione) «adesso X %» solo da 20 esiti (o giudizi) in su: nella misura, nella fotografia della richiesta", () => {
  const few = stepReadiness({ step: "1_propone", weeks: [week(19, 19), week(60, 58)], overrides: {}, lastCriticalAt: null, judgesCalibrated: false, now: NOW });
  assert.equal(few.now, null, "19 esiti nell'ultima settimana");
  const snap = readinessSnapshot(few, windowNumbers(counts({ runs: 40, outcomes: 19, clean: 19 }), "1_propone"));
  assert.deepEqual([snap.adesso, snap.qualita7], [null, null]);
  const shadowFew = stepReadiness({ step: "0_ombra", weeks: [week(5, 5), week(5, 5)], overrides: {}, lastCriticalAt: null, judgesCalibrated: false, now: NOW });
  assert.equal(shadowFew.now, null, "dall'ombra: 10 esiti in tutto");
  const judges = stepReadiness({ step: "3_da_solo_con_soglia", weeks: [week(0, 0, 10, 10)], overrides: {}, lastCriticalAt: null, judgesCalibrated: true, now: NOW });
  assert.equal(judges.now, null, "per il gradino 4: 10 giudizi");
  assert.equal(stepReadiness({ step: "3_da_solo_con_soglia", weeks: [week(0, 0, 20, 20)], overrides: {}, lastCriticalAt: null, judgesCalibrated: true, now: NOW }).now, 1);
});
