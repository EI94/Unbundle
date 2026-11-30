/**
 * «Esercizio» in dati pronti (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2 «Testi»): dai fatti letti
 * (`loadExerciseFacts`) a quello che mostrano la sezione del progetto, la CLI (`GET /api/cli/esercizio`) e l'Agent Factory.
 * Le stesse regole ovunque: i testi stanno in `text.ts`, le misure in `measures.ts`.
 *
 * - Lo stato in una riga: acceso con il gradino e gli allarmi, oppure fermo (da quando, da chi, perché), oppure il gradino
 *   che aspetta l'ok, oppure l'agente che non legge lo stato.
 * - I quattro numeri degli ultimi 7 giorni; «senza correzioni» solo da 20 esiti in su.
 * - L'azione principale, una sola, secondo lo stato e chi guarda; le secondarie.
 * - Mai una persona: lo storico dice il lato (team, cliente, Unbundle), mai chi.
 *
 * Modulo puro: import relativi `.ts`.
 */
import { judgeCalibration, shownQuality, stepReadiness, trialVerdict, windowNumbers, type RunCounts, type StepReadiness, type TrialVerdict, type WeekFacts, type WindowNumbers } from "./measures.ts";
import { pastTrial, type ExerciseAbilities } from "./rules.ts";
import { ALERT_TEXT, EXERCISE_FACTORY_TEXT, EXERCISE_TEXT, FORMAT, STEP_TEXT } from "./text.ts";
import type { JudgeSetting, StepThresholdOverride } from "./inputs.ts";
import type { CaseStatus } from "../../uc/vocab.ts";
import {
  FALLBACK_AFTER_MINUTES,
  JUDGE_REVIEWS_PER_WEEK,
  TARGET_STEP_DAYS,
  stepNumber,
  type AlertKind,
  type AlertSeverity,
  type EventKind,
  type JudgeState,
  type Profile,
  type Side,
  type Step,
} from "./vocab.ts";

/** Un allarme aperto, come lo legge la pagina. */
export interface OpenAlert {
  id: string;
  kind: AlertKind;
  severity: AlertSeverity;
  judge: string | null;
  openedAt: Date;
  lastSeenAt: Date;
  occurrences: number;
  facts: Record<string, unknown>;
}

/** Una riga dello storico: mai chi ha agito. */
export interface HistoryEntry {
  id: string;
  kind: EventKind;
  fromStep: Step | null;
  toStep: Step | null;
  side: Side;
  note: string | null;
  at: Date;
  /** Quando è nata l'agente non aveva mai letto lo stato: registrato, l'agente non lo vede. */
  unread: boolean;
  /** Le misure fotografate (il gradino chiesto). */
  measures: Record<string, unknown> | null;
}

/** I cambi che toccano l'agente: con l'agente che non legge ancora lo stato, lo storico dice «registrato». */
export const AGENT_CHANGING_EVENTS: ReadonlySet<EventKind> = new Set<EventKind>(["fermato", "riacceso", "approvato", "sceso", "sceso_da_solo", "giudici"]);

/** Un giudice con le sue misure e i suoi confronti con le persone (dal più recente). */
export interface JudgeFactsRow {
  key: string;
  judged30: number;
  passed30: number;
  judged7: number;
  passed7: number;
  judged28: number;
  passed28: number;
  comparisons: boolean[];
  failsSinceClosed: number;
  reviewedThisWeek: number;
}

/** Un giudizio da rivedere (la coda). Mai il testo del giudizio: il link alla traccia, se la famiglia la dice. */
export interface ReviewItem {
  id: string;
  judge: string;
  runRef: string;
  passed: boolean;
  criterion: string | null;
  traceUrl: string | null;
}

