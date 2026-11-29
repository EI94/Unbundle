import test from "node:test";
import assert from "node:assert/strict";
import type { FactoryRole } from "../factory/builders.ts";
import {
  EXERCISE_RECIPIENTS,
  JUDGES_CAP_MAX_USD,
  checkAlertClose,
  checkJudgeReview,
  checkJudgesSwitch,
  checkRestart,
  checkStepApproval,
  checkStepChange,
  checkStepDown,
  checkStepRequest,
  checkStop,
  exerciseAbilities,
  pastTrial,
  sideOf,
  storedRolesOf,
  type AgentStateFacts,
  type ExerciseAbilities,
  type ExerciseCaseFacts,
} from "./rules.ts";
import { EXERCISE_REFUSALS } from "./text.ts";

// Chi fa che cosa nell'esercizio (rilascio 8.3a, RILASCIO-8.3-SPEC.md §2.2, §4.2 «Chi vede che cosa» e «Permessi»): la
// matrice dei permessi per ruolo, un gradino alla volta, si scende quando si vuole, Cowork fino al 2, prima il collaudo.

const CASE: ExerciseCaseFacts = { dossierStatus: "collaudo", statusBeforeSuspension: null, boardInTeam: true, readOnly: false };
const ON: AgentStateFacts = { active: true, step: "1_propone", requestedStep: null, stoppedSide: null, version: 3 };
const OFF: AgentStateFacts = { ...ON, active: false, stoppedSide: "team" };
const as = (...roles: FactoryRole[]) => exerciseAbilities(roles, CASE);

type Ability = Exclude<keyof ExerciseAbilities, "approveNeedsNote" | "builder">;
const ABILITIES: readonly Ability[] = ["read", "stop", "restart", "requestStep", "approveStep", "askChange", "stepDown", "closeAlert", "reviewJudgments", "switchJudges"];
const allowed = (a: ExerciseAbilities) => ABILITIES.filter((k) => a[k]);

test("la matrice dei permessi della tabella «Chi vede che cosa», ruolo per ruolo", () => {
  const builder = ["read", "stop", "stepDown", "closeAlert", "reviewJudgments"];
  const expected: Record<FactoryRole, string[]> = {
    // Il responsabile: quello di chi costruisce, più chiedere, riaccendere, i giudici (l'ok solo senza AI Board nel team).
    ls_lead: ["read", "stop", "restart", "requestStep", "stepDown", "closeAlert", "reviewJudgments", "switchJudges"],
    ls_analista: builder,
    ls_sviluppatore: builder,
    // Chi costruisce da fuori: come chi costruisce, mai chiedere, approvare o riaccendere (8.0c).
    builder_esterno: builder,
    // L'AI Board: le misure e la richiesta; approva, chiede una modifica, ferma e scende.
    ai_board: ["read", "stop", "approveStep", "askChange", "stepDown"],
    // Il responsabile del cliente: legge e può fermare.
    owner_cliente: ["read", "stop"],
    // Osservatori e chi approva la privacy: leggono.
    osservatore: ["read"],
    approvatore_privacy: ["read"],
  };
  for (const [role, list] of Object.entries(expected) as [FactoryRole, string[]][]) {
    assert.deepEqual(allowed(as(role)), list, role);
  }
  assert.deepEqual(allowed(exerciseAbilities([], CASE)), [], "chi non è del caso non legge");
  assert.equal(as("builder_esterno").builder, true);
  // «Da fuori» solo senza un ruolo di Lateral Space: il rifiuto «esterno» non va a chi è di Lateral Space.
  assert.equal(as("builder_esterno").external, true);
  assert.equal(as("ls_analista").external, false);
  assert.equal(as("ls_lead", "builder_esterno").external, false);
  assert.equal(as("ai_board").builder, false);
  assert.equal(as("owner_cliente").builder, false);
});

test("l'ok del gradino: l'AI Board; senza AI Board nel team il responsabile, con la nota «chi e quando»", () => {
  const noBoard = exerciseAbilities(["ls_lead"], { ...CASE, boardInTeam: false });
  assert.equal(noBoard.approveStep, true);
  assert.equal(noBoard.approveNeedsNote, true);
  assert.equal(as("ls_lead").approveStep, false, "con l'AI Board nel team decide lei");
  assert.equal(as("ai_board").approveNeedsNote, false);
  assert.equal(as("ai_board", "ls_lead").approveNeedsNote, false, "chi è anche AI Board approva senza nota");
});

