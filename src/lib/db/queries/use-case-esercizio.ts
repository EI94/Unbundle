/**
 * L'esercizio di un caso (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §2, §4.2; il contratto in
 * docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md): i fatti di «Esercizio» in una lettura sola, le azioni delle persone (fermare,
 * riaccendere, chiedere, approvare, chiedere una modifica, scendere, chiudere un allarme, rivedere un giudizio, accendere
 * i giudici), le impostazioni di `agent.yaml` e la ricetta del progetto.
 *
 * - **Le azioni** controllano i permessi e lo stato con le regole pure (`rules.ts`) e li ricontrollano in SQL, nella stessa
 *   transazione: la versione dello stato (due «ok» insieme: ne vince uno), il gradino chiesto, nessun allarme critico
 *   aperto. «Ferma» non vuole la versione e vince sempre su un «riaccendi» insieme.
 * - **Lo storico** (`use_case_agent_events`) prende ogni cambio: chi ha chiesto, chi ha dato l'ok, quando, perché, su quali
 *   misure. Chi ha agito serve solo a quella riga: nessuna lettura raggruppa o ordina per persona (art. 15.4).
 * - **G3** (D7): l'ok al primo gradino in più con il dossier «In prova» vale come firma del cliente sul G3, e il dossier
 *   passa «In rodaggio» nella stessa transazione (`use-case-esercizio-gates.ts`).
 * - **Le notifiche** nascono nella stessa transazione (`use-case-esercizio-notify.ts`).
 *
 * Modulo senza import dell'app (`@/…`, `server-only`): lo usano la pagina, la CLI, il controllo e le prove.
 */
import { randomUUID } from "node:crypto";
import type { UcExecutor, UcRow } from "../uc-executor.ts";
import { runUcBatch } from "../uc-executor.ts";
import { rowDate } from "../../uc/sql/readiness.ts";
import { cast, jsonb, raw, requireRows, toStatement, ucSql, type SqlFragment, type UcStatement } from "../../uc/sql/statement.ts";
import { fail, ok, type Result } from "../../uc/types.ts";
import type { CaseStatus } from "../../uc/vocab.ts";
import type { FactoryRole } from "../../use-cases/factory/builders.ts";
import { EMPTY_COUNTS, readinessSnapshot, type RunCounts, type WeekFacts } from "../../use-cases/esercizio/measures.ts";
import { traceHostOk, type AgentSettings, type JudgeSetting, type ProjectRecipe, type StepThresholdOverride } from "../../use-cases/esercizio/inputs.ts";
import {
  checkAlertClose,
  checkJudgeReview,
  checkJudgesSwitch,
  checkRestart,
  checkStepApproval,
  checkStepChange,
  checkStepDown,
  checkStop,
  checkStepRequest,
  exerciseAbilities,
  sideOf,
  type AgentStateFacts,
  type ExerciseAbilities,
  type ExerciseCaseFacts,
} from "../../use-cases/esercizio/rules.ts";
import { EXERCISE_REFUSALS, type ExerciseRefusal } from "../../use-cases/esercizio/text.ts";
import { exerciseView, type ExerciseFacts, type ExerciseView } from "../../use-cases/esercizio/view.ts";
import { ALERT_KINDS, EVENT_KINDS, EXERCISE_LIMITS, FIRST_STEP, PROFILES, SIDES, WEEKS_LOOKED, isStep, type AlertKind, type EventKind, type Profile, type Side, type Step } from "../../use-cases/esercizio/vocab.ts";
import { TRACE_REF_RE } from "../use-case-hub-esercizio-ddl.ts";
import { FROM_MAIN_KEY, fromMainSql, type FromMainStamp } from "../../use-cases/ci/from-main.ts";
import { loadBuilderScope, NO_EXTERNAL_BUILDERS, type BuilderScope } from "./use-case-builders.ts";
import { EXERCISE_AUDIENCE, exerciseEmailSql, exerciseNoticeSql, type ExerciseTarget } from "./use-case-esercizio-notify.ts";
import { esercizioStoreReady } from "./use-case-esercizio-ready.ts";
import { tasksTablesReady } from "./use-case-tasks-notices.ts";
import { g3Statements } from "./use-case-esercizio-gates.ts";
import { projectMonthlyEstimateSql } from "./use-case-valore.ts";

export { esercizioStoreReady };

