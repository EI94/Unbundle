/**
 * La scheda guidata (rilascio 3 «Scheda guidata»): le regole della pagina di uno use case per i
 * revisori, fuori dai componenti perché le provi `node --test`.
 *
 * - **Percorso** (`pathOfUseCase`): i passi da Proposto a In uso (o a Diffusa per una best
 *   practice), ognuno fatto, adesso o dopo, con le sole sotto-etichette che la pagina mostra. Un
 *   use case chiuso non ha percorso.
 * - **Prossimo passo** (`nextStepOf`): il riquadro sotto il percorso, con il passo da fare, chi lo
 *   fa («Tocca a …», un team o un ruolo, mai una persona; l'eccezione è «Tocca a te, nel
 *   dossier.» del dossier) e l'azione. Vince la prima regola che vale: C (chiuso), D (realizzato),
 *   E1-E7 (in realizzazione), F1 (best practice approvata), G1-G9 (approvato), H1-H7 (da valutare).
 * - **Impatto** (`impactView`, `paybackText`): la cifra grande in testa alla pagina, con il
 *   costo, le voci di «Benefici e costi» e la frase su quando rientra l'avvio.
 * - **Come cambia il lavoro** (`workFlowLabels`, `limitsSummary`), **pieghe** (`foldSummaries`),
 *   **capitoli e ancore** (`DETAIL_CHAPTERS`, `chapterFromParam`, `detailTargetIds`, `arrivalTarget`) e
 *   i **cinque gruppi** delle richieste (`requestGroupView`). (Rilascio 9b) La piega «Contesto», con
 *   la memoria del cliente che tocca lo use case, sta prima di «Storia», che resta l'ultima.
 * - **Pronto da avviare** (`isReadyToStart`): la regola di G9, una sola per la pagina e per chi
 *   la userà altrove.
 * - (Rilascio 10, §3.4) **La scheda in una colonna**: il percorso in una riga (`compactPathOf`), una
 *   sola cifra del valore (`realizationAccountOf`, D10), «Nota pubblica» in vista solo quando serve
 *   (`publicNoteInView`), gli alias dei capitoli rinominati (`CHAPTER_ALIASES`) e la riga del
 *   contributore sugli use case di altri (`othersDetailsNote`).
 *
 * I contributori non passano mai da qui: la loro scheda resta quella di prima, senza cifre, senza
 * esigenze e senza conteggi. I conteggi sono di esigenze di una scheda, mai di persone. Il nome
 * del team arriva sempre da fuori (`reviewTeamName`): qui nessun nome scritto a mano.
 *
 * Modulo puro: solo import relativi `.ts`, nessun `@/`, nessun componente. Quello che sta nei
 * componenti (la variante di «Realizzazione», `askEntry` della finestra «Chiedi al referente»)
 * arriva già calcolato.
 */
import { CONTEXT_TEXT } from "../context/text.ts";
import { CASE_STATUS_LABEL } from "../uc/case-state.ts";
import type { CaseStatus, SemaforoColor } from "../uc/vocab.ts";
import type { UseCaseRealization } from "../uc/views/realization.ts";
import { REALIZATION_TEXT } from "../uc/views/realization.ts";
import { titleAgent } from "./agents.ts";
import { decisionLayout, decisionNote, dossierSituation, instantOfDay, reopenDestination, type DecisionItem } from "./decision-ui.ts";
import { FIGURE_SEPARATOR, formatDayInYear, formatEuro, formatInteger, lowerFirst, measuredSourceText, shownPerYear, showsZone, valueEurSourceText, valueLongText, zoneText } from "./format.ts";
import { INFO_PROGRESS_TEXT, type InfoProgressView } from "./info-progress.ts";
import {
  NEED_REQUEST_GROUP_TEXT,
  componentFormulaText,
  needAskPieces,
  needRequestGroupView,
  needsCountBar,
  returnsToConfirm,
  type NeedRequestGroup,
  type NeedRequestGroupView,
  type NeedStatus,
  type NeedsCountSummary,
} from "./needs.ts";
import { isPastQuarter, parseQuarter, quarterLabel } from "./quarter.ts";
import type { ReferentGate } from "./referent/contract.ts";
import { companyLabel } from "./referent/labels.ts";
import type { ReferentStateKey } from "./referent/use-case-state.ts";
import type { Phase, SubState, UseCaseKind } from "./types.ts";
import type { CostFigure, ValueFigure } from "./valuation.ts";
import { VALUE_CONFIDENCE_LABELS, type ValueModel, type ValueParams } from "./value-model.ts";
import type { Zone } from "./labels.ts";

// ═══ Testi ═══════════════════════════════════════════════════════════

