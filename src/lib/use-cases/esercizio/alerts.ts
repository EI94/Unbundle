/**
 * Gli allarmi dell'esercizio (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §2.3): quando si aprono, quanto sono gravi
 * e quando si chiudono da soli. Senza database: il controllo (`use-case-esercizio-check.ts`) dà i fatti, qui le regole.
 *
 * - Un allarme aperto per caso e tipo (per i giudici, per giudice): se ricapita cresce il conteggio.
 * - Ogni regola dice `apri`, `chiudi` o niente (`resta`: senza abbastanza fatti non si decide).
 * - Un giudice non ancora tarato apre solo allarmi «da guardare». «Un giudice critico boccia» si chiude solo a mano.
 * - Ai gradini 3-4 un allarme critico riporta l'agente al gradino 2 (`fallsBack`), mai lo ferma (D5).
 *
 * Modulo puro: import relativi `.ts`.
 */
import { releaseRegression, type ReleaseWorse, type RunCounts } from "./measures.ts";
import {
  ALARM_FALLBACK_STEP,
  CATALOGUE_ALERT_THRESHOLDS,
  CATALOGUE_STEP_THRESHOLDS,
  DEFAULT_USD_TO_EUR,
  stepNumber,
  type AlertKind,
  type AlertSeverity,
  type AlertThresholds,
  type JudgeState,
  type SettableAlertThreshold,
  type Step,
} from "./vocab.ts";

/** I fatti di un allarme, da mostrare: il valore, la soglia, il solito, la finestra, il rilascio, il giudice. Mai un testo. */
export interface AlertFacts {
  valore?: number;
  soglia?: number;
  solito?: number;
  finestra?: number;
  rilascio?: string;
  peggio?: ReleaseWorse[];
}

export type AlertDecision =
  | { kind: AlertKind; judge: string | null; action: "apri"; severity: AlertSeverity; facts: AlertFacts }
  | { kind: AlertKind; judge: string | null; action: "chiudi" };

/** Un giudice del caso con le sue misure. */
export interface JudgeFacts {
  key: string;
  critical: boolean;
  threshold: number;
  state: JudgeState;
  /** Gli ultimi 7 giorni: giudizi e quanti passano. */
  judged7: number;
  passed7: number;
  /** La media delle ultime 4 settimane (passano sul totale), o null. */
  avg4w: number | null;
  /** Bocciature di questo giudice dopo l'ultimo allarme chiuso a mano (solo i critici). */
  failsSinceClosed: number;
}

/** Tutto quello che il controllo sa di un caso, adesso. */
export interface CheckFacts {
  now: Date;
  step: Step;
  /** Le ultime esecuzioni (al più la finestra degli errori): quante e quante in errore. */
  recent: { runs: number; errors: number };
  /** L'ultimo battito, o null se l'agente non l'ha mai mandato (non gira da solo). */
  lastHeartbeatAt: Date | null;
  /** L'ultima esecuzione, o null. */
  lastRunAt: Date | null;
  /** L'intervallo solito tra due esecuzioni in quest'ora della settimana, in minuti (4 settimane); null se non si sa. */
  usualGapMinutes: number | null;
  /** Gli esiti degli ultimi 7 giorni: «senza correzioni» della settimana. */
  week: { outcomes: number; clean: number };
  judges: readonly JudgeFacts[];
  /** Il rilascio di adesso e quello di prima, con i loro conteggi (§2.4.3); null senza due rilasci. */
  release: { current: string; currentCounts: RunCounts; previousCounts: RunCounts } | null;
  /** Il costo del mese in dollari, la stima del progetto in euro al mese, il costo per esecuzione (7 giorni e 4 settimane). */
  cost: { monthUsd: number; estimateMonthlyEur: number | null; perRun7: number | null; perRun4w: number | null };
  /** Il p95 di oggi e la media dei p95 giornalieri delle 4 settimane, in millisecondi. */
  latency: { p95Today: number | null; p95Avg4w: number | null };
  /** Le esecuzioni di oggi e quante con la riserva. */
  fallback: { runs: number; used: number };
  /** Il cambio da USD a euro (8.3a: il valore predefinito). */
  usdToEur?: number;
}

