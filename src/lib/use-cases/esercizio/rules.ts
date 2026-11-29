/**
 * Chi fa che cosa nell'esercizio, e quando (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §2.2, §4.2 «Permessi»;
 * il contratto §6.2). Le stesse regole per la pagina, la CLI e le prove: le scritture le ricontrollano in SQL, nella stessa
 * transazione, per lo stato (versione, gradino chiesto, allarmi critici aperti).
 *
 * - **Leggere** «Esercizio»: chi legge il progetto oggi (team del caso, AI Board, responsabile del cliente, osservatori).
 * - **Fermare:** chi costruisce il caso (anche da fuori), il responsabile, l'AI Board, il responsabile del cliente.
 * - **Riaccendere:** il responsabile del caso; se l'ha fermato il cliente, con l'ok dell'AI Board scritto nella nota.
 * - **Chiedere un gradino in più:** il responsabile. **Dare l'ok:** l'AI Board; se nel team non c'è, il responsabile con la
 *   nota «chi l'ha dato e quando». **Chiedere una modifica:** l'AI Board.
 * - **Scendere:** chi costruisce, il responsabile, l'AI Board. **Chiudere un allarme a mano, rivedere i giudizi:** chi
 *   costruisce. **Accendere i giudici e il tetto:** il responsabile, con l'ok del titolare al tetto.
 * - Chi costruisce da fuori Lateral Space non chiede, non approva e non riaccende (8.0c): approvare resta di Lateral Space
 *   e del cliente.
 * - Si sale di un gradino alla volta, con un gradino chiesto alla volta; si scende quando si vuole, di quanti gradini si
 *   vuole, subito. Oltre il gradino 0 solo dal collaudo in poi; con Claude Cowork al massimo il gradino 2.
 *
 * Modulo puro: import relativi `.ts`.
 */
import { CASE_STATUSES, type CaseRole, type CaseStatus } from "../../uc/vocab.ts";
import { FACTORY_BUILDER_ROLES, LS_BUILDER_ROLES, type FactoryRole } from "../factory/builders.ts";
import { canReadFactory } from "../factory/permissions.ts";
import { hasLink } from "./inputs.ts";
import { EXERCISE_REFUSALS, type ExerciseRefusal } from "./text.ts";
import { COWORK_MAX_STEP, EXERCISE_LIMITS, isStep, stepNumber, type Profile, type Side, type Step } from "./vocab.ts";

export type Check<T = void> = { ok: true; value: T } | { ok: false; code: ExerciseRefusal; message: string };

const yes = <T>(value: T): Check<T> => ({ ok: true, value });
const no = <T = never>(code: ExerciseRefusal): Check<T> => ({ ok: false, code, message: EXERCISE_REFUSALS[code] });

/** La nota dell'ok dell'AI Board scritto dal responsabile (e quella del titolare al tetto): chi l'ha dato e quando. */
export const OK_NOTE_MIN = 10;
/** Il «perché» di un'azione: almeno così. */
export const WHY_MIN = 3;

const builds = (roles: readonly FactoryRole[]) => roles.some((r) => FACTORY_BUILDER_ROLES.includes(r));
const has = (roles: readonly FactoryRole[], role: FactoryRole) => roles.includes(role);

/** Quello che le regole sanno del caso, oltre ai ruoli di chi guarda. */
export interface ExerciseCaseFacts {
  /** Lo stato del dossier (per un caso sospeso, quello di adesso: `sospeso`). */
  dossierStatus: CaseStatus;
  /** Lo stato prima della sospensione, se sospeso. */
  statusBeforeSuspension: CaseStatus | null;
  /** Nel team del caso c'è almeno una persona con il ruolo AI Board. */
  boardInTeam: boolean;
  /** La fabbrica in sola lettura per chi guarda (domini di Lateral Space non configurati, solo osservatore). */
  readOnly: boolean;
}

/** Che cosa può fare chi guarda, per la pagina (i pulsanti) e per le azioni (il primo controllo). */
export interface ExerciseAbilities {
  read: boolean;
  stop: boolean;
  restart: boolean;
  requestStep: boolean;
  approveStep: boolean;
  /** Approva solo con la nota «chi l'ha dato e quando»: il responsabile senza AI Board nel team. */
  approveNeedsNote: boolean;
  askChange: boolean;
  stepDown: boolean;
  closeAlert: boolean;
  reviewJudgments: boolean;
  switchJudges: boolean;
  /** Chi costruisce: vede i dettagli (rilasci, prova al 10 %, la chiave, i giudizi da rivedere). */
  builder: boolean;
  /** Chi costruisce solo da fuori Lateral Space (`builder_esterno` senza un ruolo di Lateral Space): il rifiuto dice perché. */
  external: boolean;
}

