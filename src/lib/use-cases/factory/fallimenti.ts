/**
 * B5 «Proposte di miglioramento»: i fallimenti di un caso per la skill `/agent-factory:migliora` (RILASCIO-8.3-SPEC.md §2.7;
 * il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5 e §6, scelta 16).
 *
 * - `GET /api/cli/esercizio?caso=&fallimenti=N` (`CliFallimentiResponse` del contratto): solo conteggi e codici degli ultimi
 *   N giorni (7, 30 o 90, le finestre della dashboard; 30 se `fallimenti` c'è senza numero): esecuzioni ed errori, esiti
 *   delle persone, giudici e criteri che non passano, regole scattate, allarmi, gruppi delle evals di main sotto soglia
 *   (8.2a). Mai testi (nemmeno la domanda di un giudice), mai una persona: (B6b) gli esiti delle persone solo da
 *   `AGREEMENT_MIN_OUTCOMES` (20) in su, come «Senza correzioni» della 8.3a; sotto, `esiti` è null e il testo dice perché.
 *   Solo a chi costruisce il caso. Senza `fallimenti` la rotta risponde come nella 8.3a.
 * - **Il suggerimento** (§2.7, «Da fare per te» `valore_migliora`, la soglia la fissa B5): almeno
 *   {@link MIGLIORA_SUGGESTION_MIN_FAILURES} giudizi bocciati dello stesso giudice negli ultimi
 *   {@link MIGLIORA_SUGGESTION_DAYS} giorni, una voce per caso, il giudice con più bocciati: «37 fallimenti dello stesso
 *   giudice in 2 settimane: lancia /agent-factory:migliora.». I giudizi contano solo dopo l'ultima proposta del caso chiusa o
 *   unita, e nessun suggerimento mentre una proposta del caso è aperta (lo legge `use-case-failures.ts`): chi ha già lanciato
 *   la skill non riceve di nuovo la stessa voce.
 *
 * Modulo puro.
 */
import type { IsoDate } from "../types.ts";
import type { AlertKind, AlertSeverity } from "../esercizio/vocab.ts";
import type { CliFallimentiResponse } from "../valore/contract.ts";
import type { Parsed } from "../esercizio/inputs.ts";
import { FAILURES_DEFAULT_DAYS, FAILURES_WINDOWS } from "../valore/vocab.ts";
import { AGREEMENT_MIN_OUTCOMES } from "../esercizio/vocab.ts";
import { ALERT_TEXT, FORMAT } from "../esercizio/text.ts";
import { romeToday } from "../quarter.ts";

/** I fatti letti da `loadCaseFailures` (solo conteggi). */
export interface CaseFailureFacts {
  from: IsoDate;
  to: IsoDate;
  runs: { total: number; errors: number; toPerson: number };
  outcomes: { total: number; corrected: number; rejected: number; different: number };
  judges: Array<{ judge: string; judgments: number; failed: number; critical: boolean; criteria: Array<{ criterion: string; failed: number }> }>;
  rules: { runs: number; fired: number };
  alerts: Array<{ kind: AlertKind; severity: AlertSeverity; judge: string | null; open: boolean; occurrences: number }>;
  evals: { commit: string | null; groups: Array<{ group: string; quality: number; threshold: number | null; below: boolean }> } | null;
  /**
   * I giudizi bocciati per giudice negli ultimi 14 giorni, per il suggerimento: dopo l'ultima proposta del caso chiusa o
   * unita; vuoto mentre una proposta del caso è aperta.
   */
  recentJudgeFailures: Array<{ judge: string; failed: number }>;
}

/** Il suggerimento: almeno tanti giudizi bocciati dello stesso giudice… */
export const MIGLIORA_SUGGESTION_MIN_FAILURES = 20;
/** …negli ultimi tanti giorni («in 2 settimane»). */
export const MIGLIORA_SUGGESTION_DAYS = 14;
/** Il verbo breve della voce `valore_migliora` di «Da fare per te». */
export const MIGLIORA_TODO_BUTTON = "Lancia «migliora»";

/** Quanti giudici, criteri, allarmi e gruppi delle evals porta al massimo la risposta. */
export const FAILURES_LIMITS = Object.freeze({ judges: 20, criteria: 20, alerts: 30, groups: 30 });

