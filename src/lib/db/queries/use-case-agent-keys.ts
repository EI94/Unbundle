/**
 * Le chiavi dell'agente (rilascio 8.3a, A0; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §2): **l'unico modulo che legge e
 * scrive `use_case_agent_keys`** (una prova di guardia lo controlla). Le regole senza database stanno in
 * `src/lib/use-cases/esercizio/keys.ts`; lo stesso disegno della chiave della CI (`use-case-ci-keys.ts`, 8.2b), per caso.
 *
 * - **Le azioni della pagina** (`createAgentKey`, `rotateAgentKey`, `revokeAgentKeys`): ognuna in una transazione sola, sotto
 *   un advisory lock per caso (mai più di due chiavi vive), con il permesso riletto nella stessa istruzione
 *   (`agentKeyManagersSql`): chi chiama l'azione direttamente non passa.
 * - **Ogni richiesta dell'agente** (`authenticateAgentKey`): l'impronta, una chiave né revocata né scaduta, l'ultimo uso (al
 *   più una scrittura al minuto); il primo uso della chiave nuova di una rotazione revoca la vecchia (`ruotata`).
 * - **La chiave in un indirizzo** (`revokeExposedAgentKeys`): revocata subito (`esposta`).
 * - **Il cron** (`runAgentKeysSweep`): la cancellazione delle chiavi finite da più di 12 mesi.
 * - **Le letture per la pagina** (`loadAgentKeyRows`, `agentKeyManages`, `agentKeyTodos`): solo date e prefissi, mai chi ha
 *   creato o revocato una chiave; nessuna lettura raggruppa o ordina per persona (art. 15.4).
 *
 * Mai la chiave in tabella, nei log o in una risposta dopo la creazione: esce solo da `createAgentKey` e `rotateAgentKey`,
 * una volta. Modulo senza import dell'app (`@/…`, `server-only`): lo usano anche il cron e le prove.
 */
import type { UcExecutor, UcRow } from "../uc-executor.ts";
import { AGENT_KEY_REVOKED_REASONS, type AgentKeyRevokedReason } from "../../use-cases/esercizio/vocab.ts";
import { rowDate } from "../../uc/sql/readiness.ts";
import { cast, raw, toStatement, ucSql, type SqlFragment, type UcStatement } from "../../uc/sql/statement.ts";
import { fail, ok, type Result } from "../../uc/types.ts";
import {
  AGENT_KEY_ACTION_TEXT,
  AGENT_KEY_DAYS,
  AGENT_KEY_REMINDER_DAYS,
  AGENT_KEY_RETENTION_MONTHS,
  AGENT_KEY_ROTATION_GRACE_DAYS,
  agentKeyCandidates,
  agentKeyDisplayPrefix,
  agentKeyFromAuthorization,
  hashAgentKey,
  newAgentKey,
  type AgentKeyActionRefusal,
  type AgentKeyRow,
} from "../../use-cases/esercizio/keys.ts";
import { COLLABORATOR_ROLES_SQL, PORTFOLIO_REVIEWER_ROLES } from "../../workspace-permissions.ts";
import { esercizioStoreReady } from "./use-case-esercizio-ready.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN = /^[a-z0-9.-]{1,253}$/;

/** I domini di Lateral Space come parametro `text[]` (senza domini nessuno è Lateral Space). */
function domainsParam(lsDomains: readonly string[]): SqlFragment {
  return cast(
    lsDomains.map((d) => d.trim().toLowerCase()).filter((d) => DOMAIN.test(d)),
    "text[]",
  );
}

/** Il ruolo di `akm_u` nel workspace `akm_w`: quello dell'organizzazione, poi quello del workspace. */
const ROLE_SQL = raw(`coalesce(
    (SELECT akm_om.role::text FROM memberships akm_om WHERE akm_om.user_id = akm_u.id AND akm_om.organization_id = akm_w.organization_id LIMIT 1),
    (SELECT akm_wm.role::text FROM workspace_memberships akm_wm WHERE akm_wm.user_id = akm_u.id AND akm_wm.workspace_id = akm_w.id LIMIT 1)
  )`);

