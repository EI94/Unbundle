import test from "node:test";
import assert from "node:assert/strict";
import { findHubForbiddenIn } from "../copy-guard.ts";
import { findForbidden } from "../../uc/views/copy-guard.ts";
import { exerciseCliPayload } from "./cli.ts";
import { EMPTY_COUNTS } from "./measures.ts";
import { exerciseAbilities, type ExerciseCaseFacts } from "./rules.ts";
import { AGENT_KEY_TEXT, ALERT_TEXT, EXERCISE_CARD_TEXT, EXERCISE_FACTORY_TEXT, EXERCISE_REFUSALS, EXERCISE_TEXT, STEP_TEXT, exerciseBriefLine } from "./text.ts";
import { AGENT_CHANGING_EVENTS, STEP_REQUIRED_FROM_TEMPLATE, alertLine, alertTodoText, alertValueText, exerciseCliText, exercisePrimary, exerciseView, requestMeasuresLine, templateAtLeast, type ExerciseFacts, type OpenAlert } from "./view.ts";
import type { AgentKeyRow } from "./keys.ts";
import { ALERT_KINDS, type Step } from "./vocab.ts";

// «Esercizio» in dati pronti (rilascio 8.3a, RILASCIO-8.3-SPEC.md §4.2 «Testi»): la riga dello stato, i quattro numeri,
// una sola azione piena secondo lo stato e chi guarda, la coda dei giudizi, la CLI. Mai una persona: lo storico dice il
// lato. Nella dashboard «use case»; ai ruoli del cliente niente gergo.