/** Le soglie degli allarmi: il catalogo, poi `agent.yaml` (`allarmi:`). */
export function alertThresholdsWith(overrides: Partial<Record<SettableAlertThreshold, number>> | null | undefined): AlertThresholds {
  return { ...CATALOGUE_ALERT_THRESHOLDS, ...(overrides ?? {}) };
}

const open = (kind: AlertKind, severity: AlertSeverity, facts: AlertFacts, judge: string | null = null): AlertDecision => ({ kind, judge, action: "apri", severity, facts });
const close = (kind: AlertKind, judge: string | null = null): AlertDecision => ({ kind, judge, action: "chiudi" });
const round = (n: number, digits = 4) => Math.round(n * 10 ** digits) / 10 ** digits;

/**
 * La soglia di «senza correzioni» del gradino di adesso: quella con cui ci si è entrati (gradini 1-2), del catalogo o di
 * `agent.yaml` (`gradini.soglie`).
 */
export function currentStepFloor(step: Step, overrides: Partial<Record<Step, { ratio?: number }>> = {}): number | null {
  const n = stepNumber(step);
  if (n < 1 || n > 2) return null;
  return overrides[step]?.ratio ?? CATALOGUE_STEP_THRESHOLDS[step as "1_propone" | "2_approva_una_persona"].ratio;
}