/** Tutto quello che si legge di un caso per l'esercizio. */
export interface ExerciseFacts {
  now: Date;
  dossierId: string | null;
  dossierStatus: string | null;
  statusBeforeSuspension: string | null;
  /** C'è una riga di stato (l'agente ha già parlato, o qualcuno ha agito). */
  hasState: boolean;
  active: boolean;
  step: Step;
  stepSince: Date | null;
  requestedStep: Step | null;
  requestedAt: Date | null;
  version: number;
  stoppedAt: Date | null;
  stoppedSide: Side | null;
  stoppedNote: string | null;
  judges: { on: boolean; sample: number; capUsd: number | null; capNote: string | null; monthSpendUsd: number };
  lastReadAt: Date | null;
  lastHeartbeatAt: Date | null;
  readyNotifiedStep: Step | null;
  trialNotified: string | null;
  boardInTeam: boolean;
  estimateMonthlyEur: number | null;
  settings: {
    commit: string;
    /** `versioneModello` di `agent.yaml` (le impostazioni «da main»): dal modello 1.9.0 ogni sintesi dice il gradino. */
    templateVersion: string | null;
    recipe: string | null;
    profile: Profile | null;
    fallbackStep: Step | null;
    targetStep: Step | null;
    limits: string | null;
    stepThresholds: Partial<Record<Step, StepThresholdOverride>>;
    alertThresholds: Record<string, number>;
    judges: JudgeSetting[];
    traceBase: string | null;
  } | null;
  hasRuns: boolean;
  lastRunAt: Date | null;
  week: RunCounts;
  /**
   * Le sintesi degli ultimi 7 giorni con i campi del modello 1.N (`id` o `rilascio`) ma senza `gradino`. Quelle della 1.6.0
   * (senza i campi nuovi, e senza gradino) non contano, nemmeno nei giorni subito dopo il passaggio alla 1.9.0.
   */
  steplessWeek: number;
  weeks: WeekFacts[];
  alerts: OpenAlert[];
  lastCriticalAt: Date | null;
  judgeRows: JudgeFactsRow[];
  review: ReviewItem[];
  trial: { role: string; model: string; base: RunCounts; arm: RunCounts; running: boolean } | null;
  history: HistoryEntry[];
}

/** Lo stato di un giudice, con le sue misure. */
export interface JudgeView {
  key: string;
  question: string;
  critical: boolean;
  state: JudgeState;
  agreement: number | null;
  passRate: number | null;
  judged: number;
}

export interface ExerciseView {
  /** La sezione si vede: c'è uno stato, una sintesi, o il dossier è dal collaudo in poi. */
  shown: boolean;
  active: boolean;
  /** Fermo per un caso sospeso o chiuso (Unbundle). */
  closedOrSuspended: "sospeso" | "chiuso" | null;
  step: Step;
  stateLine: string;
  requestLine: string | null;
  notReadingLine: string | null;
  numbers: WindowNumbers;
  quality: number | null;
  alerts: OpenAlert[];
  criticalOpen: boolean;
  readiness: StepReadiness;
  judges: JudgeView[];
  judgesCalibrated: boolean;
  trial: { role: string; model: string; verdict: TrialVerdict; runs: number } | null;
  review: ReviewItem[];
  history: HistoryEntry[];
  /** Al gradino obiettivo da almeno 14 giorni. */
  atTargetSince: Date | null;
  /** L'agente non ha mai letto lo stato (il modello 1.6.0): «Ferma» e i gradini restano registrati, l'agente non li vede. */
  notReadYet: boolean;
  /**
   * Si può chiedere il gradino dopo: l'agente acceso, nessuna richiesta aperta, le misure pronte e il dossier dal collaudo in
   * poi. Lo stesso per il pulsante «Chiedi», «Da fare per te», la riga della fabbrica e la campanella «Pronto».
   */
  readyToAsk: boolean;
  /** I giudici accesi hanno raggiunto il tetto del mese: per l'agente sono spenti fino al mese dopo. */
  judgesCapped: boolean;
  /** Le misure fotografate alla richiesta del gradino aperta (quelle che vede l'AI Board), o null. */
  requestSnapshot: { at: Date; measures: Record<string, unknown> } | null;
  /**
   * (Revisione del modello 1.9.0) Le sintesi degli ultimi 7 giorni del modello 1.N senza `gradino` (`steplessWeek`), di un
   * caso il cui `agent.yaml` di main dice il modello 1.9.0 o dopo, che lo manda sempre: la sezione lo dice a chi costruisce,
   * invece di lasciarle senza gradino come quelle della 1.6.0. 0 altrimenti.
   */
  stepMissing: number;
}