const NOW = new Date("2027-03-12T10:45:00.000Z");
const FMT = { day: (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`, time: (d: Date) => d.toISOString().slice(11, 16) };
const CASE: ExerciseCaseFacts = { dossierStatus: "stabilizzazione", statusBeforeSuspension: null, boardInTeam: true, readOnly: false };

function facts(o: Partial<ExerciseFacts> = {}): ExerciseFacts {
  return {
    now: NOW,
    dossierId: "99999999-9999-4999-8999-999999999999",
    dossierStatus: "stabilizzazione",
    statusBeforeSuspension: null,
    hasState: true,
    active: true,
    step: "2_approva_una_persona",
    stepSince: new Date("2027-03-01T08:00:00.000Z"),
    requestedStep: null,
    requestedAt: null,
    version: 4,
    stoppedAt: null,
    stoppedSide: null,
    stoppedNote: null,
    judges: { on: false, sample: 0.05, capUsd: null, capNote: null, monthSpendUsd: 0 },
    lastReadAt: new Date("2027-03-12T10:44:00.000Z"),
    lastHeartbeatAt: null,
    readyNotifiedStep: null,
    trialNotified: null,
    boardInTeam: true,
    estimateMonthlyEur: null,
    settings: null,
    hasRuns: true,
    lastRunAt: new Date("2027-03-12T10:40:00.000Z"),
    week: { ...EMPTY_COUNTS, runs: 1240, done: 1000, toPerson: 223, outcomes: 300, clean: 279, costSum: 4.96, costRuns: 1240 },
    steplessWeek: 0,
    weeks: [],
    alerts: [],
    lastCriticalAt: null,
    judgeRows: [],
    review: [],
    trial: null,
    history: [],
    ...o,
  };
}

const alert = (o: Partial<OpenAlert> = {}): OpenAlert => ({
  id: "a1",
  kind: "errori",
  severity: "critico",
  judge: null,
  openedAt: new Date("2027-03-12T10:40:00.000Z"),
  lastSeenAt: NOW,
  occurrences: 1,
  facts: { valore: 0.07, finestra: 50, solito: 0.005 },
  ...o,
});

test("la riga dello stato: acceso con il gradino e gli allarmi; fermo con quando, il lato e la nota; sospeso e chiuso", () => {
  assert.equal(exerciseView(facts(), FMT).stateLine, "Acceso · gradino 2 di 4: una persona approva · nessun allarme");
  assert.equal(exerciseView(facts({ alerts: [alert()] }), FMT).stateLine, "Acceso · gradino 2 di 4: una persona approva · 1 allarme");
  const stopped = exerciseView(facts({ active: false, stoppedAt: new Date("2027-03-12T10:42:00.000Z"), stoppedSide: "cliente", stoppedNote: "Prezzi vecchi" }), FMT);
  assert.equal(stopped.stateLine, "Fermo dal 12/03 alle 10:42, fermato dal cliente: «Prezzi vecchi»");
  assert.equal(stopped.active, false);
  const suspended = exerciseView(facts({ dossierStatus: "sospeso", statusBeforeSuspension: "stabilizzazione", active: false, stoppedAt: new Date("2027-03-11T09:00:00.000Z"), stoppedSide: "unbundle" }), FMT);
  assert.equal(suspended.stateLine, "Fermo dal 11/03 alle 09:00, da Unbundle: lo use case è sospeso");
  assert.equal(suspended.closedOrSuspended, "sospeso");
  assert.equal(exerciseView(facts({ dossierStatus: "chiuso" }), FMT).stateLine, "Fermo: lo use case è chiuso");
  assert.equal(exerciseView(facts({ dossierStatus: "chiuso" }), FMT).active, false, "chiuso: fermo anche se la riga dice acceso");
});

test("le altre righe: il gradino chiesto; l'agente che non legge lo stato da 10 minuti lavora al gradino di riserva", () => {
  const asked = exerciseView(facts({ requestedStep: "3_da_solo_con_soglia", requestedAt: new Date("2027-03-10T09:00:00.000Z") }), FMT);
  assert.equal(asked.requestLine, "Il gradino 3 aspetta l'ok dell'AI Board, chiesto il 10/03.");
  const settings = { commit: "a".repeat(40), templateVersion: null, recipe: null, profile: null, fallbackStep: "1_propone" as Step, targetStep: null, limits: null, stepThresholds: {}, alertThresholds: {}, judges: [], traceBase: null };
  const silent = exerciseView(facts({ lastReadAt: new Date("2027-03-12T10:33:00.000Z"), settings }), FMT);
  assert.equal(silent.notReadingLine, "L'agente non legge lo stato da 12 minuti: lavora al gradino di riserva (1).");
  assert.equal(exerciseView(facts({ lastReadAt: new Date("2027-03-12T10:40:00.000Z") }), FMT).notReadingLine, null);
  assert.equal(exerciseView(facts({ active: false, lastReadAt: new Date("2027-03-12T09:00:00.000Z") }), FMT).notReadingLine, null, "da fermo non si dice");
});

test("si vede con uno stato, una sintesi, o il dossier dal collaudo in poi", () => {
  const none = { hasState: false, hasRuns: false };
  assert.equal(exerciseView(facts({ ...none, dossierStatus: "in_sviluppo" }), FMT).shown, false);
  assert.equal(exerciseView(facts({ ...none, dossierStatus: "collaudo" }), FMT).shown, true);
  assert.equal(exerciseView(facts({ ...none, dossierStatus: "sospeso", statusBeforeSuspension: "collaudo" }), FMT).shown, true);
  assert.equal(exerciseView(facts({ hasState: false, hasRuns: true, dossierStatus: "in_sviluppo" }), FMT).shown, true);
});

test("i numeri: «senza correzioni» da 20 esiti in su; al gradino obiettivo da 14 giorni", () => {
  const v = exerciseView(facts(), FMT);
  assert.equal(v.quality, 0.93);
  assert.equal(exerciseView(facts({ week: { ...EMPTY_COUNTS, runs: 50, outcomes: 10, clean: 10 } }), FMT).quality, null);
  const settings = { commit: "a".repeat(40), templateVersion: null, recipe: null, profile: null, fallbackStep: null, targetStep: "2_approva_una_persona" as Step, limits: null, stepThresholds: {}, alertThresholds: {}, judges: [], traceBase: null };
  assert.equal(exerciseView(facts({ settings, stepSince: new Date("2027-02-20T08:00:00.000Z") }), FMT).atTargetSince?.toISOString(), "2027-02-20T08:00:00.000Z");
  assert.equal(exerciseView(facts({ settings }), FMT).atTargetSince, null, "da 11 giorni: non ancora");
});

test("la coda dei giudizi: al più 5 per giudice a settimana, meno i già rivisti; quelli di tutta l'uscita solo ai gradini 3-4", () => {
  const items = (judge: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${judge}-${i}`, judge, runRef: `run_${judge}_${i}0000`, passed: false, criterion: null, traceUrl: null }));
  const settings = {
    commit: "a".repeat(40),
    templateVersion: null,
    recipe: null,
    profile: null,
    fallbackStep: null,
    targetStep: null,
    limits: null,
    stepThresholds: {},
    alertThresholds: {},
    judges: [
      { key: "fonte", question: "Il prezzo ha la sua fonte?", threshold: 0.95, critical: true, wholeOutput: false },
      { key: "tutto", question: "La risposta va bene?", threshold: 0.9, critical: false, wholeOutput: true },
    ],
    traceBase: null,
  };
  const judgeRows = [{ key: "fonte", judged30: 10, passed30: 9, judged7: 5, passed7: 4, judged28: 10, passed28: 9, comparisons: [], failsSinceClosed: 0, reviewedThisWeek: 2 }];
  const at2 = exerciseView(facts({ settings, judgeRows, review: [...items("fonte", 7), ...items("tutto", 3)] }), FMT);
  assert.deepEqual(at2.review.map((r) => r.judge), ["fonte", "fonte", "fonte"], "5 meno 2 già rivisti; «tutto» si tara dagli esiti");
  const at3 = exerciseView(facts({ step: "3_da_solo_con_soglia", settings, judgeRows, review: [...items("fonte", 7), ...items("tutto", 3)] }), FMT);
  assert.equal(at3.review.filter((r) => r.judge === "tutto").length, 3);
});