/** Tutti i testi della scheda guidata. I segnaposto `{x}` li riempie `fill`. */
export const GUIDED_TEXT = Object.freeze({
  toTeam: "Tocca a {nome}.",
  toTeamVowel: "Tocca ad {nome}.",
  /** (Rilascio 6) «Serve info»: chi fa il passo, e il «?». */
  proposerTurn: "Tocca a chi ha proposto.",
  proposerWhy: "La domanda è nella nota pubblica.",
  lateralSpace: "Lateral Space",
  path: Object.freeze({
    ariaLabel: "Percorso dello use case",
    srDone: " (fatto)",
    srNow: " (adesso)",
    steps: Object.freeze({
      proposto: "Proposto",
      valutato: "Valutato",
      approvato: "Approvato",
      informazioni: "Informazioni",
      realizzazione: "Realizzazione",
      in_uso: "In uso",
      diffusa: "Diffusa",
    }),
    byTeam: "dal team",
    later: "più avanti",
    expired: "{trimestre} passato",
    infoDone: "a posto",
    infoCount: "{ricevute} di {totale}",
    infoNone: "nessuna da chiedere",
    toStart: "da avviare",
    unavailable: "non disponibile ora",
    noDossier: "senza pagina di realizzazione",
    toMark: "da segnare",
    inUseSince: "dal {giorno}",
    diffusedOn: "il {giorno}",
    // (Rilascio 10, §3.4) Il percorso in una riga dopo il passo, «Passo 4 di 6 · Informazioni: 2 di 5 arrivate», che si apre sui passi.
    position: "Passo {n} di {totale}",
    infoArrived: "{ricevute} di {totale} arrivate",
    infoArrivedOne: "{ricevute} di 1 arrivata",
    /** Il passo di adesso detto come cosa da fare («Valutazione», non «Valutato»); gli altri restano con la loro etichetta. */
    nowSteps: Object.freeze({
      valutato: "Valutazione",
      approvato: "Approvazione",
      diffusa: "Diffusione",
    }),
    /** «Quando» si sceglie dal percorso aperto (o dal passo «Scegli il trimestre»), non da un riquadro a parte. */
    when: "Quando",
  }),
  box: Object.freeze({
    heading: "Prossimo passo",
    closedHeading: "Fuori dal percorso",
    // C
    closedDecidedOn: "Deciso il {giorno}.",
    reopenToDecide: "Si può riaprire: torna in «Da decidere».",
    reopenBefore: "Si può riaprire: torna alla fase di prima.",
    reopen: "Si può riaprire.",
    staysClosed: "Resta chiuso: ha una realizzazione collegata.",
    // D
    nothingToDo: "Nessun passo da fare",
    inUseSince: "In uso dal {giorno}.",
    diffusedOn: "Diffusa il {giorno}.",
    // E
    carryOn: "Portare avanti la realizzazione",
    unavailable: "Il riepilogo della realizzazione non è disponibile ora.",
    markRealized: "Segnare «In uso»",
    dossierInUse: "La realizzazione dice che l'agente è in uso.",
    markWhenInUse: "Segnare «In uso» quando l'agente lavora",
    decideWhat: "Decidere cosa farne",
    dossierClosed: "La realizzazione è chiusa.",
    // (Rilascio 10, §4) «Tocca a …» solo quando tocca a un'altra persona.
    yourTurn: "Il tuo prossimo passo è nella realizzazione.",
    members: "La seguono le persone della realizzazione.",
    dossierStatus: "Realizzazione {stato}",
    readiness: "{ok} di {richiesti} indispensabili a posto",
    milestone: "prossima tappa {tappa}",
    openDossier: "Apri la realizzazione",
    // F
    spread: "Diffondere la best practice",
    spreadLine: "Quando i colleghi la usano, segnala come diffusa.",
    // G
    verify: "Verificare le risposte arrivate",
    seeAnswers: "Vedi le risposte",
    chase: "Sollecitare chi non ha risposto",
    unansweredOne: "1 informazione senza risposta.",
    unansweredMany: "{n} informazioni senza risposta.",
    seeRequests: "Vedi le richieste",
    laterTitle: "Approvato per più avanti",
    laterLine: "Le informazioni si chiedono quando si sceglie il trimestre.",
    expiredTitle: "Scegliere un nuovo trimestre",
    expiredLine: "Il {trimestre} è finito: il trimestre si sceglie in «Quando».",
    goToWhen: "Vai a «Quando»",
    authorize: "Autorizzare i fornitori",
    askTitle: "Chiedere le informazioni a {azienda}",
    toAskOne: "1 delle {totale} informazioni è ancora da chiedere.",
    toAskMany: "{n} delle {totale} informazioni sono ancora da chiedere.",
    toAskOnly: "L'informazione è ancora da chiedere.",
    ask: "Chiedi al referente",
    wait: "Aspettare le risposte",
    referents: "Tocca ai referenti.",
    waitingSince: "In attesa dal {giorno}",
    reminded: "promemoria inviato",
    remindedAlone: "Promemoria inviato.",
    // (Rilascio 5, §9.6) Il referente dello use case.
    verifyCorrection: "Il referente chiede di correggere lo use case.",
    // (Rilascio 5.1) Su una voce qualunque di «Benefici e costi», non solo sul tempo.
    verifyEstimate: "Il referente ha una stima diversa da quella del team.",
    verifyNoTeam: "Il referente ha dato una stima del tempo.",
    // (Rilascio 5.1) «Non so» su una cifra del team: la stima resta da guardare.
    verifyUnknown: "Il referente non sa rispondere su una stima.",
    // (Rilascio 6) «Il filo con il referente».
    verifyReply: "Il referente ha risposto a un chiarimento.",
    replyTitle: "Rispondere al referente",
    replyLine: "Il referente ha chiesto qualcosa.",
    waitClarification: "Aspettare il chiarimento",
    waitClarificationLine: "Il team ha chiesto un chiarimento al referente.",
    referentSilent: "Il referente non ha risposto.",
    chooseTitle: "Indicare il referente",
    chooseLine: "Il referente conferma lo use case e le stime, poi risponde alle domande.",
    chooseLineNoQuestions: "Il referente conferma lo use case e le stime.",
    chooseButton: "Indica il referente",
    referentTurn: "Tocca al referente.",
    otherTitle: "Chiedere a un'altra persona",
    otherLine: "Il referente non ha queste informazioni: chiedi a un'altra persona.",
    otherButton: "Chiedi a un'altra persona",
    unblock: "Sbloccare le informazioni ferme",
    blockedOne: "1 ferma: si chiede quando si sblocca.",
    blockedMany: "{n} ferme: si chiedono quando si sbloccano.",
    start: "Avviare la realizzazione",
    allIn: "Le informazioni ci sono tutte.",
    noneNeeded: "Da {azienda} non serve nessuna informazione.",
    startButton: "Avvia la realizzazione",
    // H
    readAnswer: "Leggere la risposta e decidere",
    answered: "Chi ha proposto ha risposto.",
    readAnswerLink: "Leggi la risposta",
    waitProposer: "Aspettare la risposta di chi ha proposto",
    proposerTurn: "Tocca a chi ha proposto. La domanda è nella nota pubblica.",
    seePublicNote: "Vedi la nota pubblica",
    resumeOn: "Riprendere la decisione il {giorno}",
    resume: "Riprendere la decisione",
    postponed: "La decisione è rimandata.",
    resumeDue: "La data per riprenderla è passata.",
    decideApprove: "Decidere se approvarlo",
    checkDuplicate: "Controllare se è un doppione e decidere",
    maybeDuplicate: "Potrebbe essere un doppione di {codice}.",
    evaluate: "Valutare e decidere",
  }),
  /**
   * (Rilascio 6, B.1) Il pulsante del passo: un verbo di due o tre parole che fa il passo da dove si
   * è; senza pulsante, le parole dello stato. La spiegazione sta nel «?» accanto.
   */
  cta: Object.freeze({
    why: "Perché questo passo",
    verify: "Verifica le risposte",
    chase: "Sollecita le risposte",
    chaseReferent: "Sollecita il referente",
    quarter: "Scegli il trimestre",
    authorize: "Autorizza i fornitori",
    authorizeWaiting: "Manca l'ok sui fornitori",
    choose: "Indica il referente",
    askReferent: "Chiedi al referente",
    ask: "Chiedi le informazioni",
    other: "Chiedi a un'altra persona",
    waitReferent: "In attesa del referente",
    // (Rilascio 6) «Il filo con il referente».
    reply: "Rispondi al referente",
    waitClarification: "Chiarimento in attesa",
    waitAnswers: "In attesa delle risposte",
    blocked: "Informazioni ferme",
    start: "Avvia la realizzazione",
    ready: "Pronto da avviare",
    unavailable: "Riepilogo non disponibile",
    dossier: "Apri la realizzazione",
    inProgress: "Realizzazione in corso",
    dossierClosed: "Realizzazione chiusa",
    nothing: "Nessun passo da fare",
    waitProposer: "In attesa di chi ha proposto",
    postponedUntil: "Rimandata al {giorno}",
    postponed: "Rimandata",
    closed: "Resta chiuso",
  }),
  impact: Object.freeze({
    // (Rilascio 10, §4, D4) Il capitolo si chiama «Valore»; l'ancora resta `impatto`.
    title: "Valore",
    hoursOne: "ora all'anno",
    hoursMany: "ore all'anno",
    perYear: "all'anno",
    hourly: "a {euro} l'ora",
    upTo: "fino a {euro}",
    pending: "e fino a {euro} da misurare",
    toMeasure: "all'anno, da misurare",
    measureNote: "Entra nel conto quando c'è la misura di oggi.",
    qualitative: "Qualitativo",
    qualitativeNote: "Nessuna cifra: il ritorno è qualitativo.",
    toEstimate: "Da stimare",
    toEstimateNote: "Il valore si stima in «Valutazione del team».",
    estimateLink: "Stima benefici e costi",
    unofficial: "C'è una stima non ufficiale in «Valutazione del team».",
    toConfirm: "Ipotesi da confermare",
    measuredBy: "Si misura con: {indicatore}",
    origin: "Da dove vengono i numeri",
    /** (Rilascio 6, B.1.6) Le voci di «Benefici e costi» con il loro conto, dietro un tocco: una cifra per riga in vista. */
    howCounted: "Come si calcola",
    originBasis: "{voce} · Da dove viene la stima",
    easeValue: "{facilita} su 5",
    params: "Ipotesi di calcolo",
    paramsValue: "{ora} l'ora · {giornata} a giornata",
    // (Rilascio 10, §3.4) «Valore»: la cifra, il costo e il pareggio in una riga; «Modifica» apre «Valutazione del team».
    edit: "Modifica",
    editLabel: "Modifica la valutazione del team",
    costLine: "Costo di realizzazione {costo}",
    /** Una fascia, non un importo: «Costo di realizzazione: da 25.000 a 65.000 € · fascia del team». */
    costBandLine: "Costo di realizzazione: {fascia}",
    breakEven: "pareggio in {mesi}",
    /** (D10) Con la realizzazione avviata la cifra è il conto della realizzazione, non più la stima del team. */
    fromRealization: "dalla realizzazione",
    realizationAccount: "Il conto viene dalla realizzazione.",
    /** (D10) In «Valutazione del team», con il conto della realizzazione in «Valore»: le righe della stima del team, in sola lettura. */
    teamEstimate: "La stima del team",
  }),
  payback: Object.freeze({
    notCovered: "Il valore all'anno non copre il costo all'anno.",
    underMonth: "Pareggio in meno di un mese a regime",
    aboutMonth: "Pareggio in circa un mese a regime",
    aboutMonths: "Pareggio in circa {n} mesi a regime",
    overTwoYears: "Pareggio in più di due anni a regime",
    devDayOne: ", senza contare il giorno di sviluppo",
    devDaysMany: ", senza contare i {n} giorni di sviluppo",
  }),
  work: Object.freeze({
    title: "Come cambia il lavoro",
    today: "Oggi",
    before: "Prima",
    withAgent: "Con {agente}",
    withAnyAgent: "Con l'agente",
    now: "Adesso",
    human: "Decide una persona",
    whoUses: "Chi la usa",
    limits: "Cosa {agente} non fa mai",
    limitsAnyAgent: "Cosa l'agente non fa mai",
    limitOne: "1 limite",
    limitsMany: "{n} limiti",
    toComplete: "da completare",
    readMore: "Leggi tutto",
    readLess: "Mostra meno",
  }),
  folds: Object.freeze({
    valutazione: "Valutazione del team",
    dettagli: "Dettagli",
    realizzazione: "Realizzazione",
    // (Rilascio 9b) Il titolo e la riga della piega stanno con i testi di «Contesto» (`CONTEXT_TEXT.useCase`).
    contesto: CONTEXT_TEXT.useCase.title,
    storia: "Storia",
    estimates: "stime non ufficiali",
    aiSuggestion: "suggerimento AI",
    zone: "zona: {zona}",
    editValuation: "modifica benefici e costi",
    moreFields: " e altri {n}",
    moreFieldsOne: " e un altro",
    toComplete: "da completare",
    notStarted: "non ancora partita",
    dossier: "{stato}",
    dossierReady: "{ok} di {richiesti} a posto",
    startedByLs: "la avvia Lateral Space",
    diffused: "diffusa",
    diffusedOn: "diffusa il {giorno}",
    unavailable: "non disponibile ora",
    lastChange: "ultimo cambiamento il {giorno}",
    noChange: "nessun cambiamento",
  }),
  /**
   * (Rilascio 10, §3.4) La scheda in una colonna: la testata con un solo «⋯» (gruppi «Decisione» e «Scheda»),
   * «Cosa serve · N» in una riga che si apre, e la riga del contributore sugli use case di altri.
   */
  scheda: Object.freeze({
    decisionGroup: "Decisione",
    cardGroup: "Scheda",
    visible: "Visibile in azienda",
    needsCount: "Cosa serve · {n}",
    /** Il titolo della riga senza aperte, senza numero. */
    needsTitle: "Cosa serve",
    /** Nella riga «Cosa serve · N»: le scadenze da fare, come «Scadenze · N» dentro. */
    stepsOne: "1 scadenza",
    stepsMany: "{n} scadenze",
    /** La prima voce di «Aggiungi ▾»: il modulo di un'informazione nuova (o di una scadenza); la seconda è «Collega un'informazione». */
    addNeed: "Nuova informazione",
    othersNote: "Dettagli visibili a chi l'ha proposto e a {team}.",
    othersNoteVowel: "Dettagli visibili a chi l'ha proposto e ad {team}.",
  }),
  // I cinque gruppi delle richieste stanno con le righe di «Cosa serve» (`needs.ts`), che li scrivono.
  requestGroups: NEED_REQUEST_GROUP_TEXT.groups,
  requestNotes: NEED_REQUEST_GROUP_TEXT.notes,
});

const fill = (template: string, values: Readonly<Record<string, string | number>>): string =>
  template.replace(/\{([A-Za-zÀ-ÿ]+)\}/g, (whole, key: string) => (Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : whole));

const DECIMAL = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 });

/**
 * «Tocca ad AI Transformation.», «Tocca a Digital Factory.»: chi fa il prossimo passo, dal nome
 * scelto dal workspace (`reviewTeamName`). «ad» davanti a una a.
 */
export function toTeam(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim();
  return fill(/^[aA]/.test(clean) ? GUIDED_TEXT.toTeamVowel : GUIDED_TEXT.toTeam, { nome: clean });
}

/**
 * (Rilascio 10, §3.4) La scheda del contributore su uno use case di altri: «Dettagli visibili a chi l'ha proposto e ad
 * AI Builder.», con il nome del team del workspace (`reviewTeamName`) e «ad» davanti a una a, come `toTeam`.
 */
export function othersDetailsNote(teamName: string): string {
  const clean = teamName.replace(/\s+/g, " ").trim();
  return fill(/^[aA]/.test(clean) ? GUIDED_TEXT.scheda.othersNoteVowel : GUIDED_TEXT.scheda.othersNote, { team: clean });
}

/** Due pezzi di frase uniti da uno spazio, senza pezzi vuoti. */
function sentence(...parts: Array<string | null | undefined | false>): string {
  return parts.filter((part): part is string => typeof part === "string" && part.trim() !== "").join(" ");
}

// ═══ Lo use case come lo leggono le regole ═══════════════════════════

/** Come è andata la lettura del dossier (`UseCaseDetailResult.dossierRead`). */
export type GuidedDossierRead = "ok" | "spenta" | "errore";

/** La variante del pannello «Realizzazione» (`realizationVariant` di section-realization.tsx), già calcolata. */
export type GuidedRealizationVariant = "avvia" | "segna" | "lo_avvia_ls" | "riepilogo" | "dossier" | "non_disponibile" | "diffusa" | "fase";

/** Le parti di uno use case che le regole leggono: `UseCaseDetail` e `HubItem` le hanno tutte. */
export interface GuidedItem {
  id: string;
  phase: Phase;
  subState: SubState;
  kind: UseCaseKind;
  phaseLabel: string;
  targetQuarter: string | null;
  reviewBy: string | null;
  waitingSince: string;
  realizedOn: string | null;
  answered?: boolean;
  /** «Possibile doppione di» della scheda; il pannello non lo porta. */
  possibleDuplicateOf?: string | null;
  value: Pick<ValueFigure, "source"> | null;
  dossier: { status: CaseStatus; caseId?: string } | null;
  status?: DecisionItem["status"];
}

/** «Raccolta informazioni» della scheda: la vista con i conteggi (`infoProgressView`). */
export type GuidedInfo = Pick<InfoProgressView, "state" | "received" | "total" | "count" | "receivedNote" | "counts">;

/** Il trimestre approvato vale ancora: c'è, e non è finito (uno che non si legge non è finito). */
function quarterHolds(targetQuarter: string | null, today: string): boolean {
  if (!targetQuarter) return false;
  if (!parseQuarter(targetQuarter)) return true;
  return !isPastQuarter(targetQuarter, instantOfDay(today));
}

/** Il trimestre approvato è finito. */
function quarterExpired(targetQuarter: string | null, today: string): boolean {
  return Boolean(targetQuarter && parseQuarter(targetQuarter) && isPastQuarter(targetQuarter, instantOfDay(today)));
}

/** Il passo «Approvato» è fatto. */
/** (Rilascio 5) Il trimestre di uno use case approvato vale (la piega «Realizzazione» dice il motivo giusto). */
export function quarterHolding(item: Pick<GuidedItem, "phase" | "subState" | "kind" | "targetQuarter">, today: string): boolean {
  return approvedDone(item, today);
}