/**
 * Chi gestisce la chiave dell'agente dello use case `useCase` nel workspace `workspace`: le persone del workspace con l'e-mail
 * verificata in un dominio di Lateral Space, un ruolo da collaboratore e un ruolo da revisore (chi gestisce il workspace),
 * oppure responsabili (`ls_lead`) del suo caso, aperto. Colonna `user_id`; `only`: una persona sola. Nessun ORDER BY,
 * nessun conteggio.
 */
export function agentKeyManagersSql(workspace: SqlFragment, useCase: SqlFragment, lsDomains: readonly string[], only: SqlFragment | null = null): SqlFragment {
  return ucSql`SELECT akm_u.id AS user_id
FROM workspaces akm_w
JOIN users akm_u ON akm_u.id IN (
  SELECT akm_om.user_id FROM memberships akm_om WHERE akm_om.organization_id = akm_w.organization_id
  UNION SELECT akm_wm.user_id FROM workspace_memberships akm_wm WHERE akm_wm.workspace_id = akm_w.id
)
CROSS JOIN LATERAL (SELECT ${ROLE_SQL} AS role) akm_role
WHERE akm_w.id = ${workspace}${only ? ucSql` AND akm_u.id = ${only}` : raw("")}
  AND akm_u.email_verified IS NOT NULL
  AND coalesce(lower(substring(btrim(akm_u.email) from '@([^@]+)$')) = ANY(${domainsParam(lsDomains)}), false)
  AND akm_role.role IN (${raw(COLLABORATOR_ROLES_SQL)})
  AND (akm_role.role = ANY(${cast([...PORTFOLIO_REVIEWER_ROLES], "text[]")})
    OR EXISTS (SELECT 1 FROM uc_case_members akm_m
      JOIN uc_cases akm_c ON akm_c.id = akm_m.case_id AND akm_c.workspace_id = akm_w.id AND akm_c.status <> 'chiuso'
      WHERE akm_m.user_id = akm_u.id AND akm_m.role = 'ls_lead' AND akm_c.portfolio_use_case_id = ${useCase}))
LIMIT 200`;
}