const NONE: ExerciseAbilities = Object.freeze({
  read: false,
  stop: false,
  restart: false,
  requestStep: false,
  approveStep: false,
  approveNeedsNote: false,
  askChange: false,
  stepDown: false,
  closeAlert: false,
  reviewJudgments: false,
  switchJudges: false,
  builder: false,
  external: false,
});

/** Lo use case chiuso: si legge soltanto. */
function closed(f: Pick<ExerciseCaseFacts, "dossierStatus">): boolean {
  return f.dossierStatus === "chiuso";
}

/**
 * Le abilità di chi guarda, dai ruoli della fabbrica di adesso (quelli del caso più `builder_esterno` per chi costruisce da
 * fuori) e dai fatti del caso. In sola lettura, o con lo use case chiuso, solo leggere.
 */
export function exerciseAbilities(roles: readonly FactoryRole[], f: ExerciseCaseFacts): ExerciseAbilities {
  if (!canReadFactory(roles)) return NONE;
  const builder = builds(roles);
  const external = roles.includes("builder_esterno") && !roles.some((r) => LS_BUILDER_ROLES.includes(r as CaseRole));
  if (f.readOnly || closed(f)) return { ...NONE, read: true, builder, external };
  const lead = has(roles, "ls_lead");
  const board = has(roles, "ai_board");
  return {
    read: true,
    stop: builder || lead || board || has(roles, "owner_cliente"),
    restart: lead,
    requestStep: lead,
    approveStep: board || (lead && !f.boardInTeam),
    approveNeedsNote: !board && lead && !f.boardInTeam,
    askChange: board,
    stepDown: builder || lead || board,
    closeAlert: builder,
    reviewJudgments: builder,
    switchJudges: lead,
    builder,
    external,
  };
}

/** Il lato di chi agisce: il team (chi costruisce, Lateral Space) o il cliente (AI Board, responsabile del cliente). */
export function sideOf(roles: readonly FactoryRole[]): Side {
  return builds(roles) ? "team" : "cliente";
}

/** (Revisione, sicurezza) Una nota con un indirizzo web o un'e-mail, anche senza `https://`: si rifiuta (va nelle e-mail). */
const linked = (...values: unknown[]) => values.some((v) => typeof v === "string" && hasLink(v));

/** Un testo di una persona (il perché, la nota): una riga, senza spazi in più; null se troppo corto. */
export function cleanNote(value: unknown, min = WHY_MIN, max: number = EXERCISE_LIMITS.note): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length < min) return null;
  return clean.slice(0, max);
}

/** Lo stato del dossier che conta per salire: per un caso sospeso, quello di prima. */
function effective(f: Pick<ExerciseCaseFacts, "dossierStatus" | "statusBeforeSuspension">): CaseStatus {
  return f.dossierStatus === "sospeso" && f.statusBeforeSuspension ? f.statusBeforeSuspension : f.dossierStatus;
}

/** Dal collaudo in poi (collaudo, rodaggio, in uso, misura del valore): si può salire oltre il gradino 0. */
export function pastTrial(f: Pick<ExerciseCaseFacts, "dossierStatus" | "statusBeforeSuspension">): boolean {
  return CASE_STATUSES.indexOf(effective(f)) >= CASE_STATUSES.indexOf("collaudo") && effective(f) !== "sospeso" && effective(f) !== "chiuso";
}

/** Lo stato dell'agente che le regole leggono. */
export interface AgentStateFacts {
  active: boolean;
  step: Step;
  requestedStep: Step | null;
  stoppedSide: Side | null;
  version: number;
}

/** «Ferma l'agente»: con il perché. Già fermo: niente da fare. */
export function checkStop(a: ExerciseAbilities, s: AgentStateFacts, why: unknown): Check<{ note: string }> {
  if (!a.stop) return no("permesso_negato");
  if (linked(why)) return no("nota_con_link");
  const note = cleanNote(why, WHY_MIN, EXERCISE_LIMITS.stopNote);
  if (!note) return no("nota_obbligatoria");
  if (!s.active) return no("gia_fermo");
  return yes({ note });
}

/**
 * «Riaccendi»: solo il responsabile; se l'ha fermato il cliente, con l'ok dell'AI Board nella nota (chi e quando). Un caso
 * sospeso si riprende prima.
 */