// ─── Lettura delle righe ─────────────────────────────────────────────

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const text = (v: unknown) => (v === null || v === undefined ? null : String(v));
const stepOr = (v: unknown, fallback: Step | null): Step | null => (isStep(v) ? v : fallback);
const sideOr = (v: unknown): Side | null => ((SIDES as readonly unknown[]).includes(v) ? (v as Side) : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** I conteggi di una riga con le colonne di {@link RUN_COUNTS} (e, se ci sono, `judged`/`judged_passed`). */
export function countsOf(r: UcRow | undefined): RunCounts {
  if (!r) return { ...EMPTY_COUNTS };
  return {
    runs: num(r.runs),
    done: num(r.done),
    toPerson: num(r.to_person),
    errors: num(r.errors),
    outcomes: num(r.outcomes),
    clean: num(r.clean),
    costSum: num(r.cost_sum),
    costRuns: num(r.cost_runs),
    fallback: num(r.fallback),
    judged: num(r.judged),
    judgedPassed: num(r.judged_passed),
    p95Ms: numOrNull(r.p95),
  };
}

/** Le colonne dei conteggi di un insieme di esecuzioni (alias `r`). */
export const RUN_COUNTS = raw(`count(r.id)::int AS runs,
  count(r.id) FILTER (WHERE r.outcome = 'fatto')::int AS done,
  count(r.id) FILTER (WHERE r.outcome = 'passato_a_una_persona')::int AS to_person,
  count(r.id) FILTER (WHERE r.outcome = 'errore')::int AS errors,
  count(r.id) FILTER (WHERE r.human_outcome IS NOT NULL)::int AS outcomes,
  count(r.id) FILTER (WHERE r.human_outcome IN ('accettata', 'uguale'))::int AS clean,
  coalesce(sum(r.cost_usd), 0)::float8 AS cost_sum,
  count(r.cost_usd)::int AS cost_runs,
  count(r.id) FILTER (WHERE r.fallback_used)::int AS fallback,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY r.duration_ms) AS p95`);

/** Le impostazioni di un giudice dalla riga (`judges` di `use_case_agent_settings`). */
function judgeSettingsOf(v: unknown): JudgeSetting[] {
  if (!Array.isArray(v)) return [];
  return v
    .map(obj)
    .filter((j) => typeof j.key === "string")
    .map((j) => ({ key: String(j.key), question: String(j.question ?? j.key), threshold: Number(j.threshold ?? 0.95), critical: j.critical === true, wholeOutput: j.wholeOutput === true }));
}

function stepThresholdsOf(v: unknown): Partial<Record<Step, StepThresholdOverride>> {
  const out: Partial<Record<Step, StepThresholdOverride>> = {};
  for (const [step, raw0] of Object.entries(obj(v))) {
    if (!isStep(step)) continue;
    const t = obj(raw0);
    out[step] = {
      ...(typeof t.ratio === "number" ? { ratio: t.ratio } : {}),
      ...(typeof t.weeks === "number" ? { weeks: t.weeks } : {}),
      ...(typeof t.minimum === "number" ? { minimum: t.minimum } : {}),
    };
  }
  return out;
}

/** Il link alla traccia di un'esecuzione: solo https, solo verso lo strumento delle tracce della famiglia (le impostazioni). */
export function traceUrl(base: string | null, traceRef: string | null): string | null {
  if (!base || !traceRef || !/^https:\/\//.test(base) || !TRACE_REF_RE.test(traceRef)) return null;
  try {
    const url = new URL(`${base}${base.endsWith("/") ? "" : "/"}${encodeURIComponent(traceRef)}`);
    return url.protocol === "https:" && traceHostOk(url.hostname) && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

// ─── I fatti ─────────────────────────────────────────────────────────

/** Le settimane di misure per salire: le stesse di `agent.yaml` (`settimane` al massimo così). */
const WEEKS = WEEKS_LOOKED;

/**
 * Da quando vale il gradino di adesso: `step_since`, se il gradino è mai cambiato (un ok, una discesa, il ritorno da solo);
 * altrimenti da sempre (il gradino di partenza).
 */
const STEP_BEGAN = (ws: SqlFragment, uc: SqlFragment) => ucSql`coalesce((SELECT sb.step_since FROM use_case_agent_state sb WHERE sb.use_case_id = ${uc} AND sb.workspace_id = ${ws}
  AND EXISTS (SELECT 1 FROM use_case_agent_events eb WHERE eb.workspace_id = ${ws} AND eb.use_case_id = ${uc} AND eb.kind IN ('approvato', 'sceso', 'sceso_da_solo'))), '-infinity'::timestamptz)`;

/** I fatti dell'esercizio di un caso, in una lettura sola (lo stato, le misure, gli allarmi, i giudici, la prova, lo storico). */
export async function loadExerciseFacts(executor: UcExecutor, target: ExerciseTarget, now: Date = new Date()): Promise<ExerciseFacts> {
  const ws = cast(target.workspaceId, "uuid");
  const uc = cast(target.useCaseId, "uuid");
  const at = cast(now.toISOString(), "timestamptz");
  const runsOf = ucSql`r.workspace_id = ${ws} AND r.use_case_id = ${uc}`;
  const [head, week, weeks, autoWeeks, alerts, critical, judges, review, trial, history] = await executor.batch([
    toStatement(ucSql`SELECT c.id AS case_id, c.status AS dossier_status, c.status_before_suspension,
  s.use_case_id IS NOT NULL AS has_state, s.active, s.step, s.step_since, s.requested_step, s.requested_at, s.version, s.stopped_at, s.stopped_side, s.stopped_note,
  s.judges_on, s.judges_sample::float8 AS judges_sample, s.judges_cap_usd::float8 AS judges_cap_usd, s.judges_cap_note, s.last_read_at, s.last_heartbeat_at,
  s.ready_notified_step, s.trial_notified,
  st.commit_sha, st.template_version AS settings_template, st.recipe, st.profile, st.fallback_step, st.target_step, st.limits, st.step_thresholds, st.alert_thresholds, st.judges AS judge_settings, st.trace_base,
  EXISTS (SELECT 1 FROM uc_case_members m WHERE m.case_id = c.id AND m.role = 'ai_board') AS board_in_team,
  ${projectMonthlyEstimateSql(raw("u.workspace_id"), raw("u.id"))} AS estimate_eur,
  (SELECT max(r.occurred_at) FROM use_case_agent_runs r WHERE ${runsOf}) AS last_run_at,
  (SELECT coalesce(sum(j.cost_usd), 0)::float8 FROM use_case_judgments j WHERE j.workspace_id = ${ws} AND j.use_case_id = ${uc}
     AND j.created_at >= (date_trunc('month', ${at} AT TIME ZONE 'Europe/Rome') AT TIME ZONE 'Europe/Rome')) AS month_judges
FROM use_cases u
LEFT JOIN uc_cases c ON c.portfolio_use_case_id = u.id AND c.workspace_id = u.workspace_id
LEFT JOIN use_case_agent_state s ON s.use_case_id = u.id AND s.workspace_id = u.workspace_id
LEFT JOIN use_case_agent_settings st ON st.use_case_id = u.id AND st.workspace_id = u.workspace_id AND ${raw(fromMainSql("st.step_thresholds"))}
WHERE u.id = ${uc} AND u.workspace_id = ${ws}`),
    toStatement(ucSql`SELECT ${RUN_COUNTS}, count(r.id) FILTER (WHERE r.step IS NULL AND (r.run_ref IS NOT NULL OR r.release_ref IS NOT NULL))::int AS stepless,
  (SELECT count(*)::int FROM use_case_judgments j WHERE j.workspace_id = ${ws} AND j.use_case_id = ${uc} AND j.created_at > ${at} - interval '7 days') AS judged,
  (SELECT count(*)::int FROM use_case_judgments j WHERE j.workspace_id = ${ws} AND j.use_case_id = ${uc} AND j.created_at > ${at} - interval '7 days' AND j.passed) AS judged_passed
FROM use_case_agent_runs r WHERE ${runsOf} AND r.occurred_at > ${at} - interval '7 days'`),
    // Per salire contano solo gli esiti del gradino di adesso: dal suo inizio (`step_since`), se il gradino è mai cambiato.
    toStatement(ucSql`SELECT w.n,
  count(r.id) FILTER (WHERE r.human_outcome IS NOT NULL)::int AS outcomes,
  count(r.id) FILTER (WHERE r.human_outcome IN ('accettata', 'uguale'))::int AS clean
FROM generate_series(0, ${cast(WEEKS - 1, "int")}) AS w(n)
LEFT JOIN use_case_agent_runs r ON ${runsOf}
  AND r.occurred_at > ${at} - make_interval(days => 7 * (w.n + 1)) AND r.occurred_at <= ${at} - make_interval(days => 7 * w.n)
  AND r.occurred_at >= ${STEP_BEGAN(ws, uc)}
GROUP BY w.n ORDER BY w.n`),
    toStatement(ucSql`SELECT w.n, count(j.id)::int AS judged, count(j.id) FILTER (WHERE j.passed)::int AS passed
FROM generate_series(0, ${cast(WEEKS - 1, "int")}) AS w(n)
LEFT JOIN use_case_judgments j ON j.workspace_id = ${ws} AND j.use_case_id = ${uc}
  AND j.created_at > ${at} - make_interval(days => 7 * (w.n + 1)) AND j.created_at <= ${at} - make_interval(days => 7 * w.n)
  AND EXISTS (SELECT 1 FROM use_case_agent_runs r WHERE r.workspace_id = j.workspace_id AND r.use_case_id = j.use_case_id AND r.run_ref = j.run_ref
    AND r.outcome = 'fatto' AND r.step IN ('3_da_solo_con_soglia', '4_da_solo') AND r.occurred_at >= ${STEP_BEGAN(ws, uc)})
GROUP BY w.n ORDER BY w.n`),
    toStatement(ucSql`SELECT id, kind, severity, judge, opened_at, last_seen_at, occurrences, facts FROM use_case_alerts
WHERE workspace_id = ${ws} AND use_case_id = ${uc} AND status = 'aperto'
ORDER BY CASE severity WHEN 'critico' THEN 0 ELSE 1 END, opened_at DESC LIMIT 20`),
    // L'ultimo allarme critico conta da quando si è chiuso; uno ancora aperto conta adesso.
    toStatement(ucSql`SELECT max(greatest(opened_at, coalesce(closed_at, ${at}))) AS at FROM use_case_alerts WHERE workspace_id = ${ws} AND use_case_id = ${uc} AND severity = 'critico'`),
    toStatement(ucSql`SELECT j.judge,
  count(*) FILTER (WHERE j.created_at > ${at} - interval '30 days')::int AS judged30,
  count(*) FILTER (WHERE j.created_at > ${at} - interval '30 days' AND j.passed)::int AS passed30,
  count(*) FILTER (WHERE j.created_at > ${at} - interval '7 days')::int AS judged7,
  count(*) FILTER (WHERE j.created_at > ${at} - interval '7 days' AND j.passed)::int AS passed7,
  count(*) FILTER (WHERE j.created_at > ${at} - interval '28 days')::int AS judged28,
  count(*) FILTER (WHERE j.created_at > ${at} - interval '28 days' AND j.passed)::int AS passed28,
  count(*) FILTER (WHERE j.agreement_source = 'revisione' AND j.agreement_at > ${at} - interval '7 days')::int AS reviewed_week,
  count(*) FILTER (WHERE NOT j.passed AND j.created_at > coalesce(
    (SELECT max(greatest(a.last_seen_at, coalesce(a.closed_at, a.last_seen_at))) FROM use_case_alerts a
     WHERE a.workspace_id = ${ws} AND a.use_case_id = ${uc} AND a.kind = 'giudice_critico' AND a.judge = j.judge),
    ${at} - interval '7 days'))::int AS fails_since,
  (SELECT coalesce(array_agg(x.agrees ORDER BY x.agreement_at DESC), '{}'::boolean[]) FROM (
     SELECT y.agrees, y.agreement_at FROM use_case_judgments y
     WHERE y.workspace_id = ${ws} AND y.use_case_id = ${uc} AND y.judge = j.judge AND y.agrees IS NOT NULL
     ORDER BY y.agreement_at DESC LIMIT 20) x) AS comparisons
FROM use_case_judgments j WHERE j.workspace_id = ${ws} AND j.use_case_id = ${uc} AND j.created_at > ${at} - interval '90 days'
GROUP BY j.judge ORDER BY j.judge LIMIT 40`),
    toStatement(ucSql`SELECT q.id, q.judge, q.run_ref, q.passed, q.criterion, r.trace_ref FROM (
  SELECT j.id, j.judge, j.run_ref, j.passed, j.criterion, j.created_at, j.workspace_id, j.use_case_id,
    row_number() OVER (PARTITION BY j.judge ORDER BY j.created_at DESC) AS n
  FROM use_case_judgments j WHERE j.workspace_id = ${ws} AND j.use_case_id = ${uc} AND j.agrees IS NULL AND j.created_at > ${at} - interval '7 days'
) q LEFT JOIN use_case_agent_runs r ON r.workspace_id = q.workspace_id AND r.use_case_id = q.use_case_id AND r.run_ref = q.run_ref
WHERE q.n <= 5 ORDER BY q.judge, q.created_at DESC LIMIT 100`),
    toStatement(ucSql`WITH t AS (
  SELECT r.trial_role, r.trial_model, max(r.occurred_at) AS last_at FROM use_case_agent_runs r
  WHERE ${runsOf} AND r.trial_role IS NOT NULL AND r.occurred_at > ${at} - interval '60 days'
  GROUP BY r.trial_role, r.trial_model ORDER BY max(r.occurred_at) DESC LIMIT 1
)
SELECT t.trial_role, t.trial_model, t.last_at, r.arm, ${RUN_COUNTS},
  (SELECT max(z.occurred_at) FROM use_case_agent_runs z WHERE z.workspace_id = ${ws} AND z.use_case_id = ${uc}) AS any_last
FROM t JOIN use_case_agent_runs r ON ${runsOf} AND r.trial_role = t.trial_role AND r.trial_model = t.trial_model
GROUP BY t.trial_role, t.trial_model, t.last_at, r.arm`),
    toStatement(ucSql`SELECT id, kind, from_step, to_step, side, note, measures, unread_by_agent, created_at FROM use_case_agent_events
WHERE workspace_id = ${ws} AND use_case_id = ${uc} ORDER BY created_at DESC LIMIT 20`),
  ]);
  const h = head[0] ?? {};
  const settingsJudges = judgeSettingsOf(h.judge_settings);
  const trialRows = trial;
  const trialBase = trialRows.find((r) => r.arm === "base");
  const trialArm = trialRows.find((r) => r.arm === "prova");
  const lastTrialAt = rowDate(trialRows[0]?.last_at);
  const anyLast = rowDate(trialRows[0]?.any_last);
  return {
    now,
    dossierId: text(h.case_id),
    dossierStatus: text(h.dossier_status),
    statusBeforeSuspension: text(h.status_before_suspension),
    hasState: h.has_state === true,
    active: h.has_state === true ? h.active === true : true,
    step: stepOr(h.step, FIRST_STEP) as Step,
    stepSince: rowDate(h.step_since),
    requestedStep: stepOr(h.requested_step, null),
    requestedAt: rowDate(h.requested_at),
    version: h.has_state === true ? num(h.version) : 0,
    stoppedAt: rowDate(h.stopped_at),
    stoppedSide: sideOr(h.stopped_side),
    stoppedNote: text(h.stopped_note),
    judges: { on: h.judges_on === true, sample: numOrNull(h.judges_sample) ?? 0.05, capUsd: numOrNull(h.judges_cap_usd), capNote: text(h.judges_cap_note), monthSpendUsd: num(h.month_judges) },
    lastReadAt: rowDate(h.last_read_at),
    lastHeartbeatAt: rowDate(h.last_heartbeat_at),
    readyNotifiedStep: stepOr(h.ready_notified_step, null),
    trialNotified: text(h.trial_notified),
    boardInTeam: h.board_in_team === true,
    estimateMonthlyEur: numOrNull(h.estimate_eur),
    settings: h.commit_sha
      ? {
          commit: String(h.commit_sha),
          templateVersion: text(h.settings_template),
          recipe: text(h.recipe),
          profile: (PROFILES as readonly unknown[]).includes(h.profile) ? (h.profile as Profile) : null,
          fallbackStep: stepOr(h.fallback_step, null),
          targetStep: stepOr(h.target_step, null),
          limits: text(h.limits),
          stepThresholds: stepThresholdsOf(h.step_thresholds),
          alertThresholds: Object.fromEntries(Object.entries(obj(h.alert_thresholds)).filter(([, v]) => typeof v === "number")) as Record<string, number>,
          judges: settingsJudges,
          traceBase: text(h.trace_base),
        }
      : null,
    hasRuns: rowDate(h.last_run_at) !== null,
    lastRunAt: rowDate(h.last_run_at),
    week: countsOf(week[0]),
    steplessWeek: num(week[0]?.stepless),
    weeks: weeks.map((w) => {
      const auto = autoWeeks.find((a) => num(a.n) === num(w.n));
      return { outcomes: num(w.outcomes), clean: num(w.clean), autoJudged: num(auto?.judged), autoPassed: num(auto?.passed) } satisfies WeekFacts;
    }),
    alerts: alerts
      .filter((a) => (ALERT_KINDS as readonly unknown[]).includes(a.kind))
      .map((a) => ({
        id: String(a.id),
        kind: a.kind as AlertKind,
        severity: a.severity === "critico" ? "critico" : "da_guardare",
        judge: text(a.judge),
        openedAt: rowDate(a.opened_at) ?? now,
        lastSeenAt: rowDate(a.last_seen_at) ?? now,
        occurrences: num(a.occurrences),
        facts: obj(a.facts),
      })),
    lastCriticalAt: rowDate(critical[0]?.at),
    judgeRows: judges.map((j) => ({
      key: String(j.judge),
      judged30: num(j.judged30),
      passed30: num(j.passed30),
      judged7: num(j.judged7),
      passed7: num(j.passed7),
      judged28: num(j.judged28),
      passed28: num(j.passed28),
      comparisons: Array.isArray(j.comparisons) ? j.comparisons.map((x) => x === true) : [],
      failsSinceClosed: num(j.fails_since),
      reviewedThisWeek: num(j.reviewed_week),
    })),
    review: review.map((q) => ({
      id: String(q.id),
      judge: String(q.judge),
      runRef: String(q.run_ref),
      passed: q.passed === true,
      criterion: text(q.criterion),
      traceUrl: traceUrl(text(h.trace_base), text(q.trace_ref)),
    })),
    trial:
      trialRows.length > 0 && trialRows[0].trial_role
        ? {
            role: String(trialRows[0].trial_role),
            model: String(trialRows[0].trial_model),
            base: countsOf(trialBase),
            arm: countsOf(trialArm),
            // Ancora in corso: le ultime esecuzioni hanno ancora la prova (la PR che la toglie non è arrivata).
            running: lastTrialAt !== null && anyLast !== null && lastTrialAt.getTime() >= anyLast.getTime() - 3_600_000,
          }
        : null,
    history: history
      .filter((e) => (EVENT_KINDS as readonly unknown[]).includes(e.kind))
      .map((e) => ({
        id: String(e.id),
        kind: e.kind as EventKind,
        fromStep: stepOr(e.from_step, null),
        toStep: stepOr(e.to_step, null),
        side: sideOr(e.side) ?? "team",
        note: text(e.note),
        at: rowDate(e.created_at) ?? now,
        unread: e.unread_by_agent === true,
        measures: e.measures && typeof e.measures === "object" && !Array.isArray(e.measures) ? (e.measures as Record<string, unknown>) : null,
      })),
  };
}

// ─── La vista per chi guarda ─────────────────────────────────────────

const DAY = new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "2-digit", timeZone: "Europe/Rome" });
const TIME = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
export const EXERCISE_FORMAT = Object.freeze({ day: (d: Date) => DAY.format(d), time: (d: Date) => TIME.format(d) });

/** I fatti del caso per le regole, da quelli letti. */
export function caseFactsOf(f: ExerciseFacts, readOnly: boolean): ExerciseCaseFacts {
  return { dossierStatus: (f.dossierStatus ?? "chiuso") as CaseStatus, statusBeforeSuspension: (f.statusBeforeSuspension as CaseStatus | null) ?? null, boardInTeam: f.boardInTeam, readOnly };
}

/** Lo stato per le regole, da quelli letti. */
export function stateFactsOf(f: ExerciseFacts): AgentStateFacts {
  return { active: f.active, step: f.step, requestedStep: f.requestedStep, stoppedSide: f.stoppedSide, version: f.version };
}

/** I fatti, la vista e le abilità di chi guarda, in una volta (la pagina e la CLI). */
export async function readExercise(
  executor: UcExecutor,
  target: ExerciseTarget,
  viewer: { roles: readonly FactoryRole[]; readOnly: boolean },
  now: Date = new Date(),
): Promise<{ facts: ExerciseFacts; view: ExerciseView; abilities: ExerciseAbilities } | null> {
  if (!(await esercizioStoreReady(executor))) return null;
  const facts = await loadExerciseFacts(executor, target, now);
  return { facts, view: exerciseView(facts, EXERCISE_FORMAT), abilities: exerciseAbilities(viewer.roles, caseFactsOf(facts, viewer.readOnly)) };
}

// ─── Le azioni delle persone ─────────────────────────────────────────

/** Chi agisce: una persona con i suoi ruoli della fabbrica adesso, e se la fabbrica è in sola lettura per lei. */
export interface ExerciseActor {
  userId: string;
  roles: readonly FactoryRole[];
  readOnly: boolean;
}

function refuse<T>(code: ExerciseRefusal): Result<T> {
  return fail(code, EXERCISE_REFUSALS[code]);
}

/** Le notifiche a chi costruisce da fuori vogliono il predicato: con i domini di Lateral Space e la 0037. */
export async function scopeFor(executor: UcExecutor, lsDomains: readonly string[]): Promise<BuilderScope> {
  return lsDomains.length ? loadBuilderScope(executor, lsDomains) : NO_EXTERNAL_BUILDERS;
}

/** La riga dello stato, se non c'è ancora. */
function ensureStateSql(target: ExerciseTarget): UcStatement {
  return toStatement(ucSql`INSERT INTO use_case_agent_state (use_case_id, workspace_id) VALUES (${cast(target.useCaseId, "uuid")}, ${cast(target.workspaceId, "uuid")})
ON CONFLICT (use_case_id) DO NOTHING`);
}

/** Una riga dello storico con il suo id (per le e-mail). `actorUserId` null: Unbundle da solo. */
function eventSql(
  target: ExerciseTarget,
  e: { id: string; kind: EventKind; side: Side; fromStep?: Step | null; toStep?: Step | null; note?: string | null; measures?: Record<string, unknown> | null; alertId?: string | null; actorUserId: string | null },
): UcStatement {
  return toStatement(ucSql`INSERT INTO use_case_agent_events (id, workspace_id, use_case_id, kind, from_step, to_step, side, note, measures, alert_id, actor_user_id, unread_by_agent)
VALUES (${cast(e.id, "uuid")}, ${cast(target.workspaceId, "uuid")}, ${cast(target.useCaseId, "uuid")}, ${cast(e.kind, "text")}, ${cast(e.fromStep ?? null, "text")},
  ${cast(e.toStep ?? null, "text")}, ${cast(e.side, "text")}, ${cast(e.note ?? null, "text")}, ${e.measures ? jsonb(e.measures) : raw("NULL::jsonb")}, ${cast(e.alertId ?? null, "uuid")},
  ${cast(e.side === "unbundle" ? null : e.actorUserId, "uuid")}, ${neverReadSql(target)})`);
}

/**
 * Vero se l'agente del caso non ha mai letto lo stato (il modello 1.6.0 non lo legge): un cambio resta registrato, ma
 * l'agente non lo vede. Senza la riga dello stato, mai letto.
 */
export function neverReadSql(target: ExerciseTarget): SqlFragment {
  return ucSql`coalesce((SELECT nr.last_read_at IS NULL FROM use_case_agent_state nr WHERE nr.use_case_id = ${cast(target.useCaseId, "uuid")} AND nr.workspace_id = ${cast(target.workspaceId, "uuid")}), true)`;
}

const STATE = (target: ExerciseTarget) => ucSql`use_case_id = ${cast(target.useCaseId, "uuid")} AND workspace_id = ${cast(target.workspaceId, "uuid")}`;
const DOSSIER_OPEN = (target: ExerciseTarget) =>
  ucSql`EXISTS (SELECT 1 FROM uc_cases dc WHERE dc.workspace_id = ${cast(target.workspaceId, "uuid")} AND dc.portfolio_use_case_id = ${cast(target.useCaseId, "uuid")} AND dc.status NOT IN ('sospeso', 'chiuso'))`;
const NO_CRITICAL = (target: ExerciseTarget) =>
  ucSql`NOT EXISTS (SELECT 1 FROM use_case_alerts ca WHERE ca.workspace_id = ${cast(target.workspaceId, "uuid")} AND ca.use_case_id = ${cast(target.useCaseId, "uuid")} AND ca.status = 'aperto' AND ca.severity = 'critico')`;

const STATE_LOCK_PREFIX = "unbundle:use-case-esercizio-state:";

/**
 * L'advisory lock dello stato di un caso, per tutta la transazione: le azioni delle persone e il controllo cambiano lo stato
 * uno alla volta, e ogni istruzione dopo il lock legge lo stato di adesso. Così «ferma» e «riaccendi» insieme: vince «ferma».
 */
export function stateLockSql(target: ExerciseTarget): UcStatement {
  return toStatement(ucSql`SELECT pg_advisory_xact_lock(hashtext(${cast(`${STATE_LOCK_PREFIX}${target.useCaseId.toLowerCase()}`, "text")}))`);
}

/**
 * «Ferma l'agente», per una persona o per Unbundle (un caso sospeso o chiuso), dopo il lock dello stato. «Ferma» vince sempre:
 * lo stato diventa fermo comunque e la versione sale (un «riaccendi» calcolato prima non passa più); lo storico, la campanella
 * e l'e-mail solo se l'agente era acceso adesso. La riga dello storico è la terza istruzione: vuota, l'agente era già fermo.
 */
export function stopStatements(
  target: ExerciseTarget,
  s: { eventId: string; side: Side; note: string; actorUserId: string | null; scope: BuilderScope; now: Date; email: boolean },
): UcStatement[] {
  const event = cast(s.eventId, "uuid");
  const fresh = ucSql`EXISTS (SELECT 1 FROM use_case_agent_events fe WHERE fe.id = ${event})`;
  const actor = s.side === "unbundle" ? null : s.actorUserId;
  return [
    stateLockSql(target),
    ensureStateSql(target),
    toStatement(ucSql`INSERT INTO use_case_agent_events (id, workspace_id, use_case_id, kind, side, note, actor_user_id, unread_by_agent) SELECT ${event}, workspace_id, use_case_id, 'fermato', ${cast(s.side, "text")}, ${cast(s.note, "text")}, ${cast(actor, "uuid")}, last_read_at IS NULL
FROM use_case_agent_state WHERE ${STATE(target)} AND active RETURNING id, unread_by_agent`),
    toStatement(ucSql`UPDATE use_case_agent_state SET active = false,
  stopped_at = CASE WHEN active THEN now() ELSE stopped_at END,
  stopped_side = CASE WHEN active THEN ${cast(s.side, "text")} ELSE stopped_side END,
  stopped_note = CASE WHEN active THEN ${cast(s.note, "text")} ELSE stopped_note END,
  version = version + 1, updated_at = now() WHERE ${STATE(target)}`),
    exerciseNoticeSql(target, "agente_fermo", EXERCISE_AUDIENCE.team, s.scope, s.actorUserId, s.now, fresh),
    ...(s.email ? [exerciseEmailSql(target, "agente_fermo", EXERCISE_AUDIENCE.team, s.scope, s.actorUserId, { eventId: event }, cast(s.eventId, "text"), fresh)] : []),
  ];
}

/** Esegue il batch: un CAS che non passa (`uc:conflitto`, `uc:allarme_critico`) diventa il rifiuto, mai un errore della pagina. */
async function run(executor: UcExecutor, statements: UcStatement[]): Promise<Result<UcRow[][]>> {
  const r = await runUcBatch(executor, statements);
  if (r.ok) return ok(r.rows);
  if (r.code === "allarme_critico") return refuse("allarme_critico");
  return refuse("conflitto");
}

/** Le letture che servono a un'azione: i fatti e le abilità di chi agisce. Null senza la 0045 o senza il caso. */
async function prepare(executor: UcExecutor, target: ExerciseTarget, actor: ExerciseActor): Promise<Result<{ facts: ExerciseFacts; abilities: ExerciseAbilities }>> {
  if (!(await esercizioStoreReady(executor))) return refuse("non_disponibile");
  const facts = await loadExerciseFacts(executor, target);
  if (!facts.dossierId) return refuse("non_trovato");
  return ok({ facts, abilities: exerciseAbilities(actor.roles, caseFactsOf(facts, actor.readOnly)) });
}

/** L'esito di un'azione: la versione nuova dello stato e il dossier (le e-mail partono dopo la risposta). */
export interface ExerciseActionDone {
  dossierId: string | null;
  [key: string]: unknown;
}

/** «Ferma l'agente»: smette di agire entro un minuto; lo sanno il team, l'AI Board e il responsabile del cliente. */
export async function stopAgent(executor: UcExecutor, target: ExerciseTarget, actor: ExerciseActor, input: { why: unknown }, lsDomains: readonly string[], now = new Date()): Promise<Result<ExerciseActionDone>> {
  const prep = await prepare(executor, target, actor);
  if (!prep.ok) return prep;
  const { facts, abilities } = prep.value;
  // Fermo o acceso lo decide l'SQL dopo il lock, sullo stato di adesso: una pagina vecchia non perde mai un «ferma».
  const check = checkStop(abilities, { ...stateFactsOf(facts), active: true }, input.why);
  if (!check.ok) return refuse(check.code);
  const scope = await scopeFor(executor, lsDomains);
  const r = await run(
    executor,
    stopStatements(target, { eventId: randomUUID(), side: sideOf(actor.roles), note: check.value.note, actorUserId: actor.userId, scope, now, email: true }),
  );
  if (!r.ok) return r;
  if (r.value[2].length === 0) return refuse("gia_fermo");
  return ok({ dossierId: facts.dossierId, agentReads: r.value[2][0]?.unread_by_agent !== true });
}

/** «Riaccendi l'agente»: il responsabile; se l'ha fermato il cliente, con l'ok dell'AI Board nella nota. Riparte dal gradino di prima. */
export async function restartAgent(
  executor: UcExecutor,
  target: ExerciseTarget,
  actor: ExerciseActor,
  input: { why: unknown; boardOk: unknown; version: unknown },
  lsDomains: readonly string[],
  now = new Date(),
): Promise<Result<ExerciseActionDone>> {
  const prep = await prepare(executor, target, actor);
  if (!prep.ok) return prep;
  const { facts, abilities } = prep.value;
  const check = checkRestart(abilities, stateFactsOf(facts), caseFactsOf(facts, actor.readOnly), input);
  if (!check.ok) return refuse(check.code);
  if (typeof input.version !== "number" || input.version !== facts.version) return refuse("conflitto");
  const eventId = randomUUID();
  const scope = await scopeFor(executor, lsDomains);
  const r = await run(executor, [
    stateLockSql(target),
    toStatement(
      requireRows(
        ucSql`UPDATE use_case_agent_state SET active = true, stopped_at = NULL, stopped_side = NULL, stopped_note = NULL, version = version + 1, updated_at = now()
WHERE ${STATE(target)} AND NOT active AND version = ${cast(input.version, "int")} AND ${DOSSIER_OPEN(target)} RETURNING use_case_id`,
        1,
      ),
    ),
    eventSql(target, { id: eventId, kind: "riacceso", side: sideOf(actor.roles), toStep: facts.step, note: check.value.note, actorUserId: actor.userId }),
    exerciseNoticeSql(target, "agente_acceso", EXERCISE_AUDIENCE.team, scope, actor.userId, now),
    exerciseEmailSql(target, "agente_acceso", EXERCISE_AUDIENCE.team, scope, actor.userId, { eventId: cast(eventId, "uuid") }, cast(eventId, "text")),
  ]);
  if (!r.ok) return r;
  return ok({ dossierId: facts.dossierId, agentReads: facts.lastReadAt !== null });
}

/** «Chiedi il gradino N»: il responsabile; l'AI Board vede le misure fotografate adesso e decide. */
export async function requestStep(
  executor: UcExecutor,
  target: ExerciseTarget,
  actor: ExerciseActor,
  input: { to: unknown; why: unknown; version: unknown },
  lsDomains: readonly string[],
  now = new Date(),
): Promise<Result<ExerciseActionDone>> {
  const prep = await prepare(executor, target, actor);
  if (!prep.ok) return prep;
  const { facts, abilities } = prep.value;
  const check = checkStepRequest(abilities, stateFactsOf(facts), caseFactsOf(facts, actor.readOnly), { to: input.to, why: input.why, profile: facts.settings?.profile ?? null });
  if (!check.ok) return refuse(check.code);
  if (typeof input.version !== "number" || input.version !== facts.version) return refuse("conflitto");
  const view = exerciseView(facts, EXERCISE_FORMAT);
  const measures = readinessSnapshot(view.readiness, view.numbers);
  const eventId = randomUUID();
  const scope = await scopeFor(executor, lsDomains);
  const r = await run(executor, [
    stateLockSql(target),
    toStatement(
      requireRows(
        ucSql`UPDATE use_case_agent_state SET requested_step = ${cast(check.value.to, "text")}, requested_at = now(), requested_note = ${cast(check.value.note, "text")},
  version = version + 1, updated_at = now()
WHERE ${STATE(target)} AND active AND requested_step IS NULL AND step = ${cast(facts.step, "text")} AND version = ${cast(input.version, "int")} AND ${DOSSIER_OPEN(target)}
RETURNING use_case_id`,
        1,
      ),
    ),
    eventSql(target, { id: eventId, kind: "chiesto", side: "team", fromStep: facts.step, toStep: check.value.to, note: check.value.note, measures, actorUserId: actor.userId }),
    exerciseNoticeSql(target, "gradino_chiesto", EXERCISE_AUDIENCE.board, scope, actor.userId, now),
    exerciseEmailSql(target, "gradino_da_approvare", EXERCISE_AUDIENCE.board, scope, actor.userId, { eventId: cast(eventId, "uuid") }, cast(eventId, "text")),
  ]);
  if (!r.ok) return r;
  return ok({ dossierId: facts.dossierId });
}

/**
 * «Approva il gradino N»: l'AI Board, o il responsabile con la nota se nel team non c'è. Con un allarme critico aperto si
 * rifiuta (lo ricontrolla l'SQL). Il primo gradino in più con il dossier «In prova» firma il G3: il dossier passa «In
 * rodaggio» nella stessa transazione.
 */
export async function approveStep(
  executor: UcExecutor,
  target: ExerciseTarget,
  actor: ExerciseActor,
  input: { to: unknown; note: unknown; version: unknown },
  lsDomains: readonly string[],
  now = new Date(),
): Promise<Result<ExerciseActionDone & { rodaggio: boolean }>> {
  const prep = await prepare(executor, target, actor);
  if (!prep.ok) return prep;
  const { facts, abilities } = prep.value;
  const check = checkStepApproval(abilities, stateFactsOf(facts), caseFactsOf(facts, actor.readOnly), {
    to: input.to,
    note: input.note,
    criticalOpen: facts.alerts.some((a) => a.severity === "critico"),
    profile: facts.settings?.profile ?? null,
  });
  if (!check.ok) return refuse(check.code);
  if (typeof input.version !== "number" || input.version !== facts.version) return refuse("conflitto");
  const side: Side = actor.roles.includes("ai_board") ? "cliente" : "team";
  const eventId = randomUUID();
  const scope = await scopeFor(executor, lsDomains);
  const request = facts.history.find((e) => e.kind === "chiesto" && e.toStep === check.value.to);
  const g3 = facts.dossierStatus === "collaudo" && facts.dossierId ? g3Statements({ ...target, caseId: facts.dossierId, actorUserId: actor.userId, boardSigned: side === "cliente", note: check.value.note, step: check.value.to, now }) : [];
  const r = await run(executor, [
    stateLockSql(target),
    toStatement(
      requireRows(
        ucSql`UPDATE use_case_agent_state SET step = requested_step, step_since = now(), requested_step = NULL, requested_at = NULL, requested_note = NULL,
  ready_notified_step = NULL, version = version + 1, updated_at = now()
WHERE ${STATE(target)} AND active AND requested_step = ${cast(check.value.to, "text")} AND version = ${cast(input.version, "int")} AND ${DOSSIER_OPEN(target)}
RETURNING use_case_id`,
        1,
      ),
    ),
    toStatement(ucSql`SELECT uc_require(${NO_CRITICAL(target)}, 'allarme_critico') AS ok`),
    eventSql(target, { id: eventId, kind: "approvato", side, fromStep: facts.step, toStep: check.value.to, note: check.value.note, measures: request ? { richiesta: request.id } : null, actorUserId: actor.userId }),
    exerciseNoticeSql(target, "gradino_nuovo", EXERCISE_AUDIENCE.team, scope, actor.userId, now),
    exerciseEmailSql(target, "gradino_cambiato", EXERCISE_AUDIENCE.team, scope, actor.userId, { eventId: cast(eventId, "uuid") }, cast(eventId, "text")),
    ...g3,
  ]);
  if (!r.ok) return r;
  return ok({ dossierId: facts.dossierId, rodaggio: g3.length > 0, agentReads: facts.lastReadAt !== null });
}

/** «Chiedi una modifica» sul gradino chiesto: l'AI Board, con la nota. La richiesta si chiude, l'agente resta dov'è. */
export async function askStepChange(executor: UcExecutor, target: ExerciseTarget, actor: ExerciseActor, input: { note: unknown; version: unknown }, lsDomains: readonly string[], now = new Date()): Promise<Result<ExerciseActionDone>> {
  const prep = await prepare(executor, target, actor);
  if (!prep.ok) return prep;
  const { facts, abilities } = prep.value;
  const check = checkStepChange(abilities, stateFactsOf(facts), { note: input.note });
  if (!check.ok) return refuse(check.code);
  if (typeof input.version !== "number" || input.version !== facts.version) return refuse("conflitto");
  const scope = await scopeFor(executor, lsDomains);
  const r = await run(executor, [
    stateLockSql(target),
    toStatement(
      requireRows(
        ucSql`UPDATE use_case_agent_state SET requested_step = NULL, requested_at = NULL, requested_note = NULL, version = version + 1, updated_at = now()
WHERE ${STATE(target)} AND requested_step = ${cast(facts.requestedStep, "text")} AND version = ${cast(input.version, "int")} RETURNING use_case_id`,
        1,
      ),
    ),
    eventSql(target, { id: randomUUID(), kind: "modifica", side: "cliente", fromStep: facts.step, toStep: facts.requestedStep, note: check.value.note, actorUserId: actor.userId }),
    exerciseNoticeSql(target, "gradino_modifica", EXERCISE_AUDIENCE.lead, scope, actor.userId, now),
  ]);
  if (!r.ok) return r;
  return ok({ dossierId: facts.dossierId });
}

/** «Torna a un gradino più basso»: di quanti gradini si vuole, subito, con il perché. La richiesta aperta si chiude. */
export async function stepDown(executor: UcExecutor, target: ExerciseTarget, actor: ExerciseActor, input: { to: unknown; why: unknown }, lsDomains: readonly string[], now = new Date()): Promise<Result<ExerciseActionDone>> {
  const prep = await prepare(executor, target, actor);
  if (!prep.ok) return prep;
  const { facts, abilities } = prep.value;
  const check = checkStepDown(abilities, stateFactsOf(facts), input);
  if (!check.ok) return refuse(check.code);
  const eventId = randomUUID();
  const scope = await scopeFor(executor, lsDomains);
  const r = await run(executor, [
    stateLockSql(target),
    ensureStateSql(target),
    toStatement(
      requireRows(
        ucSql`UPDATE use_case_agent_state SET step = ${cast(check.value.to, "text")}, step_since = now(), requested_step = NULL, requested_at = NULL, requested_note = NULL,
  ready_notified_step = NULL, version = version + 1, updated_at = now()
WHERE ${STATE(target)} AND step = ${cast(facts.step, "text")} RETURNING use_case_id`,
        1,
      ),
    ),
    eventSql(target, { id: eventId, kind: "sceso", side: sideOf(actor.roles), fromStep: facts.step, toStep: check.value.to, note: check.value.note, actorUserId: actor.userId }),
    exerciseNoticeSql(target, "gradino_nuovo", EXERCISE_AUDIENCE.team, scope, actor.userId, now),
    exerciseEmailSql(target, "gradino_cambiato", EXERCISE_AUDIENCE.team, scope, actor.userId, { eventId: cast(eventId, "uuid") }, cast(eventId, "text")),
  ]);
  if (!r.ok) return r;
  return ok({ dossierId: facts.dossierId, agentReads: facts.lastReadAt !== null });
}

/** «Chiudi l'allarme»: chi costruisce, con la nota, che resta nello storico. */
export async function closeAlert(executor: UcExecutor, target: ExerciseTarget, actor: ExerciseActor, input: { alertId: unknown; why: unknown }): Promise<Result<ExerciseActionDone>> {
  const prep = await prepare(executor, target, actor);
  if (!prep.ok) return prep;
  const { facts, abilities } = prep.value;
  const check = checkAlertClose(abilities, { why: input.why });
  if (!check.ok) return refuse(check.code);
  const alert = facts.alerts.find((a) => a.id === input.alertId);
  if (!alert) return refuse("non_trovato");
  const r = await run(executor, [
    toStatement(
      requireRows(
        ucSql`UPDATE use_case_alerts SET status = 'chiuso', closed_at = now(), closed_how = 'a_mano', close_note = ${cast(check.value.note, "text")}
WHERE id = ${cast(alert.id, "uuid")} AND workspace_id = ${cast(target.workspaceId, "uuid")} AND use_case_id = ${cast(target.useCaseId, "uuid")} AND status = 'aperto' RETURNING id`,
        1,
      ),
    ),
    eventSql(target, { id: randomUUID(), kind: "allarme_chiuso", side: "team", note: check.value.note, alertId: alert.id, actorUserId: actor.userId }),
  ]);
  if (!r.ok) return r;
  return ok({ dossierId: facts.dossierId });
}

/** «Ha ragione» o «Ha torto» su un giudizio della coda: chi costruisce. Il primo vale; mai chi rivede (D9). */
export async function reviewJudgment(executor: UcExecutor, target: ExerciseTarget, actor: ExerciseActor, input: { judgmentId: unknown; right: unknown }): Promise<Result<ExerciseActionDone>> {
  if (!(await esercizioStoreReady(executor))) return refuse("non_disponibile");
  const facts = await loadExerciseFacts(executor, target);
  const abilities = exerciseAbilities(actor.roles, caseFactsOf(facts, actor.readOnly));
  const check = checkJudgeReview(abilities, { right: input.right });
  if (!check.ok) return refuse(check.code);
  if (typeof input.judgmentId !== "string" || !/^[0-9a-f-]{36}$/i.test(input.judgmentId)) return refuse("non_trovato");
  const [rows] = await executor.batch([
    toStatement(ucSql`UPDATE use_case_judgments SET agrees = ${cast(check.value.agrees, "boolean")}, agreement_source = 'revisione', agreement_at = now()
WHERE id = ${cast(input.judgmentId, "uuid")} AND workspace_id = ${cast(target.workspaceId, "uuid")} AND use_case_id = ${cast(target.useCaseId, "uuid")} AND agrees IS NULL
RETURNING id`),
  ]);
  if (!rows[0]) return refuse("gia_rivisto");
  return ok({ dossierId: facts.dossierId });
}

/** Accendere o spegnere i giudici: il responsabile; accesi solo con il tetto del mese e l'ok del titolare (D8). */
export async function switchJudges(executor: UcExecutor, target: ExerciseTarget, actor: ExerciseActor, input: { on: unknown; capUsd: unknown; sample: unknown; ownerOk: unknown }): Promise<Result<ExerciseActionDone>> {
  const prep = await prepare(executor, target, actor);
  if (!prep.ok) return prep;
  const { facts, abilities } = prep.value;
  const check = checkJudgesSwitch(abilities, input);
  if (!check.ok) return refuse(check.code);
  const v = check.value;
  const set = v.on
    ? ucSql`judges_on = true, judges_cap_usd = ${cast(v.capUsd, "numeric")}, judges_cap_note = ${cast(v.note, "text")}${v.sample === null ? raw("") : ucSql`, judges_sample = ${cast(v.sample, "numeric")}`}`
    : raw("judges_on = false");
  const note = (v.on ? `Accesi, tetto ${v.capUsd} USD al mese${v.sample === null ? "" : `, campione ${v.sample}`}. Ok del titolare: ${v.note}` : "Spenti.").slice(0, EXERCISE_LIMITS.note);
  const r = await run(executor, [
    stateLockSql(target),
    ensureStateSql(target),
    toStatement(requireRows(ucSql`UPDATE use_case_agent_state SET ${set}, version = version + 1, updated_at = now() WHERE ${STATE(target)} RETURNING use_case_id`, 1)),
    eventSql(target, { id: randomUUID(), kind: "giudici", side: "team", note, actorUserId: actor.userId }),
  ]);
  if (!r.ok) return r;
  return ok({ dossierId: facts.dossierId });
}

// ─── La riga del brief ───────────────────────────────────────────────

/**
 * La riga «In esercizio» del brief di `unbundle context` (§4.2): solo per un caso con l'agente al lavoro (una riga di stato o
 * una sintesi). Null senza la 0045 o senza agente. Una lettura sola, mai una persona.
 */
export async function exerciseBriefFacts(executor: UcExecutor, target: ExerciseTarget): Promise<{ active: boolean; step: Step; openAlerts: AlertKind[] } | null> {
  if (!(await esercizioStoreReady(executor))) return null;
  const ws = cast(target.workspaceId, "uuid");
  const uc = cast(target.useCaseId, "uuid");
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT s.active, s.step, c.status AS dossier_status,
  (SELECT coalesce(array_agg(a.kind ORDER BY a.opened_at), '{}'::text[]) FROM use_case_alerts a WHERE a.workspace_id = ${ws} AND a.use_case_id = ${uc} AND a.status = 'aperto') AS alerts
FROM use_case_agent_state s LEFT JOIN uc_cases c ON c.portfolio_use_case_id = s.use_case_id AND c.workspace_id = s.workspace_id
WHERE s.workspace_id = ${ws} AND s.use_case_id = ${uc}`),
  ]);
  const row = rows[0];
  if (!row) return null;
  const status = text(row.dossier_status);
  return {
    active: row.active === true && status !== "sospeso" && status !== "chiuso",
    step: stepOr(row.step, FIRST_STEP) as Step,
    openAlerts: (Array.isArray(row.alerts) ? row.alerts : []).filter((k): k is AlertKind => (ALERT_KINDS as readonly unknown[]).includes(k)),
  };
}

// ─── La card dello use case ──────────────────────────────────────────

/**
 * (§4.2 «Chi vede che cosa») Fra gli use case `useCaseIds` (quelli che chi guarda vede già), quelli con l'agente fermo: lo
 * stato dice fermo e il dossier non è chiuso (sospeso sì: Unbundle l'ha fermato). Solo l'id: il resto non esce.
 */
export function stoppedAgentsSql(workspaceId: string, useCaseIds: readonly string[]): UcStatement {
  const ws = cast(workspaceId, "uuid");
  return toStatement(ucSql`SELECT s.use_case_id FROM use_case_agent_state s
WHERE s.workspace_id = ${ws} AND s.use_case_id = ANY(${cast([...useCaseIds], "uuid[]")}) AND NOT s.active
  AND EXISTS (SELECT 1 FROM uc_cases c WHERE c.workspace_id = s.workspace_id AND c.portfolio_use_case_id = s.use_case_id AND c.status <> 'chiuso')`);
}

// ─── Le impostazioni di agent.yaml ───────────────────────────────────

/**
 * Scrive le impostazioni di `agent.yaml` di main, dalla CI con il token OIDC verificato: con il segno «da main»
 * (`stamp`, sotto `_da_main` di `step_thresholds`). Chi legge le impostazioni legge solo le righe con il segno: quelle di
 * prima di questo rilascio restano nella tabella e non valgono (le soglie del catalogo, finché main non le rimanda).
 * L'ultimo invio vale.
 *
 * (La versione del repository, dopo la 1.14.0) Con la versione del modello, nella stessa transazione, anche la riga del
 * repository nella fabbrica (`use_case_factory_repos`, la 0032), come fanno le evals di main (`repoVersionFromCiSql`): la CI
 * manda le impostazioni di ogni caso aperto a ogni unione in main, quindi la coda «Repository da aggiornare» si corregge da
 * sola dopo l'unione di un aggiornamento del modello. Il repository è quello del segno (del token di GitHub), come è
 * registrato per il caso. Da lì `reportRepoVersion` (`unbundle start`) non la cambia per `CI_VERSION_WINDOW_DAYS` giorni; la
 * versione del comune la dice sempre `unbundle start` (la CI non la manda). Senza versione, o senza la 0032, niente.
 */
export async function saveAgentSettings(executor: UcExecutor, target: ExerciseTarget, s: AgentSettings, stamp: FromMainStamp): Promise<Result<{ salvate: true }>> {
  if (!(await esercizioStoreReady(executor))) return refuse("non_disponibile");
  const judges = s.judges.map((j) => ({ key: j.key, question: j.question, threshold: j.threshold, critical: j.critical, wholeOutput: j.wholeOutput }));
  const thresholds = { ...Object.fromEntries(Object.entries(s.stepThresholds).map(([k, t]) => [k, { ...t }])), [FROM_MAIN_KEY]: stamp };
  const source = "ci";
  const repoVersion = s.templateVersion && (await tasksTablesReady(executor)) ? [repoVersionFromSettingsSql(target, s.templateVersion, stamp.repository)] : [];
  await executor.batch([
    toStatement(ucSql`INSERT INTO use_case_agent_settings (use_case_id, workspace_id, commit_sha, template_version, source, recipe, profile, fallback_step, target_step, limits,
  step_thresholds, alert_thresholds, judges, benefits, trace_base, updated_at)
SELECT u.id, u.workspace_id, ${cast(s.commit, "text")}, ${cast(s.templateVersion, "text")}, ${cast(source, "text")}, ${cast(s.recipe, "text")}, ${cast(s.profile, "text")},
  ${cast(s.fallbackStep, "text")}, ${cast(s.targetStep, "text")}, ${cast(s.limits, "text")}, ${jsonb(thresholds)}, ${jsonb(s.alertThresholds)}, ${jsonb(judges)},
  ${jsonb(s.benefits)}, ${cast(s.traceBase, "text")}, now()
FROM use_cases u WHERE u.id = ${cast(target.useCaseId, "uuid")} AND u.workspace_id = ${cast(target.workspaceId, "uuid")}
ON CONFLICT (use_case_id) DO UPDATE SET commit_sha = EXCLUDED.commit_sha, template_version = EXCLUDED.template_version, source = EXCLUDED.source,
  recipe = EXCLUDED.recipe, profile = EXCLUDED.profile, fallback_step = EXCLUDED.fallback_step, target_step = EXCLUDED.target_step, limits = EXCLUDED.limits,
  step_thresholds = EXCLUDED.step_thresholds, alert_thresholds = EXCLUDED.alert_thresholds, judges = EXCLUDED.judges, benefits = EXCLUDED.benefits,
  trace_base = EXCLUDED.trace_base, updated_at = now()`),
    ...repoVersion,
  ]);
  return ok({ salvate: true });
}

/**
 * La versione del modello del repository `repo` (quello del segno) per la fabbrica, dalle impostazioni di main: la riga della
 * famiglia, per il repository come è registrato per il caso (lo stesso nome della riga che scrivono le evals di main e
 * `unbundle start`). Un repository che il caso non ha registrato: niente.
 */
function repoVersionFromSettingsSql(target: ExerciseTarget, templateVersion: string, repo: string): UcStatement {
  return toStatement(ucSql`INSERT INTO use_case_factory_repos (workspace_id, repo, kind, template_version, reported_at)
SELECT r.workspace_id, r.repo, 'famiglia', ${cast(templateVersion, "text")}, now()
FROM use_case_repos r
WHERE r.workspace_id = ${cast(target.workspaceId, "uuid")} AND r.use_case_id = ${cast(target.useCaseId, "uuid")} AND lower(r.repo) = lower(${cast(repo, "text")})
ORDER BY r.created_at, r.id
LIMIT 1
ON CONFLICT (workspace_id, repo) DO UPDATE SET template_version = EXCLUDED.template_version, reported_at = now(), updated_at = now()`);
}

// ─── La ricetta del progetto ─────────────────────────────────────────

/** Le colonne della ricetta in un `UPDATE use_case_projects` (null: «nessuna»). */
export function recipeAssignments(recipe: ProjectRecipe | null): SqlFragment {
  if (!recipe) return raw("recipe_key = NULL, recipe_version = NULL, recipe_name = NULL, recipe_steps = NULL");
  return ucSql`recipe_key = ${cast(recipe.key, "text")}, recipe_version = ${cast(recipe.version, "int")}, recipe_name = ${cast(recipe.name, "text")}, recipe_steps = ${jsonb(recipe.steps)}`;
}