/** Dal modello 1.9.0 ogni sintesi dice il gradino con cui l'esecuzione ha lavorato. */
export const STEP_REQUIRED_FROM_TEMPLATE = "1.9.0";

/** Vero se la versione del modello `v` («1.9.0») è almeno `min`; una versione che non si legge no. */
export function templateAtLeast(v: string | null | undefined, min: string): boolean {
  const parse = (s: string) => (/^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/.test(s) ? s.split(".").map(Number) : null);
  const a = v ? parse(v) : null;
  const b = parse(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

const minutes = (a: Date, b: Date) => Math.floor((a.getTime() - b.getTime()) / 60_000);

/** Il giudice delle impostazioni, se c'è; altrimenti la sola chiave, non critico, non di tutta l'uscita. */
function settingOf(settings: ExerciseFacts["settings"], key: string): JudgeSetting {
  return settings?.judges.find((j) => j.key === key) ?? { key, question: key.replace(/_/g, " "), threshold: 0.95, critical: false, wholeOutput: false };
}

/** I giudici del caso: quelli delle impostazioni, più quelli che hanno giudicato senza esserci. */
export function judgeViews(f: Pick<ExerciseFacts, "settings" | "judgeRows">): JudgeView[] {
  const keys = [...new Set([...(f.settings?.judges.map((j) => j.key) ?? []), ...f.judgeRows.map((r) => r.key)])];
  return keys.map((key) => {
    const s = settingOf(f.settings, key);
    const row = f.judgeRows.find((r) => r.key === key);
    const cal = judgeCalibration(row?.comparisons ?? []);
    return { key, question: s.question, critical: s.critical, state: cal.state, agreement: cal.agreement, passRate: row && row.judged30 > 0 ? row.passed30 / row.judged30 : null, judged: row?.judged30 ?? 0 };
  });
}

/** Il dossier è sospeso o chiuso: lo stato risponde «fermo» all'agente. */
function closedOrSuspended(status: string | null): "sospeso" | "chiuso" | null {
  if (status === "chiuso" || status === null) return status === null ? null : "chiuso";
  return status === "sospeso" ? "sospeso" : null;
}

const TRIAL_STATUSES = new Set(["collaudo", "stabilizzazione", "in_esercizio", "misura_roi"]);

/** La vista di «Esercizio». `day(d)` scrive una data (`12/03`), `time(d)` un'ora (`10:42`). */
export function exerciseView(f: ExerciseFacts, fmt: { day: (d: Date) => string; time: (d: Date) => string }): ExerciseView {
  const status = closedOrSuspended(f.dossierStatus);
  const effective = f.dossierStatus === "sospeso" ? f.statusBeforeSuspension : f.dossierStatus;
  const shown = f.hasState || f.hasRuns || (effective !== null && TRIAL_STATUSES.has(effective));
  const numbers = windowNumbers(f.week, f.step);
  const judges = judgeViews(f);
  const judgesCalibrated = judges.length > 0 && judges.every((j) => j.state === "tarato");
  const readiness = stepReadiness({ step: f.step, weeks: f.weeks, overrides: f.settings?.stepThresholds ?? {}, lastCriticalAt: f.lastCriticalAt, judgesCalibrated, now: f.now });
  const criticalOpen = f.alerts.some((a) => a.severity === "critico");
  const active = f.active && status === null;
  let stateLine: string;
  if (status === "chiuso") stateLine = EXERCISE_TEXT.stoppedClosed;
  else if (status === "sospeso") stateLine = EXERCISE_TEXT.stoppedSuspended(f.stoppedAt ? `${fmt.day(f.stoppedAt)} alle ${fmt.time(f.stoppedAt)}` : fmt.day(f.now));
  else if (!f.active && f.stoppedAt) stateLine = EXERCISE_TEXT.stopped(`${fmt.day(f.stoppedAt)} alle ${fmt.time(f.stoppedAt)}`, f.stoppedSide ?? "team", f.stoppedNote);
  else stateLine = EXERCISE_TEXT.on(f.step, f.alerts.length);
  const requestLine = f.requestedStep && f.requestedAt ? EXERCISE_TEXT.requested(f.requestedStep, fmt.day(f.requestedAt)) : null;
  const notReading = f.lastReadAt && active ? minutes(f.now, f.lastReadAt) : null;
  const notReadingLine = notReading !== null && notReading >= FALLBACK_AFTER_MINUTES ? EXERCISE_TEXT.notReading(notReading, f.settings?.fallbackStep ?? null) : null;
  const trial = f.trial ? { role: f.trial.role, model: f.trial.model, verdict: trialVerdict(f.trial.base, f.trial.arm, f.step), runs: f.trial.arm.runs } : null;
  // La coda: i giudizi da rivedere, al massimo 5 per giudice a settimana, meno quelli già rivisti. I giudici di tutta
  // l'uscita si tarano da soli dagli esiti ai gradini 0-2: in coda solo ai gradini 3-4.
  const perJudge = new Map<string, number>();
  const review = f.review.filter((item) => {
    const s = settingOf(f.settings, item.judge);
    if (s.wholeOutput && stepNumber(f.step) < 3) return false;
    const done = f.judgeRows.find((r) => r.key === item.judge)?.reviewedThisWeek ?? 0;
    const taken = perJudge.get(item.judge) ?? 0;
    if (taken + done >= JUDGE_REVIEWS_PER_WEEK) return false;
    perJudge.set(item.judge, taken + 1);
    return true;
  });
  const target = f.settings?.targetStep ?? null;
  const atTargetSince = target && f.step === target && f.stepSince && f.now.getTime() - f.stepSince.getTime() >= TARGET_STEP_DAYS * 86_400_000 ? f.stepSince : null;
  const caseStatus = (f.dossierStatus ?? "chiuso") as CaseStatus;
  const readyToAsk =
    active && f.requestedStep === null && readiness.ready && readiness.to !== null && pastTrial({ dossierStatus: caseStatus, statusBeforeSuspension: (f.statusBeforeSuspension as CaseStatus | null) ?? null });
  const request = f.requestedStep ? f.history.find((e) => e.kind === "chiesto" && e.toStep === f.requestedStep && e.measures) : undefined;
  return {
    shown,
    active,
    closedOrSuspended: status,
    step: f.step,
    stateLine,
    requestLine,
    notReadingLine,
    numbers,
    quality: shownQuality(numbers),
    alerts: f.alerts,
    criticalOpen,
    readiness,
    judges,
    judgesCalibrated,
    trial,
    review,
    history: f.history,
    atTargetSince,
    notReadYet: f.lastReadAt === null,
    stepMissing: templateAtLeast(f.settings?.templateVersion, STEP_REQUIRED_FROM_TEMPLATE) ? f.steplessWeek : 0,
    readyToAsk,
    judgesCapped: f.judges.on && f.judges.capUsd !== null && f.judges.monthSpendUsd >= f.judges.capUsd,
    requestSnapshot: request?.measures ? { at: request.at, measures: request.measures } : null,
  };
}

const REQUEST_DAY = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "2-digit", timeZone: "Europe/Rome" });
const numberOr = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Le misure fotografate alla richiesta del gradino (lo storico «chiesto»), per l'AI Board: quelle che l'agente aveva mandato
 * allora, non quelle di adesso.
 */
