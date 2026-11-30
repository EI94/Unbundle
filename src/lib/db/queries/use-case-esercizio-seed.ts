/**
 * Il gradino di partenza di un caso che lavora già (rilascio 8.3a, per il modello 1.9.0: RILASCIO-8.3a-CONTRATTO.md §9,
 * RUNBOOK §10.29). Un agente che oggi, con la 1.6.0, lavora al gradino 1 o 2 di `agent.yaml` in Unbundle è ancora a
 * `0_ombra`: senza la riga dello stato, oppure con una riga nata da una sintesi, da un battito, da una lettura dello stato
 * o da «Ferma» (tutte al gradino 0). Alla prima lettura con la 1.9.0 lo stato risponderebbe `0_ombra` e l'agente tornerebbe
 * in ombra.
 *
 * `seedStartingStep` scrive il gradino di partenza SOLO se il caso è ancora a `0_ombra`, il suo gradino non è mai cambiato
 * (nello storico nessun «approvato», «sceso», «sceso da solo») e il dossier c'è, non è chiuso ed è prima del collaudo (dal
 * collaudo il primo gradino in più vuole l'ok dell'AI Board e firma il G3, D7: lì si chiede il gradino come sempre): tutto
 * ricontrollato dopo il lock, nella transazione che scrive. Un upsert della riga dello stato che fa salire la versione
 * (una pagina aperta prima non decide più) e chiude una richiesta di gradino aperta, più la riga «approvato» dello storico
 * con chi e perché (`registrato` se l'agente non ha mai letto lo stato), in una transazione sotto il lock dello stato del caso
 * (lo stesso delle azioni dell'esercizio). Già a quel gradino: niente da cambiare. Altrimenti si ferma e dice lo stato di
 * adesso. Lo usa il comando dell'operatore `esercizio-gradino` (scripts/use-case-admin/esercizio-gradino.ts).
 *
 * Modulo senza import dell'app (`@/…`, `server-only`): lo carica lo script dell'operatore.
 */
import { randomUUID } from "node:crypto";
import type { UcExecutor, UcRow } from "../uc-executor.ts";
import { rowDate } from "../../uc/sql/readiness.ts";
import { cast, toStatement, ucSql } from "../../uc/sql/statement.ts";
import { CASE_STATUSES, type CaseStatus } from "../../uc/vocab.ts";
import { isStep, type Step } from "../../use-cases/esercizio/vocab.ts";
import { stateLockSql } from "./use-case-esercizio.ts";

/** I gradini di partenza che si scrivono: il 1 e il 2 (dal 3 in su l'agente fa da solo: solo con l'ok dell'AI Board). */
export const SEED_STEPS: Readonly<Record<"1" | "2", Step>> = Object.freeze({ "1": "1_propone", "2": "2_approva_una_persona" });

/**
 * Gli stati del dossier in cui il gradino di partenza si scrive: prima del collaudo. Dal collaudo («In prova») in poi il primo
 * gradino in più vuole l'ok dell'AI Board e firma il G3 (D7): il comando non lo scavalca. Per un dossier sospeso vale lo
 * stato di prima.
 */
export const SEED_DOSSIER_STATUSES: readonly CaseStatus[] = Object.freeze(CASE_STATUSES.slice(0, CASE_STATUSES.indexOf("collaudo")));

/** I cambi di gradino dello storico: con uno solo di questi il gradino «è già cambiato». */
const STEP_CHANGES = ["approvato", "sceso", "sceso_da_solo"] as const;

/** Lo stato di adesso di un caso, per il piano e per i rifiuti. */
export interface SeedFacts {
  useCaseId: string;
  code: string;
  dossier: { status: string; statusBeforeSuspension: string | null } | null;
  /** null: nessuna riga dello stato (l'agente non ha ancora mandato niente). */
  state: { step: Step; version: number; active: boolean; read: boolean; requestedStep: Step | null } | null;
  /** Le righe dello storico che cambiano il gradino. */
  stepChanges: number;
}

