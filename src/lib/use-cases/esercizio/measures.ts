/**
 * Le misure dell'esercizio (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §2.2, §2.4, §2.5): i numeri degli ultimi 7
 * giorni, le settimane sopra la soglia per salire di gradino, la taratura dei giudici, la prova al 10 % e il confronto tra
 * due rilasci. Senza database: le letture (`use-case-esercizio.ts`) danno i conteggi, qui le regole.
 *
 * Si misura l'agente, mai le persone: tutti i conteggi sono per caso. Modulo puro: import relativi `.ts`.
 */
import {
  WEEKS_LOOKED,
  AGREEMENT_MIN_OUTCOMES,
  CATALOGUE_STEP_THRESHOLDS,
  JUDGE_CALIBRATED_RATIO,
  JUDGE_CALIBRATION_WINDOW,
  STEPS,
  TRIAL_MIN_RUNS,
  stepNumber,
  stepOfNumber,
  type AlertThresholds,
  type JudgeState,
  type Step,
  type StepThreshold,
} from "./vocab.ts";
import type { StepThresholdOverride } from "./inputs.ts";

// ─── I numeri di una finestra ────────────────────────────────────────

/** I conteggi di un insieme di esecuzioni (una finestra di tempo, un rilascio, un braccio della prova). */
export interface RunCounts {
  runs: number;
  /** `fatto`: fatte da sole. */
  done: number;
  /** `passato_a_una_persona`. */
  toPerson: number;
  errors: number;
  /** Con l'esito di una persona. */
  outcomes: number;
  /** `accettata` più `uguale`: senza correzioni. */
  clean: number;
  /** La somma dei costi in dollari e quante esecuzioni hanno un costo. */
  costSum: number;
  costRuns: number;
  /** Con il modello di riserva. */
  fallback: number;
  /** I giudizi sul lavoro e quanti passano. */
  judged: number;
  judgedPassed: number;
  /** Il p95 della durata, in millisecondi; null senza esecuzioni. */
  p95Ms: number | null;
}

export const EMPTY_COUNTS: Readonly<RunCounts> = Object.freeze({ runs: 0, done: 0, toPerson: 0, errors: 0, outcomes: 0, clean: 0, costSum: 0, costRuns: 0, fallback: 0, judged: 0, judgedPassed: 0, p95Ms: null });

const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : null);

/** Ai gradini 3-4 le persone non vedono le uscite: la misura è «fatte da solo», non «senza correzioni». */
export function autonomous(step: Step): boolean {
  return stepNumber(step) >= 3;
}

/** I quattro numeri di «Esercizio» (ultimi 7 giorni). */
export interface WindowNumbers {
  runs: number;
  /** Gradini 0-2: senza correzioni sugli esiti; gradini 3-4: fatte da solo sulle esecuzioni. Null senza base. */
  quality: number | null;
  qualityKind: "senza_correzioni" | "da_solo";
  /** Quanti esiti dietro «Senza correzioni» (la soglia d'accordo si mostra solo da 20 in su). */
  outcomes: number;
  toPerson: number | null;
  costPerRunUsd: number | null;
}

export function windowNumbers(c: RunCounts, step: Step): WindowNumbers {
  const solo = autonomous(step);
  return {
    runs: c.runs,
    quality: solo ? ratio(c.done, c.runs) : ratio(c.clean, c.outcomes),
    qualityKind: solo ? "da_solo" : "senza_correzioni",
    outcomes: c.outcomes,
    toPerson: ratio(c.toPerson, c.runs),
    costPerRunUsd: c.costRuns > 0 ? c.costSum / c.costRuns : null,
  };
}

/** «Senza correzioni» si dice solo da {@link AGREEMENT_MIN_OUTCOMES} esiti in su: con meno, sarebbe il voto di poche persone. */
export function shownQuality(n: WindowNumbers): number | null {
  if (n.qualityKind === "senza_correzioni" && n.outcomes < AGREEMENT_MIN_OUTCOMES) return null;
  return n.quality;
}

// ─── Salire di gradino ───────────────────────────────────────────────