export function requestMeasuresLine(snapshot: { at: Date; measures: Record<string, unknown> }, step: Step, day: (d: Date) => string = (d) => REQUEST_DAY.format(d)): string {
  const m = snapshot.measures;
  const kind = step === "1_propone" ? "ombra" : step === "4_da_solo" ? "giudici" : "senza_correzioni";
  return EXERCISE_TEXT.requestMeasures(day(snapshot.at), kind, numberOr(m.adesso), numberOr(m.soglia), numberOr(m.settimane), numberOr(m.totale));
}

/** L'azione principale, piena, secondo lo stato e chi guarda (§4.2): al più una. */
export type ExercisePrimary =
  | { kind: "riaccendi" }
  | { kind: "approva"; step: Step }
  | { kind: "registra_ok"; step: Step }
  | { kind: "chiedi"; step: Step }
  | { kind: "rivedi"; count: number };

export function exercisePrimary(v: ExerciseView, a: ExerciseAbilities, boardInTeam: boolean, requested: Step | null): ExercisePrimary | null {
  if (!v.active && v.closedOrSuspended === null && a.restart) return { kind: "riaccendi" };
  if (requested && a.approveStep) return a.approveNeedsNote && !boardInTeam ? { kind: "registra_ok", step: requested } : { kind: "approva", step: requested };
  if (v.readyToAsk && v.readiness.to && a.requestStep) return { kind: "chiedi", step: v.readiness.to };
  if (v.review.length > 0 && a.reviewJudgments) return { kind: "rivedi", count: v.review.length };
  return null;
}