/** I testi della CLI («caso», mai «use case» né «caso d'uso») e i rifiuti della rotta. */
export const FAILURES_TEXT = Object.freeze({
  badDays: `fallimenti: ${FAILURES_WINDOWS.slice(0, -1).join(", ")} o ${FAILURES_WINDOWS.at(-1)} giorni (senza numero, ${FAILURES_DEFAULT_DAYS}).`,
  // (B6b) Le parole di «Senza correzioni» della 8.3a (`EXERCISE_TEXT.fewOutcomes`), per gli esiti delle persone.
  fewOutcomes: `Esiti delle persone: si dicono da ${AGREEMENT_MIN_OUTCOMES} in su (misura l'agente, non chi lo usa).`,
  onlyBuilders: "I fallimenti del caso li vede solo chi lo costruisce.",
  suggestion: (failures: number) => `${FORMAT.int(failures)} fallimenti dello stesso giudice in 2 settimane: lancia /agent-factory:migliora.`,
});

const DAY_MS = 86_400_000;

/** `fallimenti` della rotta: null senza il parametro (la risposta della 8.3a), il numero di giorni, o l'errore. */
export function parseFailuresDays(raw: string | null): Parsed<number | null> {
  if (raw === null) return { ok: true, value: null };
  const text = raw.trim();
  if (text === "") return { ok: true, value: FAILURES_DEFAULT_DAYS };
  if (!/^[0-9]{1,3}$/.test(text)) return { ok: false, message: FAILURES_TEXT.badDays };
  const days = Number(text);
  return (FAILURES_WINDOWS as readonly number[]).includes(days) ? { ok: true, value: days } : { ok: false, message: FAILURES_TEXT.badDays };
}

/** La finestra degli ultimi `days` giorni fino a `now`: l'istante da cui si conta e i giorni di Roma da dire. */
export function failuresWindow(days: number, now: Date): { since: Date; from: IsoDate; to: IsoDate } {
  const since = new Date(now.getTime() - days * DAY_MS);
  return { since, from: romeToday(since), to: romeToday(now) };
}

/** Il suggerimento di lanciare `/agent-factory:migliora`, o null. */
export function miglioraSuggestion(facts: Pick<CaseFailureFacts, "recentJudgeFailures">): { judge: string; failures: number; days: number; text: string } | null {
  const top = [...facts.recentJudgeFailures].filter((j) => j.failed >= MIGLIORA_SUGGESTION_MIN_FAILURES).sort((a, b) => b.failed - a.failed || a.judge.localeCompare(b.judge))[0];
  return top ? { judge: top.judge, failures: top.failed, days: MIGLIORA_SUGGESTION_DAYS, text: FAILURES_TEXT.suggestion(top.failed) } : null;
}

// ─── La risposta della CLI ───────────────────────────────────────────

