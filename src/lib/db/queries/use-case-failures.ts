/**
 * B5 «Proposte di miglioramento»: i fallimenti di un caso per `GET /api/cli/esercizio?caso=&fallimenti=N` e per la voce
 * `valore_migliora` di «Da fare per te» (RILASCIO-8.3-SPEC.md §2.7; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md
 * §B5 e §6, scelta 16).
 *
 * - {@link loadCaseFailures}: solo conteggi per caso, dalle tabelle della 0045 (sintesi ed esiti delle persone, giudizi e
 *   criteri, regole scattate, allarmi), dalle impostazioni di main (quali giudici sono critici: solo con il segno «da main»,
 *   come «Esercizio») e dalle evals di main (0036: quelle che fanno lo stato del caso, fra quelle di `main`). Mai un testo
 *   (nemmeno la domanda di un giudice), mai una persona. Con la 0045 non pronta: null.
 * - {@link recentJudgeFailuresSql}: i giudizi bocciati per caso e giudice degli ultimi 14 giorni, per il suggerimento. Con la
 *   0046: solo dopo l'ultima proposta del caso chiusa o unita, e niente mentre una proposta del caso è aperta (chi ha già
 *   lanciato `/agent-factory:migliora` non riceve di nuovo la stessa voce). Una bozza non conta (S5).
 *
 * Nessuna lettura qui raggruppa, conta o ordina per persona (art. 15.4).
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import type { UcExecutor } from "../uc-executor.ts";
import { EVALS_PROBE_SQL } from "../use-case-hub-evals-ddl.ts";
import { cast, raw, toStatement, ucSql, type UcStatement } from "../../uc/sql/statement.ts";
import { rowNumber, rowString } from "../../uc/sql/readiness.ts";
import { ALERT_KINDS, type AlertKind } from "../../use-cases/esercizio/vocab.ts";
import { fromMainSql } from "../../use-cases/ci/from-main.ts";
import { EVALS_MAIN } from "../../use-cases/factory/benchmark.ts";
import { FAILURES_LIMITS, MIGLIORA_SUGGESTION_DAYS, failuresWindow, type CaseFailureFacts } from "../../use-cases/factory/fallimenti.ts";
import { esercizioStoreReady } from "./use-case-esercizio-ready.ts";
import { valoreStoreReady } from "./use-case-valore-ready.ts";

/** Il livello completo delle evals (`EVALS_FULL_LEVEL` di `use-case-evals.ts`, che qui non si importa: ha gli import dell'app). */
export const EVALS_FULL_LEVEL_FOR_FAILURES = "pull_request";

async function evalsReady(executor: UcExecutor): Promise<boolean> {
  try {
    const [rows] = await executor.batch([toStatement(ucSql`SELECT ${raw(EVALS_PROBE_SQL)} AS ready`)]);
    return rows[0]?.ready === true;
  } catch {
    return false;
  }
}

const NONE = toStatement(ucSql`SELECT NULL::text AS x WHERE false`);
const int = (v: unknown) => Math.max(0, Math.trunc(rowNumber(v) ?? 0));
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * I giudizi bocciati per caso e giudice negli ultimi {@link MIGLIORA_SUGGESTION_DAYS} giorni fino a `now` (righe `use_case_id`,
 * `judge`, `failed`). `withProposals` (la 0046 pronta): dopo l'ultima proposta del caso chiusa o unita, e nessuna riga per un
 * caso con una proposta aperta.
 *
 * (S5, dopo la 1.14.0) Una proposta in bozza non conta, né aperta né chiusa: come per la campanella, la coda e l'avviso dei 5
 * giorni lavorativi, non è ancora una proposta. Prima una bozza dimenticata nascondeva il suggerimento finché non si chiudeva
 * o non diventava pronta. La skill `migliora` apre le sue proposte pronte, non in bozza: dopo il suo giro la voce sparisce come
 * prima.
 */