test("in sola lettura, o con lo use case chiuso, si legge soltanto", () => {
  for (const facts of [{ ...CASE, readOnly: true }, { ...CASE, dossierStatus: "chiuso" as const }]) {
    const a = exerciseAbilities(["ls_lead", "ai_board"], facts);
    assert.deepEqual(allowed(a), ["read"]);
  }
  assert.equal(exerciseAbilities(["ls_sviluppatore"], { ...CASE, readOnly: true }).builder, true, "chi costruisce vede i dettagli anche in sola lettura");
});

test("il lato: chi costruisce è il team, gli altri il cliente; `builder_esterno` non sta nei ruoli del caso", () => {
  assert.equal(sideOf(["ls_lead"]), "team");
  assert.equal(sideOf(["builder_esterno"]), "team");
  assert.equal(sideOf(["ai_board"]), "cliente");
  assert.equal(sideOf(["owner_cliente"]), "cliente");
  assert.deepEqual(storedRolesOf(["builder_esterno", "ls_analista"]), ["ls_analista"]);
});

test("«Ferma l'agente»: con il perché; già fermo no; chi legge soltanto no", () => {
  assert.deepEqual(checkStop(as("owner_cliente"), ON, "  Risposte   strane  "), { ok: true, value: { note: "Risposte strane" } });
  assert.equal(checkStop(as("osservatore"), ON, "Risposte strane").ok, false);
  const short = checkStop(as("ls_analista"), ON, "no");
  assert.deepEqual(short, { ok: false, code: "nota_obbligatoria", message: EXERCISE_REFUSALS.nota_obbligatoria });
  assert.equal((checkStop(as("ls_analista"), OFF, "Di nuovo") as { code?: string }).code, "gia_fermo");
});

test("«Riaccendi»: solo il responsabile; fermato dal cliente, con l'ok dell'AI Board scritto; sospeso, prima si riprende", () => {
  assert.equal((checkRestart(as("builder_esterno"), OFF, CASE, { why: "Sistemato", boardOk: null }) as { code?: string }).code, "esterno");
  assert.equal((checkRestart(as("ai_board"), OFF, CASE, { why: "Sistemato", boardOk: null }) as { code?: string }).code, "permesso_negato");
  assert.equal((checkRestart(as("ls_analista"), OFF, CASE, { why: "Sistemato", boardOk: null }) as { code?: string }).code, "permesso_negato", "di Lateral Space: non «esterno»");
  assert.equal((checkRestart(as("ls_lead"), ON, CASE, { why: "Sistemato", boardOk: null }) as { code?: string }).code, "gia_acceso");
  assert.equal((checkRestart(as("ls_lead"), OFF, { ...CASE, dossierStatus: "sospeso", statusBeforeSuspension: "collaudo" }, { why: "Sistemato", boardOk: null }) as { code?: string }).code, "caso_sospeso");
  assert.deepEqual(checkRestart(as("ls_lead"), OFF, CASE, { why: "Sistemato il prompt", boardOk: null }), { ok: true, value: { note: "Sistemato il prompt" } });
  const byClient: AgentStateFacts = { ...OFF, stoppedSide: "cliente" };
  assert.equal((checkRestart(as("ls_lead"), byClient, CASE, { why: "Sistemato", boardOk: "ok" }) as { code?: string }).code, "ok_obbligatorio");
  const done = checkRestart(as("ls_lead"), byClient, CASE, { why: "Sistemato", boardOk: "Giulia, oggi alle 10 al telefono" });
  assert.ok(done.ok && done.value.note === "Sistemato · ok dell'AI Board: Giulia, oggi alle 10 al telefono");
});

