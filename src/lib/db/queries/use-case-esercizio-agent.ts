/**
 * Quello che l'agente di un caso scrive e legge con la sua chiave (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md
 * §3): le sintesi delle esecuzioni (A0), gli esiti delle persone, i giudizi, il battito e lo stato.
 *
 * - **Solo il caso della chiave:** ogni istruzione ha il workspace e lo use case della chiave; un altro codice è «non
 *   trovato» prima di arrivare qui.
 * - **Idempotenza per chiave naturale:** una sintesi con `id` una volta per caso; il primo esito vale; un giudizio per
 *   esecuzione e giudice; il battito si ripete senza danni.
 * - **Lo stato** risponde «fermo» per un caso sospeso o chiuso anche prima che il controllo lo scriva nello storico. Una riga
 *   di stato nasce al primo contatto dell'agente, al gradino 0, acceso, con i giudici spenti.
 * - Mai una persona: chi ha dato un esito non arriva mai a Unbundle.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`): lo usano le rotte dell'agente, il controllo e le prove.
 */
import type { UcExecutor } from "../uc-executor.ts";
import { rowDate } from "../../uc/sql/readiness.ts";
import { cast, jsonb, raw, toStatement, ucSql, type UcStatement } from "../../uc/sql/statement.ts";
import type { JudgmentInput, OutcomeInput, RunSummary } from "../../use-cases/esercizio/inputs.ts";
import { DEFAULT_JUDGE_SAMPLE, FIRST_STEP, READ_MARK_SECONDS, isStep, type Step, type StopReason } from "../../use-cases/esercizio/vocab.ts";
import type { AgentKeyPrincipal } from "./use-case-agent-keys.ts";
import { fromMainSql } from "../../use-cases/ci/from-main.ts";

/** Il caso della chiave: lo use case e il suo dossier. */
export interface AgentCase {
  workspaceId: string;
  useCaseId: string;
  code: string;
  /** Il dossier (`uc_cases.id`), o null se non c'è più. */
  dossierId: string | null;
  dossierStatus: string | null;
}

/** Il codice del corpo è quello della chiave? (Senza badare alle maiuscole; un altro caso risponde come uno che non c'è.) */
export function sameCase(principal: AgentKeyPrincipal, code: string): boolean {
  return principal.code.toUpperCase() === code.trim().toUpperCase();
}

