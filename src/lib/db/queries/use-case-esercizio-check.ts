/**
 * Il controllo dell'esercizio (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §2.3, D5, D6): a ogni sintesi, battito e
 * lettura dello stato (al più una volta al minuto per caso, `last_check_at`) e ogni giorno dal cron di Unbundle.
 *
 * 1. **Un caso sospeso o chiuso ferma l'agente** (lo storico dice «da Unbundle»); l'agente lo sa già dalla lettura dello
 *    stato, qui si scrive e si avvisa.
 * 2. **Gli allarmi** (`evaluateAlerts`): uno aperto per caso, tipo e giudice; si aprono, si rinnovano e si chiudono da soli
 *    (tranne «Un giudice critico boccia», solo a mano). Un allarme nuovo: la campanella a chi costruisce; se critico, anche
 *    l'e-mail (al più una al giorno per caso e tipo).
 * 3. **Ai gradini 3-4 un allarme critico riporta l'agente al gradino 2**, da solo (D5): mai lo ferma.
 * 4. **Pronto per un gradino in più:** la campanella al responsabile, una volta per gradino.
 * 5. **La prova al 10 % finita:** la campanella a chi costruisce, una volta per prova.
 *
 * Il cron (`runExerciseCron`) fa il controllo di ogni caso con l'agente al lavoro, poi la conservazione: esecuzioni e giudizi
 * 12 mesi, allarmi chiusi 24 mesi, chiavi finite 12 mesi.
 *
 * (8.3b) «Costa più del previsto» porta il costo del mese (in dollari) in euro con il cambio che Lateral Space scrive nel
 * «Programma» (`readUsdEurRate`), oppure con il predefinito della 8.3a: senza la 0046, o se la lettura non riesce.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import { randomUUID } from "node:crypto";
import type { UcExecutor } from "../uc-executor.ts";
import { cast, jsonb, raw, toStatement, ucSql, type UcStatement } from "../../uc/sql/statement.ts";
import { alertThresholdsWith, currentStepFloor, evaluateAlerts, manualOnly, type AlertDecision, type CheckFacts, type JudgeFacts } from "../../use-cases/esercizio/alerts.ts";
import { judgeCalibration } from "../../use-cases/esercizio/measures.ts";
import { exerciseView, alertTodoText, type ExerciseFacts } from "../../use-cases/esercizio/view.ts";
import { EXERCISE_TEXT } from "../../use-cases/esercizio/text.ts";
import { ALARM_FALLBACK_STEP, ALERTS_RETENTION_MONTHS, CHECK_THROTTLE_SECONDS, RUNS_RETENTION_MONTHS, type Step } from "../../use-cases/esercizio/vocab.ts";
import { runAgentKeysSweep } from "./use-case-agent-keys.ts";
import { EXERCISE_FORMAT, RUN_COUNTS, countsOf, loadExerciseFacts, scopeFor, stateLockSql, stopStatements } from "./use-case-esercizio.ts";
import { EXERCISE_AUDIENCE, exerciseEmailSql, exerciseNoticeSql, romeDaySql, type ExerciseTarget } from "./use-case-esercizio-notify.ts";
import { esercizioStoreReady } from "./use-case-esercizio-ready.ts";
import { readUsdEurRate } from "./use-case-valore.ts";
import { effectiveUsdEurRate } from "../../use-cases/valore/misurato.ts";


/** Che cosa ha fatto un controllo. */
export interface CheckOutcome {
  /** Falso se un altro controllo dello stesso caso è passato da meno di un minuto (o il caso non ha stato). */
  ran: boolean;
  dossierId: string | null;
  opened: number;
  closed: number;
  /** Le e-mail messe in coda (da mandare subito dopo, `dispatchDue`). */
  emails: number;
  /** Il gradino dove Unbundle ha riportato l'agente, se l'ha fatto. */
  fellBackTo: Step | null;
  stopped: boolean;
}

const NONE: CheckOutcome = { ran: false, dossierId: null, opened: 0, closed: 0, emails: 0, fellBackTo: null, stopped: false };