/** Le decisioni di tutte le regole, per un caso. `stepFloor`: la soglia del gradino di adesso, se `agent.yaml` la cambia. */
export function evaluateAlerts(f: CheckFacts, t: AlertThresholds, stepFloor: number | null = currentStepFloor(f.step)): AlertDecision[] {
  const out: AlertDecision[] = [];
  const minutesSince = (d: Date | null) => (d ? (f.now.getTime() - d.getTime()) / 60_000 : null);

  // Errori in aumento: almeno il 5 % delle ultime 50 esecuzioni, con almeno 3 errori; si chiude sotto il 2 %.
  if (f.recent.runs > 0) {
    const share = f.recent.errors / f.recent.runs;
    if (f.recent.errors >= t.erroriMinimo && share >= t.errori) out.push(open("errori", "critico", { valore: round(share), soglia: t.errori, finestra: f.recent.runs }));
    else if (f.recent.runs >= Math.min(t.erroriFinestra, 10) && share < t.erroriRientro) out.push(close("errori"));
  }

  // L'agente non dà segni: solo per chi manda il battito; si chiude al primo battito.
  const silent = minutesSince(f.lastHeartbeatAt);
  if (silent !== null) {
    if (silent >= t.silenzioMinuti) out.push(open("silenzio", "critico", { valore: Math.round(silent), soglia: t.silenzioMinuti }));
    else out.push(close("silenzio"));
  }

  // Meno lavoro del solito: il battito arriva, ma nessuna esecuzione da 3 volte l'intervallo solito (mai meno di 6 ore).
  if (silent !== null && silent < t.silenzioMinuti && f.usualGapMinutes !== null) {
    const limit = Math.max(t.pocoLavoroOre * 60, t.pocoLavoroVolte * f.usualGapMinutes);
    const idle = minutesSince(f.lastRunAt);
    if (idle !== null && idle >= limit) out.push(open("poco_lavoro", "da_guardare", { valore: Math.round(idle), soglia: Math.round(limit), solito: Math.round(f.usualGapMinutes) }));
    else if (idle !== null) out.push(close("poco_lavoro"));
  }

  // I giudici.
  for (const j of f.judges) {
    // Un giudice critico boccia: si apre a ogni bocciatura dopo l'ultima chiusura, si chiude solo a mano. Non tarato: da guardare.
    if (j.critical && j.failsSinceClosed > 0) out.push(open("giudice_critico", j.state === "tarato" ? "critico" : "da_guardare", { valore: j.failsSinceClosed }, j.key));
    // Un giudice trova più errori: solo tarato; sotto la sua soglia, o giù di 5 punti sulla media di 4 settimane.
    if (j.state === "tarato" && j.judged7 > 0) {
      const rate = j.passed7 / j.judged7;
      const down = j.avg4w !== null && rate <= j.avg4w - t.giudiceCalo;
      if (rate < j.threshold || down) out.push(open("giudice", "da_guardare", { valore: round(rate), soglia: j.threshold, ...(j.avg4w !== null ? { solito: round(j.avg4w) } : {}) }, j.key));
      else out.push(close("giudice", j.key));
    }
  }

  // Dopo il rilascio: critico per gli errori, se no da guardare; si chiude quando un rilascio nuovo rientra.
  if (f.release) {
    const r = releaseRegression(f.release.currentCounts, f.release.previousCounts, t);
    if (r.ready && r.worse.length > 0) out.push(open("dopo_rilascio", r.worse.includes("errori") ? "critico" : "da_guardare", { rilascio: f.release.current.slice(0, 7), peggio: r.worse }));
    else if (r.ready) out.push(close("dopo_rilascio"));
  }

  // Accordo sotto la soglia: «senza correzioni» della settimana sotto la soglia del gradino di adesso; si chiude sopra.
  if (stepFloor !== null && f.week.outcomes >= 20) {
    const clean = f.week.clean / f.week.outcomes;
    if (clean < stepFloor) out.push(open("accordo", "da_guardare", { valore: round(clean), soglia: stepFloor, finestra: f.week.outcomes }));
    else out.push(close("accordo"));
  }

  // Costa più del previsto: il mese oltre il 120 % della stima, o il costo per esecuzione oltre il doppio della media.
  const usdToEur = f.usdToEur ?? DEFAULT_USD_TO_EUR;
  const monthEur = f.cost.monthUsd * usdToEur;
  const overEstimate = f.cost.estimateMonthlyEur !== null && f.cost.estimateMonthlyEur > 0 && monthEur > f.cost.estimateMonthlyEur * t.costoStima;
  const overAverage = f.cost.perRun7 !== null && f.cost.perRun4w !== null && f.cost.perRun4w > 0 && f.cost.perRun7 > f.cost.perRun4w * t.costoMedia;
  if (overEstimate) out.push(open("costo", "da_guardare", { valore: Math.round(monthEur), soglia: Math.round((f.cost.estimateMonthlyEur as number) * t.costoStima) }));
  else if (overAverage) out.push(open("costo", "da_guardare", { valore: round(f.cost.perRun7 as number, 6), solito: round(f.cost.perRun4w as number, 6) }));
  else if (f.cost.monthUsd > 0 || f.cost.perRun7 !== null) out.push(close("costo"));

  // Più lento del solito: il p95 di oggi oltre il doppio della media di 4 settimane.
  if (f.latency.p95Today !== null && f.latency.p95Avg4w !== null && f.latency.p95Avg4w > 0) {
    if (f.latency.p95Today > f.latency.p95Avg4w * t.lentezza) out.push(open("lentezza", "da_guardare", { valore: Math.round(f.latency.p95Today), solito: Math.round(f.latency.p95Avg4w) }));
    else out.push(close("lentezza"));
  }

  // Usa spesso la riserva: oltre il 10 % delle esecuzioni del giorno; si chiude sotto il 5 %.
  if (f.fallback.runs > 0) {
    const share = f.fallback.used / f.fallback.runs;
    if (share > t.riserva) out.push(open("riserva", "da_guardare", { valore: round(share), soglia: t.riserva, finestra: f.fallback.runs }));
    else if (share < t.riservaRientro) out.push(close("riserva"));
  }
  return out;
}

/** Ai gradini 3-4 un allarme critico riporta l'agente al gradino 2 (D5): il gradino dove scendere, o null. */
export function fallsBack(step: Step, severity: AlertSeverity): Step | null {
  return severity === "critico" && stepNumber(step) >= 3 ? ALARM_FALLBACK_STEP : null;
}

/** Vero per gli allarmi che si chiudono solo a mano. */
export function manualOnly(kind: AlertKind): boolean {
  return kind === "giudice_critico";
}