test("una sola azione piena, secondo lo stato e chi guarda", () => {
  const v = (o: Partial<ExerciseFacts> = {}) => exerciseView(facts(o), FMT);
  const lead = exerciseAbilities(["ls_lead"], CASE);
  const board = exerciseAbilities(["ai_board"], CASE);
  const builder = exerciseAbilities(["ls_sviluppatore"], CASE);
  const watcher = exerciseAbilities(["osservatore"], CASE);
  const stopped = v({ active: false, stoppedAt: NOW, stoppedSide: "team" });
  assert.deepEqual(exercisePrimary(stopped, lead, true, null), { kind: "riaccendi" });
  assert.equal(exercisePrimary(stopped, builder, true, null), null, "chi costruisce non riaccende");
  assert.equal(exercisePrimary(v({ dossierStatus: "sospeso", statusBeforeSuspension: "stabilizzazione", active: false }), lead, true, null), null, "sospeso: prima si riprende");
  assert.deepEqual(exercisePrimary(v(), board, true, "3_da_solo_con_soglia"), { kind: "approva", step: "3_da_solo_con_soglia" });
  const leadAlone = exerciseAbilities(["ls_lead"], { ...CASE, boardInTeam: false });
  assert.deepEqual(exercisePrimary(v(), leadAlone, false, "3_da_solo_con_soglia"), { kind: "registra_ok", step: "3_da_solo_con_soglia" });
  const weeks = [1, 2, 3, 4].map(() => ({ outcomes: 60, clean: 59, autoJudged: 0, autoPassed: 0 }));
  const judgeRows = [{ key: "fonte", judged30: 10, passed30: 10, judged7: 5, passed7: 5, judged28: 10, passed28: 10, comparisons: Array(20).fill(true), failsSinceClosed: 0, reviewedThisWeek: 0 }];
  assert.deepEqual(exercisePrimary(v({ weeks, judgeRows }), lead, true, null), { kind: "chiedi", step: "3_da_solo_con_soglia" });
  const review = [{ id: "r1", judge: "fonte", runRef: "run_00000001", passed: false, criterion: null, traceUrl: null }];
  assert.deepEqual(exercisePrimary(v({ review }), builder, true, null), { kind: "rivedi", count: 1 });
  assert.equal(exercisePrimary(v({ review }), watcher, true, null), null, "chi legge non ha azioni");
});