/** Il diritto di fare il controllo adesso: al più uno al minuto per caso (`force`: il cron, sempre). */
async function claimCheck(executor: UcExecutor, target: ExerciseTarget, force: boolean): Promise<boolean> {
  const [rows] = await executor.batch([
    toStatement(ucSql`UPDATE use_case_agent_state SET last_check_at = now()
WHERE use_case_id = ${cast(target.useCaseId, "uuid")} AND workspace_id = ${cast(target.workspaceId, "uuid")}
  ${force ? raw("") : ucSql`AND (last_check_at IS NULL OR last_check_at < now() - make_interval(secs => ${cast(CHECK_THROTTLE_SECONDS, "int")}))`}
RETURNING use_case_id`),
  ]);
  return rows.length > 0;
}

/** I fatti del controllo che la lettura di «Esercizio» non ha: le ultime 50 esecuzioni, l'intervallo solito, i rilasci, costi, tempi, riserva. */
async function loadCheckExtras(executor: UcExecutor, target: ExerciseTarget, now: Date, window: number) {
  const ws = cast(target.workspaceId, "uuid");
  const uc = cast(target.useCaseId, "uuid");
  const at = cast(now.toISOString(), "timestamptz");
  const runsOf = ucSql`workspace_id = ${ws} AND use_case_id = ${uc}`;
  const rome = (col: string) => raw(`(${col} AT TIME ZONE 'Europe/Rome')`);
  const [recent, slot, release, cost, latency, fallback] = await executor.batch([
    toStatement(ucSql`SELECT count(*)::int AS runs, count(*) FILTER (WHERE outcome = 'errore')::int AS errors FROM (
  SELECT outcome FROM use_case_agent_runs WHERE ${runsOf} ORDER BY occurred_at DESC LIMIT ${cast(window, "int")}) r`),
    toStatement(ucSql`SELECT count(*)::int AS slot_runs FROM use_case_agent_runs
WHERE ${runsOf} AND occurred_at > ${at} - interval '28 days' AND occurred_at <= ${at} - interval '1 hour'
  AND extract(isodow FROM ${rome("occurred_at")}) = extract(isodow FROM (${at} AT TIME ZONE 'Europe/Rome'))
  AND extract(hour FROM ${rome("occurred_at")}) = extract(hour FROM (${at} AT TIME ZONE 'Europe/Rome'))`),
    toStatement(ucSql`WITH cur AS (
  SELECT release_ref FROM use_case_agent_runs WHERE ${runsOf} AND release_ref IS NOT NULL ORDER BY occurred_at DESC LIMIT 1
), cur_first AS (
  SELECT min(occurred_at) AS at FROM use_case_agent_runs WHERE ${runsOf} AND release_ref = (SELECT release_ref FROM cur)
), prev AS (
  SELECT release_ref FROM use_case_agent_runs WHERE ${runsOf} AND release_ref IS NOT NULL AND release_ref <> (SELECT release_ref FROM cur)
    AND occurred_at < (SELECT at FROM cur_first) ORDER BY occurred_at DESC LIMIT 1
), cur_runs AS (
  SELECT * FROM use_case_agent_runs WHERE ${runsOf} AND release_ref = (SELECT release_ref FROM cur)
    AND occurred_at <= (SELECT at FROM cur_first) + interval '3 days' ORDER BY occurred_at LIMIT 200
), prev_runs AS (
  SELECT * FROM use_case_agent_runs WHERE ${runsOf} AND release_ref = (SELECT release_ref FROM prev)
    AND occurred_at >= (SELECT at FROM cur_first) - interval '14 days' AND occurred_at < (SELECT at FROM cur_first)
)
SELECT 'cur' AS which, (SELECT release_ref FROM cur) AS release, ${RUN_COUNTS},
  (SELECT count(*)::int FROM use_case_judgments j WHERE j.${runsOf} AND j.run_ref IN (SELECT run_ref FROM cur_runs WHERE run_ref IS NOT NULL)) AS judged,
  (SELECT count(*)::int FROM use_case_judgments j WHERE j.${runsOf} AND j.passed AND j.run_ref IN (SELECT run_ref FROM cur_runs WHERE run_ref IS NOT NULL)) AS judged_passed
FROM cur_runs r
UNION ALL
SELECT 'prev', (SELECT release_ref FROM prev), ${RUN_COUNTS},
  (SELECT count(*)::int FROM use_case_judgments j WHERE j.${runsOf} AND j.run_ref IN (SELECT run_ref FROM prev_runs WHERE run_ref IS NOT NULL)),
  (SELECT count(*)::int FROM use_case_judgments j WHERE j.${runsOf} AND j.passed AND j.run_ref IN (SELECT run_ref FROM prev_runs WHERE run_ref IS NOT NULL))
FROM prev_runs r`),
    toStatement(ucSql`SELECT
  coalesce(sum(cost_usd) FILTER (WHERE occurred_at >= (date_trunc('month', ${at} AT TIME ZONE 'Europe/Rome') AT TIME ZONE 'Europe/Rome')), 0)::float8 AS month_usd,
  (avg(cost_usd) FILTER (WHERE occurred_at > ${at} - interval '7 days'))::float8 AS per_run7,
  (avg(cost_usd) FILTER (WHERE occurred_at > ${at} - interval '28 days'))::float8 AS per_run28
FROM use_case_agent_runs WHERE ${runsOf} AND occurred_at > ${at} - interval '40 days'`),
    toStatement(ucSql`WITH days AS (
  SELECT date_trunc('day', ${rome("occurred_at")}) AS d, percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95
  FROM use_case_agent_runs WHERE ${runsOf} AND occurred_at > ${at} - interval '29 days' GROUP BY 1
)
SELECT (SELECT p95 FROM days WHERE d = date_trunc('day', (${at} AT TIME ZONE 'Europe/Rome'))) AS today,
  (SELECT avg(p95) FROM days WHERE d < date_trunc('day', (${at} AT TIME ZONE 'Europe/Rome'))) AS avg28`),
    toStatement(ucSql`SELECT count(*)::int AS runs, count(*) FILTER (WHERE fallback_used)::int AS used FROM use_case_agent_runs
WHERE ${runsOf} AND occurred_at >= (date_trunc('day', ${at} AT TIME ZONE 'Europe/Rome') AT TIME ZONE 'Europe/Rome')`),
  ]);
  const cur = release.find((r) => r.which === "cur");
  const prev = release.find((r) => r.which === "prev");
  const slotRuns = Number(slot[0]?.slot_runs ?? 0);
  const num = (v: unknown) => (v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    recent: { runs: Number(recent[0]?.runs ?? 0), errors: Number(recent[0]?.errors ?? 0) },
    // In 4 settimane quest'ora della settimana è capitata 4 volte: l'intervallo solito è 60 minuti per 4 diviso le esecuzioni.
    usualGapMinutes: slotRuns > 0 ? (60 * 4) / slotRuns : null,
    release:
      cur?.release && prev?.release && String(cur.release) !== String(prev.release)
        ? { current: String(cur.release), currentCounts: countsOf(cur), previousCounts: countsOf(prev) }
        : null,
    cost: { monthUsd: num(cost[0]?.month_usd) ?? 0, perRun7: num(cost[0]?.per_run7), perRun4w: num(cost[0]?.per_run28) },
    latency: { p95Today: num(latency[0]?.today), p95Avg4w: num(latency[0]?.avg28) },
    fallback: { runs: Number(fallback[0]?.runs ?? 0), used: Number(fallback[0]?.used ?? 0) },
  };
}