/** Il testo di un allarme: «Errori in aumento · 7 % delle ultime 50 esecuzioni (di solito 0,5 %) · da oggi alle 10:40». */
export function alertValueText(a: Pick<OpenAlert, "kind" | "facts" | "judge">): string {
  const f = a.facts;
  const value = typeof f.valore === "number" ? f.valore : null;
  const pct = (n: number) => FORMAT.pct(n);
  switch (a.kind) {
    case "errori":
      return `${value === null ? "—" : pct(value)} delle ultime ${typeof f.finestra === "number" ? f.finestra : 50} esecuzioni`;
    case "silenzio":
      return `nessun battito da ${value ?? "—"} minuti`;
    case "poco_lavoro":
      return `nessuna esecuzione da ${value === null ? "—" : Math.round(value / 60)} ore`;
    case "giudice_critico":
      return `«${a.judge ?? ""}» boccia ${value === 1 ? "un'esecuzione" : `${value ?? "—"} esecuzioni`}`;
    case "dopo_rilascio":
      return `rilascio ${typeof f.rilascio === "string" ? f.rilascio : "nuovo"}: ${Array.isArray(f.peggio) ? f.peggio.join(", ") : "peggio di prima"}`;
    case "accordo":
      return `senza correzioni ${value === null ? "—" : pct(value)} nella settimana`;
    case "giudice":
      return `«${a.judge ?? ""}» passa ${value === null ? "—" : pct(value)}`;
    case "costo":
      return typeof f.soglia === "number" ? `${FORMAT.int(value ?? 0)} € nel mese (oltre ${FORMAT.int(f.soglia)} €)` : `${value === null ? "—" : FORMAT.usd(value)} per esecuzione`;
    case "lentezza":
      // Niente «p95» (gergo, e l'allarme lo vedono anche le persone del cliente): i tempi più lunghi del giorno.
      return `i tempi più lunghi di oggi ${value === null ? "—" : FORMAT.int(value)} ms`;
    case "riserva":
      return `${value === null ? "—" : pct(value)} delle esecuzioni di oggi con la riserva`;
  }
}

