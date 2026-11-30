/**
 * La risposta di `GET /api/cli/esercizio` (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §6.1): tutto quello che
 * mostra «Esercizio», in chiavi italiane come il resto della CLI, più il blocco di testo da stampare (`testo`). Mai la chiave
 * dell'agente (solo il suo stato), mai una persona (lo storico dice il lato), mai il testo di un giudizio.
 *
 * Modulo puro: import relativi `.ts`.
 */
import { agentKeyState, type AgentKeyRow } from "./keys.ts";
import type { ExerciseAbilities } from "./rules.ts";
import { STEP_TEXT } from "./text.ts";
import { alertValueText, exerciseCliText, type ExerciseFacts, type ExerciseView } from "./view.ts";
import { stepNumber } from "./vocab.ts";

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const round = (n: number | null) => (n === null ? null : Math.round(n * 1000) / 1000);

/**
 * `keys`: le chiavi dell'agente, solo per chi costruisce (Lateral Space compreso); null ai ruoli del cliente, che non vedono
 * né la chiave né la prova al 10 %, come nella pagina.
 */
export function exerciseCliPayload(code: string, read: { facts: ExerciseFacts; view: ExerciseView; abilities: ExerciseAbilities }, keys: readonly AgentKeyRow[] | null, now: Date) {
  const { facts: f, view: v, abilities: a } = read;
  const key = keys ? agentKeyState(keys, now) : null;
  return {
    caso: code,
    stato: {
      acceso: v.active,
      gradino: v.step,
      numero: stepNumber(v.step),
      nome: STEP_TEXT[v.step].name,
      versione: f.version,
      fermo: f.active ? null : { da: iso(f.stoppedAt), lato: f.stoppedSide, nota: f.stoppedNote },
      chiesto: f.requestedStep ? { gradino: f.requestedStep, il: iso(f.requestedAt) } : null,
      ultimaLettura: iso(f.lastReadAt),
      ultimoBattito: iso(f.lastHeartbeatAt),
      // La CLI dice «caso», mai «use case» (come i suoi messaggi).
      riga: v.stateLine.replace(/\blo use case\b/g, "il caso").replace(/\buse case\b/g, "caso"),
    },
    numeri: {
      esecuzioni: v.numbers.runs,
      qualita: round(v.quality),
      misura: v.numbers.qualityKind,
      aUnaPersona: round(v.numbers.toPerson),
      costoPerEsecuzioneUsd: v.numbers.costPerRunUsd === null ? null : Math.round(v.numbers.costPerRunUsd * 1e6) / 1e6,
      giorni: 7,
    },
    allarmi: v.alerts.map((al) => ({ id: al.id, tipo: al.kind, gravita: al.severity, giudice: al.judge, da: iso(al.openedAt), volte: al.occurrences, testo: alertValueText(al) })),
    gradini: {
      prossimo: v.readiness.to,
      soglia: v.readiness.threshold ? { misura: round(v.readiness.threshold.ratio), settimane: v.readiness.threshold.weeks, minimo: v.readiness.threshold.minimum } : null,
      adesso: round(v.readiness.now),
      settimaneSopra: v.readiness.weeksAbove,
      // Si può chiedere adesso: misure pronte, agente acceso, nessuna richiesta aperta, dal collaudo in poi.
      pronto: v.readyToAsk,
    },
    giudici: {
      attivi: f.judges.on,
      campione: f.judges.sample,
      tettoUsd: f.judges.capUsd,
      spesaMeseUsd: Math.round(f.judges.monthSpendUsd * 100) / 100,
      elenco: v.judges.map((j) => ({ chiave: j.key, domanda: j.question, critico: j.critical, stato: j.state, passa: round(j.passRate), su: j.judged })),
      daRivedere: a.reviewJudgments ? v.review.map((r) => ({ id: r.id, giudice: r.judge, esecuzione: r.runRef, passa: r.passed, criterio: r.criterion, traccia: r.traceUrl })) : [],
    },
    prova: keys && v.trial ? { ruolo: v.trial.role, modello: v.trial.model, esito: v.trial.verdict.kind, esecuzioni: v.trial.runs } : null,
    storico: v.history.map((h) => ({ cosa: h.kind, da: h.fromStep, a: h.toStep, lato: h.side, nota: h.note, quando: h.at.toISOString() })),
    chiave: key ? { stato: key.kind, ...("key" in key ? { prefisso: key.key.prefix, scade: iso(key.key.expiresAt), ultimoUso: iso(key.key.lastUsedAt) } : {}) } : null,
    puoi: {
      fermare: a.stop,
      riaccendere: a.restart,
      chiedere: a.requestStep,
      approvare: a.approveStep,
      chiedereModifica: a.askChange,
      scendere: a.stepDown,
      chiudereAllarmi: a.closeAlert,
      rivedereGiudizi: a.reviewJudgments,
    },
    testo: exerciseCliText(code, v, { builder: keys !== null }),
  };
}