function approvedDone(item: Pick<GuidedItem, "phase" | "subState" | "kind" | "targetQuarter">, today: string): boolean {
  if (item.phase === "in_realizzazione" || item.phase === "realizzato") return true;
  if (item.phase !== "approvato") return false;
  if (item.kind === "da_diffondere") return true;
  return item.subState === "trimestre" && quarterHolds(item.targetQuarter, today);
}

/**
 * «Pronto da avviare» (G9): uno use case «Da costruire» approvato per un trimestre che non è
 * finito (uno che non si legge vale come non finito), con le informazioni del cliente tutte a
 * posto oppure senza informazioni da chiedere. È la regola del riquadro «Prossimo passo» («Avviare
 * la realizzazione») e del passo «Realizzazione» («da avviare»); chi avvisa Lateral Space che una
 * scheda è pronta deve usare questa, così pagina e avviso dicono la stessa cosa.
 *
 * `info` è lo stato di «Raccolta informazioni» (`deriveInfoProgress` o la sua vista): null senza
 * esigenze del cliente. `today` è il giorno a Roma (`AAAA-MM-GG`).
 */
export function isReadyToStart(
  item: Pick<GuidedItem, "phase" | "subState" | "kind" | "targetQuarter">,
  info: { state: InfoProgressView["state"] } | null,
  today: string,
): boolean {
  if (item.phase !== "approvato" || item.kind !== "da_costruire") return false;
  if (!approvedDone(item, today)) return false;
  return info === null || info.state === "complete";
}

// ═══ Il percorso ═════════════════════════════════════════════════════

export type PathStepKey = keyof typeof GUIDED_TEXT.path.steps;
export type PathStepState = "fatto" | "adesso" | "dopo";

export interface PathStep {
  key: PathStepKey;
  /** Da 1. */
  number: number;
  label: string;
  state: PathStepState;
  /** La riga piccola sotto l'etichetta; null senza. */
  sub: string | null;
  /** `aria-current="step"`: il passo adesso, oppure l'ultimo quando sono tutti fatti. */
  current: boolean;
}

export interface UseCasePathView {
  kind: UseCaseKind;
  steps: PathStep[];
}

export interface PathInput {
  item: Pick<GuidedItem, "phase" | "subState" | "kind" | "targetQuarter" | "realizedOn" | "value" | "dossier">;
  today: string;
  info: Pick<InfoProgressView, "state" | "received" | "total"> | null;
  dossierRead: GuidedDossierRead;
}

const BUILD_STEPS: readonly PathStepKey[] = ["proposto", "valutato", "approvato", "informazioni", "realizzazione", "in_uso"];
const SPREAD_STEPS: readonly PathStepKey[] = ["proposto", "valutato", "approvato", "diffusa"];
const VALUED_SUB_STATES: readonly SubState[] = ["valutata", "rimandata", "da_rivedere"];

function day(value: string | null, today: string): string | null {
  return value ? formatDayInYear(value, instantOfDay(today)) : null;
}

/**
 * Il percorso dello use case: sei passi per «Da costruire» (Proposto, Valutato, Approvato,
 * Informazioni, Realizzazione, In uso), quattro per una best practice (fino a Diffusa); null per
 * uno use case chiuso. Il passo «adesso» è il primo non fatto; quelli prima sono fatti, quelli
 * dopo vengono dopo. Con tutti fatti, l'ultimo è il passo corrente. Un punteggio dell'AI da solo
 * non fa «Valutato».
 */
export function pathOfUseCase({ item, today, info, dossierRead }: PathInput): UseCasePathView | null {
  if (item.phase === "chiuso") return null;
  const t = GUIDED_TEXT.path;
  const approved = approvedDone(item, today);
  const done: Record<PathStepKey, boolean> = {
    proposto: true,
    valutato: item.phase !== "da_valutare" || VALUED_SUB_STATES.includes(item.subState),
    approvato: approved,
    informazioni: item.phase === "in_realizzazione" || item.phase === "realizzato" || (approved && (info === null || info.state === "complete")),
    realizzazione: item.phase === "realizzato" || (item.phase === "in_realizzazione" && dossierSituation(item.dossier) === "in_uso"),
    in_uso: item.phase === "realizzato",
    diffusa: item.phase === "realizzato",
  };
  const keys = item.kind === "da_diffondere" ? SPREAD_STEPS : BUILD_STEPS;
  const firstOpen = keys.findIndex((key) => !done[key]);
  const steps = keys.map((key, index): PathStep => {
    const state: PathStepState = firstOpen === -1 || index < firstOpen ? "fatto" : index === firstOpen ? "adesso" : "dopo";
    return {
      key,
      number: index + 1,
      label: t.steps[key],
      state,
      sub: subLabel(key, state, { item, today, info, dossierRead }),
      current: firstOpen === -1 ? index === keys.length - 1 : index === firstOpen,
    };
  });
  return { kind: item.kind, steps };
}

function subLabel(key: PathStepKey, state: PathStepState, { item, today, info, dossierRead }: PathInput): string | null {
  const t = GUIDED_TEXT.path;
  switch (key) {
    case "proposto":
      return null;
    case "valutato":
      return state === "fatto" && item.value?.source === "team" ? t.byTeam : null;
    case "approvato":
      if (state === "fatto") return item.targetQuarter ? quarterLabel(item.targetQuarter) : null;
      if (state !== "adesso" || item.phase !== "approvato") return null;
      if (item.subState === "piu_avanti") return t.later;
      return quarterExpired(item.targetQuarter, today) ? fill(t.expired, { trimestre: quarterLabel(item.targetQuarter!) }) : null;
    case "informazioni":
      if (item.phase !== "approvato") return null;
      if (info?.state === "complete") return t.infoDone;
      if (info && info.total > 0) return fill(t.infoCount, { ricevute: formatInteger(info.received), totale: formatInteger(info.total) });
      return info === null ? t.infoNone : null;
    case "realizzazione":
      if (state !== "adesso") return null;
      if (item.phase === "approvato") return t.toStart;
      if (item.phase === "in_realizzazione" && dossierRead === "errore") return t.unavailable;
      return item.dossier ? CASE_STATUS_LABEL[item.dossier.status] : t.noDossier;
    case "in_uso":
      if (state === "adesso") return t.toMark;
      if (state === "fatto") {
        const since = day(item.realizedOn, today);
        return since ? fill(t.inUseSince, { giorno: since }) : null;
      }
      return null;
    case "diffusa":
      if (state === "adesso") return t.toMark;
      if (state === "fatto") {
        const on = day(item.realizedOn, today);
        return on ? fill(t.diffusedOn, { giorno: on }) : null;
      }
      return null;
  }
}

/** (Rilascio 10, §3.4) Il percorso in una riga, subito dopo il passo: dove si è e il passo di adesso. */
export interface CompactPath {
  /** «Passo 4 di 6». */
  position: string;
  /** «Informazioni: 2 di 5 arrivate», «Realizzazione: da avviare», «In uso dal 3 nov». */
  now: string;
}

/**
 * La riga compatta del percorso (`pathOfUseCase`), che si apre sui passi: «Passo 4 di 6 · Informazioni: 2 di 5
 * arrivate». Il passo di adesso si dice come cosa da fare («Valutazione», «Approvazione»), con la sua riga piccola
 * dopo i due punti; con tutti i passi fatti, l'ultimo con la sua data («In uso dal 3 nov»). `info` è la raccolta delle
 * informazioni della scheda (la stessa del percorso), per dire quante sono arrivate.
 */
export function compactPathOf(path: UseCasePathView, info: Pick<InfoProgressView, "state" | "received" | "total"> | null): CompactPath {
  const t = GUIDED_TEXT.path;
  const current = path.steps.find((step) => step.current) ?? path.steps[path.steps.length - 1]!;
  const position = fill(t.position, { n: formatInteger(current.number), totale: formatInteger(path.steps.length) });
  if (current.state === "fatto") return { position, now: current.sub ? `${current.label} ${current.sub}` : current.label };
  const label = (t.nowSteps as Readonly<Partial<Record<PathStepKey, string>>>)[current.key] ?? current.label;
  let sub = current.sub;
  if (current.key === "informazioni" && info && info.total > 0 && info.state !== "complete") {
    sub = fill(info.total === 1 ? t.infoArrivedOne : t.infoArrived, { ricevute: formatInteger(info.received), totale: formatInteger(info.total) });
  } else if (current.key === "realizzazione" && sub) {
    // Lo stato della realizzazione («In preparazione») dopo i due punti, in minuscolo.
    sub = lowerFirst(sub);
  }
  return { position, now: sub ? `${label}: ${sub}` : label };
}

// ═══ Il conto della realizzazione (D10) ══════════════════════════════

/** (Rilascio 10, D10) Il conto della realizzazione, che la scheda mostra al posto della stima del team. */
export interface RealizationAccount {
  /** «52.000 €»: il valore all'anno del conto. */
  benefit: string;
  /** Il costo di realizzazione del conto; null se è ancora da calcolare. */
  cost: string | null;
  /** «8 mesi»; null se è ancora da calcolare. */
  breakEven: string | null;
  /** La scheda «Valore» della realizzazione, solo per chi la apre. */
  href: string | null;
}

/**
 * (D10) Una sola cifra del valore: con la realizzazione avviata la scheda mostra il conto della realizzazione, prima la
 * stima del team. Il conto c'è solo per chi legge la realizzazione (`realizationOfUseCase` «avviata», che risponde ai
 * soli revisori, con le cifre che la piega «Realizzazione» mostra già) e quando la realizzazione ha il suo valore
 * all'anno; altrimenti null, e la scheda resta sulla stima del team.
 */
export function realizationAccountOf(realization: UseCaseRealization | null | undefined): RealizationAccount | null {
  if (realization?.state !== "avviata") return null;
  const { figures, href } = realization.dossier;
  if (!figures.benefit) return null;
  return { benefit: figures.benefit, cost: figures.cost, breakEven: figures.breakEven, href: href ? `${href}/valore` : null };
}

// ═══ «Cosa serve · N» ════════════════════════════════════════════════

/** I gruppi della riga «Cosa serve · N»: quelli dei requisiti, quelli senza risposta e le scadenze. */
export type NeedsRowGroup = NeedRequestGroup | "unanswered" | "steps";

/**
 * (Rilascio 10, §3.4) La riga chiusa di «Cosa serve»: il titolo, il numero delle aperte, i gruppi e la barra. La stessa
 * nella scheda e nel pannello.
 */
export interface NeedsRow {
  /** «Cosa serve · 5»; senza aperte «Cosa serve», senza numero. */
  title: string;
  /** Le aperte: requisiti non a posto e scadenze da fare. */
  open: number;
  /** «2 da verificare · 3 in attesa»: i gruppi aperti, prima quello che chiede di agire; senza aperte, «N a posto». */
  pieces: string[];
  /** La barra: un tratto per gruppo, nello stesso ordine, con il colore del suo stato; «a posto» in fondo. */
  bar: Array<{ group: NeedsRowGroup; count: number; tone: SemaforoColor }>;
}

/**
 * La riga «Cosa serve · N» della scheda e del pannello (rilascio 10, §3.4), dai conteggi delle esigenze dello use case
 * (`needsCountSummaryOf`) e da quante richieste chieste sono senza risposta (`InfoProgressView.counts.unanswered`:
 * scadute, o dopo l'ultimo promemoria). Quelle senza risposta escono da «in attesa» (blu) e hanno il loro gruppo,
 * «N senza risposta», rosso, subito dopo «da verificare»: il passo dice di sollecitarle. Le scadenze si dicono
 * «scadenze», come dentro la piega. null senza esigenze.
 */