/** Lo use case e il dossier della chiave. */
export async function loadAgentCase(executor: UcExecutor, principal: AgentKeyPrincipal): Promise<AgentCase> {
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT c.id AS case_id, c.status FROM uc_cases c
WHERE c.workspace_id = ${cast(principal.workspaceId, "uuid")} AND c.portfolio_use_case_id = ${cast(principal.useCaseId, "uuid")}
LIMIT 1`),
  ]);
  const row = rows[0];
  return {
    workspaceId: principal.workspaceId,
    useCaseId: principal.useCaseId,
    code: principal.code,
    dossierId: row?.case_id ? String(row.case_id) : null,
    dossierStatus: row?.status ? String(row.status) : null,
  };
}

/** La riga dello stato, se non c'è ancora: al gradino 0, acceso, con i giudici spenti. Nessun effetto se c'è. */
export function ensureStateSql(target: { workspaceId: string; useCaseId: string }): UcStatement {
  return toStatement(ucSql`INSERT INTO use_case_agent_state (use_case_id, workspace_id) VALUES (${cast(target.useCaseId, "uuid")}, ${cast(target.workspaceId, "uuid")})
ON CONFLICT (use_case_id) DO NOTHING`);
}

// ─── La sintesi ──────────────────────────────────────────────────────

/** Scrive la sintesi di un'esecuzione. Con `id` una volta sola per caso: ripetuta, `repeated` e niente di nuovo. */
export async function recordRunSummary(executor: UcExecutor, principal: AgentKeyPrincipal, s: RunSummary): Promise<{ repeated: boolean }> {
  const ws = cast(principal.workspaceId, "uuid");
  const uc = cast(principal.useCaseId, "uuid");
  const statements: UcStatement[] = [
    ensureStateSql(principal),
    toStatement(ucSql`INSERT INTO use_case_agent_runs (workspace_id, use_case_id, key_id, run_ref, outcome, case_version, duration_ms, cost_usd, cost_eur, models,
  tokens_in, tokens_out, trace_ref, release_ref, step, fallback_used, rules_fired, units, arm, trial_role, trial_model, occurred_at)
VALUES (${ws}, ${uc}, ${cast(principal.keyId, "uuid")}, ${cast(s.runRef, "text")}, ${cast(s.outcome, "text")}, ${cast(s.caseVersion, "text")}, ${cast(s.durationMs, "int")},
  ${cast(s.costUsd, "numeric")}, ${cast(s.costEur, "numeric")}, ${jsonb(s.models)}, ${cast(s.tokensIn, "bigint")}, ${cast(s.tokensOut, "bigint")},
  ${cast(s.traceRef, "text")}, ${cast(s.release, "text")}, ${cast(s.step, "text")}, ${cast(s.fallbackUsed, "boolean")}, ${cast(s.rulesFired, "int")},
  ${cast(s.units, "int")}, ${cast(s.arm, "text")}, ${cast(s.trial?.role ?? null, "text")}, ${cast(s.trial?.model ?? null, "text")}, ${cast(s.occurredAt.toISOString(), "timestamptz")})
ON CONFLICT (use_case_id, run_ref) WHERE run_ref IS NOT NULL DO NOTHING
RETURNING id`),
  ];
  // I giudizi arrivati prima della sintesi prendono il suo rilascio.
  if (s.runRef && s.release) {
    statements.push(
      toStatement(ucSql`UPDATE use_case_judgments SET release_ref = ${cast(s.release, "text")}
WHERE workspace_id = ${ws} AND use_case_id = ${uc} AND run_ref = ${cast(s.runRef, "text")} AND release_ref IS NULL`),
    );
  }
  const results = await executor.batch(statements);
  return { repeated: results[1].length === 0 };
}

// ─── L'esito della persona ───────────────────────────────────────────

/** Le chiavi dei giudici che valutano tutta l'uscita, dalle impostazioni del caso (alias `st`), solo quelle «da main». */
const WHOLE_OUTPUT_JUDGES = (uc: ReturnType<typeof cast>) =>
  ucSql`(SELECT x->>'key' FROM use_case_agent_settings st, jsonb_array_elements(st.judges) x WHERE st.use_case_id = ${uc} AND ${raw(fromMainSql("st.step_thresholds"))}
  AND (x->>'wholeOutput')::boolean IS TRUE)`;

/** Il primo esito vale: `registered` se è il primo, `repeated` se c'era già, `unknown` se l'esecuzione non è arrivata. */
export async function recordOutcome(executor: UcExecutor, principal: AgentKeyPrincipal, input: OutcomeInput): Promise<"registered" | "repeated" | "unknown"> {
  const ws = cast(principal.workspaceId, "uuid");
  const uc = cast(principal.useCaseId, "uuid");
  const ref = cast(input.runRef, "text");
  const clean = input.outcome === "accettata" || input.outcome === "uguale";
  const [rows] = await executor.batch([
    toStatement(ucSql`WITH run AS (
  SELECT id FROM use_case_agent_runs WHERE workspace_id = ${ws} AND use_case_id = ${uc} AND run_ref = ${ref}
), updated AS (
  UPDATE use_case_agent_runs r SET human_outcome = ${cast(input.outcome, "text")}, human_outcome_at = now()
  FROM run WHERE r.id = run.id AND r.human_outcome IS NULL
  RETURNING r.id
), agreed AS (
  UPDATE use_case_judgments j SET agrees = (j.passed = ${cast(clean, "boolean")}), agreement_source = 'esito', agreement_at = now()
  FROM updated WHERE j.workspace_id = ${ws} AND j.use_case_id = ${uc} AND j.run_ref = ${ref} AND j.agrees IS NULL AND j.judge IN ${WHOLE_OUTPUT_JUDGES(uc)}
  RETURNING j.id
)
SELECT (SELECT count(*)::int FROM run) AS found, (SELECT count(*)::int FROM updated) AS updated, (SELECT count(*)::int FROM agreed) AS agreed`),
  ]);
  const row = rows[0];
  if (Number(row?.found ?? 0) === 0) return "unknown";
  return Number(row?.updated ?? 0) > 0 ? "registered" : "repeated";
}

// ─── I giudizi ───────────────────────────────────────────────────────

/** Scrive i giudizi di un'esecuzione: uno per esecuzione e giudice; con l'esito già arrivato, l'accordo per i giudici di tutta l'uscita. */
export async function recordJudgments(executor: UcExecutor, principal: AgentKeyPrincipal, input: { runRef: string; judgments: readonly JudgmentInput[] }): Promise<{ registered: number; repeated: number }> {
  const ws = cast(principal.workspaceId, "uuid");
  const uc = cast(principal.useCaseId, "uuid");
  const ref = cast(input.runRef, "text");
  const items = input.judgments.map((j) => ({ judge: j.judge, passed: j.passed, criterion: j.criterion, model: j.model, cost: j.costUsd }));
  const [rows] = await executor.batch([
    toStatement(ucSql`WITH run AS (
  SELECT release_ref, human_outcome FROM use_case_agent_runs WHERE workspace_id = ${ws} AND use_case_id = ${uc} AND run_ref = ${ref}
), inserted AS (
  INSERT INTO use_case_judgments (workspace_id, use_case_id, run_ref, judge, passed, criterion, model, cost_usd, release_ref, agrees, agreement_source, agreement_at)
  SELECT ${ws}, ${uc}, ${ref}, x.judge, x.passed, x.criterion, x.model, x.cost, (SELECT release_ref FROM run),
    w.agrees, CASE WHEN w.agrees IS NULL THEN NULL ELSE 'esito' END, CASE WHEN w.agrees IS NULL THEN NULL ELSE now() END
  FROM jsonb_to_recordset(${jsonb(items)}) AS x(judge text, passed boolean, criterion text, model text, cost numeric)
  CROSS JOIN LATERAL (SELECT CASE WHEN (SELECT human_outcome FROM run) IS NOT NULL AND x.judge IN ${WHOLE_OUTPUT_JUDGES(uc)}
    THEN x.passed = ((SELECT human_outcome FROM run) IN ('accettata', 'uguale')) END AS agrees) w
  ON CONFLICT (use_case_id, run_ref, judge) DO NOTHING
  RETURNING id
)
SELECT (SELECT count(*)::int FROM inserted) AS registered`),
  ]);
  const registered = Number(rows[0]?.registered ?? 0);
  return { registered, repeated: input.judgments.length - registered };
}

// ─── Il battito ──────────────────────────────────────────────────────

/** «Sono vivo»: l'ultimo battito e il rilascio che lo manda. */
export async function recordHeartbeat(executor: UcExecutor, principal: AgentKeyPrincipal, release: string | null): Promise<void> {
  await executor.batch([
    toStatement(ucSql`INSERT INTO use_case_agent_state (use_case_id, workspace_id, last_heartbeat_at, heartbeat_release)
VALUES (${cast(principal.useCaseId, "uuid")}, ${cast(principal.workspaceId, "uuid")}, now(), ${cast(release, "text")})
ON CONFLICT (use_case_id) DO UPDATE SET last_heartbeat_at = now(), heartbeat_release = coalesce(EXCLUDED.heartbeat_release, use_case_agent_state.heartbeat_release)`),
  ]);
}

// ─── Lo stato ────────────────────────────────────────────────────────

/** Lo stato come lo legge l'agente (§3.2). */
export interface AgentStateReply {
  caso: string;
  acceso: boolean;
  motivo: StopReason | null;
  gradino: Step;
  versione: number;
  giudici: { attivi: boolean; campione: number };
  aggiornato: string;
}

/** L'inizio del mese di adesso a Roma, dall'orologio del database (il tetto dei giudici è al mese). */
export const ROME_MONTH_START_SQL = `(date_trunc('month', now() AT TIME ZONE 'Europe/Rome') AT TIME ZONE 'Europe/Rome')`;

/** I giudici sono attivi: accesi, con il tetto, e la spesa del mese sotto il tetto. */
export function judgesActive(i: { on: boolean; capUsd: number | null; monthSpendUsd: number }): boolean {
  return i.on && i.capUsd !== null && i.monthSpendUsd < i.capUsd;
}

/**
 * Lo stato per l'agente: acceso o fermo (un caso sospeso o chiuso risponde «fermo» con il motivo, subito), il gradino, i
 * giudici. La lettura si segna al più una volta al minuto; la riga dello stato nasce qui se non c'è.
 */
export async function readAgentState(executor: UcExecutor, principal: AgentKeyPrincipal): Promise<AgentStateReply> {
  const ws = cast(principal.workspaceId, "uuid");
  const uc = cast(principal.useCaseId, "uuid");
  const [, rows] = await executor.batch([
    toStatement(ucSql`INSERT INTO use_case_agent_state (use_case_id, workspace_id, last_read_at) VALUES (${uc}, ${ws}, now())
ON CONFLICT (use_case_id) DO UPDATE SET last_read_at = now()
WHERE use_case_agent_state.last_read_at IS NULL OR use_case_agent_state.last_read_at < now() - make_interval(secs => ${cast(READ_MARK_SECONDS, "int")})`),
    toStatement(ucSql`SELECT s.active, s.step, s.version, s.judges_on, s.judges_sample::float8 AS judges_sample, s.judges_cap_usd::float8 AS judges_cap_usd, s.updated_at,
  c.status AS dossier_status,
  (SELECT coalesce(sum(j.cost_usd), 0)::float8 FROM use_case_judgments j WHERE j.workspace_id = ${ws} AND j.use_case_id = ${uc} AND j.created_at >= ${raw(ROME_MONTH_START_SQL)}) AS month_spend
FROM use_case_agent_state s
LEFT JOIN uc_cases c ON c.portfolio_use_case_id = s.use_case_id AND c.workspace_id = s.workspace_id
WHERE s.use_case_id = ${uc} AND s.workspace_id = ${ws}`),
  ]);
  const row = rows[0];
  const status = row?.dossier_status ? String(row.dossier_status) : "chiuso";
  const motivo: StopReason | null = status === "chiuso" ? "caso_chiuso" : status === "sospeso" ? "caso_sospeso" : row?.active === false ? "fermato" : null;
  const step = row && isStep(row.step) ? row.step : FIRST_STEP;
  const on = row?.judges_on === true;
  const cap = row?.judges_cap_usd === null || row?.judges_cap_usd === undefined ? null : Number(row.judges_cap_usd);
  const updatedAt = rowDate(row?.updated_at) ?? new Date();
  return {
    caso: principal.code,
    acceso: motivo === null,
    motivo,
    gradino: step,
    versione: row ? Number(row.version) : 1,
    giudici: { attivi: motivo === null && judgesActive({ on, capUsd: cap, monthSpendUsd: Number(row?.month_spend ?? 0) }), campione: row ? Number(row.judges_sample) : DEFAULT_JUDGE_SAMPLE },
    aggiornato: updatedAt.toISOString(),
  };
}