/** (8.3b) Il cambio da USD a euro del workspace: quello del «Programma», o il predefinito (anche se la lettura non riesce). */
async function usdToEurOf(executor: UcExecutor, workspaceId: string): Promise<number> {
  try {
    return effectiveUsdEurRate(await readUsdEurRate(executor, workspaceId)).rate;
  } catch {
    return effectiveUsdEurRate(null).rate;
  }
}

/** I giudici per le regole degli allarmi: le impostazioni e le misure, con lo stato di taratura. */
function judgeFactsOf(f: ExerciseFacts): JudgeFacts[] {
  const keys = new Set([...(f.settings?.judges.map((j) => j.key) ?? []), ...f.judgeRows.map((r) => r.key)]);
  return [...keys].map((key) => {
    const s = f.settings?.judges.find((j) => j.key === key);
    const row = f.judgeRows.find((r) => r.key === key);
    return {
      key,
      critical: s?.critical === true,
      threshold: s?.threshold ?? 0.95,
      state: judgeCalibration(row?.comparisons ?? []).state,
      judged7: row?.judged7 ?? 0,
      passed7: row?.passed7 ?? 0,
      avg4w: row && row.judged28 > 0 ? row.passed28 / row.judged28 : null,
      failsSinceClosed: row?.failsSinceClosed ?? 0,
    };
  });
}