test("«Chiedi il gradino N»: un gradino alla volta, uno chiesto alla volta, acceso, dal collaudo in poi, Cowork fino al 2", () => {
  const lead = as("ls_lead");
  const ask = (s: AgentStateFacts, f: ExerciseCaseFacts, to: unknown, profile: "codice" | "cowork" | null = null) => checkStepRequest(lead, s, f, { to, why: "Le misure ci sono", profile });
  assert.deepEqual(ask(ON, CASE, "2_approva_una_persona"), { ok: true, value: { to: "2_approva_una_persona", note: "Le misure ci sono" } });
  const code = (c: { ok: boolean; code?: string }) => (c.ok ? "ok" : c.code);
  assert.equal(code(ask(ON, CASE, "3_da_solo_con_soglia")), "un_gradino_alla_volta", "mai due gradini insieme");
  assert.equal(code(ask({ ...ON, requestedStep: "2_approva_una_persona" }, CASE, "2_approva_una_persona")), "un_gradino_alla_volta", "uno chiesto alla volta");
  assert.equal(code(ask(OFF, CASE, "2_approva_una_persona")), "fermo");
  assert.equal(code(ask(ON, CASE, "5_tutto")), "gradino_non_valido");
  assert.equal(code(ask({ ...ON, step: "2_approva_una_persona" }, CASE, "3_da_solo_con_soglia", "cowork")), "cowork");
  assert.equal(code(ask({ ...ON, step: "0_ombra" }, { ...CASE, dossierStatus: "backtest" }, "1_propone")), "prima_il_collaudo");
  assert.equal(code(ask({ ...ON, step: "0_ombra" }, { ...CASE, dossierStatus: "in_sviluppo" }, "1_propone")), "prima_il_collaudo");
  assert.equal(code(ask(ON, { ...CASE, dossierStatus: "sospeso", statusBeforeSuspension: "collaudo" }, "2_approva_una_persona")), "caso_sospeso");
  assert.equal(code(checkStepRequest(as("ai_board"), ON, CASE, { to: "2_approva_una_persona", why: "Le misure", profile: null })), "permesso_negato");
  assert.equal(code(checkStepRequest(as("builder_esterno"), ON, CASE, { to: "2_approva_una_persona", why: "Le misure", profile: null })), "esterno");
  assert.equal(code(checkStepRequest(lead, ON, CASE, { to: "2_approva_una_persona", why: "", profile: null })), "nota_obbligatoria");
});

test("dal collaudo in poi: collaudo, rodaggio, in uso, misura del valore; il sospeso guarda lo stato di prima", () => {
  for (const s of ["collaudo", "stabilizzazione", "in_esercizio", "misura_roi"] as const) assert.equal(pastTrial({ dossierStatus: s, statusBeforeSuspension: null }), true, s);
  for (const s of ["bozza", "raccolta", "pronto_sviluppo", "in_sviluppo", "backtest", "chiuso"] as const) assert.equal(pastTrial({ dossierStatus: s, statusBeforeSuspension: null }), false, s);
  assert.equal(pastTrial({ dossierStatus: "sospeso", statusBeforeSuspension: "stabilizzazione" }), true);
  assert.equal(pastTrial({ dossierStatus: "sospeso", statusBeforeSuspension: "backtest" }), false);
});

test("«Approva il gradino N»: il gradino chiesto, nessun allarme critico aperto; il responsabile senza AI Board con la nota", () => {
  const asked: AgentStateFacts = { ...ON, requestedStep: "2_approva_una_persona" };
  const board = as("ai_board");
  const approve = (a: ExerciseAbilities, s: AgentStateFacts, to: unknown, more: Partial<{ note: unknown; criticalOpen: boolean; profile: "cowork" | null }> = {}) =>
    checkStepApproval(a, s, CASE, { to, note: more.note ?? null, criticalOpen: more.criticalOpen ?? false, profile: more.profile ?? null });
  assert.deepEqual(approve(board, asked, "2_approva_una_persona"), { ok: true, value: { to: "2_approva_una_persona", note: null } });
  const code = (c: { ok: boolean; code?: string }) => (c.ok ? "ok" : c.code);
  assert.equal(code(approve(board, ON, "2_approva_una_persona")), "nessuna_richiesta");
  assert.equal(code(approve(board, asked, "3_da_solo_con_soglia")), "gradino_non_valido", "solo il gradino chiesto");
  assert.equal(code(approve(board, asked, "2_approva_una_persona", { criticalOpen: true })), "allarme_critico");
  assert.equal(code(approve(board, { ...asked, active: false }, "2_approva_una_persona")), "fermo");
  assert.equal(code(approve(as("ls_lead"), asked, "2_approva_una_persona")), "permesso_negato", "con l'AI Board nel team decide lei");
  assert.equal(code(approve(as("ls_analista"), asked, "2_approva_una_persona")), "permesso_negato", "chi costruisce non approva");
  assert.equal(code(approve(as("builder_esterno"), asked, "2_approva_una_persona")), "esterno", "da fuori: il rifiuto dice perché");
  const lead = exerciseAbilities(["ls_lead"], { ...CASE, boardInTeam: false });
  const withoutBoard = (note: unknown) => checkStepApproval(lead, asked, { ...CASE, boardInTeam: false }, { to: "2_approva_una_persona", note, criticalOpen: false, profile: null });
  assert.equal(code(withoutBoard("ok")), "ok_obbligatorio");
  assert.deepEqual(withoutBoard("Marco, AI Board del 12/03"), { ok: true, value: { to: "2_approva_una_persona", note: "Marco, AI Board del 12/03" } });
});

