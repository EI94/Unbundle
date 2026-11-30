/**
 * I gate della fabbrica, G2 e G3 (rilascio 8.3a, WP0 e D7; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §7): il meccanismo che
 * la 8.2b non ha portato. Il dossier non cambia (nessuna modifica al DDL uc): un gate della fabbrica si approva con una riga
 * di `uc_gate_reviews` già decisa (`approvato`, le firme in `approvals`, i fatti in `computed`) e il cambio di stato del caso,
 * nella stessa transazione, con l'attore «sistema» e le regole di `checkCaseTransition`. G1 resta quello del catalogo, con
 * proposta e firme; G4 resta chiuso.
 *
 * - **G2** (da «In sviluppo» a «Prova sul passato»): lo approva il responsabile del caso quando le evals di main, al livello
 *   completo, rispettano le soglie. I fatti: l'esecuzione delle evals, il commit, le prove passate.
 * - **G3** (da «In prova» a «In rodaggio»): l'ok dell'AI Board al primo gradino in più vale come firma del cliente; se nel
 *   team non c'è l'AI Board, l'ok registrato dal responsabile con la nota «chi l'ha dato e quando». Gli statement li aggiunge
 *   `approveStep` al suo batch.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import { createHash, randomUUID } from "node:crypto";
import type { UcExecutor } from "../uc-executor.ts";
import { runUcBatch } from "../uc-executor.ts";
import { checkCaseTransition } from "../../uc/case-state.ts";
import { caseTransitionSql } from "../../uc/sql/transitions.ts";
import { cast, jsonb, raw, toStatement, ucSql, type UcStatement } from "../../uc/sql/statement.ts";
import { fail, ok, type Approval, type Result } from "../../uc/types.ts";
import type { CaseStatus, GateKey } from "../../uc/vocab.ts";
import type { FactoryRole } from "../../use-cases/factory/builders.ts";
import type { Step } from "../../use-cases/esercizio/vocab.ts";
import { FROM_MAIN_KEY, fromMainSql } from "../../use-cases/ci/from-main.ts";

/** I gate che la fabbrica approva da sé (gli altri restano del catalogo, o chiusi). */
export const FACTORY_GATES: readonly GateKey[] = Object.freeze(["G2", "G3"]);

/** Il motivo nel registro dei casi, per il cambio di stato di un gate della fabbrica. */
export const FACTORY_GATE_REASON: Readonly<Record<"G2" | "G3", string>> = Object.freeze({ G2: "g2_evals", G3: "g3_gradino" });

const SYSTEM = { type: "sistema", job: "esercizio" } as const;