export function recentJudgeFailuresSql(workspaceId: string, useCaseIds: readonly string[], now: Date, withProposals: boolean): UcStatement {
  const at = cast(now.toISOString(), "timestamptz");
  const proposals = withProposals
    ? ucSql`
  AND NOT EXISTS (SELECT 1 FROM factory_improvements f WHERE f.workspace_id = j.workspace_id AND f.use_case_id = j.use_case_id AND f.kind = 'miglioramento' AND f.state = 'aperta' AND NOT f.draft)
  AND j.created_at > coalesce((SELECT max(coalesce(f.merged_at, f.closed_at)) FROM factory_improvements f
    WHERE f.workspace_id = j.workspace_id AND f.use_case_id = j.use_case_id AND f.kind = 'miglioramento' AND f.state <> 'aperta' AND NOT f.draft), '-infinity'::timestamptz)`
    : raw("");
  return toStatement(ucSql`SELECT j.use_case_id, j.judge, count(*)::int AS failed FROM use_case_judgments j
WHERE j.workspace_id = ${cast(workspaceId, "uuid")} AND j.use_case_id = ANY (${cast([...useCaseIds], "uuid[]")}) AND NOT j.passed
  AND j.created_at > ${at} - make_interval(days => ${cast(MIGLIORA_SUGGESTION_DAYS, "int")}) AND j.created_at <= ${at}${proposals}
GROUP BY j.use_case_id, j.judge
ORDER BY j.use_case_id, j.judge`);
}

/** I gruppi delle evals (`{ nome: { passati, totali, soglia, ok } }`), come li legge `use-case-evals.ts`. */
function evalGroupsOf(v: unknown): NonNullable<CaseFailureFacts["evals"]>["groups"] {
  if (!isRecord(v)) return [];
  const out: NonNullable<CaseFailureFacts["evals"]>["groups"] = [];
  for (const [group, raw0] of Object.entries(v)) {
    if (!isRecord(raw0) || typeof raw0.ok !== "boolean") continue;
    const total = int(raw0.totali);
    const threshold = rowNumber(raw0.soglia);
    out.push({ group, quality: total > 0 ? Math.min(1, int(raw0.passati) / total) : 0, threshold, below: raw0.ok === false });
  }
  return out;
}