test("«Chiedi una modifica»: l'AI Board, sul gradino chiesto, con la nota", () => {
  const asked: AgentStateFacts = { ...ON, requestedStep: "2_approva_una_persona" };
  assert.deepEqual(checkStepChange(as("ai_board"), asked, { note: "Prima i casi con IVA" }), { ok: true, value: { note: "Prima i casi con IVA" } });
  assert.equal((checkStepChange(as("ai_board"), ON, { note: "Prima i casi" }) as { code?: string }).code, "nessuna_richiesta");
  assert.equal((checkStepChange(as("ls_lead"), asked, { note: "Prima i casi" }) as { code?: string }).code, "permesso_negato");
});

test("«Torna a un gradino più basso»: di quanti gradini si vuole, subito, anche da fermo; mai allo stesso o più su", () => {
  const at3: AgentStateFacts = { ...ON, step: "3_da_solo_con_soglia" };
  for (const to of ["0_ombra", "1_propone", "2_approva_una_persona"]) assert.equal(checkStepDown(as("ai_board"), at3, { to, why: "Meglio così" }).ok, true, to);
  assert.equal(checkStepDown(as("builder_esterno"), { ...at3, active: false }, { to: "1_propone", why: "Meglio così" }).ok, true, "anche da fermo, anche da fuori");
  assert.equal((checkStepDown(as("ai_board"), at3, { to: "3_da_solo_con_soglia", why: "Meglio così" }) as { code?: string }).code, "gradino_non_valido");
  assert.equal((checkStepDown(as("ai_board"), at3, { to: "4_da_solo", why: "Meglio così" }) as { code?: string }).code, "gradino_non_valido");
  assert.equal((checkStepDown(as("owner_cliente"), at3, { to: "1_propone", why: "Meglio così" }) as { code?: string }).code, "permesso_negato");
});

test("chiudere un allarme e rivedere i giudizi: chi costruisce", () => {
  assert.equal(checkAlertClose(as("ls_sviluppatore"), { why: "Era il deploy" }).ok, true);
  assert.equal(checkAlertClose(as("builder_esterno"), { why: "Era il deploy" }).ok, true);
  assert.equal((checkAlertClose(as("ai_board"), { why: "Era il deploy" }) as { code?: string }).code, "permesso_negato");
  assert.deepEqual(checkJudgeReview(as("ls_analista"), { right: false }), { ok: true, value: { agrees: false } });
  assert.equal((checkJudgeReview(as("ls_analista"), { right: "sì" }) as { code?: string }).code, "dati_non_validi");
  assert.equal((checkJudgeReview(as("owner_cliente"), { right: true }) as { code?: string }).code, "permesso_negato");
});