export function needsRowOf(summary: NeedsCountSummary | null, unanswered = 0): NeedsRow | null {
  if (!summary) return null;
  const silent = Math.min(Math.max(0, Math.floor(unanswered)), summary.counts.waiting);
  const bar: NeedsRow["bar"] = [];
  for (const part of needsCountBar(summary)) {
    if (part.group === "waiting") {
      if (part.count - silent > 0) bar.push({ ...part, count: part.count - silent });
      continue;
    }
    bar.push(part);
    if (part.group === "toVerify" && silent > 0) bar.push({ group: "unanswered", count: silent, tone: "rosso" });
  }
  if (silent > 0 && !bar.some((part) => part.group === "unanswered")) bar.unshift({ group: "unanswered", count: silent, tone: "rosso" });
  const ZERO = { open: 0, toAsk: 0, waiting: 0, toVerify: 0, blocked: 0, done: 0 };
  const t = GUIDED_TEXT.scheda;
  const pieceOf = (part: NeedsRow["bar"][number]): string[] => {
    if (part.group === "unanswered") return [fill(INFO_PROGRESS_TEXT.next.unanswered, { n: formatInteger(part.count) })];
    if (part.group === "steps") return [part.count === 1 ? t.stepsOne : fill(t.stepsMany, { n: formatInteger(part.count) })];
    return needAskPieces({ ...ZERO, [part.group]: part.count });
  };
  const pieces = summary.open > 0 ? bar.filter((part) => part.group !== "done").flatMap(pieceOf) : bar.filter((part) => part.group === "done").flatMap(pieceOf);
  const title = summary.open > 0 ? fill(t.needsCount, { n: formatInteger(summary.open) }) : t.needsTitle;
  return { title, open: summary.open, pieces, bar };
}

// ═══ «Prossimo passo» ════════════════════════════════════════════════

export type NextStepKey =
  | "C"
  | "D1"
  | "D2"
  | "E1"
  | "E2"
  | "E3"
  | "E4"
  | "E5"
  | "E6"
  | "E7"
  | "F1"
  | "G1"
  | "G2"
  | "G3"
  | "G4"
  | "G5"
  | "G6"
  | "G7"
  | "G8"
  | "G9"
  | "H1"
  | "H2"
  | "H3"
  | "H4"
  | "H5"
  | "H6"
  | "H7";

/** L'azione principale del riquadro, oltre ai pulsanti delle decisioni. */
export type NextStepAction =
  /** Il pulsante principale delle decisioni (`decisionLayout`): Approva, Segna come…, Riapri. */
  | { type: "decisione" }
  /** «Chiedi al referente»: apre la finestra. */
  | { type: "chiedi"; label: string }
  /**
   * (Rilascio 5) Il referente: «Scegli il referente» (la finestra di una schermata), «Chiedi al
   * referente» (domande al referente) o «Chiedi a un'altra persona» (la finestra in tre passi).
   * (Rilascio 6) «Chiedi di nuovo» al referente che non ha risposto (`di_nuovo`).
   */
  | { type: "referente"; mode: "scegli" | "chiedi" | "altra" | "di_nuovo"; label: string }
  /** «Apri Impostazioni» (autorizzazione dei fornitori). */
  | { type: "impostazioni"; href: string; label: string }
  /** Un'ancora della pagina («Vedi le risposte» → #cosa-serve). */
  | { type: "vai"; id: string; label: string }
  /** «Avvia la realizzazione». */
  | { type: "avvia"; href: string; label: string }
  /** «Segna come in realizzazione» (sezione Casi d'uso spenta). */
  | { type: "segna_in_realizzazione" }
  /** «Apri il dossier». */
  | { type: "dossier"; href: string; label: string; variant: "default" | "outline" }
  | { type: "none" };

/** (Rilascio 6, B.1) L'icona accanto al verbo del passo: mai da sola, c'è sempre anche la parola. */
export type NextStepIcon =
  | "referente"
  | "chiedi"
  | "verifica"
  | "sollecita"
  | "trimestre"
  | "fornitori"
  | "attesa"
  | "ferme"
  | "avvia"
  | "dossier"
  | "decidi"
  | "fatto"
  | "chiuso"
  /** (Rilascio 6) Rispondere al referente. */
  | "rispondi";

export interface NextStep {
  key: NextStepKey;
  /** «Prossimo passo», oppure «Fuori dal percorso» per uno use case chiuso. */
  heading: string;
  title: string;
  /** La riga sotto il titolo, con «Tocca a …»; vuota quando non c'è niente da dire. */
  line: string;
  /** La riga è il motivo che blocca «Chiedi al referente» (`role="status"`, `data-gate`). */
  gate: ReferentGate["code"] | null;
  /** Un link tranquillo nel testo («Leggi la risposta» → #nota-pubblica). */
  link: { id: string; label: string } | null;
  action: NextStepAction;
  /** Il passo è di chi guarda adesso: solo allora il pulsante principale è pieno. */
  mine: boolean;
  /**
   * I pulsanti delle decisioni: `full` (da valutare: Approva, poi Rimanda, Serve info e Non avviare
   * visibili), `compact` (le decisioni secondarie nel menu «⋯ Altre decisioni»), `none`.
   */
  decisions: "full" | "compact" | "none";
  /** Il pulsante principale delle decisioni si mostra `outline` (il passo non è di chi guarda). */
  primaryOutline: boolean;
  /**
   * (Rilascio 6, B.1) Il verbo del pulsante, due o tre parole («Indica il referente»); senza un pulsante
   * per chi guarda, le parole dello stato («In attesa del referente»), con l'icona.
   */
  cta: string;
  icon: NextStepIcon;
  /** (Rilascio 6, B.1.3) «Tocca al referente.»: chi fa il passo, a schermo solo quando non è chi guarda; null quando non tocca a nessuno. */
  turn: string | null;
  /** (Rilascio 6, B.1) La spiegazione del «?» accanto al pulsante (il titolo e la riga di prima, senza «Tocca a …»); vuota senza niente da dire. */
  why: string;
}

export interface NextStepInput {
  workspaceId: string;
  item: GuidedItem;
  /** Oggi a Roma, `AAAA-MM-GG`. */
  today: string;
  /** Il nome del team che valuta (`reviewTeamName`). */
  teamName: string;
  /** Il nome del workspace (`access.workspace.name`): «Chiedere le informazioni a Rondine». */
  companyName: string | null;
  canDecide: boolean;
  /** Chi gestisce il workspace apre ogni dossier. */
  canOpenAnyDossier: boolean;
  /** «Raccolta informazioni» con i conteggi; null senza esigenze del cliente. */
  info: GuidedInfo | null;
  /** «Chiedi al referente» (`loadUseCaseReferentPanel`); null nel pannello o senza. */
  referents: { available: boolean; canAsk: boolean; gates: readonly ReferentGate[]; requestCount: number } | null;
  /** `askEntry(referents)` della finestra; null senza «Chiedi al referente». */
  askEntry: { canOpen: boolean; gates: readonly ReferentGate[] } | null;
  /**
   * (Rilascio 5, §9.6) Il referente dello use case: lo stato, che cosa aspetta il team, se chi guarda
   * lo può scegliere adesso (niente blocca l'invio), quante domande da chiedere non ha già rifiutato
   * (null nel pannello laterale: niente pulsanti). null: lo use case non ha un referente da scegliere,
   * e ogni passo resta quello del rilascio 4.
   */
  referent?: {
    state: ReferentStateKey;
    review: "correzione" | "stima" | "non_sa" | "risposta" | null;
    canChoose: boolean;
    askableForReferent: number | null;
    /** La stima da verificare è del referente senza una stima del team. */
    noTeamEstimate?: boolean;
    /**
     * (Rilascio 6) La finestra del referente si apre per chi guarda anche con un motivo che blocca solo
     * l'invio (`assignEntry(...).canOpen`: le email spente, l'ok sui fornitori che può dare lui): il
     * pulsante del passo c'è, bordato, e la finestra dice il motivo.
     */
    canOpen?: boolean;
  } | null;
  /** `realizationVariant(...)`; null quando non si conosce (pannello). */
  realizationVariant: GuidedRealizationVariant | null;
  /** Il riepilogo del dossier (`realizationOfUseCase`); null se non letto. */
  realization: UseCaseRealization | null;
  dossierRead: GuidedDossierRead;
  /** Il giorno di «Non avviare», dalla Storia (`closedOnFrom`); null se non si sa. */
  closedOn: Date | string | null;
}

interface StepParts {
  title: string;
  line?: string;
  /** (Rilascio 6) Il verbo del pulsante o le parole dello stato; senza, l'etichetta dell'azione o il titolo. */
  cta?: string;
  icon?: NextStepIcon;
  /** (Rilascio 6) «Tocca a …» (`toTeam`, «Tocca al referente.»); null: non tocca a nessuno. */
  turn?: string | null;
  /** (Rilascio 6) La spiegazione del «?»; senza, la riga. */
  why?: string;
  gate?: ReferentGate["code"] | null;
  link?: { id: string; label: string } | null;
  action?: NextStepAction;
  mine?: boolean;
  decisions?: NextStep["decisions"];
  heading?: string;
}

function step(key: NextStepKey, parts: StepParts): NextStep {
  const mine = parts.mine ?? false;
  const action = parts.action ?? { type: "none" };
  const label = "label" in action ? action.label : null;
  return {
    key,
    heading: parts.heading ?? GUIDED_TEXT.box.heading,
    title: parts.title,
    line: parts.line ?? "",
    gate: parts.gate ?? null,
    link: parts.link ?? null,
    action,
    mine,
    decisions: parts.decisions ?? "compact",
    primaryOutline: !mine,
    cta: parts.cta ?? label ?? parts.title,
    icon: parts.icon ?? "decidi",
    turn: parts.turn ?? null,
    why: parts.why ?? parts.line ?? "",
  };
}

const ANCHOR = Object.freeze({
  decisione: "decisione",
  // (Rilascio 10, §8.2) «Impatto» si chiama «Valore»: l'ancora è `valore`, `impatto` resta come alias.
  valore: "valore",
  cosaE: "cosa-e",
  cosaServe: "cosa-serve",
  richieste: "richieste",
  quando: "quando",
  notaPubblica: "nota-pubblica",
  valutazione: "valutazione",
  dettagli: "dettagli",
  realizzazione: "realizzazione",
  contesto: "contesto",
  storia: "storia",
  referente: "referente",
});

/**
 * Il riquadro «Prossimo passo» (vince la prima regola che vale, vedi l'intestazione del modulo).
 * `mine` dice se il passo è di chi guarda: solo allora il pulsante principale è pieno, e nella
 * pagina ce n'è al massimo uno.
 */
export function nextStepOf(input: NextStepInput): NextStep {
  const { item } = input;
  switch (item.phase) {
    case "chiuso":
      return closedStep(input);
    case "realizzato":
      return realizedStep(input);
    case "in_realizzazione":
      return inRealizationStep(input);
    case "approvato":
      return item.kind === "da_diffondere"
        ? step("F1", {
            title: GUIDED_TEXT.box.spread,
            line: sentence(toTeam(input.teamName), GUIDED_TEXT.box.spreadLine),
            turn: toTeam(input.teamName),
            why: GUIDED_TEXT.box.spreadLine,
            icon: "fatto",
            action: { type: "decisione" },
            mine: true,
          })
        : approvedStep(input);
    case "da_valutare":
      return toDecideStep(input);
  }
}