export function checkRestart(a: ExerciseAbilities, s: AgentStateFacts, f: ExerciseCaseFacts, input: { why: unknown; boardOk: unknown }): Check<{ note: string }> {
  if (!a.restart) return no(a.external ? "esterno" : "permesso_negato");
  if (linked(input.why, input.boardOk)) return no("nota_con_link");
  if (s.active) return no("gia_acceso");
  if (f.dossierStatus === "sospeso") return no("caso_sospeso");
  if (s.stoppedSide === "cliente") {
    const ok = cleanNote(input.boardOk, OK_NOTE_MIN, EXERCISE_LIMITS.stopNote);
    if (!ok) return no("ok_obbligatorio");
    const why = cleanNote(input.why, 0, EXERCISE_LIMITS.stopNote);
    // La nota intera sta nella colonna dello storico (500 caratteri).
    return yes({ note: (why ? `${why} · ok dell'AI Board: ${ok}` : `Ok dell'AI Board: ${ok}`).slice(0, EXERCISE_LIMITS.note) });
  }
  const note = cleanNote(input.why, WHY_MIN, EXERCISE_LIMITS.stopNote);
  if (!note) return no("nota_obbligatoria");
  return yes({ note });
}

/** Il gradino più alto per il profilo del caso: Cowork al massimo il 2. */
function stepCap(profile: Profile | null): number {
  return profile === "cowork" ? stepNumber(COWORK_MAX_STEP) : 4;
}

/** «Chiedi il gradino N»: il responsabile, un gradino alla volta, uno chiesto alla volta, con il perché. */
export function checkStepRequest(a: ExerciseAbilities, s: AgentStateFacts, f: ExerciseCaseFacts, input: { to: unknown; why: unknown; profile: Profile | null }): Check<{ to: Step; note: string }> {
  if (!a.requestStep) return no(a.external ? "esterno" : "permesso_negato");
  if (linked(input.why)) return no("nota_con_link");
  if (!isStep(input.to)) return no("gradino_non_valido");
  if (!s.active) return no("fermo");
  if (s.requestedStep !== null) return no("un_gradino_alla_volta");
  if (stepNumber(input.to) !== stepNumber(s.step) + 1) return no("un_gradino_alla_volta");
  if (stepNumber(input.to) > stepCap(input.profile)) return no("cowork");
  if (!pastTrial(f)) return no("prima_il_collaudo");
  if (f.dossierStatus === "sospeso") return no("caso_sospeso");
  const note = cleanNote(input.why);
  if (!note) return no("nota_obbligatoria");
  return yes({ to: input.to, note });
}

/**
 * «Approva il gradino N»: l'AI Board, oppure il responsabile con la nota quando nel team non c'è; il gradino deve essere
 * quello chiesto; nessun allarme critico aperto (lo ricontrolla l'SQL).
 */
export function checkStepApproval(
  a: ExerciseAbilities,
  s: AgentStateFacts,
  f: ExerciseCaseFacts,
  input: { to: unknown; note: unknown; criticalOpen: boolean; profile: Profile | null },
): Check<{ to: Step; note: string | null }> {
  if (!a.approveStep) return no(a.external ? "esterno" : "permesso_negato");
  if (linked(input.note)) return no("nota_con_link");
  if (!isStep(input.to)) return no("gradino_non_valido");
  if (s.requestedStep === null) return no("nessuna_richiesta");
  if (s.requestedStep !== input.to) return no("gradino_non_valido");
  if (!s.active) return no("fermo");
  if (f.dossierStatus === "sospeso") return no("caso_sospeso");
  if (input.criticalOpen) return no("allarme_critico");
  if (stepNumber(input.to) > stepCap(input.profile)) return no("cowork");
  if (!pastTrial(f)) return no("prima_il_collaudo");
  if (a.approveNeedsNote) {
    const note = cleanNote(input.note, OK_NOTE_MIN);
    if (!note) return no("ok_obbligatorio");
    return yes({ to: input.to, note });
  }
  return yes({ to: input.to, note: cleanNote(input.note, 1) });
}

/** «Chiedi una modifica» sul gradino chiesto: l'AI Board, con la nota. La richiesta si chiude. */
export function checkStepChange(a: ExerciseAbilities, s: AgentStateFacts, input: { note: unknown }): Check<{ note: string }> {
  if (!a.askChange) return no("permesso_negato");
  if (linked(input.note)) return no("nota_con_link");
  if (s.requestedStep === null) return no("nessuna_richiesta");
  const note = cleanNote(input.note);
  if (!note) return no("nota_obbligatoria");
  return yes({ note });
}