export type SeedVerdict =
  | { kind: "scrive" }
  | { kind: "niente_da_cambiare" }
  | { kind: "fermo"; message: string };

const asStep = (v: unknown): Step | null => (typeof v === "string" && isStep(v) ? v : null);

/** I fatti di un caso per codice, nel workspace; null se lo use case non c'è. */
export async function loadSeedFacts(executor: UcExecutor, i: { workspaceId: string; code: string }): Promise<SeedFacts | null> {
  const ws = cast(i.workspaceId, "uuid");
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT u.id AS use_case_id, u.code, c.status AS dossier_status, c.status_before_suspension,
  s.use_case_id IS NOT NULL AS has_state, s.step, s.version, s.active, s.last_read_at, s.requested_step,
  (SELECT count(*)::int FROM use_case_agent_events e WHERE e.workspace_id = u.workspace_id AND e.use_case_id = u.id
     AND e.kind = ANY(${cast([...STEP_CHANGES], "text[]")})) AS step_changes
FROM use_cases u
LEFT JOIN uc_cases c ON c.portfolio_use_case_id = u.id AND c.workspace_id = u.workspace_id
LEFT JOIN use_case_agent_state s ON s.use_case_id = u.id AND s.workspace_id = u.workspace_id
WHERE u.workspace_id = ${ws} AND u.code = ${cast(i.code, "text")}
LIMIT 1`),
  ]);
  const r = rows[0];
  if (!r) return null;
  return factsOf(r);
}

function factsOf(r: UcRow): SeedFacts {
  return {
    useCaseId: String(r.use_case_id),
    code: String(r.code ?? ""),
    dossier: r.dossier_status ? { status: String(r.dossier_status), statusBeforeSuspension: r.status_before_suspension ? String(r.status_before_suspension) : null } : null,
    state:
      r.has_state === true
        ? { step: asStep(r.step) ?? "0_ombra", version: Number(r.version ?? 1), active: r.active === true, read: rowDate(r.last_read_at) !== null, requestedStep: asStep(r.requested_step) }
        : null,
    stepChanges: Number(r.step_changes ?? 0),
  };
}

/** Perché il dossier non permette di scrivere il gradino di partenza (codice e testo), o null. */
export function seedDossierRefusal(f: SeedFacts): { code: "senza_dossier" | "chiuso" | "sospeso" | "in_prova"; message: string } | null {
  const d = f.dossier;
  if (!d) return { code: "senza_dossier", message: `${f.code} non ha un dossier: l'esercizio parte con la realizzazione.` };
  if (d.status === "chiuso") return { code: "chiuso", message: `Il dossier di ${f.code} è chiuso: niente da scrivere.` };
  const effective = d.status === "sospeso" ? d.statusBeforeSuspension : d.status;
  if (effective === null) return { code: "sospeso", message: `Il dossier di ${f.code} è sospeso: niente da scrivere.` };
  if (!(SEED_DOSSIER_STATUSES as readonly string[]).includes(effective)) {
    return {
      code: "in_prova",
      message: `Il dossier di ${f.code} è «In prova» o oltre: il primo gradino in più vuole l'ok dell'AI Board e firma il G3. Usa la richiesta di gradino normale («Chiedi il gradino» in «Esercizio», o l'azione chiedi_gradino della CLI).`,
    };
  }
  return null;
}

/** Che cosa farebbe il comando adesso, verso `to`. */
export function seedVerdict(f: SeedFacts, to: Step): SeedVerdict {
  const step = f.state?.step ?? "0_ombra";
  if (step === to) return { kind: "niente_da_cambiare" };
  if (step !== "0_ombra") return { kind: "fermo", message: `Il caso è già al gradino ${step.slice(0, 1)}: il gradino di partenza si scrive solo su un caso ancora in ombra.` };
  if (f.stepChanges > 0) return { kind: "fermo", message: "Il gradino del caso è già cambiato (lo dice lo storico): il gradino di partenza si scrive solo su un caso che non è mai salito." };
  return { kind: "scrive" };
}