const alertKey = (kind: string, judge: string | null) => `${kind}:${judge ?? ""}`;

/**
 * Il controllo di un caso. `force`: il cron (sempre); altrimenti al più una volta al minuto. Senza la 0045 o senza la riga
 * dello stato non fa niente.
 */
export async function runExerciseCheck(executor: UcExecutor, target: ExerciseTarget, opts: { lsDomains: readonly string[]; force?: boolean; now?: Date }): Promise<CheckOutcome> {
  if (!(await esercizioStoreReady(executor))) return NONE;
  if (!(await claimCheck(executor, target, opts.force === true))) return NONE;
  const now = opts.now ?? new Date();
  const facts = await loadExerciseFacts(executor, target, now);
  if (!facts.dossierId) return { ...NONE, ran: true };
  const out: CheckOutcome = { ...NONE, ran: true, dossierId: facts.dossierId };
  const scope = await scopeFor(executor, opts.lsDomains);
  const statements: UcStatement[] = [];
  /** Dove sta, nel batch, la riga dello storico del ritorno al gradino 2 (D5). */
  let fallIndex: number | null = null;

  // 1. Un caso sospeso o chiuso ferma l'agente (da Unbundle), con le stesse istruzioni di «Ferma l'agente»: lo storico, la
  // campanella e l'e-mail (solo per il sospeso) se era ancora acceso dopo il lock.
  if ((facts.dossierStatus === "sospeso" || facts.dossierStatus === "chiuso") && facts.active) {
    const note = facts.dossierStatus === "sospeso" ? EXERCISE_TEXT.suspendedNote : EXERCISE_TEXT.closedNote;
    statements.push(...stopStatements(target, { eventId: randomUUID(), side: "unbundle", note, actorUserId: null, scope, now, email: facts.dossierStatus === "sospeso" }));
    out.stopped = true;
  }

  // 2. Gli allarmi, solo con l'agente al lavoro (uno use case chiuso non ne apre più).
  if (facts.dossierStatus !== "chiuso") {
    const thresholds = alertThresholdsWith(facts.settings?.alertThresholds ?? null);
    const extras = await loadCheckExtras(executor, target, now, thresholds.erroriFinestra);
    const checkFacts: CheckFacts = {
      now,
      step: facts.step,
      recent: extras.recent,
      lastHeartbeatAt: facts.lastHeartbeatAt,
      lastRunAt: facts.lastRunAt,
      usualGapMinutes: extras.usualGapMinutes,
      week: { outcomes: facts.week.outcomes, clean: facts.week.clean },
      judges: judgeFactsOf(facts),
      release: extras.release,
      cost: { monthUsd: extras.cost.monthUsd, estimateMonthlyEur: facts.estimateMonthlyEur, perRun7: extras.cost.perRun7, perRun4w: extras.cost.perRun4w },
      latency: extras.latency,
      fallback: extras.fallback,
      usdToEur: await usdToEurOf(executor, target.workspaceId),
    };
    const open = new Map(facts.alerts.map((a) => [alertKey(a.kind, a.judge), a]));
    // Il testo dell'allarme critico per lo storico del ritorno al gradino 2: uno nuovo o diventato critico, se no uno già aperto.
    const openCritical = facts.alerts.find((a) => a.severity === "critico");
    let fallNote: string | null = openCritical ? alertTodoText(openCritical) : null;
    let freshCritical = false;
    // «Accordo sotto la soglia» con la soglia del gradino di adesso, anche quando `agent.yaml` la cambia.
    for (const d of evaluateAlerts(checkFacts, thresholds, currentStepFloor(facts.step, facts.settings?.stepThresholds ?? {}))) {
      const existing = open.get(alertKey(d.kind, d.judge));
      if (d.action === "chiudi") {
        if (existing && !manualOnly(d.kind)) {
          statements.push(toStatement(ucSql`UPDATE use_case_alerts SET status = 'chiuso', closed_at = now(), closed_how = 'rientrato' WHERE id = ${cast(existing.id, "uuid")} AND status = 'aperto'`));
          out.closed++;
        }
        continue;
      }
      if (d.severity === "critico" && !freshCritical) {
        freshCritical = true;
        fallNote = alertTodoText({ kind: d.kind, facts: d.facts as Record<string, unknown>, judge: d.judge });
      }
      if (existing) {
        // Ricapita: cresce il conteggio solo per un fatto nuovo (una bocciatura in più, un rilascio nuovo), non a ogni controllo.
        const bump = d.kind === "giudice_critico" ? (d.facts.valore ?? 0) : d.kind === "dopo_rilascio" && existing.facts.rilascio !== d.facts.rilascio ? 1 : 0;
        const severity = existing.severity === "critico" || d.severity === "critico" ? "critico" : "da_guardare";
        statements.push(
          toStatement(ucSql`UPDATE use_case_alerts SET last_seen_at = now(), occurrences = occurrences + ${cast(bump, "int")}, facts = ${jsonb(d.facts)}, severity = ${cast(severity, "text")}
WHERE id = ${cast(existing.id, "uuid")} AND status = 'aperto'`),
        );
        continue;
      }
      out.opened += openAlert(target, d, scope, now, statements);
    }
    // 3. (D5) Ai gradini 3-4, con un allarme critico aperto, l'agente torna al gradino 2: a ogni controllo, dopo il lock, sullo
    //    stato e sugli allarmi di adesso (uno appena aperto o diventato critico in questo controllo, un ok arrivato insieme).
    //    Lo storico solo se l'agente è ancora al gradino 3 o 4, poi il gradino; mai fermo.
    const eventId = cast(randomUUID(), "uuid");
    const here = ucSql`use_case_id = ${cast(target.useCaseId, "uuid")} AND workspace_id = ${cast(target.workspaceId, "uuid")} AND step IN ('3_da_solo_con_soglia', '4_da_solo')
  AND EXISTS (SELECT 1 FROM use_case_alerts ca WHERE ca.workspace_id = ${cast(target.workspaceId, "uuid")} AND ca.use_case_id = ${cast(target.useCaseId, "uuid")} AND ca.status = 'aperto' AND ca.severity = 'critico')`;
    const fresh = ucSql`EXISTS (SELECT 1 FROM use_case_agent_events fe WHERE fe.id = ${eventId})`;
    fallIndex = statements.length;
    statements.push(
      toStatement(ucSql`INSERT INTO use_case_agent_events (id, workspace_id, use_case_id, kind, from_step, to_step, side, note, unread_by_agent)
SELECT ${eventId}, workspace_id, use_case_id, 'sceso_da_solo', step, ${cast(ALARM_FALLBACK_STEP, "text")}, 'unbundle', ${cast(fallNote ?? EXERCISE_TEXT.fallbackNote, "text")}, last_read_at IS NULL
FROM use_case_agent_state WHERE ${here} RETURNING id`),
      toStatement(ucSql`UPDATE use_case_agent_state SET step = ${cast(ALARM_FALLBACK_STEP, "text")}, step_since = now(), requested_step = NULL, requested_at = NULL, requested_note = NULL,
  ready_notified_step = NULL, version = version + 1, updated_at = now() WHERE ${here}`),
      exerciseNoticeSql(target, "gradino_nuovo", EXERCISE_AUDIENCE.team, scope, null, now, fresh),
      exerciseEmailSql(target, "gradino_cambiato", EXERCISE_AUDIENCE.team, scope, null, { eventId }, ucSql`(${eventId})::text`, fresh),
    );
  }

  // 4. Pronto per il gradino dopo: al responsabile, una volta per gradino.
  const view = exerciseView(facts, EXERCISE_FORMAT);
  if (view.readyToAsk && view.readiness.to && facts.readyNotifiedStep !== view.readiness.to) {
    // Dopo il lock: lo stesso gradino, nessuna richiesta aperta, nessun allarme critico aperto (anche uno appena aperto qui).
    const still = ucSql`EXISTS (SELECT 1 FROM use_case_agent_state ps WHERE ps.use_case_id = ${cast(target.useCaseId, "uuid")} AND ps.workspace_id = ${cast(target.workspaceId, "uuid")}
    AND ps.active AND ps.step = ${cast(facts.step, "text")} AND ps.requested_step IS NULL)
  AND NOT EXISTS (SELECT 1 FROM use_case_alerts pa WHERE pa.workspace_id = ${cast(target.workspaceId, "uuid")} AND pa.use_case_id = ${cast(target.useCaseId, "uuid")} AND pa.status = 'aperto' AND pa.severity = 'critico')`;
    statements.push(
      exerciseNoticeSql(target, "gradino_pronto", EXERCISE_AUDIENCE.lead, scope, null, now, still),
      toStatement(ucSql`UPDATE use_case_agent_state SET ready_notified_step = ${cast(view.readiness.to, "text")} WHERE use_case_id = ${cast(target.useCaseId, "uuid")} AND workspace_id = ${cast(target.workspaceId, "uuid")} AND ${still}`),
    );
  }

  // 5. La prova al 10 % finita: a chi costruisce, una volta per prova.
  if (view.trial && view.trial.verdict.kind !== "in_corso") {
    const key = `${view.trial.role}:${view.trial.model}`.slice(0, 121);
    if (facts.trialNotified !== key) {
      statements.push(
        toStatement(ucSql`UPDATE use_case_agent_state SET trial_notified = ${cast(key, "text")} WHERE use_case_id = ${cast(target.useCaseId, "uuid")} AND workspace_id = ${cast(target.workspaceId, "uuid")}`),
        exerciseNoticeSql(target, "prova_finita", EXERCISE_AUDIENCE.builders, scope, null, now),
      );
    }
  }

  if (statements.length > 0) {
    // Il lock dello stato per primo: le azioni delle persone e il controllo cambiano lo stato uno alla volta.
    const batch = [stateLockSql(target), ...statements];
    const results = await executor.batch(batch);
    out.emails = results.reduce((sum, rows, i) => sum + (/^INSERT INTO uc_notifications/.test(batch[i].text) ? rows.length : 0), 0);
    if (fallIndex !== null && (results[fallIndex + 1]?.length ?? 0) > 0) out.fellBackTo = ALARM_FALLBACK_STEP;
  }
  return out;
}