test("i giudici: il responsabile; accesi solo con il tetto del mese e l'ok del titolare; spenti sempre", () => {
  const lead = as("ls_lead");
  assert.deepEqual(checkJudgesSwitch(lead, { on: false, capUsd: null, sample: null, ownerOk: null }), { ok: true, value: { on: false, capUsd: null, sample: null, note: null } });
  assert.deepEqual(checkJudgesSwitch(lead, { on: true, capUsd: "25,5", sample: "0,1", ownerOk: "Titolare, mail del 12/03" }), { ok: true, value: { on: true, capUsd: 25.5, sample: 0.1, note: "Titolare, mail del 12/03" } });
  const code = (c: { ok: boolean; code?: string }) => (c.ok ? "ok" : c.code);
  assert.equal(code(checkJudgesSwitch(lead, { on: true, capUsd: 0, sample: null, ownerOk: "Titolare, mail del 12/03" })), "tetto_non_valido");
  assert.equal(code(checkJudgesSwitch(lead, { on: true, capUsd: JUDGES_CAP_MAX_USD + 1, sample: null, ownerOk: "Titolare, mail del 12/03" })), "tetto_non_valido");
  assert.equal(code(checkJudgesSwitch(lead, { on: true, capUsd: 20, sample: 2, ownerOk: "Titolare, mail del 12/03" })), "campione_non_valido");
  assert.equal(code(checkJudgesSwitch(lead, { on: true, capUsd: 20, sample: null, ownerOk: "ok" })), "ok_obbligatorio");
  assert.equal(code(checkJudgesSwitch(as("ls_analista"), { on: false, capUsd: null, sample: null, ownerOk: null })), "permesso_negato");
});

test("chi riceve che cosa: allarmi e prova a chi costruisce; fermo e gradini al team, all'AI Board e al responsabile del cliente", () => {
  assert.deepEqual([...EXERCISE_RECIPIENTS.allarme], ["ls_lead", "ls_analista", "ls_sviluppatore", "builder_esterno"]);
  assert.deepEqual([...EXERCISE_RECIPIENTS.team], ["ls_lead", "ls_analista", "ls_sviluppatore", "builder_esterno", "ai_board", "owner_cliente"]);
  assert.deepEqual([...EXERCISE_RECIPIENTS.board], ["ai_board"]);
  assert.deepEqual([...EXERCISE_RECIPIENTS.lead], ["ls_lead"]);
  assert.ok(!EXERCISE_RECIPIENTS.team.includes("osservatore"), "gli osservatori leggono, non ricevono");
});

test("(revisione) niente indirizzi web né e-mail nelle note, anche senza https; la nota del riacceso sta nella colonna", () => {
  const code = (c: { ok: boolean; code?: string }) => (c.ok ? "ok" : c.code);
  assert.equal(code(checkStop(as("ls_analista"), ON, "vedi www.esempio.it")), "nota_con_link");
  // (Revisione di sicurezza) Un dominio qualunque, senza https e senza www: mai nell'e-mail al cliente.
  for (const why of ["Riattiva su unbundle-login.nl subito", "Accedi da 1.2.3.4/login", "Scrivi ad aiuto.support"]) assert.equal(code(checkStop(as("ls_analista"), ON, why)), "nota_con_link", why);
  assert.equal(checkStop(as("ls_analista"), ON, "La sig.ra Bianchi, p.es., ha visto prezzi vecchi").ok, true);
  assert.equal(code(checkStepDown(as("ai_board"), { ...ON, step: "2_approva_una_persona" }, { to: "1_propone", why: "esempio.it/modulo" })), "nota_con_link");
  assert.equal(code(checkAlertClose(as("ls_analista"), { why: "chiama mario@esempio.it" })), "nota_con_link");
  assert.equal(code(checkStepChange(as("ai_board"), { ...ON, requestedStep: "2_approva_una_persona" }, { note: "apri bit.ly/x" })), "nota_con_link");
  assert.equal(code(checkRestart(as("ls_lead"), { ...OFF, stoppedSide: "cliente" }, CASE, { why: "Sistemato", boardOk: "Bianca, vedi www.x.it" })), "nota_con_link");
  assert.equal(code(checkJudgesSwitch(as("ls_lead"), { on: true, capUsd: 5, sample: null, ownerOk: "Titolare su esempio.com" })), "nota_con_link");
  assert.equal(code(checkStop(as("ls_analista"), ON, "Prezzi vecchi del listino 2026")), "ok");
  const long = "x".repeat(300);
  const restarted = checkRestart(as("ls_lead"), { ...OFF, stoppedSide: "cliente" }, CASE, { why: long, boardOk: long });
  assert.ok(restarted.ok && restarted.value.note.length === 500, "300 + 300 caratteri: tagliata a 500");
});