/** Una settimana (7 giorni) di misure per salire, dalla più recente. */
export interface WeekFacts {
  outcomes: number;
  clean: number;
  /** Giudizi sul lavoro fatto da solo (gradini 3-4, `fatto`) e quanti passano: la misura per il gradino 4. */
  autoJudged: number;
  autoPassed: number;
}

/** La soglia per salire a `to`: il catalogo, poi la ricetta (più avanti), poi `agent.yaml`. */
export function stepThresholdFor(to: Exclude<Step, "0_ombra">, override: StepThresholdOverride | undefined): StepThreshold {
  const base = CATALOGUE_STEP_THRESHOLDS[to];
  return {
    ...base,
    ratio: override?.ratio ?? base.ratio,
    weeks: override?.weeks ?? base.weeks,
    minimum: override?.minimum ?? base.minimum,
  };
}

/** Il gradino dopo `step`, o null al gradino 4. */
export function nextStep(step: Step): Exclude<Step, "0_ombra"> | null {
  const next = stepOfNumber(stepNumber(step) + 1);
  return next && next !== "0_ombra" ? next : null;
}

/** Le settimane che si guardano al massimo (quelle che la lettura carica): anche il massimo di `settimane` in `agent.yaml`. */
export { WEEKS_LOOKED };

/** Il rapporto di una settimana per salire a `to`: giudici per il gradino 4, altrimenti senza correzioni. */
function weekRatio(w: WeekFacts, to: Step): { ratio: number | null; base: number } {
  if (to === "4_da_solo") return { ratio: ratio(w.autoPassed, w.autoJudged), base: w.autoJudged };
  return { ratio: ratio(w.clean, w.outcomes), base: w.outcomes };
}

/** Le settimane di fila, dalla più recente, sopra la soglia (una settimana senza base interrompe la fila). */
export function weeklyStreak(weeks: readonly WeekFacts[], to: Step, threshold: number): number {
  let n = 0;
  for (const w of weeks) {
    const r = weekRatio(w, to);
    if (r.ratio === null || r.ratio < threshold) break;
    n++;
  }
  return n;
}

export interface StepReadiness {
  /** Il gradino successivo; null al gradino 4. */
  to: Exclude<Step, "0_ombra"> | null;
  threshold: StepThreshold | null;
  /** La misura di adesso: l'ultima settimana (per il gradino 1, il totale delle settimane guardate). */
  now: number | null;
  /** Le settimane di fila sopra la soglia. */
  weeksAbove: number;
  /** Gli esiti (o i giudizi) nel periodo della soglia. */
  total: number;
  /** Nessun allarme critico nel periodo. */
  calm: boolean;
  judgesOk: boolean;
  ready: boolean;
}

/**
 * Le misure per il gradino successivo (§2.2): ognuna delle ultime N settimane sopra la soglia, almeno il minimo nel
 * periodo, nessun allarme critico da `calmWeeks` settimane, i giudici del caso tarati dove serve. Per il gradino 1 (dall'ombra)
 * una volta sola, sul totale delle settimane guardate.
 */
export function stepReadiness(i: {
  step: Step;
  weeks: readonly WeekFacts[];
  overrides: Partial<Record<Step, StepThresholdOverride>>;
  /** L'ultimo allarme critico aperto (anche già chiuso), o null. */
  lastCriticalAt: Date | null;
  judgesCalibrated: boolean;
  now: Date;
}): StepReadiness {
  const to = nextStep(i.step);
  if (!to) return { to: null, threshold: null, now: null, weeksAbove: 0, total: 0, calm: true, judgesOk: true, ready: false };
  const threshold = stepThresholdFor(to, i.overrides[to]);
  const span = threshold.weeks > 0 ? i.weeks.slice(0, threshold.weeks) : i.weeks.slice(0, 4);
  const total = span.reduce((sum, w) => sum + weekRatio(w, to).base, 0);
  let current: number | null;
  let weeksAbove: number;
  if (threshold.weeks === 0) {
    const sum = span.reduce((acc, w) => ({ outcomes: acc.outcomes + w.outcomes, clean: acc.clean + w.clean, autoJudged: acc.autoJudged + w.autoJudged, autoPassed: acc.autoPassed + w.autoPassed }), { outcomes: 0, clean: 0, autoJudged: 0, autoPassed: 0 });
    const r = weekRatio(sum, to);
    weeksAbove = r.ratio !== null && r.ratio >= threshold.ratio ? 1 : 0;
    current = shown(r);
  } else {
    current = i.weeks[0] ? shown(weekRatio(i.weeks[0], to)) : null;
    weeksAbove = weeklyStreak(i.weeks, to, threshold.ratio);
  }
  const calm = threshold.calmWeeks === 0 || !i.lastCriticalAt || i.now.getTime() - i.lastCriticalAt.getTime() >= threshold.calmWeeks * 7 * 86_400_000;
  const judgesOk = !threshold.judgesCalibrated || i.judgesCalibrated;
  const enoughWeeks = threshold.weeks === 0 ? weeksAbove === 1 : weeksAbove >= threshold.weeks;
  return { to, threshold, now: current, weeksAbove, total, calm, judgesOk, ready: enoughWeeks && total >= threshold.minimum && calm && judgesOk };
}