/**
 * Un allarme nuovo (in coda nel batch del controllo): la riga, la campanella a chi costruisce e, se critico, l'e-mail (al più
 * una al giorno per caso e tipo). L'indice unico degli allarmi aperti tiene un allarme solo anche con due controlli insieme.
 */
function openAlert(target: ExerciseTarget, d: Extract<AlertDecision, { action: "apri" }>, scope: Awaited<ReturnType<typeof scopeFor>>, now: Date, statements: UcStatement[]): number {
  const alertId = randomUUID();
  statements.push(
    toStatement(ucSql`INSERT INTO use_case_alerts (id, workspace_id, use_case_id, kind, severity, judge, facts)
VALUES (${cast(alertId, "uuid")}, ${cast(target.workspaceId, "uuid")}, ${cast(target.useCaseId, "uuid")}, ${cast(d.kind, "text")}, ${cast(d.severity, "text")}, ${cast(d.judge, "text")}, ${jsonb(d.facts)})
ON CONFLICT (use_case_id, kind, coalesce(judge, '')) WHERE status = 'aperto' DO NOTHING`),
  );
  const fresh = ucSql`EXISTS (SELECT 1 FROM use_case_alerts na WHERE na.id = ${cast(alertId, "uuid")})`;
  statements.push(exerciseNoticeSql(target, "allarme", EXERCISE_AUDIENCE.allarme, scope, null, now, fresh));
  if (d.severity === "critico") {
    statements.push(
      exerciseEmailSql(target, "allarme_esercizio", EXERCISE_AUDIENCE.allarme, scope, null, { alertId: cast(alertId, "uuid") }, ucSql`${cast(d.kind, "text")} || ':' || ${romeDaySql(now)}`, fresh),
    );
  }
  return 1;
}