test("gli allarmi in una riga: il valore, il solito, da quando; per «Da fare per te» e l'e-mail senza il solito", () => {
  assert.equal(alertLine(alert(), { since: () => "oggi alle 10:40" }), "Errori in aumento · 7 % delle ultime 50 esecuzioni (di solito 0,5 %) · da oggi alle 10:40");
  assert.equal(alertTodoText(alert()), "Errori in aumento: 7 % delle ultime 50 esecuzioni.");
  assert.equal(alertValueText(alert({ kind: "giudice_critico", judge: "fonte", facts: { valore: 1 } })), "«fonte» boccia un'esecuzione");
  assert.equal(alertValueText(alert({ kind: "costo", facts: { valore: 184, soglia: 120 } })), "184 € nel mese (oltre 120 €)");
  assert.equal(alertValueText(alert({ kind: "lentezza", facts: { valore: 4500, solito: 2000 } })), "i tempi più lunghi di oggi 4.500 ms");
  for (const kind of ALERT_KINDS) assert.ok(ALERT_TEXT[kind].length > 0 && alertValueText(alert({ kind, facts: {} })).length > 0, kind);
});

test("la CLI: le righe del §4.2 «Testi: CLI»; mai la chiave, mai una persona; i giudizi da rivedere solo a chi costruisce", () => {
  const settings = {
    commit: "a".repeat(40),
    templateVersion: null,
    recipe: null,
    profile: null,
    fallbackStep: null,
    targetStep: null,
    limits: null,
    stepThresholds: {},
    alertThresholds: {},
    judges: [{ key: "fonte", question: "fonte del prezzo", threshold: 0.95, critical: true, wholeOutput: false }],
    traceBase: null,
  };
  const judgeRows = [{ key: "fonte", judged30: 140, passed30: 137, judged7: 30, passed7: 30, judged28: 120, passed28: 118, comparisons: Array(20).fill(true), failsSinceClosed: 0, reviewedThisWeek: 0 }];
  const weeks = [1, 2, 3].map(() => ({ outcomes: 60, clean: 58, autoJudged: 0, autoPassed: 0 }));
  const review = [{ id: "r1", judge: "fonte", runRef: "run_3f2b0000", passed: false, criterion: "senza_fonte", traceUrl: "https://tracce.example.test/t/1" }];
  const f = facts({ settings, judgeRows, weeks: [{ outcomes: 60, clean: 58, autoJudged: 0, autoPassed: 0 }, ...weeks, { outcomes: 60, clean: 50, autoJudged: 0, autoPassed: 0 }], review, history: [{ id: "e1", kind: "fermato", fromStep: null, toStep: null, side: "cliente", note: "Prezzi vecchi", at: NOW, unread: false, measures: null }] });
  const view = exerciseView(f, FMT);
  const key: AgentKeyRow = { id: "k1", prefix: "ub_run_ab12", createdAt: new Date("2027-01-01T00:00:00.000Z"), expiresAt: new Date("2027-06-30T00:00:00.000Z"), lastUsedAt: NOW, revokedAt: null, revokedReason: null, replacesKeyId: null };
  const forBuilder = exerciseCliPayload("XX-0049", { facts: f, view, abilities: exerciseAbilities(["ls_sviluppatore"], CASE) }, [key], NOW);
  assert.equal(
    forBuilder.testo,
    [
      "XX-0049 · acceso · gradino 2 di 4 (una persona approva) · nessun allarme",
      "Ultimi 7 giorni: 1.240 esecuzioni · senza correzioni 93 % · a una persona 18 % · 0,004 USD l'una",
      "Gradino 3: senza correzioni ≥ 95 % per 4 settimane (adesso 97 %, da 4)",
      "Giudici: fonte del prezzo 98 % (tarato)",
    ].join("\n"),
  );
  assert.deepEqual(forBuilder.chiave, { stato: "usata", prefisso: "ub_run_ab12", scade: "2027-06-30T00:00:00.000Z", ultimoUso: NOW.toISOString() });
  assert.equal(forBuilder.giudici.daRivedere.length, 1);
  assert.deepEqual(forBuilder.storico, [{ cosa: "fermato", da: null, a: null, lato: "cliente", nota: "Prezzi vecchi", quando: NOW.toISOString() }]);
  const forBoard = exerciseCliPayload("XX-0049", { facts: f, view, abilities: exerciseAbilities(["ai_board"], CASE) }, [key], NOW);
  assert.deepEqual(forBoard.giudici.daRivedere, [], "i giudizi da rivedere sono di chi costruisce");
  assert.equal(forBoard.puoi.approvare, true);
  const json = JSON.stringify(forBuilder);
  assert.ok(!/ub_run_[A-Za-z0-9_-]{20,}/.test(json), "mai la chiave");
  assert.ok(!/user_id|userId|email|actor/i.test(json), "mai una persona");
  // La CLI dice «caso».
  const suspended = exerciseView(facts({ dossierStatus: "sospeso", statusBeforeSuspension: "stabilizzazione", active: false, stoppedAt: NOW }), FMT);
  const payload = exerciseCliPayload("XX-0049", { facts: facts({ active: false }), view: suspended, abilities: exerciseAbilities(["ls_lead"], CASE) }, [], NOW);
  assert.equal(payload.stato.riga, "Fermo dal 12/03 alle 10:45, da Unbundle: il caso è sospeso");
  assert.deepEqual(payload.chiave, { stato: "non_collegata" });
});