/** «Adesso X %» si dice solo da {@link AGREEMENT_MIN_OUTCOMES} esiti (o giudizi) in su: con meno, sarebbe il voto di poche persone. */
function shown(r: { ratio: number | null; base: number }): number | null {
  return r.base >= AGREEMENT_MIN_OUTCOMES ? r.ratio : null;
}

/** Le misure fotografate per la richiesta di un gradino: quello che vede l'AI Board. */
export function readinessSnapshot(r: StepReadiness, n: WindowNumbers): Record<string, number | boolean | string | null> {
  return {
    verso: r.to,
    soglia: r.threshold?.ratio ?? null,
    settimane: r.threshold?.weeks ?? null,
    minimo: r.threshold?.minimum ?? null,
    adesso: r.now === null ? null : Math.round(r.now * 1000) / 1000,
    settimaneSopra: r.weeksAbove,
    totale: r.total,
    senzaAllarmi: r.calm,
    giudiciTarati: r.judgesOk,
    pronto: r.ready,
    esecuzioni7: n.runs,
    qualita7: shownQuality(n) === null ? null : Math.round((shownQuality(n) as number) * 1000) / 1000,
  };
}

// ─── I giudici ───────────────────────────────────────────────────────

/** Lo stato di un giudice dagli ultimi confronti con le persone (dal più recente): «nuovo», «tarato», «da tarare». */
export function judgeCalibration(comparisons: readonly boolean[]): { state: JudgeState; agreement: number | null; count: number } {
  const last = comparisons.slice(0, JUDGE_CALIBRATION_WINDOW);
  if (last.length < JUDGE_CALIBRATION_WINDOW) return { state: "nuovo", agreement: last.length ? last.filter(Boolean).length / last.length : null, count: last.length };
  const agreement = last.filter(Boolean).length / last.length;
  return { state: agreement >= JUDGE_CALIBRATED_RATIO ? "tarato" : "da_tarare", agreement, count: last.length };
}

/**
 * L'accordo tra un giudice che valuta tutta l'uscita e la persona: il giudice passa e la persona accetta (o in ombra è
 * uguale), oppure il giudice boccia e la persona corregge, rifiuta o fa diverso.
 */
export function judgeAgreesWithOutcome(passed: boolean, outcome: string): boolean {
  const clean = outcome === "accettata" || outcome === "uguale";
  return passed === clean;
}

// ─── La prova al 10 % ────────────────────────────────────────────────

export type TrialVerdict =
  | { kind: "in_corso"; baseRuns: number; trialRuns: number }
  | { kind: "conviene" | "non_conviene"; qualityBase: number | null; qualityTrial: number | null; costChange: number | null; baseRuns: number; trialRuns: number };

/** La qualità di un braccio: gradini 0-2 senza correzioni, gradini 3-4 fatte da solo. */
function armQuality(c: RunCounts, step: Step): number | null {
  return autonomous(step) ? ratio(c.done, c.runs) : ratio(c.clean, c.outcomes);
}

/**
 * Da {@link TRIAL_MIN_RUNS} esecuzioni per braccio (§2.4.4): conviene se la prova rende almeno come la base (al massimo 2
 * punti sotto, errori non più di 1 punto sopra) e costa almeno il 10 % in meno, oppure rende più di 2 punti sopra senza
 * costare di più. Altrimenti non conviene: si toglie la prova.
 */