// ─── Il cron ─────────────────────────────────────────────────────────

/** Che cosa ha fatto il giro di ogni giorno. */
export interface ExerciseCronSummary {
  ready: boolean;
  checked: number;
  opened: number;
  closed: number;
  fellBack: number;
  stopped: number;
  errors: number;
  runsDeleted: number;
  judgmentsDeleted: number;
  alertsDeleted: number;
  keysDeleted: number;
  /** I dossier con e-mail in coda (le manda subito dopo chi chiama). */
  dossiersWithEmails: string[];
}

/**
 * Il giro di ogni giorno (§4.2 «Cron»): il controllo di ogni caso con lo stato dell'agente (il silenzio, l'accordo della
 * settimana, i gradini pronti, la prova finita), poi la conservazione. `budgetMs`: si ferma prima del tempo della funzione.
 */
export async function runExerciseCron(executor: UcExecutor, opts: { lsDomains: readonly string[]; now?: Date; budgetMs?: number; limit?: number }): Promise<ExerciseCronSummary> {
  const summary: ExerciseCronSummary = { ready: false, checked: 0, opened: 0, closed: 0, fellBack: 0, stopped: 0, errors: 0, runsDeleted: 0, judgmentsDeleted: 0, alertsDeleted: 0, keysDeleted: 0, dossiersWithEmails: [] };
  if (!(await esercizioStoreReady(executor))) return summary;
  summary.ready = true;
  const started = Date.now();
  const [cases] = await executor.batch([
    toStatement(ucSql`SELECT s.workspace_id, s.use_case_id FROM use_case_agent_state s
JOIN uc_cases c ON c.portfolio_use_case_id = s.use_case_id AND c.workspace_id = s.workspace_id
WHERE c.status <> 'chiuso' OR s.active
ORDER BY s.last_check_at NULLS FIRST, s.use_case_id LIMIT ${cast(opts.limit ?? 500, "int")}`),
  ]);
  for (const row of cases) {
    if (opts.budgetMs !== undefined && Date.now() - started > opts.budgetMs) break;
    try {
      const r = await runExerciseCheck(executor, { workspaceId: String(row.workspace_id), useCaseId: String(row.use_case_id) }, { lsDomains: opts.lsDomains, force: true, now: opts.now });
      if (!r.ran) continue;
      summary.checked++;
      summary.opened += r.opened;
      summary.closed += r.closed;
      if (r.fellBackTo) summary.fellBack++;
      if (r.stopped) summary.stopped++;
      if (r.emails > 0 && r.dossierId) summary.dossiersWithEmails.push(r.dossierId);
    } catch {
      summary.errors++;
    }
  }
  // La conservazione a blocchi, con un tetto di giri: una tabella grande non tiene il cron oltre il suo tempo; il resto il
  // giorno dopo.
  const months = (n: number) => cast(n, "int");
  summary.runsDeleted = await deleteInBatches(executor, (limit) =>
    toStatement(ucSql`DELETE FROM use_case_agent_runs WHERE id IN (
  SELECT id FROM use_case_agent_runs WHERE received_at < now() - make_interval(months => ${months(RUNS_RETENTION_MONTHS)}) LIMIT ${cast(limit, "int")}) RETURNING id`),
  );
  summary.judgmentsDeleted = await deleteInBatches(executor, (limit) =>
    toStatement(ucSql`DELETE FROM use_case_judgments WHERE id IN (
  SELECT id FROM use_case_judgments WHERE created_at < now() - make_interval(months => ${months(RUNS_RETENTION_MONTHS)}) LIMIT ${cast(limit, "int")}) RETURNING id`),
  );
  summary.alertsDeleted = await deleteInBatches(executor, (limit) =>
    toStatement(ucSql`DELETE FROM use_case_alerts WHERE id IN (
  SELECT id FROM use_case_alerts WHERE status = 'chiuso' AND closed_at < now() - make_interval(months => ${months(ALERTS_RETENTION_MONTHS)}) LIMIT ${cast(limit, "int")}) RETURNING id`),
  );
  summary.keysDeleted = (await runAgentKeysSweep(executor)).deleted;
  return summary;
}

/** Le righe cancellate per giro della conservazione, e i giri al massimo per tabella a ogni cron. */
export const RETENTION_BATCH = 1000;
export const RETENTION_ROUNDS = 20;

/** Cancella a blocchi di {@link RETENTION_BATCH} righe, al più {@link RETENTION_ROUNDS} giri: quante ne ha cancellate. */
export async function deleteInBatches(executor: UcExecutor, statement: (limit: number) => UcStatement, batch = RETENTION_BATCH, rounds = RETENTION_ROUNDS): Promise<number> {
  let total = 0;
  for (let round = 0; round < rounds; round++) {
    const [rows] = await executor.batch([statement(batch)]);
    total += rows.length;
    if (rows.length < batch) break;
  }
  return total;
}