/** Vero se la persona gestisce la chiave dell'agente del caso (per i pulsanti della pagina; le azioni ricontrollano). */
export async function agentKeyManages(executor: UcExecutor, input: { workspaceId: string; useCaseId: string; userId: string; lsDomains: readonly string[] }): Promise<boolean> {
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT EXISTS (${agentKeyManagersSql(cast(input.workspaceId, "uuid"), cast(input.useCaseId, "uuid"), input.lsDomains, cast(input.userId, "uuid"))}) AS ok`),
  ]);
  return rows[0]?.ok === true;
}

// ─── Le azioni della pagina ──────────────────────────────────────────

/** Una chiave appena creata (o nata da una rotazione): **la chiave si vede solo qui, una volta**. */
export interface AgentKeyIssued {
  key: string;
  keyId: string;
  prefix: string;
  createdAt: Date;
  expiresAt: Date;
  replaced: { keyId: string; until: Date } | null;
}

const LOCK_PREFIX = "unbundle:use-case-agent-key:";

/** L'advisory lock di un caso: create, rotazioni e revoche della stessa chiave una alla volta. */
function caseLockSql(useCaseId: string): UcStatement {
  return toStatement(ucSql`SELECT pg_advisory_xact_lock(hashtext(${cast(`${LOCK_PREFIX}${useCaseId.toLowerCase()}`, "text")}))`);
}

const ofCase = (alias: string, ws: SqlFragment, uc: SqlFragment) => ucSql`${raw(alias)}.workspace_id = ${ws} AND ${raw(alias)}.use_case_id = ${uc}`;
const live = (alias: string) => raw(`${alias}.revoked_at IS NULL AND ${alias}.expires_at > now()`);

function at(v: unknown): Date {
  const d = rowDate(v);
  if (!d) throw new Error("Data della chiave dell'agente non leggibile");
  return d;
}

function refuse<T>(code: AgentKeyActionRefusal): Result<T> {
  return fail(code, AGENT_KEY_ACTION_TEXT[code]);
}

/** Il caso dello use case nel workspace (il dossier), non chiuso: senza, nessuna chiave. */
const OPEN_DOSSIER = (ws: SqlFragment, uc: SqlFragment) => ucSql`EXISTS (SELECT 1 FROM uc_cases c WHERE c.workspace_id = ${ws} AND c.portfolio_use_case_id = ${uc} AND c.status <> 'chiuso')`;

function firstRefusal(row: UcRow | undefined, extra: () => AgentKeyActionRefusal | null): AgentKeyActionRefusal {
  if (!row || row.allowed !== true) return "permesso_negato";
  if (row.dossier !== true) return "senza_dossier";
  return extra() ?? "non_riuscito";
}

/** «Collega l'agente» › «Crea la chiave»: una chiave nuova per il caso, se non ne ha una viva. 180 giorni. */
export async function createAgentKey(
  executor: UcExecutor,
  input: { workspaceId: string; useCaseId: string; actorUserId: string; lsDomains: readonly string[] },
): Promise<Result<AgentKeyIssued>> {
  if (!UUID.test(input.useCaseId) || !UUID.test(input.workspaceId)) return refuse("dati_non_validi");
  if (!(await esercizioStoreReady(executor))) return refuse("non_disponibile");
  const key = newAgentKey();
  const ws = cast(input.workspaceId, "uuid");
  const uc = cast(input.useCaseId, "uuid");
  const actor = cast(input.actorUserId, "uuid");
  const [, rows] = await executor.batch([
    caseLockSql(input.useCaseId),
    toStatement(ucSql`WITH facts AS (
  SELECT EXISTS (${agentKeyManagersSql(ws, uc, input.lsDomains, actor)}) AS allowed,
    ${OPEN_DOSSIER(ws, uc)} AS dossier,
    (SELECT count(*)::int FROM use_case_agent_keys k WHERE ${ofCase("k", ws, uc)} AND ${live("k")}) AS live
), created AS (
  INSERT INTO use_case_agent_keys (workspace_id, use_case_id, token_hash, token_prefix, created_by_user_id, expires_at)
  SELECT ${ws}, ${uc}, ${cast(hashAgentKey(key), "text")}, ${cast(agentKeyDisplayPrefix(key), "text")}, ${actor}, now() + make_interval(hours => ${cast(AGENT_KEY_DAYS * 24, "int")})
  FROM facts WHERE facts.allowed AND facts.dossier AND facts.live = 0
  RETURNING id, created_at, expires_at
)
SELECT facts.allowed, facts.dossier, facts.live, created.id, created.created_at, created.expires_at FROM facts LEFT JOIN created ON true`),
  ]);
  const row = rows[0];
  if (!row?.id) return refuse(firstRefusal(row, () => (Number(row?.live ?? 0) > 0 ? "gia_collegata" : null)));
  return ok({ key, keyId: String(row.id), prefix: agentKeyDisplayPrefix(key), createdAt: at(row.created_at), expiresAt: at(row.expires_at), replaced: null });
}

/**
 * «Ruota la chiave»: una chiave nuova che sostituisce quella viva; la vecchia vale ancora al più 7 giorni (e il primo uso
 * della nuova la revoca). Si rifiuta senza una chiave viva e con una rotazione in corso.
 */
export async function rotateAgentKey(
  executor: UcExecutor,
  input: { workspaceId: string; useCaseId: string; actorUserId: string; lsDomains: readonly string[] },
): Promise<Result<AgentKeyIssued>> {
  if (!UUID.test(input.useCaseId) || !UUID.test(input.workspaceId)) return refuse("dati_non_validi");
  if (!(await esercizioStoreReady(executor))) return refuse("non_disponibile");
  const key = newAgentKey();
  const ws = cast(input.workspaceId, "uuid");
  const uc = cast(input.useCaseId, "uuid");
  const actor = cast(input.actorUserId, "uuid");
  const [, rows] = await executor.batch([
    caseLockSql(input.useCaseId),
    toStatement(ucSql`WITH facts AS (
  SELECT EXISTS (${agentKeyManagersSql(ws, uc, input.lsDomains, actor)}) AS allowed,
    ${OPEN_DOSSIER(ws, uc)} AS dossier,
    (SELECT count(*)::int FROM use_case_agent_keys k WHERE ${ofCase("k", ws, uc)} AND ${live("k")}) AS live,
    EXISTS (SELECT 1 FROM use_case_agent_keys k WHERE ${ofCase("k", ws, uc)} AND ${live("k")} AND k.replaces_key_id IS NOT NULL AND k.last_used_at IS NULL
      AND EXISTS (SELECT 1 FROM use_case_agent_keys o WHERE o.id = k.replaces_key_id AND o.workspace_id = k.workspace_id AND ${live("o")})) AS pending
), current_key AS (
  SELECT k.id FROM use_case_agent_keys k WHERE ${ofCase("k", ws, uc)} AND ${live("k")} ORDER BY k.created_at DESC, k.id DESC LIMIT 1
), created AS (
  INSERT INTO use_case_agent_keys (workspace_id, use_case_id, token_hash, token_prefix, replaces_key_id, created_by_user_id, expires_at)
  SELECT ${ws}, ${uc}, ${cast(hashAgentKey(key), "text")}, ${cast(agentKeyDisplayPrefix(key), "text")}, current_key.id, ${actor}, now() + make_interval(hours => ${cast(AGENT_KEY_DAYS * 24, "int")})
  FROM facts CROSS JOIN current_key
  WHERE facts.allowed AND facts.dossier AND facts.live = 1 AND NOT facts.pending
  RETURNING id, workspace_id, created_at, expires_at, replaces_key_id
), shortened AS (
  UPDATE use_case_agent_keys o SET expires_at = least(o.expires_at, now() + make_interval(hours => ${cast(AGENT_KEY_ROTATION_GRACE_DAYS * 24, "int")}))
  FROM created WHERE o.id = created.replaces_key_id AND o.workspace_id = created.workspace_id
  RETURNING o.id, o.expires_at
)
SELECT facts.allowed, facts.dossier, facts.live, facts.pending, created.id, created.created_at, created.expires_at, shortened.id AS old_id, shortened.expires_at AS old_until
FROM facts LEFT JOIN created ON true LEFT JOIN shortened ON true`),
  ]);
  const row = rows[0];
  if (!row?.id) {
    return refuse(
      firstRefusal(row, () => {
        const n = Number(row?.live ?? 0);
        if (n === 0) return "nessuna_chiave";
        return n >= 2 || row?.pending === true ? "rotazione_in_corso" : null;
      }),
    );
  }
  return {
    ok: true,
    value: {
      key,
      keyId: String(row.id),
      prefix: agentKeyDisplayPrefix(key),
      createdAt: at(row.created_at),
      expiresAt: at(row.expires_at),
      replaced: row.old_id ? { keyId: String(row.old_id), until: at(row.old_until) } : null,
    },
  };
}

/** «Revoca la chiave»: da subito, le chiavi non revocate del caso (`a_mano`, chi l'ha fatto solo nel registro). */
export async function revokeAgentKeys(
  executor: UcExecutor,
  input: { workspaceId: string; useCaseId: string; actorUserId: string; lsDomains: readonly string[] },
): Promise<Result<{ revoked: number }>> {
  if (!UUID.test(input.useCaseId) || !UUID.test(input.workspaceId)) return refuse("dati_non_validi");
  if (!(await esercizioStoreReady(executor))) return refuse("non_disponibile");
  const ws = cast(input.workspaceId, "uuid");
  const uc = cast(input.useCaseId, "uuid");
  const actor = cast(input.actorUserId, "uuid");
  const [, rows] = await executor.batch([
    caseLockSql(input.useCaseId),
    toStatement(ucSql`WITH facts AS (
  SELECT EXISTS (${agentKeyManagersSql(ws, uc, input.lsDomains, actor)}) AS allowed
), revoked AS (
  UPDATE use_case_agent_keys k SET revoked_at = now(), revoked_reason = 'a_mano', revoked_by_user_id = ${actor}
  FROM facts WHERE facts.allowed AND ${ofCase("k", ws, uc)} AND k.revoked_at IS NULL
  RETURNING k.id
)
SELECT facts.allowed, (SELECT count(*)::int FROM revoked) AS revoked FROM facts`),
  ]);
  const row = rows[0];
  if (row?.allowed !== true) return refuse("permesso_negato");
  const revoked = Number(row.revoked ?? 0);
  if (revoked === 0) return refuse("nessuna_chiave");
  return ok({ revoked });
}

// ─── Ogni richiesta dell'agente ──────────────────────────────────────

/** Chi chiama dall'agente: una chiave, un workspace, un caso. Nessuna persona. */
export interface AgentKeyPrincipal {
  keyId: string;
  workspaceId: string;
  useCaseId: string;
  /** Il codice dello use case (`XX-0049`), riletto adesso. */
  code: string;
}

/**
 * Chi chiama, dalla chiave (`Authorization: Bearer ub_run_…`): null se manca, non è una chiave dell'agente, è revocata o
 * scaduta (401, senza dire perché). L'ultimo uso si scrive al più una volta al minuto; se la chiave sostituisce una chiave
 * ancora non revocata, quella si revoca adesso (`ruotata`), nella stessa istruzione.
 */
export async function authenticateAgentKey(executor: UcExecutor, authorization: string | null): Promise<AgentKeyPrincipal | null> {
  const key = agentKeyFromAuthorization(authorization);
  if (!key) return null;
  const [rows] = await executor.batch([
    toStatement(ucSql`WITH k AS (
  SELECT id, workspace_id, use_case_id, replaces_key_id, last_used_at FROM use_case_agent_keys
  WHERE token_hash = ${cast(hashAgentKey(key), "text")} AND revoked_at IS NULL AND expires_at > now()
), touched AS (
  UPDATE use_case_agent_keys t SET last_used_at = now() FROM k
  WHERE t.id = k.id AND (k.last_used_at IS NULL OR k.last_used_at < now() - interval '60 seconds')
  RETURNING t.id
), previous AS (
  UPDATE use_case_agent_keys o SET revoked_at = now(), revoked_reason = 'ruotata'
  FROM k WHERE o.id = k.replaces_key_id AND o.workspace_id = k.workspace_id AND o.revoked_at IS NULL
  RETURNING o.id
)
SELECT k.id, k.workspace_id, k.use_case_id, u.code, (SELECT count(*)::int FROM touched) AS touched, (SELECT count(*)::int FROM previous) AS previous
FROM k JOIN use_cases u ON u.id = k.use_case_id AND u.workspace_id = k.workspace_id`),
  ]);
  const row = rows[0];
  if (!row || !row.code) return null;
  return { keyId: String(row.id), workspaceId: String(row.workspace_id), useCaseId: String(row.use_case_id), code: String(row.code) };
}

/**
 * Le chiavi dell'agente trovate in un indirizzo (`findTokenInUrl`): si revocano subito (`esposta`), solo se erano vive. Gli
 * altri token si ignorano. Senza la 0046 non fa niente.
 */
export async function revokeExposedAgentKeys(executor: UcExecutor, candidates: readonly string[]): Promise<{ revoked: number }> {
  const keys = agentKeyCandidates(candidates);
  if (keys.length === 0 || !(await esercizioStoreReady(executor))) return { revoked: 0 };
  const [rows] = await executor.batch([
    toStatement(ucSql`WITH revoked AS (
  UPDATE use_case_agent_keys k SET revoked_at = now(), revoked_reason = 'esposta'
  WHERE k.token_hash = ANY(${cast(keys.map(hashAgentKey), "text[]")}) AND ${live("k")}
  RETURNING k.id
)
SELECT count(*)::int AS revoked FROM revoked`),
  ]);
  return { revoked: Number(rows[0]?.revoked ?? 0) };
}

// ─── Le letture per la pagina ────────────────────────────────────────

const REVOKED_REASONS: ReadonlySet<string> = new Set(AGENT_KEY_REVOKED_REASONS);

/** Le colonne di una chiave che leggono la pagina e le regole: mai l'impronta, mai chi l'ha creata o revocata. */
const KEY_COLUMNS = raw("k.id, k.token_prefix, k.created_at, k.expires_at, k.last_used_at, k.revoked_at, k.revoked_reason, k.replaces_key_id");

function keyRowOf(r: UcRow): AgentKeyRow {
  const reason = r.revoked_reason === null || r.revoked_reason === undefined ? null : String(r.revoked_reason);
  return {
    id: String(r.id),
    prefix: String(r.token_prefix),
    createdAt: at(r.created_at),
    expiresAt: at(r.expires_at),
    lastUsedAt: rowDate(r.last_used_at),
    revokedAt: rowDate(r.revoked_at),
    revokedReason: reason && REVOKED_REASONS.has(reason) ? (reason as AgentKeyRevokedReason) : null,
    replacesKeyId: r.replaces_key_id === null || r.replaces_key_id === undefined ? null : String(r.replaces_key_id),
  };
}

/** Le chiavi del caso (vive, scadute o revocate, non ancora cancellate), dalla più nuova; al massimo 10. */
export async function loadAgentKeyRows(executor: UcExecutor, target: { workspaceId: string; useCaseId: string }): Promise<AgentKeyRow[]> {
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT ${KEY_COLUMNS} FROM use_case_agent_keys k
WHERE ${ofCase("k", cast(target.workspaceId, "uuid"), cast(target.useCaseId, "uuid"))}
ORDER BY k.created_at DESC, k.id DESC LIMIT 10`),
  ]);
  return rows.map(keyRowOf);
}