function closedStep({ item, canDecide, closedOn, today }: NextStepInput): NextStep {
  const t = GUIDED_TEXT.box;
  const title = item.phaseLabel.replace(/^Chiuso · /, "");
  const layout = decisionLayout({ ...item, dossier: item.dossier ? { status: item.dossier.status } : null }, { canDecide });
  const hasButtons = layout.primary !== null || layout.outline.length > 0 || layout.menu.length > 0;
  const decided = item.subState === "non_avviato" && closedOn ? formatDayInYear(closedOn, instantOfDay(today)) : null;
  const destination = reopenDestination({ subState: item.subState, status: item.status ?? null });
  const reopen = !canDecide ? null : !hasButtons ? t.staysClosed : destination === "da_decidere" ? t.reopenToDecide : destination === "fase_di_prima" ? t.reopenBefore : t.reopen;
  const line = sentence(decided ? fill(t.closedDecidedOn, { giorno: decided }) : null, reopen);
  return step("C", {
    heading: t.closedHeading,
    title,
    line,
    // Lo stato in parole: «Resta chiuso» solo per chi decide e non ha niente da premere; agli altri il sotto-stato («Non avviato»).
    cta: hasButtons || !canDecide ? title : GUIDED_TEXT.cta.closed,
    icon: "chiuso",
    action: hasButtons ? { type: "decisione" } : { type: "none" },
    decisions: "full",
  });
}

function realizedStep({ item, today }: NextStepInput): NextStep {
  const t = GUIDED_TEXT.box;
  const on = day(item.realizedOn, today);
  const parts = { title: t.nothingToDo, cta: GUIDED_TEXT.cta.nothing, icon: "fatto" as const };
  if (item.kind === "da_diffondere") return step("D2", { ...parts, line: on ? fill(t.diffusedOn, { giorno: on }) : "" });
  return step("D1", { ...parts, line: on ? fill(t.inUseSince, { giorno: on }) : "" });
}

/** «Dossier in preparazione · 3 di 10 indispensabili a posto»: lo stato e, se c'è, l'avanzamento. */
function dossierLine(statusLabel: string, progress: { ok: number; required: number } | null, milestone?: string | null): string {
  const t = GUIDED_TEXT.box;
  const pieces = [fill(t.dossierStatus, { stato: lowerFirst(statusLabel) })];
  if (progress && progress.required > 0) pieces.push(fill(t.readiness, { ok: formatInteger(progress.ok), richiesti: formatInteger(progress.required) }));
  if (milestone) pieces.push(fill(t.milestone, { tappa: milestone }));
  return `${pieces.join(FIGURE_SEPARATOR)}.`;
}

function inRealizationStep({ workspaceId, item, teamName, canOpenAnyDossier, realizationVariant: variant, realization, dossierRead }: NextStepInput): NextStep {
  const t = GUIDED_TEXT.box;
  const c = GUIDED_TEXT.cta;
  const team = toTeam(teamName);
  if (dossierRead === "errore" || variant === "non_disponibile") return step("E7", { title: t.carryOn, line: t.unavailable, cta: c.unavailable, icon: "dossier", action: { type: "decisione" } });
  const situation = dossierSituation(item.dossier);
  if (situation === "in_uso") return step("E1", { title: t.markRealized, line: sentence(team, t.dossierInUse), turn: team, why: t.dossierInUse, icon: "fatto", action: { type: "decisione" }, mine: true });
  if (situation === "nessuno") return step("E2", { title: t.markWhenInUse, line: team, turn: team, why: t.markWhenInUse, icon: "fatto", action: { type: "decisione" }, mine: true });
  if (situation === "chiuso") return step("E3", { title: t.decideWhat, line: sentence(team, t.dossierClosed), cta: c.dossierClosed, turn: team, why: sentence(`${t.decideWhat}.`, t.dossierClosed), icon: "dossier", action: { type: "decisione" } });
  const dossier = realization?.state === "avviata" ? realization.dossier : null;
  if (variant === "riepilogo" && dossier?.myStep) {
    const progress = dossierLine(dossier.statusLabel, dossier.progress);
    return step("E4", {
      title: dossier.myStep.label,
      line: sentence(t.yourTurn, progress),
      turn: t.yourTurn,
      why: sentence(`${dossier.myStep.label.replace(/[.\s]+$/u, "")}.`, progress),
      icon: "dossier",
      action: { type: "dossier", href: dossier.myStep.href, label: t.openDossier, variant: "default" },
      mine: true,
      decisions: "none",
    });
  }
  if (variant === "riepilogo" && dossier?.href) {
    const progress = dossierLine(dossier.statusLabel, dossier.progress, dossier.nextMilestone);
    return step("E5", {
      title: t.carryOn,
      line: sentence(t.members, progress),
      turn: t.members,
      why: progress,
      icon: "dossier",
      action: { type: "dossier", href: dossier.href, label: t.openDossier, variant: "outline" },
      decisions: "none",
    });
  }
  const status = item.dossier!.status;
  const canOpen = variant === "dossier" && canOpenAnyDossier && Boolean(item.dossier?.caseId);
  const why = sentence(dossierLine(CASE_STATUS_LABEL[status], null), canOpen ? null : REALIZATION_TEXT.membersOnly);
  return step("E6", {
    title: t.carryOn,
    line: sentence(t.members, why),
    cta: canOpen ? t.openDossier : c.inProgress,
    turn: t.members,
    why,
    icon: "dossier",
    action: canOpen
      ? { type: "dossier", href: `/dashboard/${workspaceId}/casi-duso/${item.dossier!.caseId}`, label: t.openDossier, variant: "outline" }
      : { type: "none" },
    decisions: "none",
  });
}

/** «3 delle 10 informazioni sono ancora da chiedere.» */
function toAskSentence(toAsk: number, total: number): string {
  const t = GUIDED_TEXT.box;
  if (total === 1) return t.toAskOnly;
  if (toAsk === 1) return fill(t.toAskOne, { totale: formatInteger(total) });
  return fill(t.toAskMany, { n: formatInteger(toAsk), totale: formatInteger(total) });
}

/** I motivi che nessuno nel workspace può togliere: la riga li dice da soli, senza «Tocca a». */
const SYSTEM_GATES: ReadonlyArray<ReferentGate["code"]> = ["email_non_configurata", "risposte_non_attive"];

/** (Rilascio 6) Il verbo del pulsante del referente, per modo. */
function referentCta(mode: "scegli" | "chiedi" | "altra" | "di_nuovo"): { cta: string; icon: NextStepIcon } {
  const c = GUIDED_TEXT.cta;
  if (mode === "scegli") return { cta: c.choose, icon: "referente" };
  if (mode === "altra") return { cta: c.other, icon: "chiedi" };
  if (mode === "di_nuovo") return { cta: c.chaseReferent, icon: "sollecita" };
  return { cta: c.askReferent, icon: "chiedi" };
}