/** «Torna a un gradino più basso»: di quanti gradini si vuole, subito, con il perché. Anche con l'agente fermo. */
export function checkStepDown(a: ExerciseAbilities, s: AgentStateFacts, input: { to: unknown; why: unknown }): Check<{ to: Step; note: string }> {
  if (!a.stepDown) return no("permesso_negato");
  if (linked(input.why)) return no("nota_con_link");
  if (!isStep(input.to) || stepNumber(input.to) >= stepNumber(s.step)) return no("gradino_non_valido");
  const note = cleanNote(input.why);
  if (!note) return no("nota_obbligatoria");
  return yes({ to: input.to, note });
}

/** «Chiudi l'allarme»: chi costruisce, con la nota. */
export function checkAlertClose(a: ExerciseAbilities, input: { why: unknown }): Check<{ note: string }> {
  if (!a.closeAlert) return no("permesso_negato");
  if (linked(input.why)) return no("nota_con_link");
  const note = cleanNote(input.why);
  if (!note) return no("nota_obbligatoria");
  return yes({ note });
}

/** «Ha ragione» o «Ha torto»: chi costruisce. Mai chi rivede (D9). */
export function checkJudgeReview(a: ExerciseAbilities, input: { right: unknown }): Check<{ agrees: boolean }> {
  if (!a.reviewJudgments) return no("permesso_negato");
  if (typeof input.right !== "boolean") return no("dati_non_validi");
  return yes({ agrees: input.right });
}

/** Il tetto dei giudici al mese, in dollari. */
export const JUDGES_CAP_MAX_USD = 10_000;

/**
 * Accendere o spegnere i giudici: il responsabile. Accesi solo con il tetto del mese e l'ok del titolare al tetto (chi e
 * quando, D8): le chiamate vere costano.
 */
export function checkJudgesSwitch(a: ExerciseAbilities, input: { on: unknown; capUsd: unknown; sample: unknown; ownerOk: unknown }): Check<{ on: boolean; capUsd: number | null; sample: number | null; note: string | null }> {
  if (!a.switchJudges) return no("permesso_negato");
  if (linked(input.ownerOk)) return no("nota_con_link");
  if (input.on === false) return yes({ on: false, capUsd: null, sample: null, note: null });
  if (input.on !== true) return no("dati_non_validi");
  const cap = typeof input.capUsd === "string" ? Number(input.capUsd.replace(",", ".")) : input.capUsd;
  if (typeof cap !== "number" || !Number.isFinite(cap) || cap < 1 || cap > JUDGES_CAP_MAX_USD) return no("tetto_non_valido");
  const rawSample = input.sample === undefined || input.sample === null || input.sample === "" ? null : typeof input.sample === "string" ? Number(input.sample.replace(",", ".")) : input.sample;
  if (rawSample !== null && (typeof rawSample !== "number" || !Number.isFinite(rawSample) || rawSample < 0.01 || rawSample > 1)) return no("campione_non_valido");
  const note = cleanNote(input.ownerOk, OK_NOTE_MIN, EXERCISE_LIMITS.stopNote);
  if (!note) return no("ok_obbligatorio");
  return yes({ on: true, capUsd: Math.round(cap * 100) / 100, sample: rawSample === null ? null : Math.round(rawSample * 1000) / 1000, note });
}

/** I ruoli che ricevono le notifiche dell'esercizio (§4.2 «Notifiche ed e-mail»): chi costruisce il caso più i ruoli dati. */
export const EXERCISE_RECIPIENTS = Object.freeze({
  /** Allarme critico: chi costruisce e il responsabile; «da guardare»: chi costruisce (il responsabile costruisce già). */
  allarme: FACTORY_BUILDER_ROLES,
  /** Fermo, riacceso, gradino cambiato: il team del caso, l'AI Board, il responsabile del cliente. */
  team: [...FACTORY_BUILDER_ROLES, "ai_board", "owner_cliente"] as readonly FactoryRole[],
  /** Il gradino chiesto: l'AI Board (o il responsabile, se nel team non c'è). */
  board: ["ai_board"] as readonly FactoryRole[],
  /** Pronto per un gradino, la modifica chiesta: il responsabile. */
  lead: ["ls_lead"] as readonly FactoryRole[],
  /** La prova finita: chi costruisce. */
  builders: FACTORY_BUILDER_ROLES,
});

/** I ruoli del caso (senza `builder_esterno`, che non sta in `uc_case_members`). */
export function storedRolesOf(roles: readonly FactoryRole[]): CaseRole[] {
  return roles.filter((r): r is CaseRole => r !== "builder_esterno");
}