/** Lo stato di adesso in poche parole, per l'uscita dell'operatore (mai persone). */
export function seedStateReport(f: SeedFacts): Record<string, unknown> {
  return {
    rigaDelloStato: f.state !== null,
    gradino: f.state?.step ?? "0_ombra",
    versione: f.state?.version ?? 0,
    acceso: f.state?.active ?? true,
    statoLetto: f.state?.read ?? false,
    richiestaAperta: f.state?.requestedStep ?? null,
    cambiDiGradino: f.stepChanges,
  };
}

/**
 * Scrive il gradino di partenza, dopo il lock dello stato del caso, solo se il caso è ancora a `0_ombra`, non è mai
 * cambiato e il dossier è ancora prima del collaudo (non chiuso): l'upsert della riga dello stato (versione + 1, richiesta
 * aperta chiusa) e la riga «approvato» dello storico, in una transazione. `written: false` se nel frattempo il caso non
 * era più così (nessuna scrittura).
 */
export async function seedStartingStep(
  executor: UcExecutor,
  i: { workspaceId: string; useCaseId: string; to: Step; note: string; actorUserId: string },
): Promise<{ written: boolean; version: number | null; unreadByAgent: boolean | null }> {
  const ws = cast(i.workspaceId, "uuid");
  const uc = cast(i.useCaseId, "uuid");
  const to = cast(i.to, "text");
  const results = await executor.batch([
    stateLockSql({ workspaceId: i.workspaceId, useCaseId: i.useCaseId }),
    // Dopo il lock, sullo stato di adesso: mai cambiato, e il dossier c'è, non è chiuso ed è prima del collaudo.
    toStatement(ucSql`WITH guard AS (
  SELECT NOT EXISTS (SELECT 1 FROM use_case_agent_events e WHERE e.workspace_id = ${ws} AND e.use_case_id = ${uc}
    AND e.kind = ANY(${cast([...STEP_CHANGES], "text[]")}))
  AND EXISTS (SELECT 1 FROM uc_cases c WHERE c.workspace_id = ${ws} AND c.portfolio_use_case_id = ${uc}
    AND (CASE WHEN c.status = 'sospeso' THEN c.status_before_suspension ELSE c.status END) = ANY(${cast([...SEED_DOSSIER_STATUSES], "text[]")})) AS allowed
), up AS (
  INSERT INTO use_case_agent_state (use_case_id, workspace_id, step, step_since)
  SELECT ${uc}, ${ws}, ${to}, now() FROM guard WHERE guard.allowed
  ON CONFLICT (use_case_id) DO UPDATE SET step = EXCLUDED.step, step_since = now(), version = use_case_agent_state.version + 1,
    requested_step = NULL, requested_at = NULL, requested_note = NULL, ready_notified_step = NULL, updated_at = now()
  WHERE use_case_agent_state.workspace_id = EXCLUDED.workspace_id AND use_case_agent_state.step = '0_ombra'
  RETURNING use_case_id, workspace_id, version, last_read_at
)
INSERT INTO use_case_agent_events (id, workspace_id, use_case_id, kind, from_step, to_step, side, note, actor_user_id, unread_by_agent)
SELECT ${cast(randomUUID(), "uuid")}, up.workspace_id, up.use_case_id, 'approvato', '0_ombra', ${to}, 'team', ${cast(i.note, "text")},
  ${cast(i.actorUserId, "uuid")}, up.last_read_at IS NULL
FROM up
RETURNING (SELECT version FROM up) AS version, unread_by_agent`),
  ]);
  const row = results[1]?.[0];
  if (!row) return { written: false, version: null, unreadByAgent: null };
  return { written: true, version: Number(row.version), unreadByAgent: row.unread_by_agent === true };
}