/** L'impronta del testo canonico di un gate della fabbrica: il gate, il caso, i fatti, l'istante. */
export function factoryGateHash(gate: GateKey, caseId: string, facts: Record<string, unknown>, at: Date): string {
  const canonical = JSON.stringify({ gate, caseId, facts: Object.fromEntries(Object.keys(facts).sort().map((k) => [k, facts[k]])), at: at.toISOString() });
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Gli statement di un gate della fabbrica: la riga decisa di `uc_gate_reviews` (solo se il caso è ancora nello stato di
 * partenza) e il cambio di stato del caso, che con `uc_require` annulla tutto il batch se il caso nel frattempo è cambiato.
 */
function factoryGateStatements(i: {
  workspaceId: string;
  caseId: string;
  gate: "G2" | "G3";
  from: CaseStatus;
  to: CaseStatus;
  approval: Approval;
  facts: Record<string, unknown>;
  note: string | null;
  now: Date;
}): UcStatement[] {
  const checked = checkCaseTransition({
    from: i.from,
    to: i.to,
    actor: SYSTEM,
    approvedGates: new Set([i.gate]),
    enteredAt: null,
    now: i.now,
    availableGates: [i.gate],
    statusBeforeSuspension: null,
  });
  if (!checked.ok) throw new Error(`Gate della fabbrica non ammesso: ${checked.code}`);
  const computed = { fonte: "fabbrica", gate: i.gate, ...i.facts };
  return [
    // Chi ha dato l'ok sta nella firma (`approvals`); la colonna di chi propone un gate resta vuota: qui non c'è proposta.
    toStatement(ucSql`INSERT INTO uc_gate_reviews (id, case_id, gate_key, computed, catalog_revision, summary_text_hash, decision, approvals, notes, proposed_at, decided_at)
SELECT ${cast(randomUUID(), "uuid")}, c.id, ${cast(i.gate, "text")}, ${jsonb(computed)}, c.catalog_revision, ${cast(factoryGateHash(i.gate, i.caseId, i.facts, i.now), "text")}, 'approvato',
  ${jsonb([i.approval])}, ${cast(i.note, "text")}, now(), now()
FROM uc_cases c WHERE c.id = ${cast(i.caseId, "uuid")} AND c.workspace_id = ${cast(i.workspaceId, "uuid")} AND c.status = ${cast(i.from, "text")}`),
    caseTransitionSql({
      workspaceId: i.workspaceId,
      caseId: i.caseId,
      from: i.from,
      statusBeforeSuspension: null,
      patch: checked.value.patch,
      actor: { type: "sistema" },
      reasonCode: FACTORY_GATE_REASON[i.gate],
    }),
  ];
}

/**
 * G3 dentro l'ok al primo gradino in più (`approveStep`): la firma è dell'AI Board (`boardSigned`) o del responsabile con la
 * nota «chi l'ha dato e quando».
 */
export function g3Statements(i: { workspaceId: string; useCaseId: string; caseId: string; actorUserId: string; boardSigned: boolean; note: string | null; step: Step; now: Date }): UcStatement[] {
  return factoryGateStatements({
    workspaceId: i.workspaceId,
    caseId: i.caseId,
    gate: "G3",
    from: "collaudo",
    to: "stabilizzazione",
    approval: { ruolo: i.boardSigned ? "ai_board" : "ls_lead", user_id: i.actorUserId, at: i.now.toISOString(), metodo: "account" },
    facts: { gradino: i.step, useCase: i.useCaseId, firma: i.boardSigned ? "ai_board" : "responsabile_con_nota" },
    note: i.note,
    now: i.now,
  });
}

/** Le evals che aprono G2: le ultime di main al livello completo, con le soglie rispettate. */
export interface G2Evals {
  runId: string;
  commit: string | null;
  passed: number;
  total: number;
}

/**
 * Le ultime evals di main al livello completo del caso, se rispettano le soglie; null altrimenti. Solo quelle dalla CI (la
 * fonte `ci`, 8.2b), con i modelli veri e (prove G2 solo da main) con il segno «da main» sul loro commit: il token OIDC di
 * GitHub ha verificato un push su main. Le evals di una persona dalla CLI, con i modelli finti o dalla CI senza il token
 * (un ramo qualunque legge il segreto della chiave) non aprono G2.
 */
export async function g2Evals(executor: UcExecutor, target: { workspaceId: string; useCaseId: string }): Promise<G2Evals | null> {
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT r.id, r.commit_sha, x.passed, x.total, x.thresholds_met FROM use_case_eval_runs r
JOIN use_case_eval_results x ON x.run_id = r.id AND x.workspace_id = r.workspace_id AND x.current
WHERE r.workspace_id = ${cast(target.workspaceId, "uuid")} AND r.use_case_id = ${cast(target.useCaseId, "uuid")}
  AND r.kind = 'evals' AND r.branch = 'main' AND r.level = 'pull_request' AND NOT r.in_construction
  AND r.source = 'ci' AND NOT r.fake_models AND ${raw(fromMainSql("r.models"))} AND r.models -> ${cast(FROM_MAIN_KEY, "text")} ->> 'commit' = r.commit_sha
ORDER BY r.created_at DESC, r.id DESC LIMIT 1`),
  ]);
  const row = rows[0];
  if (!row || row.thresholds_met !== true) return null;
  return { runId: String(row.id), commit: row.commit_sha ? String(row.commit_sha) : null, passed: Number(row.passed), total: Number(row.total) };
}

/** I rifiuti di G2. */
export const G2_REFUSALS = Object.freeze({
  permesso_negato: "Il G2 lo approva il responsabile del caso.",
  stato: "Il G2 si approva con il caso «In sviluppo».",
  evals: "Prima le evals di main dalla CI, verificate da main (il token di GitHub del push), al livello completo e con i modelli veri, sopra le soglie.",
  conflitto: "Il caso è appena cambiato: ricarica la pagina.",
});

/**
 * G2 (da «In sviluppo» a «Prova sul passato»): il responsabile del caso, con le evals di main al livello completo sopra le
 * soglie. La riga del gate e il cambio di stato in una transazione.
 */
export async function approveG2(
  executor: UcExecutor,
  i: { workspaceId: string; useCaseId: string; caseId: string; dossierStatus: CaseStatus; roles: readonly FactoryRole[]; readOnly: boolean; actorUserId: string; now?: Date },
): Promise<Result<{ status: CaseStatus }>> {
  if (!i.roles.includes("ls_lead") || i.readOnly) return fail("permesso_negato", G2_REFUSALS.permesso_negato);
  if (i.dossierStatus !== "in_sviluppo") return fail("stato", G2_REFUSALS.stato);
  const evals = await g2Evals(executor, i);
  if (!evals) return fail("evals", G2_REFUSALS.evals);
  const now = i.now ?? new Date();
  const r = await runUcBatch(
    executor,
    factoryGateStatements({
      workspaceId: i.workspaceId,
      caseId: i.caseId,
      gate: "G2",
      from: "in_sviluppo",
      to: "backtest",
      approval: { ruolo: "ls_lead", user_id: i.actorUserId, at: now.toISOString(), metodo: "account" },
      facts: { evals: evals.runId, commit: evals.commit, superati: evals.passed, totali: evals.total, useCase: i.useCaseId },
      note: null,
      now,
    }),
  );
  if (!r.ok) return fail("conflitto", G2_REFUSALS.conflitto);
  return ok({ status: "backtest" });
}