function approvedStep(input: NextStepInput): NextStep {
  const { workspaceId, item, today, info, referents, askEntry, realizationVariant: variant, realization } = input;
  const t = GUIDED_TEXT.box;
  const c = GUIDED_TEXT.cta;
  const team = toTeam(input.teamName);
  const company = companyLabel(input.companyName);
  const counts = info?.counts ?? null;
  // (Rilascio 5) Il referente: solo per uno use case che ne ha uno da scegliere (null: il rilascio 4).
  const ref = input.referent ?? null;
  const hasReferent = ref !== null && ref.state !== "manca";
  // (Rilascio 6) La finestra del referente si apre anche con un motivo che ferma solo l'invio: il pulsante resta, bordato.
  const opensReferent = (mode: "scegli" | "chiedi" | "altra"): NextStepAction => (referents?.available && ref?.canOpen ? { type: "referente", mode, label: referentCta(mode).cta } : { type: "none" });

  const reviewLine =
    ref?.review === "correzione"
      ? t.verifyCorrection
      : ref?.review === "stima"
        ? ref.noTeamEstimate
          ? t.verifyNoTeam
          : t.verifyEstimate
        : ref?.review === "non_sa"
          ? t.verifyUnknown
          : ref?.review === "risposta"
            ? t.verifyReply
            : null;
  // (Rilascio 6) Il referente ha chiesto qualcosa: prima di tutto, una persona aspetta il team.
  if (ref?.state === "ha_chiesto") {
    return step("G1", {
      title: t.replyTitle,
      line: sentence(team, t.replyLine, reviewLine),
      cta: c.reply,
      icon: "rispondi",
      turn: team,
      why: sentence(t.replyLine, reviewLine),
      action: { type: "vai", id: ANCHOR.referente, label: c.reply },
      mine: true,
    });
  }
  if ((info && counts && counts.toVerify > 0) || reviewLine) {
    const countLine = info && counts && counts.toVerify > 0 ? `${info.receivedNote ? `${info.count} (${info.receivedNote})` : info.count}.` : null;
    return step("G1", {
      title: t.verify,
      line: sentence(team, reviewLine, countLine),
      cta: c.verify,
      icon: "verifica",
      turn: team,
      why: sentence(reviewLine, countLine),
      action: { type: "vai", id: reviewLine ? ANCHOR.referente : ANCHOR.cosaServe, label: t.seeAnswers },
      mine: true,
    });
  }
  if ((counts && counts.unanswered > 0) || ref?.state === "nessuna_risposta") {
    const toRequests = Boolean(referents?.available && referents.requestCount > 0);
    const unanswered = counts && counts.unanswered > 0 ? (counts.unanswered === 1 ? t.unansweredOne : fill(t.unansweredMany, { n: formatInteger(counts.unanswered) })) : t.referentSilent;
    // (Rilascio 6) Il referente non ha risposto: «Sollecita il referente» apre «Chiedi di nuovo», se la finestra si apre.
    const again = ref?.state === "nessuna_risposta" && !(counts && counts.unanswered > 0) && referents?.available && ref.canOpen;
    return step("G2", {
      title: t.chase,
      line: sentence(team, unanswered),
      cta: ref?.state === "nessuna_risposta" ? c.chaseReferent : c.chase,
      icon: "sollecita",
      turn: team,
      why: unanswered,
      action: again
        ? { type: "referente", mode: "di_nuovo", label: c.chaseReferent }
        : { type: "vai", id: ref?.state === "nessuna_risposta" ? ANCHOR.referente : toRequests ? ANCHOR.richieste : ANCHOR.cosaServe, label: t.seeRequests },
      mine: true,
    });
  }
  if (ref?.state === "manca" && !isReadyToStart(item, info, today)) {
    const gate = referents?.available ? (referents.gates.find((g) => g.code !== "nessuna_domanda") ?? null) : null;
    if (gate?.code === "sub_responsabili_mancanti") {
      return step("G4", {
        title: t.authorize,
        line: gate.message,
        gate: gate.code,
        cta: gate.canDeclare ? c.authorize : c.authorizeWaiting,
        icon: "fornitori",
        turn: gate.canDeclare ? null : toTeam(company),
        why: gate.message,
        action: gate.canDeclare ? { type: "impostazioni", href: gate.settingsHref, label: gate.linkLabel } : { type: "none" },
        mine: gate.canDeclare,
      });
    }
    const toAsk = counts?.toAsk ?? 0;
    const line = toAsk > 0 ? t.chooseLine : t.chooseLineNoQuestions;
    const choose = { cta: c.choose, icon: "referente" as const };
    if (ref.canChoose && !gate) return step("G5", { title: t.chooseTitle, line: sentence(team, line), ...choose, turn: team, why: line, action: { type: "referente", mode: "scegli", label: t.chooseButton }, mine: true });
    if (!gate) return step("G6", { title: t.chooseTitle, line: sentence(team, line), ...choose, turn: team, why: line, action: opensReferent("scegli") });
    const system = SYSTEM_GATES.includes(gate.code);
    return step("G6", { title: t.chooseTitle, line: system ? gate.message : sentence(team, gate.message), gate: gate.code, ...choose, turn: system ? null : team, why: line, action: opensReferent("scegli") });
  }
  if (!approvedDone(item, today)) {
    const later = item.subState === "piu_avanti" || !item.targetQuarter;
    const why = later ? t.laterLine : fill(t.expiredLine, { trimestre: quarterLabel(item.targetQuarter!) });
    return step("G3", {
      title: later ? t.laterTitle : t.expiredTitle,
      line: sentence(team, why),
      cta: c.quarter,
      icon: "trimestre",
      turn: later ? null : team,
      why: later ? sentence(`${t.laterTitle}.`, why) : why,
      // (Rilascio 6) «Scegli il trimestre» porta a «Quando»; pieno solo quando il trimestre è finito.
      action: { type: "vai", id: ANCHOR.quando, label: c.quarter },
      mine: !later && input.canDecide,
    });
  }
  if (isReadyToStart(item, info, today)) {
    const why = info === null ? fill(t.noneNeeded, { azienda: company }) : t.allIn;
    const lsTurn = toTeam(GUIDED_TEXT.lateralSpace);
    if (variant === "non_disponibile") return step("G9", { title: t.start, line: t.unavailable, cta: c.unavailable, icon: "avvia", why: t.unavailable });
    const parts = { title: t.start, line: sentence(lsTurn, why), turn: lsTurn, why, icon: "avvia" as const };
    if (variant === "avvia") {
      const startHref = realization?.state === "da_avviare" ? realization.startHref : null;
      return step("G9", {
        ...parts,
        cta: c.start,
        action: { type: "avvia", href: startHref ?? `/dashboard/${workspaceId}/casi-duso/nuovo?useCaseId=${item.id}`, label: t.startButton },
        mine: true,
      });
    }
    if (variant === "segna") return step("G9", { ...parts, cta: c.start, action: { type: "segna_in_realizzazione" }, mine: true });
    return step("G9", { ...parts, cta: c.ready });
  }
  // (Rilascio 6) Il team ha chiesto un chiarimento: tocca al referente, nessun pulsante.
  if (ref?.state === "chiarimento") {
    return step("G7", { title: t.waitClarification, line: sentence(t.referentTurn, t.waitClarificationLine), cta: c.waitClarification, icon: "attesa", turn: t.referentTurn, why: t.waitClarificationLine });
  }
  if (ref?.state === "in_attesa") {
    const tail = waitingTail(counts, today);
    return step("G7", { title: t.wait, line: sentence(t.referentTurn, tail), cta: c.waitReferent, icon: "attesa", turn: t.referentTurn, why: tail ?? "" });
  }
  const askTitle = fill(t.askTitle, { azienda: company });
  if (counts && info && counts.toAsk > 0) {
    const firstGate = referents?.available ? (referents.gates[0] ?? null) : null;
    if (firstGate?.code === "sub_responsabili_mancanti") {
      return step("G4", {
        title: t.authorize,
        line: firstGate.message,
        gate: firstGate.code,
        cta: firstGate.canDeclare ? c.authorize : c.authorizeWaiting,
        icon: "fornitori",
        turn: firstGate.canDeclare ? null : toTeam(company),
        why: firstGate.message,
        action: firstGate.canDeclare ? { type: "impostazioni", href: firstGate.settingsHref, label: firstGate.linkLabel } : { type: "none" },
        mine: firstGate.canDeclare,
      });
    }
    const asks = toAskSentence(counts.toAsk, info.total);
    if (referents?.available && referents.canAsk && askEntry?.canOpen) {
      if (hasReferent && ref.askableForReferent !== null) {
        if (ref.askableForReferent > 0) return step("G5", { title: askTitle, line: sentence(team, asks), ...referentCta("chiedi"), turn: team, why: asks, action: { type: "referente", mode: "chiedi", label: t.ask }, mine: true });
        return step("G5", { title: t.otherTitle, line: sentence(team, t.otherLine), ...referentCta("altra"), turn: team, why: t.otherLine, action: { type: "referente", mode: "altra", label: t.otherButton }, mine: true });
      }
      return step("G5", { title: askTitle, line: sentence(team, asks), cta: c.ask, icon: "chiedi", turn: team, why: asks, action: { type: "chiedi", label: t.ask }, mine: true });
    }
    const gate = referents?.available ? (askEntry?.gates[0] ?? referents.gates[0] ?? null) : null;
    // (Rilascio 5) Il referente non ha queste informazioni: il titolo dice a chi chiedere, la riga il motivo che blocca.
    const other = hasReferent && ref.askableForReferent === 0;
    const gateTitle = other ? t.otherTitle : askTitle;
    // (Rilascio 6) Con un referente, la sua finestra si apre anche quando un motivo ferma solo l'invio.
    const mode = other ? "altra" : "chiedi";
    const gated = { ...(hasReferent && ref.askableForReferent !== null ? referentCta(mode) : { cta: c.ask, icon: "chiedi" as const }), why: other ? t.otherLine : asks, action: hasReferent && ref.askableForReferent !== null ? opensReferent(mode) : ({ type: "none" } as const) };
    if (!gate) return step("G6", { title: gateTitle, line: sentence(team, asks), turn: team, ...gated });
    const system = SYSTEM_GATES.includes(gate.code);
    return step("G6", { title: gateTitle, line: system ? gate.message : sentence(team, gate.message), gate: gate.code, turn: system ? null : team, ...gated });
  }
  if (counts && counts.waiting > 0) {
    const tail = waitingTail(counts, today);
    return step("G7", { title: t.wait, line: sentence(t.referents, tail), cta: c.waitAnswers, icon: "attesa", turn: t.referents, why: tail ?? "" });
  }
  if (counts && counts.blockedCount > 0) {
    const why = counts.blockedCount === 1 ? t.blockedOne : fill(t.blockedMany, { n: formatInteger(counts.blockedCount) });
    return step("G8", { title: t.unblock, line: sentence(team, why), cta: c.blocked, icon: "ferme", turn: team, why });
  }
  // Non succede: una raccolta non completa ha sempre qualcosa da chiedere, da aspettare o fermo.
  return step("G7", { title: t.wait, line: t.referents, cta: c.waitAnswers, icon: "attesa", turn: t.referents, why: "" });
}

/** «In attesa dal 3 nov, promemoria inviato.» (o solo «Promemoria inviato.»), oppure null. */
function waitingTail(counts: GuidedInfo["counts"] | null, today: string): string | null {
  const t = GUIDED_TEXT.box;
  if (!counts) return null;
  const since = counts.since ? day(counts.since, today) : null;
  return since ? `${fill(t.waitingSince, { giorno: since })}${counts.reminded ? `, ${t.reminded}` : ""}.` : counts.reminded ? t.remindedAlone : null;
}

function toDecideStep({ item, today, teamName }: NextStepInput): NextStep {
  const t = GUIDED_TEXT.box;
  const c = GUIDED_TEXT.cta;
  const team = toTeam(teamName);
  const note = decisionNote({ phase: item.phase, subState: item.subState, waitingSince: item.waitingSince }, today);
  const noteSentence = note ? `${note}.` : null;
  // (Rilascio 6, B.1.7) «Approva» in vista, le altre decisioni nel menu «⋯».
  const decide = { action: { type: "decisione" } as const, decisions: "compact" as const, icon: "decidi" as const };
  if (item.answered) {
    return step("H2", { ...decide, title: t.readAnswer, line: sentence(team, t.answered), turn: team, why: t.answered, link: { id: ANCHOR.notaPubblica, label: t.readAnswerLink }, mine: true });
  }
  switch (item.subState) {
    case "serve_info":
      return step("H1", { ...decide, title: t.waitProposer, line: t.proposerTurn, cta: c.waitProposer, icon: "attesa", turn: GUIDED_TEXT.proposerTurn, why: GUIDED_TEXT.proposerWhy, link: { id: ANCHOR.notaPubblica, label: t.seePublicNote } });
    case "rimandata": {
      const on = day(item.reviewBy, today);
      return step("H3", { ...decide, title: on ? fill(t.resumeOn, { giorno: on }) : t.resume, line: sentence(team, t.postponed), cta: on ? fill(c.postponedUntil, { giorno: on }) : c.postponed, icon: "attesa", why: sentence(`${on ? fill(t.resumeOn, { giorno: on }) : t.resume}.`, t.postponed) });
    }
    case "da_rivedere":
      return step("H4", { ...decide, title: t.resume, line: sentence(team, t.resumeDue), turn: team, why: t.resumeDue, mine: true });
    case "valutata":
      return step("H5", { ...decide, title: t.decideApprove, line: sentence(team, noteSentence), turn: team, why: noteSentence ?? "", mine: true });
    case "possibile_doppione": {
      const of = item.possibleDuplicateOf?.trim() ? fill(t.maybeDuplicate, { codice: item.possibleDuplicateOf.trim() }) : noteSentence;
      return step("H6", { ...decide, title: t.checkDuplicate, line: sentence(team, of), turn: team, why: of ?? "", mine: true });
    }
    default:
      return step("H7", { ...decide, title: t.evaluate, line: sentence(team, noteSentence), turn: team, why: noteSentence ?? "", mine: true });
  }
}

// ═══ «Impatto» ═══════════════════════════════════════════════════════

/** Una voce a ore o in euro di «Benefici e costi»: etichetta, conto e quanto è sicura. */
export interface ImpactItemLine {
  label: string;
  formula: string;
  confidence: string;
}

/** Una riga di «Da dove vengono i numeri»: la chiave dell'etichetta dell'editor, oppure il testo. */
export interface ImpactOriginRow {
  /** Il nome nel modulo «Benefici e costi» (`VALUE_MODEL_EDITOR_TEXT`), oppure il testo già scritto. */
  term: { key: "whyPrimary" | "notCounted" | "confirmBy" | "runCostNote" | "ease" | "easeWhy" } | { text: string };
  detail: string;
}

export interface ImpactItems {
  lines: ImpactItemLine[];
  /** Le voci qualitative, una per chip. */
  qualitative: string[];
  /** Il chip «Ipotesi da confermare». */
  toConfirm: boolean;
  /** «Si misura con: …», dalla prima voce del ritorno principale. */
  measuredBy: string | null;
  /** «Da dove vengono i numeri»; vuoto senza niente da dire. */
  origin: ImpactOriginRow[];
}

type PerYear = NonNullable<ValueFigure["perYear"]>;

export type ImpactView =
  /**
   * (B6b) Il valore misurato in esercizio: la cifra misurata (anche 0 €) con da dove viene (`source`, «Misurato in esercizio ·
   * …»); la stima del team (`estimate`, una riga per cifra) e le voci di «Benefici e costi» stanno in «Come si calcola».
   */
  | { variant: "M"; perYear: PerYear; source: string | null; estimate: string[]; items: ImpactItems }
  | { variant: "A"; hours: number; hoursText: string; unit: string; perYear: PerYear | null; hourly: string; payback: string | null; pending: string | null; items: ImpactItems }
  | { variant: "B"; perYear: PerYear; payback: string | null; items: ImpactItems }
  | { variant: "C"; big: string; unit: string; note: string; items: ImpactItems }
  | { variant: "D"; big: string; note: string; items: ImpactItems }
  | { variant: "E"; perYear: PerYear }
  | { variant: "F" }
  | { variant: "G"; big: string; note: string; link: { id: string; label: string }; unofficial: string | null };

export interface ImpactInput {
  value: ValueFigure | null;
  cost: CostFigure | null;
  valueModel: ValueModel | null;
  params: Pick<ValueParams, "hourlyCostEur" | "dayCostEur" | "includeUnmeasured">;
  /** C'è una stima non ufficiale (di Claude, di chi ha proposto) o un suggerimento dell'AI. */
  unofficial: boolean;
}