test("i testi: «use case» nella dashboard, niente parole ritirate; ai ruoli del cliente niente gergo; la card dice solo «Agente fermo»", () => {
  const strings = (value: unknown): string[] => {
    if (typeof value === "string") return [value];
    if (typeof value === "function") {
      try {
        const out = (value as (...a: unknown[]) => unknown)("2_approva_una_persona", "3_da_solo_con_soglia", 0.9, 2, 0.93, 1);
        return typeof out === "string" ? [out] : [];
      } catch {
        return [];
      }
    }
    if (value && typeof value === "object") return Object.values(value).flatMap(strings);
    return [];
  };
  const dashboard = [EXERCISE_TEXT, EXERCISE_FACTORY_TEXT, EXERCISE_REFUSALS, AGENT_KEY_TEXT, EXERCISE_CARD_TEXT, ALERT_TEXT, STEP_TEXT].flatMap(strings);
  assert.ok(dashboard.length > 100, String(dashboard.length));
  assert.deepEqual(findHubForbiddenIn(dashboard, "area").map((m) => `${m.match} in «${m.text}»`), []);
  // Quello che leggono anche le persone del cliente: la riga dello stato, gli allarmi, i gradini, lo storico, le finestre.
  const client = [EXERCISE_TEXT.on("2_approva_una_persona", 1), EXERCISE_TEXT.stoppedSuspended("12/03"), ...Object.values(STEP_TEXT).flatMap(strings), ...Object.values(ALERT_TEXT), ...ALERT_KINDS.map((kind) => alertValueText(alert({ kind, facts: { valore: 0.5, solito: 0.2, soglia: 0.3, finestra: 50, rilascio: "abcdef0", peggio: ["errori"] } }))), ...strings(EXERCISE_TEXT.history), ...strings(EXERCISE_TEXT.dialogs)];
  for (const text of client) assert.deepEqual(findForbidden(text, "cliente").map((m) => m.match), [], text);
  assert.deepEqual(EXERCISE_CARD_TEXT, { stopped: "Agente fermo" });
  // La riga del brief della CLI.
  assert.equal(exerciseBriefLine({ active: true, step: "2_approva_una_persona", openAlerts: ["errori", "poco_lavoro", "errori"] }), "In esercizio: gradino 2 · 3 allarmi aperti (errori, poco lavoro).");
  assert.equal(exerciseBriefLine({ active: false, step: "2_approva_una_persona", openAlerts: [] }), "In esercizio: fermo.");
});