/** «13/11» da «2026-11-13». */
const dayMonth = (day: IsoDate) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
const times = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${FORMAT.int(n)} ${many}`);
const pctOf = (n: number) => FORMAT.pct(n);

function judgesOf(facts: CaseFailureFacts): CliFallimentiResponse["giudici"] {
  return [...facts.judges]
    .sort((a, b) => b.failed - a.failed || b.judgments - a.judgments || a.judge.localeCompare(b.judge))
    .slice(0, FAILURES_LIMITS.judges)
    .map((j) => ({
      giudice: j.judge,
      giudizi: j.judgments,
      bocciati: j.failed,
      critico: j.critical,
      criteri: [...j.criteria]
        .filter((c) => c.failed > 0)
        .sort((a, b) => b.failed - a.failed || a.criterion.localeCompare(b.criterion))
        .slice(0, FAILURES_LIMITS.criteria)
        .map((c) => ({ criterio: c.criterion, bocciati: c.failed })),
    }));
}

function alertsOf(facts: CaseFailureFacts): CliFallimentiResponse["allarmi"] {
  const rank = (a: CaseFailureFacts["alerts"][number]) => (a.open ? 0 : 2) + (a.severity === "critico" ? 0 : 1);
  return [...facts.alerts]
    .sort((a, b) => rank(a) - rank(b) || b.occurrences - a.occurrences || a.kind.localeCompare(b.kind) || (a.judge ?? "").localeCompare(b.judge ?? ""))
    .slice(0, FAILURES_LIMITS.alerts)
    .map((a) => ({ tipo: a.kind, gravita: a.severity, giudice: a.judge, aperto: a.open, volte: a.occurrences }));
}

function evalsOf(facts: CaseFailureFacts): CliFallimentiResponse["evals"] {
  if (!facts.evals) return null;
  return {
    commit: facts.evals.commit,
    gruppi: [...facts.evals.groups]
      .sort((a, b) => Number(b.below) - Number(a.below) || a.group.localeCompare(b.group))
      .slice(0, FAILURES_LIMITS.groups)
      .map((g) => ({ gruppo: g.group, qualita: g.quality, soglia: g.threshold, sotto: g.below })),
  };
}

function failuresText(code: string, days: number, r: Omit<CliFallimentiResponse, "testo">): string {
  const lines = [`${code} · i fallimenti degli ultimi ${FORMAT.int(days)} giorni (dal ${dayMonth(r.dal)} al ${dayMonth(r.al)})`];
  const e = r.esecuzioni;
  lines.push(e.totale === 0 ? "Esecuzioni: 0" : `Esecuzioni: ${FORMAT.int(e.totale)} · in errore ${FORMAT.int(e.errori)} · passate a una persona ${FORMAT.int(e.aUnaPersona)}`);
  const o = r.esiti;
  lines.push(o === null ? FAILURES_TEXT.fewOutcomes : `Esiti delle persone: ${FORMAT.int(o.totale)} · corrette ${FORMAT.int(o.corrette)} · rifiutate ${FORMAT.int(o.rifiutate)} · diverse ${FORMAT.int(o.diverse)}`);
  if (r.giudici.length === 0) lines.push("Giudici: nessun giudizio");
  for (const j of r.giudici) {
    const criteria = j.criteri.map((c) => ` · ${c.criterio} ${FORMAT.int(c.bocciati)}`).join("");
    lines.push(`Giudice ${j.giudice}${j.critico ? " (critico)" : ""}: ${FORMAT.int(j.bocciati)} bocciati su ${FORMAT.int(j.giudizi)}${criteria}`);
  }
  lines.push(r.regole.scattate === 0 ? "Regole «decide una persona»: mai scattate" : `Regole «decide una persona»: scattate ${times(r.regole.scattate, "volta", "volte")} in ${times(r.regole.esecuzioni, "esecuzione", "esecuzioni")}`);
  if (r.allarmi.length === 0) lines.push("Allarmi: nessuno");
  for (const a of r.allarmi) {
    lines.push(`Allarme: ${ALERT_TEXT[a.tipo]}${a.giudice ? ` (${a.giudice})` : ""} · ${a.gravita === "critico" ? "critico" : "da guardare"} · ${a.aperto ? "aperto" : "chiuso"} · ${times(a.volte, "volta", "volte")}`);
  }
  if (!r.evals) lines.push("Evals di main: nessuna");
  else {
    const groups = r.evals.gruppi.map((g) => `${g.gruppo} ${pctOf(g.qualita)}${g.sotto && g.soglia !== null ? ` sotto la soglia del ${pctOf(g.soglia)}` : g.sotto ? " sotto la soglia" : ""}`);
    lines.push(`Evals di main${r.evals.commit ? ` (${r.evals.commit.slice(0, 7)})` : ""}: ${groups.length ? groups.join(" · ") : "nessun gruppo"}`);
  }
  if (r.suggerimento) lines.push(`Suggerimento: ${r.suggerimento.testo}`);
  return lines.join("\n");
}

/** (B6b) Gli esiti delle persone, solo da {@link AGREEMENT_MIN_OUTCOMES} in su: con meno sarebbe il voto di poche persone. */
function outcomesOf(facts: CaseFailureFacts): CliFallimentiResponse["esiti"] {
  const o = facts.outcomes;
  return o.total >= AGREEMENT_MIN_OUTCOMES ? { totale: o.total, corrette: o.corrected, rifiutate: o.rejected, diverse: o.different } : null;
}

export function failuresPayload(code: string, facts: CaseFailureFacts, days: number): CliFallimentiResponse {
  const suggestion = miglioraSuggestion(facts);
  const body: Omit<CliFallimentiResponse, "testo"> = {
    caso: code,
    giorni: days,
    dal: facts.from,
    al: facts.to,
    esecuzioni: { totale: facts.runs.total, errori: facts.runs.errors, aUnaPersona: facts.runs.toPerson },
    esiti: outcomesOf(facts),
    giudici: judgesOf(facts),
    regole: { esecuzioni: facts.rules.runs, scattate: facts.rules.fired },
    allarmi: alertsOf(facts),
    evals: evalsOf(facts),
    suggerimento: suggestion ? { giudice: suggestion.judge, bocciati: suggestion.failures, giorni: suggestion.days, testo: suggestion.text } : null,
  };
  return { ...body, testo: failuresText(code, days, body) };
}