/**
 * Le chiavi da sistemare per «Da fare per te» di una persona nel workspace: per ogni caso aperto di cui gestisce la chiave,
 * l'ultima chiave (o nessuna) e se il caso è dal collaudo in poi. Le regole (`agentKeyTodo`) le applica chi chiama.
 */
export async function agentKeyTodos(
  executor: UcExecutor,
  input: { workspaceId: string; userId: string; lsDomains: readonly string[]; useCaseIds: readonly string[] },
): Promise<Map<string, { keys: AgentKeyRow[]; inTrial: boolean }>> {
  const out = new Map<string, { keys: AgentKeyRow[]; inTrial: boolean }>();
  if (input.useCaseIds.length === 0) return out;
  const ws = cast(input.workspaceId, "uuid");
  const [cases, keys] = await executor.batch([
    toStatement(ucSql`SELECT c.portfolio_use_case_id AS use_case_id,
  c.status IN ('collaudo', 'stabilizzazione', 'in_esercizio', 'misura_roi') OR (c.status = 'sospeso' AND c.status_before_suspension IN ('collaudo', 'stabilizzazione', 'in_esercizio', 'misura_roi')) AS in_trial
FROM uc_cases c
WHERE c.workspace_id = ${ws} AND c.status <> 'chiuso' AND c.portfolio_use_case_id = ANY(${cast([...input.useCaseIds], "uuid[]")})
  AND EXISTS (${agentKeyManagersSql(ws, raw("c.portfolio_use_case_id"), input.lsDomains, cast(input.userId, "uuid"))})`),
    toStatement(ucSql`SELECT k.use_case_id, ${KEY_COLUMNS} FROM (
  SELECT k.use_case_id, ${KEY_COLUMNS}, row_number() OVER (PARTITION BY k.use_case_id ORDER BY k.created_at DESC, k.id DESC) AS n FROM use_case_agent_keys k
  WHERE k.workspace_id = ${ws} AND k.use_case_id = ANY(${cast([...input.useCaseIds], "uuid[]")})
) k WHERE k.n <= 3`),
  ]);
  for (const c of cases) out.set(String(c.use_case_id), { keys: [], inTrial: c.in_trial === true });
  for (const k of keys) out.get(String(k.use_case_id))?.keys.push(keyRowOf(k));
  return out;
}

// ─── Il cron ─────────────────────────────────────────────────────────

/**
 * Il passo delle chiavi nel cron dell'esercizio: le chiavi finite (revocate o scadute) da più di 12 mesi si cancellano, a
 * blocchi di 500, al più 10 giri (il resto il giorno dopo).
 */
export async function runAgentKeysSweep(executor: UcExecutor): Promise<{ deleted: number }> {
  if (!(await esercizioStoreReady(executor))) return { deleted: 0 };
  let total = 0;
  for (let round = 0; round < 10; round++) {
    const [deleted] = await executor.batch([
      toStatement(ucSql`DELETE FROM use_case_agent_keys k WHERE k.id IN (
  SELECT x.id FROM use_case_agent_keys x WHERE least(x.revoked_at, x.expires_at) < now() - make_interval(months => ${cast(AGENT_KEY_RETENTION_MONTHS, "int")}) LIMIT 500)
RETURNING k.id`),
    ]);
    total += deleted.length;
    if (deleted.length < 500) break;
  }
  return { deleted: total };
}

/** Quanti giorni prima della fine «Da fare per te» dice di ruotare (per le prove e la pagina). */
export const AGENT_KEY_TODO_DAYS = AGENT_KEY_REMINDER_DAYS;