test("(revisione) l'agente non ha mai letto lo stato: la vista lo dice, la CLI pure; «registrato» solo per i cambi che toccano l'agente", () => {
  const never = exerciseView(facts({ lastReadAt: null }), FMT);
  assert.equal(never.notReadYet, true);
  assert.equal(exerciseView(facts(), FMT).notReadYet, false);
  assert.ok(exerciseCliText("XX-0049", never).split("\n").includes(EXERCISE_TEXT.notReadYet));
  assert.ok(!exerciseCliText("XX-0049", exerciseView(facts(), FMT)).includes(EXERCISE_TEXT.notReadYet));
  for (const kind of ["fermato", "riacceso", "approvato", "sceso", "sceso_da_solo", "giudici"] as const) assert.ok(AGENT_CHANGING_EVENTS.has(kind), kind);
  for (const kind of ["chiesto", "modifica", "allarme_chiuso"] as const) assert.ok(!AGENT_CHANGING_EVENTS.has(kind), kind);
  // Nessuna promessa di tempi nei testi del «non ancora letto».
  for (const text of [EXERCISE_TEXT.notReadYet, EXERCISE_TEXT.dialogs.stopBodyUnread, EXERCISE_TEXT.dialogs.restartBodyUnread, EXERCISE_TEXT.dialogs.approveUnread, EXERCISE_TEXT.dialogs.downBodyUnread]) {
    assert.ok(!/entro un minuto|subito|30 secondi/.test(text), text);
  }
  assert.ok(EXERCISE_TEXT.stopToday.includes("AGENT_FACTORY_SPENTO=1") && EXERCISE_TEXT.stopToday.includes("AGENT_FACTORY_INTERRUTTORE_URL"));
  assert.deepEqual(findForbidden(EXERCISE_TEXT.stopTodayClient, "cliente"), [], "ai ruoli del cliente niente gergo");
});

test("(revisione del modello 1.9.0) le sintesi senza gradino di un agente 1.9: la vista le conta, la CLI lo dice; con la 1.6.0 no", () => {
  const settings = (templateVersion: string | null) => ({
    commit: "a".repeat(40),
    templateVersion,
    recipe: null,
    profile: null,
    fallbackStep: null,
    targetStep: null,
    limits: null,
    stepThresholds: {},
    alertThresholds: {},
    judges: [],
    traceBase: null,
  });
  const v19 = exerciseView(facts({ settings: settings("1.9.0"), steplessWeek: 3 }), FMT);
  assert.equal(v19.stepMissing, 3);
  assert.ok(exerciseCliText("XX-0049", v19, { builder: true }).split("\n").includes(EXERCISE_TEXT.stepMissing(3)));
  assert.ok(!exerciseCliText("XX-0049", v19).includes("non dic"), "ai ruoli del cliente no, come nella pagina");
  assert.match(EXERCISE_TEXT.stepMissing(3), /^3 sintesi degli ultimi 7 giorni non dicono il gradino/);
  assert.match(EXERCISE_TEXT.stepMissing(1), /^Una sintesi degli ultimi 7 giorni non dice il gradino/);
  assert.equal(exerciseView(facts({ settings: settings("1.10.2"), steplessWeek: 1 }), FMT).stepMissing, 1, "anche dopo la 1.9");
  // Il modello 1.6.0 non manda il gradino; senza impostazioni da main non si sa; nessuna sintesi senza: niente da dire.
  for (const f of [facts({ settings: settings("1.6.0"), steplessWeek: 5 }), facts({ settings: settings(null), steplessWeek: 5 }), facts({ settings: null, steplessWeek: 5 }), facts({ settings: settings("1.9.0"), steplessWeek: 0 })]) {
    const v = exerciseView(f, FMT);
    assert.equal(v.stepMissing, 0);
    assert.ok(!exerciseCliText("XX-0049", v, { builder: true }).includes("non dic"));
  }
  assert.equal(templateAtLeast("1.9.0", STEP_REQUIRED_FROM_TEMPLATE), true);
  assert.equal(templateAtLeast("1.8.9", STEP_REQUIRED_FROM_TEMPLATE), false);
  assert.equal(templateAtLeast("2.0.0", STEP_REQUIRED_FROM_TEMPLATE), true);
  assert.equal(templateAtLeast("1.9", STEP_REQUIRED_FROM_TEMPLATE), false, "una versione che non si legge");
  assert.equal(templateAtLeast(null, STEP_REQUIRED_FROM_TEMPLATE), false);
  assert.deepEqual(findForbidden(EXERCISE_TEXT.stepMissing(2), "cliente").map((m) => m.match), [], "nessun gergo, anche se la legge chi costruisce");
});