export async function loadCaseFailures(executor: UcExecutor, target: { workspaceId: string; useCaseId: string }, days: number, now: Date): Promise<CaseFailureFacts | null> {
  if (!(await esercizioStoreReady(executor))) return null;
  const [proposalsReady, withEvals] = await Promise.all([valoreStoreReady(executor), evalsReady(executor)]);
  const w = failuresWindow(days, now);
  const ws = cast(target.workspaceId, "uuid");
  const uc = cast(target.useCaseId, "uuid");
  const since = cast(w.since.toISOString(), "timestamptz");
  const at = cast(now.toISOString(), "timestamptz");
  const [runs, judges, criteria, critical, alerts, evals, recent] = await executor.batch([
    toStatement(ucSql`SELECT count(*)::int AS total,
  count(*) FILTER (WHERE r.outcome = 'errore')::int AS errors,
  count(*) FILTER (WHERE r.outcome = 'passato_a_una_persona')::int AS to_person,
  count(*) FILTER (WHERE r.human_outcome IS NOT NULL)::int AS outcomes,
  count(*) FILTER (WHERE r.human_outcome = 'corretta')::int AS corrected,
  count(*) FILTER (WHERE r.human_outcome = 'rifiutata')::int AS rejected,
  count(*) FILTER (WHERE r.human_outcome = 'diversa')::int AS different,
  count(*) FILTER (WHERE r.rules_fired > 0)::int AS rule_runs,
  coalesce(sum(r.rules_fired), 0)::int AS fired
FROM use_case_agent_runs r WHERE r.workspace_id = ${ws} AND r.use_case_id = ${uc} AND r.occurred_at > ${since} AND r.occurred_at <= ${at}`),
    toStatement(ucSql`SELECT j.judge, count(*)::int AS judgments, count(*) FILTER (WHERE NOT j.passed)::int AS failed
FROM use_case_judgments j WHERE j.workspace_id = ${ws} AND j.use_case_id = ${uc} AND j.created_at > ${since} AND j.created_at <= ${at}
GROUP BY j.judge ORDER BY count(*) FILTER (WHERE NOT j.passed) DESC, j.judge LIMIT ${cast(FAILURES_LIMITS.judges * 2, "int")}`),
    toStatement(ucSql`SELECT j.judge, j.criterion, count(*)::int AS failed
FROM use_case_judgments j WHERE j.workspace_id = ${ws} AND j.use_case_id = ${uc} AND j.created_at > ${since} AND j.created_at <= ${at} AND NOT j.passed AND j.criterion IS NOT NULL
GROUP BY j.judge, j.criterion ORDER BY j.judge, count(*) DESC, j.criterion LIMIT ${cast(FAILURES_LIMITS.judges * FAILURES_LIMITS.criteria, "int")}`),
    // Quali giudici sono critici: le impostazioni di main (il segno «da main»), come «Esercizio».
    toStatement(ucSql`SELECT e.value ->> 'key' AS judge FROM use_case_agent_settings st CROSS JOIN LATERAL jsonb_array_elements(st.judges) e
WHERE st.workspace_id = ${ws} AND st.use_case_id = ${uc} AND ${raw(fromMainSql("st.step_thresholds"))}
  AND jsonb_typeof(e.value) = 'object' AND e.value ->> 'critical' = 'true'`),
    toStatement(ucSql`SELECT a.kind, a.severity, a.judge, (a.status = 'aperto') AS open, a.occurrences FROM use_case_alerts a
WHERE a.workspace_id = ${ws} AND a.use_case_id = ${uc} AND (a.status = 'aperto' OR a.last_seen_at > ${since})
ORDER BY (a.status = 'aperto') DESC, (a.severity = 'critico') DESC, a.last_seen_at DESC LIMIT ${cast(FAILURES_LIMITS.alerts, "int")}`),
    // Le evals di main che fanno lo stato del caso: con i modelli veri prima, poi il livello completo, poi le più recenti.
    withEvals
      ? toStatement(ucSql`SELECT r.commit_sha, x.groups FROM use_case_eval_runs r JOIN use_case_eval_results x ON x.run_id = r.id AND x.current
WHERE r.workspace_id = ${ws} AND r.use_case_id = ${uc} AND r.kind = 'evals' AND r.branch = ${cast(EVALS_MAIN, "text")}
ORDER BY r.fake_models ASC, (r.level = ${cast(EVALS_FULL_LEVEL_FOR_FAILURES, "text")}) DESC, r.created_at DESC, r.id DESC LIMIT 1`)
      : NONE,
    recentJudgeFailuresSql(target.workspaceId, [target.useCaseId], now, proposalsReady),
  ]);
  const r = runs[0] ?? {};
  const criticalJudges = new Set(critical.map((c) => rowString(c.judge)).filter((j): j is string => j !== null));
  const criteriaOf = new Map<string, Array<{ criterion: string; failed: number }>>();
  for (const c of criteria) {
    const judge = String(c.judge);
    criteriaOf.set(judge, [...(criteriaOf.get(judge) ?? []), { criterion: String(c.criterion), failed: int(c.failed) }]);
  }
  const e = evals[0];
  return {
    from: w.from,
    to: w.to,
    runs: { total: int(r.total), errors: int(r.errors), toPerson: int(r.to_person) },
    outcomes: { total: int(r.outcomes), corrected: int(r.corrected), rejected: int(r.rejected), different: int(r.different) },
    judges: judges.map((j) => ({
      judge: String(j.judge),
      judgments: int(j.judgments),
      failed: int(j.failed),
      critical: criticalJudges.has(String(j.judge)),
      criteria: criteriaOf.get(String(j.judge)) ?? [],
    })),
    rules: { runs: int(r.rule_runs), fired: int(r.fired) },
    alerts: alerts
      .filter((a) => (ALERT_KINDS as readonly unknown[]).includes(a.kind))
      .map((a) => ({
        kind: a.kind as AlertKind,
        severity: a.severity === "critico" ? ("critico" as const) : ("da_guardare" as const),
        judge: rowString(a.judge),
        open: a.open === true,
        occurrences: Math.max(1, int(a.occurrences)),
      })),
    evals: e ? { commit: rowString(e.commit_sha), groups: evalGroupsOf(e.groups) } : null,
    recentJudgeFailures: recent.map((x) => ({ judge: String(x.judge), failed: int(x.failed) })),
  };
}