/** «di solito 0,5 %»: quando l'allarme ha il solito. */
export function alertUsualText(a: Pick<OpenAlert, "kind" | "facts">): string | null {
  const usual = a.facts.solito;
  if (typeof usual !== "number") return null;
  if (a.kind === "lentezza") return `di solito ${FORMAT.int(usual)} ms`;
  if (a.kind === "poco_lavoro") return `di solito una ogni ${FORMAT.int(usual)} minuti`;
  if (a.kind === "costo") return `di solito ${FORMAT.usd(usual)}`;
  return `di solito ${FORMAT.pct(usual)}`;
}

/** La riga intera di un allarme. */
export function alertLine(a: OpenAlert, fmt: { since: (d: Date) => string }): string {
  const usual = alertUsualText(a);
  return EXERCISE_TEXT.alertLine(ALERT_TEXT[a.kind], `${alertValueText(a)}${usual ? ` (${usual})` : ""}`, fmt.since(a.openedAt));
}

/** Il testo di un allarme per «Da fare per te» e per l'e-mail: «Errori in aumento: 7 % delle ultime 50 esecuzioni.» */
export function alertTodoText(a: Pick<OpenAlert, "kind" | "facts" | "judge">): string {
  return EXERCISE_FACTORY_TEXT.todo.allarme(ALERT_TEXT[a.kind], alertValueText(a));
}

/**
 * I testi del blocco della CLI (`unbundle esercizio`, §4.2 «Testi: CLI»). `builder`: chi costruisce (Lateral Space
 * compreso) legge anche le sintesi senza gradino di un agente 1.9, come nella pagina.
 */
export function exerciseCliText(code: string, v: ExerciseView, o: { builder?: boolean } = {}): string {
  const lines: string[] = [];
  const state = v.active ? "acceso" : "fermo";
  const alerts = v.alerts.length === 0 ? "nessun allarme" : v.alerts.length === 1 ? "1 allarme" : `${v.alerts.length} allarmi`;
  lines.push(`${code} · ${state} · gradino ${stepNumber(v.step)} di 4 (${STEP_TEXT[v.step].short}) · ${alerts}`);
  if (v.notReadYet) lines.push(EXERCISE_TEXT.notReadYet);
  if (o.builder && v.stepMissing > 0) lines.push(EXERCISE_TEXT.stepMissing(v.stepMissing));
  const n = v.numbers;
  const parts = [
    `${FORMAT.int(n.runs)} esecuzioni`,
    v.quality === null ? null : `${n.qualityKind === "da_solo" ? "fatte da solo" : "senza correzioni"} ${FORMAT.pct(v.quality)}`,
    n.toPerson === null ? null : `a una persona ${FORMAT.pct(n.toPerson)}`,
    n.costPerRunUsd === null ? null : `${FORMAT.usd(n.costPerRunUsd)} l'una`,
  ].filter(Boolean);
  lines.push(`Ultimi 7 giorni: ${parts.join(" · ")}`);
  const r = v.readiness;
  if (r.to && r.threshold) {
    const measure = r.to === "1_propone" ? "uguale alle persone" : r.to === "4_da_solo" ? "giudici sul lavoro fatto da solo" : "senza correzioni";
    const span = r.threshold.weeks > 0 ? ` per ${r.threshold.weeks} settimane` : "";
    const now = r.now === null ? "" : ` (adesso ${FORMAT.pct(r.now)}${r.threshold.weeks > 0 ? `, da ${r.weeksAbove}` : ""})`;
    lines.push(`Gradino ${stepNumber(r.to)}: ${measure} ≥ ${FORMAT.pct(r.threshold.ratio)}${span}${now}`);
  }
  if (v.judges.length) {
    lines.push(`Giudici: ${v.judges.map((j) => `${j.question} ${j.passRate === null ? "—" : FORMAT.pct(j.passRate)} (${EXERCISE_TEXT.judgeState[j.state]})`).join(" · ")}`);
  }
  for (const a of v.alerts) lines.push(`Allarme: ${ALERT_TEXT[a.kind]} · ${alertValueText(a)}`);
  return lines.join("\n");
}