test("(revisione) «Chiedi», «Pronto» e la riga della fabbrica solo con l'agente acceso, nessuna richiesta aperta, dal collaudo in poi", () => {
  const weeks = [1, 2, 3, 4].map(() => ({ outcomes: 60, clean: 59, autoJudged: 0, autoPassed: 0 }));
  const judgeRows = [{ key: "fonte", judged30: 10, passed30: 10, judged7: 5, passed7: 5, judged28: 10, passed28: 10, comparisons: Array(20).fill(true), failsSinceClosed: 0, reviewedThisWeek: 0 }];
  assert.equal(exerciseView(facts({ weeks, judgeRows }), FMT).readyToAsk, true);
  assert.equal(exerciseView(facts({ weeks, judgeRows, dossierStatus: "backtest" }), FMT).readyToAsk, false, "prima del collaudo no");
  assert.equal(exerciseView(facts({ weeks, judgeRows, requestedStep: "3_da_solo_con_soglia", requestedAt: NOW }), FMT).readyToAsk, false, "una richiesta aperta");
  assert.equal(exerciseView(facts({ weeks, judgeRows, active: false, stoppedAt: NOW, stoppedSide: "team" }), FMT).readyToAsk, false, "fermo");
  const lead = exerciseAbilities(["ls_lead"], CASE);
  assert.equal(exercisePrimary(exerciseView(facts({ weeks, judgeRows, dossierStatus: "backtest" }), FMT), lead, true, null), null);
});

test("(revisione) il tetto dei giudici raggiunto si dice; all'AI Board le misure della richiesta, quelle mandate dall'agente", () => {
  assert.equal(exerciseView(facts({ judges: { on: true, sample: 0.05, capUsd: 1, capNote: "ok", monthSpendUsd: 1.2 } }), FMT).judgesCapped, true);
  assert.equal(exerciseView(facts({ judges: { on: true, sample: 0.05, capUsd: 10, capNote: "ok", monthSpendUsd: 1.2 } }), FMT).judgesCapped, false);
  const asked = { id: "e9", kind: "chiesto" as const, fromStep: "2_approva_una_persona" as Step, toStep: "3_da_solo_con_soglia" as Step, side: "team" as const, note: "Misure", at: new Date("2027-03-10T09:00:00.000Z"), unread: false, measures: { adesso: 0.96, soglia: 0.95, settimane: 4, totale: 240 } };
  const v = exerciseView(facts({ requestedStep: "3_da_solo_con_soglia", requestedAt: asked.at, history: [asked] }), FMT);
  assert.ok(v.requestSnapshot);
  assert.equal(requestMeasuresLine(v.requestSnapshot!, "3_da_solo_con_soglia", FMT.day), "Misure alla richiesta del 10/03, mandate dall'agente: senza correzioni 96 % (soglia 95 % per 4 settimane), 240 esiti nel periodo.");
  assert.equal(requestMeasuresLine({ at: asked.at, measures: { adesso: null, soglia: 0.95, settimane: 4, totale: 12 } }, "3_da_solo_con_soglia", FMT.day), "Misure alla richiesta del 10/03, mandate dall'agente: senza correzioni ancora pochi esiti per dirlo (soglia 95 % per 4 settimane), 12 esiti nel periodo.");
  assert.ok(EXERCISE_TEXT.dialogs.approveBody("2_approva_una_persona", null).includes("Le misure le manda l'agente stesso"));
});

test("(revisione) la CLI ai ruoli del cliente: niente prova al 10 % e niente chiave, come la pagina", () => {
  const trial = { role: "lettura", model: "anthropic/claude-haiku-5-5", base: { ...EMPTY_COUNTS, runs: 300 }, arm: { ...EMPTY_COUNTS, runs: 40 }, running: true };
  const f = facts({ trial });
  const view = exerciseView(f, FMT);
  const forClient = exerciseCliPayload("XX-0049", { facts: f, view, abilities: exerciseAbilities(["ai_board"], CASE) }, null, NOW);
  assert.equal(forClient.prova, null);
  assert.equal(forClient.chiave, null);
  const forBuilder = exerciseCliPayload("XX-0049", { facts: f, view, abilities: exerciseAbilities(["ls_sviluppatore"], CASE) }, [], NOW);
  assert.deepEqual(forBuilder.prova, { ruolo: "lettura", modello: "anthropic/claude-haiku-5-5", esito: "in_corso", esecuzioni: 40 });
  assert.deepEqual(forBuilder.chiave, { stato: "non_collegata" });
});