export function trialVerdict(base: RunCounts, trial: RunCounts, step: Step): TrialVerdict {
  if (base.runs < TRIAL_MIN_RUNS || trial.runs < TRIAL_MIN_RUNS) return { kind: "in_corso", baseRuns: base.runs, trialRuns: trial.runs };
  const qb = armQuality(base, step);
  const qt = armQuality(trial, step);
  const cb = base.costRuns > 0 ? base.costSum / base.costRuns : null;
  const ct = trial.costRuns > 0 ? trial.costSum / trial.costRuns : null;
  const costChange = cb !== null && ct !== null && cb > 0 ? (ct - cb) / cb : null;
  const eb = base.errors / base.runs;
  const et = trial.errors / trial.runs;
  const asGood = qb !== null && qt !== null && qt >= qb - 0.02 && et <= eb + 0.01;
  const cheaper = costChange !== null && costChange <= -0.1;
  const better = qb !== null && qt !== null && qt > qb + 0.02 && et <= eb + 0.01 && (costChange === null || costChange <= 0);
  return { kind: (asGood && cheaper) || better ? "conviene" : "non_conviene", qualityBase: qb, qualityTrial: qt, costChange, baseRuns: base.runs, trialRuns: trial.runs };
}

// ─── Dopo il rilascio ────────────────────────────────────────────────

/** Che cosa è peggiorato con il rilascio nuovo rispetto a quello di prima. */
export type ReleaseWorse = "errori" | "accordo" | "giudici" | "costo" | "tempi";

/** Le esecuzioni del rilascio nuovo prima di confrontare (con meno sarebbe rumore). */
export const RELEASE_MIN_RUNS = 20;

/**
 * Il rilascio nuovo (le prime 200 esecuzioni, o i primi 3 giorni) contro le ultime 2 settimane del rilascio di prima
 * (§2.4.3), con le soglie della tabella degli allarmi: errori sopra la soglia e oltre 2 punti più di prima; senza correzioni
 * o giudici giù di almeno 5 punti; costo per esecuzione o p95 oltre le volte della tabella. `ready` è falso finché il
 * rilascio nuovo non ha abbastanza esecuzioni.
 */
export function releaseRegression(current: RunCounts, previous: RunCounts, t: AlertThresholds): { ready: boolean; worse: ReleaseWorse[] } {
  if (current.runs < RELEASE_MIN_RUNS || previous.runs < RELEASE_MIN_RUNS) return { ready: false, worse: [] };
  const worse: ReleaseWorse[] = [];
  const errNow = current.errors / current.runs;
  const errBefore = previous.errors / previous.runs;
  if (errNow >= t.errori && errNow > errBefore + 0.02) worse.push("errori");
  if (current.outcomes >= AGREEMENT_MIN_OUTCOMES && previous.outcomes >= AGREEMENT_MIN_OUTCOMES) {
    if ((ratio(current.clean, current.outcomes) ?? 0) < (ratio(previous.clean, previous.outcomes) ?? 0) - 0.05) worse.push("accordo");
  }
  if (current.judged >= AGREEMENT_MIN_OUTCOMES && previous.judged >= AGREEMENT_MIN_OUTCOMES) {
    if ((ratio(current.judgedPassed, current.judged) ?? 0) < (ratio(previous.judgedPassed, previous.judged) ?? 0) - t.giudiceCalo) worse.push("giudici");
  }
  if (current.costRuns > 0 && previous.costRuns > 0) {
    const now = current.costSum / current.costRuns;
    const before = previous.costSum / previous.costRuns;
    if (before > 0 && now > before * t.costoMedia) worse.push("costo");
  }
  if (current.p95Ms !== null && previous.p95Ms !== null && previous.p95Ms > 0 && current.p95Ms > previous.p95Ms * t.lentezza) worse.push("tempi");
  return { ready: true, worse };
}

/** Tutti i gradini con il loro numero, per i pannelli. */
export const STEP_LADDER: readonly { step: Step; n: number }[] = Object.freeze(STEPS.map((step, n) => ({ step, n })));