function impactItems(model: ValueModel | null, params: ImpactInput["params"]): ImpactItems {
  const t = GUIDED_TEXT.impact;
  if (!model) return { lines: [], qualitative: [], toConfirm: false, measuredBy: null, origin: [] };
  const lines: ImpactItemLine[] = [];
  const qualitative: string[] = [];
  for (const component of model.components) {
    if (component.kind === "qualitativo") qualitative.push(component.label);
    else lines.push({ label: component.label, formula: componentFormulaText(component, params), confidence: VALUE_CONFIDENCE_LABELS[component.confidence].toLocaleLowerCase("it-IT") });
  }
  const primary = model.components.find((component) => component.lever === model.primary);
  const origin: ImpactOriginRow[] = [];
  if (model.whyPrimary) origin.push({ term: { key: "whyPrimary" }, detail: model.whyPrimary });
  for (const component of model.components) {
    if (component.basis) origin.push({ term: { text: fill(t.originBasis, { voce: component.label }) }, detail: component.basis });
  }
  if (model.notCounted) origin.push({ term: { key: "notCounted" }, detail: model.notCounted });
  if (model.confirmBy) origin.push({ term: { key: "confirmBy" }, detail: model.confirmBy });
  if (model.costs?.runCostNote) origin.push({ term: { key: "runCostNote" }, detail: model.costs.runCostNote });
  if (model.ease !== undefined) {
    origin.push({ term: { key: "ease" }, detail: fill(t.easeValue, { facilita: model.ease }) });
    if (model.easeWhy) origin.push({ term: { key: "easeWhy" }, detail: model.easeWhy });
  }
  origin.push({ term: { text: t.params }, detail: fill(t.paramsValue, { ora: formatEuro(params.hourlyCostEur), giornata: formatEuro(params.dayCostEur) }) });
  return {
    lines,
    qualitative,
    toConfirm: returnsToConfirm(model, params).length > 0,
    measuredBy: primary?.indicator ? fill(t.measuredBy, { indicatore: primary.indicator }) : null,
    origin,
  };
}

/**
 * (B6b) La stima del team accanto al valore misurato, una riga per cifra, per «Come si calcola»: con «Benefici e costi» gli
 * euro contati e le ore all'ora (più «e fino a … da misurare»), «fino a … all'anno, da misurare» o «Nessuna cifra: il ritorno
 * è qualitativo.»; senza, gli euro della stima (`measured.estimate`, «dalla realizzazione» quando vengono dal dossier) o la
 * parola del punteggio («Alto · 3,8»). Vuota senza una stima.
 */
function measuredEstimateLines(value: ValueFigure, params: ImpactInput["params"]): string[] {
  const t = GUIDED_TEXT.impact;
  const euros = value.measured?.estimate ?? null;
  const eurosLine = euros && Number.isFinite(euros.amount) && euros.amount > 0 ? [`${formatEuro(euros.amount)} ${t.perYear}${euros.source === "dossier" ? `${FIGURE_SEPARATOR}${valueEurSourceText("dossier", "lunga")}` : ""}`] : [];
  const benefits = value.benefits;
  if (benefits?.state === "contato") {
    const hours = Math.round(benefits.hours);
    return [
      ...eurosLine,
      ...(hours > 0 ? [`${formatInteger(hours)} ${hours === 1 ? t.hoursOne : t.hoursMany} ${fill(t.hourly, { euro: formatEuro(params.hourlyCostEur) })}`] : []),
      ...(benefits.pendingEur > 0 ? [fill(t.pending, { euro: formatEuro(benefits.pendingEur) })] : []),
    ];
  }
  if (benefits?.state === "da_misurare") return benefits.pendingEur > 0 ? [`${fill(t.upTo, { euro: formatEuro(benefits.pendingEur) })} ${t.toMeasure}`] : [];
  if (benefits?.state === "qualitativo") return [t.qualitativeNote];
  if (eurosLine.length) return eurosLine;
  return value.word ? [valueLongText(value)] : [];
}

/**
 * La cifra grande di «Impatto» e quello che le sta intorno, per variante:
 * A ore contate; B solo euro contati; C da misurare; D qualitativo; E euro senza modello; F solo
 * la parola del punteggio; G niente («Da stimare», con il link alla valutazione). Gli euro
 * all'anno sono sempre quelli a schermo (`shownPerYear`, quelli del dossier quando c'è); il costo
 * lo scrive sempre `CostFigure`. (B6b) M, il valore misurato in esercizio, viene prima di tutte: come in `annualValue` la
 * misura vince sulla realizzazione e sulla stima del team, anche quando il modello è «da misurare» o «qualitativo» e
 * anche a 0 €; la stima del team resta in «Come si calcola».
 */
export function impactView({ value, cost, valueModel, params, unofficial }: ImpactInput): ImpactView {
  const t = GUIDED_TEXT.impact;
  const measured = value?.perYear?.source === "misurato" && Number.isFinite(value.perYear.amount) && value.perYear.amount >= 0 ? value.perYear : null;
  if (value && measured) {
    return {
      variant: "M",
      perYear: measured,
      source: value.measured && value.measured.months.length > 0 ? measuredSourceText(value.measured) : null,
      estimate: measuredEstimateLines(value, params),
      items: impactItems(valueModel, params),
    };
  }
  const benefits = value?.benefits ?? null;
  const perYear = shownPerYear(value);
  if (benefits) {
    if (benefits.state === "contato" && benefits.hours > 0) {
      const hours = Math.round(benefits.hours);
      return {
        variant: "A",
        hours,
        hoursText: formatInteger(hours),
        unit: hours === 1 ? t.hoursOne : t.hoursMany,
        perYear,
        hourly: fill(t.hourly, { euro: formatEuro(params.hourlyCostEur) }),
        payback: paybackText({ value, cost, valueModel, params }),
        pending: benefits.pendingEur > 0 ? fill(t.pending, { euro: formatEuro(benefits.pendingEur) }) : null,
        items: impactItems(valueModel, params),
      };
    }
    if (benefits.state === "contato" && perYear) {
      return { variant: "B", perYear, payback: paybackText({ value, cost, valueModel, params }), items: impactItems(valueModel, params) };
    }
    if (benefits.state === "da_misurare") {
      return { variant: "C", big: fill(t.upTo, { euro: formatEuro(benefits.pendingEur) }), unit: t.toMeasure, note: t.measureNote, items: impactItems(valueModel, params) };
    }
    if (benefits.state === "qualitativo") return { variant: "D", big: t.qualitative, note: t.qualitativeNote, items: impactItems(valueModel, params) };
  }
  if (perYear) return { variant: "E", perYear };
  if (value?.word) return { variant: "F" };
  return {
    variant: "G",
    big: t.toEstimate,
    note: t.toEstimateNote,
    link: { id: ANCHOR.valutazione, label: t.estimateLink },
    unofficial: unofficial ? t.unofficial : null,
  };
}

/**
 * Quando rientra l'avvio, con i benefici contati e i costi di «Benefici e costi» (la stessa
 * formula del pareggio del dossier): mesi = avvio / ((beneficio − ricorrenti) / 12). Solo con
 * benefici contati non del dossier né misurati in esercizio (8.3b) e un costo d'avvio stimato dal team maggiore di zero;
 * altrimenti null. Con giorni di sviluppo e una giornata a 0 € la frase lo dice.
 */
export function paybackText({ value, cost, valueModel, params }: Omit<ImpactInput, "unofficial">): string | null {
  const t = GUIDED_TEXT.payback;
  const benefits = value?.benefits;
  if (!benefits || benefits.state !== "contato") return null;
  // Il dossier ha il suo conto; (8.3b) il valore misurato in esercizio non è la stima da cui viene il pareggio.
  if (value?.perYear?.source === "dossier" || value?.perYear?.source === "misurato") return null;
  if (!cost || cost.source !== "stima" || cost.amount === null || !(cost.amount > 0)) return null;
  const net = benefits.benefitEur - (cost.runEurYear ?? 0);
  if (!(net > 0)) return t.notCovered;
  const months = cost.amount / (net / 12);
  const EPSILON = 1e-9;
  const head =
    months < 1 - EPSILON
      ? t.underMonth
      : Math.abs(months - 1) <= EPSILON
        ? t.aboutMonth
        : months <= 24 + EPSILON
          ? fill(t.aboutMonths, { n: Math.ceil(months - EPSILON) })
          : t.overTwoYears;
  const devDays = valueModel?.costs?.devDays ?? 0;
  const caveat = devDays > 0 && params.dayCostEur === 0 ? (devDays === 1 ? t.devDayOne : fill(t.devDaysMany, { n: DECIMAL.format(devDays) })) : "";
  return `${head}${caveat}.`;
}

// ═══ «Come cambia il lavoro» ═════════════════════════════════════════

export interface WorkFlowLabels {
  /** «Oggi» («Prima» per una best practice). */
  today: string;
  /** «Con LIBRA», «Con l'agente» («Adesso»). */
  agent: string;
  /** «Decide una persona» («Chi la usa»). */
  human: string;
  /** «Cosa LIBRA non fa mai»; null per una best practice (non ha limiti). */
  limits: string | null;
}

/** Le etichette dei tre passi e della piega dei limiti, dal tipo e dal titolo (l'agente del prefisso). */
export function workFlowLabels(kind: UseCaseKind, title: string): WorkFlowLabels {
  const t = GUIDED_TEXT.work;
  if (kind === "da_diffondere") return { today: t.before, agent: t.now, human: t.whoUses, limits: null };
  const agent = titleAgent(title)?.agent ?? null;
  return {
    today: t.today,
    agent: agent ? fill(t.withAgent, { agente: agent }) : t.withAnyAgent,
    human: t.human,
    limits: agent ? fill(t.limits, { agente: agent }) : t.limitsAnyAgent,
  };
}

/** «5 limiti», «1 limite» (le righe non vuote), oppure «da completare». */
export function limitsSummary(guardrails: string | null | undefined): string {
  const t = GUIDED_TEXT.work;
  const lines = (guardrails ?? "").split(/\r?\n/).filter((line) => line.replace(/^[\s•*·-]+/, "").trim() !== "").length;
  if (lines === 0) return t.toComplete;
  return lines === 1 ? t.limitOne : fill(t.limitsMany, { n: formatInteger(lines) });
}

/** Oltre questi caratteri un passo di «Come cambia il lavoro» si mostra corto, con «Leggi tutto». */
export const WORK_CLAMP_AFTER = 280;

/** Il passo si mostra corto? Deciso sul server, dal testo: i testi brevi non si tagliano mai. */
export function workClamps(text: string | null | undefined): boolean {
  return typeof text === "string" && text.trim().length > WORK_CLAMP_AFTER;
}

// ═══ Le pieghe ═══════════════════════════════════════════════════════

export interface FoldSummaryInput {
  valuation: { estimates: boolean; aiSuggestion: boolean; value: Pick<ValueFigure, "perYear" | "benefits"> | null; zone: Zone | null };
  /** Le etichette dei campi di «Dettagli» che hanno un testo, nell'ordine. */
  filledDetails: readonly string[];
  realization: { variant: GuidedRealizationVariant; realization: UseCaseRealization | null; dossier: { status: CaseStatus; readiness: { ok: number; required: number } | null } | null; realizedOn: string | null } | null;
  /**
   * (Rilascio 9b) La riga della piega «Contesto», già scritta con i testi di «Contesto»
   * (`contextFoldSummary` di src/components/context/view-model.ts): «12 fatti sul cliente · 2 novità».
   * null o assente: la piega non c'è (chi guarda non è un revisore, o non c'è niente da mostrare).
   */
  context?: string | null;
  /** Le righe della Storia, dalla più recente. */
  events: readonly { at: Date | string }[] | null;
  today: string;
}

export interface FoldSummaries {
  valutazione: string;
  dettagli: string;
  /** null: la piega non c'è. */
  realizzazione: string | null;
  /** (Rilascio 9b) null: la piega non c'è; "" quando c'è solo con domande aperte (nessuna riga grigia). */
  contesto: string | null;
  storia: string | null;
}

/** La riga grigia accanto al titolo di ogni piega chiusa. */
export function foldSummaries(input: FoldSummaryInput): FoldSummaries {
  const t = GUIDED_TEXT.folds;
  const { valuation } = input;
  const valuationPieces = [
    valuation.estimates ? t.estimates : null,
    valuation.aiSuggestion ? t.aiSuggestion : null,
    valuation.zone && showsZone(valuation.value) ? fill(t.zone, { zona: zoneText(valuation.zone, valuation.value) }) : null,
  ].filter((piece): piece is string => piece !== null);
  const filled = input.filledDetails.map((label) => lowerFirst(label));
  const dettagli = filled.length
    ? `${filled.slice(0, 3).join(FIGURE_SEPARATOR)}${filled.length === 4 ? t.moreFieldsOne : filled.length > 4 ? fill(t.moreFields, { n: formatInteger(filled.length - 3) }) : ""}`
    : t.toComplete;
  const latest = input.events?.[0]?.at ?? null;
  const latestDay = latest ? formatDayInYear(latest, instantOfDay(input.today)) : null;
  return {
    valutazione: valuationPieces.length ? valuationPieces.join(FIGURE_SEPARATOR) : t.editValuation,
    dettagli,
    realizzazione: input.realization ? realizationSummary(input.realization, input.today) : null,
    contesto: typeof input.context === "string" ? input.context : null,
    storia: input.events ? (latestDay ? fill(t.lastChange, { giorno: latestDay }) : t.noChange) : null,
  };
}

function realizationSummary(r: NonNullable<FoldSummaryInput["realization"]>, today: string): string | null {
  const t = GUIDED_TEXT.folds;
  switch (r.variant) {
    case "avvia":
    case "segna":
      return t.notStarted;
    case "lo_avvia_ls":
      return t.startedByLs;
    case "non_disponibile":
      return t.unavailable;
    case "diffusa": {
      const on = day(r.realizedOn, today);
      return on ? fill(t.diffusedOn, { giorno: on }) : t.diffused;
    }
    case "riepilogo":
    case "dossier": {
      const dossier = r.realization?.state === "avviata" ? r.realization.dossier : null;
      const statusLabel = dossier?.statusLabel ?? (r.dossier ? CASE_STATUS_LABEL[r.dossier.status] : null);
      if (!statusLabel) return null;
      const progress = dossier?.progress ?? r.dossier?.readiness ?? null;
      const head = fill(t.dossier, { stato: lowerFirst(statusLabel) });
      return progress && progress.required > 0 ? `${head}${FIGURE_SEPARATOR}${fill(t.dossierReady, { ok: formatInteger(progress.ok), richiesti: formatInteger(progress.required) })}` : head;
    }
    case "fase":
      return null;
  }
}

// ═══ I capitoli (§6.1, §6.7) ═════════════════════════════════════════

/** Un'ancora della scheda: l'`id` del blocco e il suo nome. */
export interface ChapterLink {
  /** L'ancora (`id` del blocco o della piega), es. «valutazione». */
  id: string;
  label: string;
}

/**
 * I `?capitolo=` della scheda, nell'ordine della pagina (§6.1, §14.3; rilascio 3). (Rilascio 9b)
 * «Contesto», la piega con la memoria del cliente: `?capitolo=contesto` la apre. (Rilascio 10, §3.4)
 * Le pieghe in quest'ordine: Valutazione del team · Dettagli · Contesto · Realizzazione · Storia, che
 * resta l'ultima; «Impatto» si chiama «Valore» (`valore`, con l'alias `impatto`).
 */
export const DETAIL_CHAPTERS = [
  { id: "decisione", label: "Prossimo passo" },
  { id: "valore", label: GUIDED_TEXT.impact.title },
  { id: "cosa-e", label: "Come cambia il lavoro" },
  { id: "cosa-serve", label: "Cosa serve" },
  // La piega delle richieste ai referenti dentro «Cosa serve»: «Nessuna risposta» (campanella, email) la apre.
  { id: "richieste", label: "Richieste inviate" },
  { id: "valutazione", label: GUIDED_TEXT.folds.valutazione },
  { id: "dettagli", label: GUIDED_TEXT.folds.dettagli },
  { id: "contesto", label: GUIDED_TEXT.folds.contesto },
  { id: "realizzazione", label: GUIDED_TEXT.folds.realizzazione },
  { id: "storia", label: GUIDED_TEXT.folds.storia },
] as const satisfies readonly ChapterLink[];

export type DetailChapter = (typeof DETAIL_CHAPTERS)[number]["id"];

/**
 * Altri modi di scrivere un capitolo in `?capitolo=` (email, campanella) e in un `#ancora` copiato. (Rilascio 10,
 * §8.2) I capitoli rinominati: `impatto` → `valore`, `scadenze` (le date, dentro «Cosa serve») → `cosa-serve`.
 */
export const CHAPTER_ALIASES: Readonly<Record<string, DetailChapter>> = Object.freeze({
  cosa: "cosa-e",
  "cosa-è": "cosa-e",
  "cos-e": "cosa-e",
  "cos'è": "cosa-e",
  impatto: "valore",
  scadenze: "cosa-serve",
});

/** `?capitolo=` → il capitolo, oppure null per un valore fuori elenco. */
export function chapterFromParam(raw: unknown): DetailChapter | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  if (DETAIL_CHAPTERS.some((chapter) => chapter.id === key)) return key as DetailChapter;
  return CHAPTER_ALIASES[key] ?? null;
}

/**
 * (Rilascio 10, §3.4) «Nota pubblica» sta in vista, dopo il percorso, solo quando ha un testo, quando lo use case è
 * in «Serve info» (la nota è la domanda a chi ha proposto) o quando chi ha proposto ha risposto; altrimenti sta in
 * «Dettagli». L'ancora `nota-pubblica` è la stessa nei due posti.
 */
export function publicNoteInView(item: Pick<GuidedItem, "phase" | "subState" | "answered"> & { publicNote: string | null }, answers = 0): boolean {
  if (typeof item.publicNote === "string" && item.publicNote.trim() !== "") return true;
  if (item.phase === "da_valutare" && item.subState === "serve_info") return true;
  return answers > 0 || item.answered === true;
}

// ═══ Le ancore ═══════════════════════════════════════════════════════

export interface TargetInput {
  phase: Phase;
  /** «Cosa serve» c'è (`canSeeNeeds` e le esigenze lette). */
  needs: boolean;
  /** «Richieste inviate» c'è (funzione accesa e almeno una richiesta). */
  requests: boolean;
  /** La piega «Realizzazione» c'è. */
  realization: boolean;
  /** (Rilascio 9b) La piega «Contesto» c'è: un revisore, e fatti, impegni o domande da mostrare. */
  context?: boolean;
  /** La «Storia» c'è (`canSeeHistory` e le righe lette). */
  history: boolean;
}

/**
 * Le ancore della scheda di un revisore, nell'ordine della pagina: solo quelle che ci sono. (Rilascio 10, §3.4)
 * «Quando» sta nel percorso aperto, subito dopo il passo; «Nota pubblica» dopo il percorso o dentro «Dettagli».
 * Un'ancora dentro una piega chiusa la apre (`arriveAt`).
 */
export function detailTargetIds(input: TargetInput): string[] {
  const ids: string[] = [ANCHOR.decisione];
  if (input.phase === "approvato") ids.push(ANCHOR.quando);
  ids.push(ANCHOR.notaPubblica, ANCHOR.valore, ANCHOR.cosaE);
  if (input.needs) ids.push(ANCHOR.cosaServe);
  if (input.needs && input.requests) ids.push(ANCHOR.richieste);
  ids.push(ANCHOR.valutazione, ANCHOR.dettagli);
  if (input.context) ids.push(ANCHOR.contesto);
  if (input.realization) ids.push(ANCHOR.realizzazione);
  if (input.history) ids.push(ANCHOR.storia);
  return ids;
}

/**
 * Il riquadro «Prossimo passo» ha «Avvia la realizzazione» o «Segna come in realizzazione» (G9,
 * lo use case è pronto e il passo è di chi guarda): la piega «Realizzazione» non li ripete.
 */
export function startsInBox(step: Pick<NextStep, "key" | "action">): boolean {
  return step.key === "G9" && (step.action.type === "avvia" || step.action.type === "segna_in_realizzazione");
}

/**
 * Dove arriva `?capitolo=`: l'ancora stessa, se la pagina ce l'ha; «Realizzazione» va al riquadro
 * «Prossimo passo» quando la piega non c'è o quando l'avvio sta nel riquadro (`startsInBox` del
 * passo: «Pronto da avviare» della campanella e delle email, anche quelle già partite, porta lì
 * dove si avvia); «Richieste inviate» («Nessuna risposta») senza richieste a vista va a «Cosa
 * serve»; altrimenti la cima della pagina (null). Quando lo use case non è più pronto (partito,
 * trimestre finito, informazioni da chiedere) il link di «Realizzazione» apre la piega, che dice il
 * dossier o perché «Avvia» non è ancora il passo.
 */
export function arrivalTarget(chapter: string | null | undefined, ids: readonly string[], step: Pick<NextStep, "key" | "action"> | null = null): string | null {
  return arrivalTargetIn(chapter, ids, step !== null && startsInBox(step));
}

/**
 * La regola di `arrivalTarget` con la risposta di `startsInBox` già data: il server la usa per
 * `?capitolo=`, il browser (`Arrival`) per un `#ancora` dell'indirizzo, così un vecchio link copiato
 * con «#realizzazione» su una scheda pronta arriva anche lui al riquadro, dove si avvia. (Rilascio 10)
 * Un `#ancora` con il nome di prima («#impatto», «#scadenze») arriva al capitolo di adesso.
 */
export function arrivalTargetIn(raw: string | null | undefined, ids: readonly string[], startInBox: boolean): string | null {
  if (!raw) return null;
  const chapter: string = Object.prototype.hasOwnProperty.call(CHAPTER_ALIASES, raw) ? CHAPTER_ALIASES[raw]! : raw;
  if (chapter === ANCHOR.realizzazione && startInBox) return ANCHOR.decisione;
  if (ids.includes(chapter)) return chapter;
  if (chapter === ANCHOR.richieste && ids.includes(ANCHOR.cosaServe)) return ANCHOR.cosaServe;
  return chapter === ANCHOR.realizzazione ? ANCHOR.decisione : null;
}

// ═══ I cinque gruppi delle richieste ═════════════════════════════════

export type RequestGroup = NeedRequestGroup;
export type RequestGroupView = NeedRequestGroupView;

/**
 * Lo stato di un requisito nei cinque gruppi che si leggono a schermo (gli otto stati restano nel
 * modulo di modifica, nel MCP del team e nell'export): da chiedere (anche «manca il dato» e
 * «risposta parziale»), in attesa, da verificare, ferma, a posto (anche «non si applica»). È
 * `needRequestGroupView` di needs.ts, che scrive le righe di «Cosa serve» della scheda, del
 * pannello e della vista.
 */
export function requestGroupView(status: NeedStatus): RequestGroupView {
  return needRequestGroupView(status);
}
