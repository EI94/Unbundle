"use server";

/**
 * Le azioni di «Esercizio» nel progetto dell'agente (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2 «Permessi»):
 * fermare, riaccendere, chiedere un gradino, approvarlo, chiedere una modifica, scendere, chiudere un allarme, rivedere un
 * giudizio, accendere o spegnere i giudici; la chiave dell'agente (creare, ruotare, revocare); il G2.
 *
 * Ognuna chiama per prima `requireWorkspaceAccess`, poi apre il caso (`openUcCase`, senza elenco: le regole sono quelle
 * dell'esercizio), poi i ruoli della fabbrica di adesso (`loadFactoryAccess`, anche `builder_esterno` per chi costruisce da
 * fuori), poi il servizio, che rilegge permessi e stato con le regole pure e in SQL.
 *
 * (8.0d) **Le porte di «Solo questo use case»:** solo quello che la specifica gli dà come chi costruisce il caso — fermare,
 * scendere di gradino, chiudere un allarme, rivedere un giudizio (`CASE_ONLY_BUILDER`); il caso poi vuole il predicato
 * (`openUcCase` → `caseAccessPrecheck`). Riaccendere, chiedere, approvare, la modifica, i giudici, la chiave e il G2 restano
 * chiusi: passano da `requireWorkspaceAccess` senza opzioni (chi costruisce da fuori non chiede, non approva, non riaccende).
 */
import { revalidatePath } from "next/cache";
import type { Session } from "@/lib/auth";
import { requireWorkspaceAccess } from "@/lib/auth/require-workspace";
import { ucLsDomains } from "@/lib/db/queries/uc-access";
import { createAgentKey, revokeAgentKeys, rotateAgentKey, type AgentKeyIssued } from "@/lib/db/queries/use-case-agent-keys";
import {
  approveStep,
  askStepChange,
  closeAlert,
  restartAgent,
  requestStep,
  reviewJudgment,
  stepDown,
  stopAgent,
  switchJudges,
  type ExerciseActor,
} from "@/lib/db/queries/use-case-esercizio";
import { approveG2 } from "@/lib/db/queries/use-case-esercizio-gates";
import { findUseCaseOfCase } from "@/lib/db/queries/use-case-factory";
import { viewerFromSession } from "@/lib/db/queries/use-case-hub";
import type { Result } from "@/lib/uc/types";
import type { CaseStatus } from "@/lib/uc/vocab";
import { AGENT_KEY_ACTION_TEXT } from "@/lib/use-cases/esercizio/keys";
import { EXERCISE_DONE_TEXT } from "@/lib/use-cases/esercizio/text";
import { loadFactoryAccess } from "@/lib/use-cases/factory/access";
import type { WorkspaceAccess } from "@/lib/workspace-access";
import { finishUcCommand, fromResult, openUcCase, ucFailure, type OpenedUcCase, type UcActionResult } from "./uc-action-context";

/** (8.0d) Le quattro azioni di chi costruisce che si aprono a «Solo questo use case» (`CASE_ONLY_SURFACES`). */
const CASE_ONLY_BUILDER = { allowCaseOnly: true } as const;

const PROJECT_PATH = "/(dashboard)/dashboard/[workspaceId]/casi-duso/[caseId]/costruzione";

interface OnCase {
  o: OpenedUcCase;
  actor: ExerciseActor;
  target: { workspaceId: string; useCaseId: string };
  session: Session;
}

/** Il caso, i ruoli della fabbrica di chi agisce, lo use case: poi `run`, e la pagina si rilegge. */
async function onCase<T>(guard: { session: Session; access: WorkspaceAccess }, workspaceId: string, caseId: string, run: (c: OnCase) => Promise<Result<T>>, message?: (value: T) => string | undefined): Promise<UcActionResult<T>> {
  const { session, access } = guard;
  const opened = await openUcCase({ session, access, workspaceId, caseId, write: false });
  if (!opened.ok) return opened.result;
  const o = opened.value;
  const factory = await loadFactoryAccess(o.executor, o.caseAccess);
  if (factory.blocked === "non_disponibile") return ucFailure("non_disponibile", DONE.unavailable);
  const useCase = await findUseCaseOfCase(o.executor, workspaceId, o.ctx.caseId);
  if (!useCase) return ucFailure("non_trovato", DONE.noUseCase);
  const actor: ExerciseActor = { userId: session.user.id, roles: factory.roles, readOnly: factory.readOnly };
  const result = await run({ o, actor, target: { workspaceId, useCaseId: useCase.useCaseId }, session });
  if (result.ok) {
    finishUcCommand({ workspaceId, caseId: o.ctx.caseId });
    revalidatePath(PROJECT_PATH, "page");
  }
  return fromResult(result, undefined, result.ok ? message?.(result.value) : undefined);
}

const ls = () => ucLsDomains();
const DONE = EXERCISE_DONE_TEXT;
/** L'agente ha già letto lo stato: il cambio vale per lui (con il modello 1.6.0 resta solo registrato). */
const reads = (v: unknown) => (v as { agentReads?: boolean }).agentReads !== false;

// ─── Le porte di «Solo questo use case» (chi costruisce il caso) ─────

/** «Ferma l'agente», con il perché. */
export async function stopAgentAction(workspaceId: string, caseId: string, why: string): Promise<UcActionResult<unknown>> {
  return onCase(await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER), workspaceId, caseId, ({ o, actor, target }) => stopAgent(o.executor, target, actor, { why }, ls()), (v) => (reads(v) ? DONE.stopped : DONE.stoppedUnread));
}

/** «Torna a un gradino più basso», con il perché. */
export async function stepDownAction(workspaceId: string, caseId: string, to: string, why: string): Promise<UcActionResult<unknown>> {
  return onCase(await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER), workspaceId, caseId, ({ o, actor, target }) => stepDown(o.executor, target, actor, { to, why }, ls()), (v) => (reads(v) ? DONE.stepChanged : DONE.stepChangedUnread));
}

/** «Chiudi l'allarme», con la nota. */
export async function closeAlertAction(workspaceId: string, caseId: string, alertId: string, why: string): Promise<UcActionResult<unknown>> {
  return onCase(await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER), workspaceId, caseId, ({ o, actor, target }) => closeAlert(o.executor, target, actor, { alertId, why }), () => DONE.alertClosed);
}

/** «Ha ragione» o «Ha torto» su un giudizio della coda. */
export async function reviewJudgmentAction(workspaceId: string, caseId: string, judgmentId: string, right: boolean): Promise<UcActionResult<unknown>> {
  return onCase(await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER), workspaceId, caseId, ({ o, actor, target }) => reviewJudgment(o.executor, target, actor, { judgmentId, right }));
}

// ─── Chiuse a «Solo questo use case» ─────────────────────────────────

/** «Riaccendi l'agente»: il responsabile; se l'ha fermato il cliente, con l'ok dell'AI Board nella nota. */
export async function restartAgentAction(workspaceId: string, caseId: string, input: { why: string; boardOk: string; version: number }): Promise<UcActionResult<unknown>> {
  return onCase(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, ({ o, actor, target }) => restartAgent(o.executor, target, actor, input, ls()), (v) => (reads(v) ? DONE.restarted : DONE.restartedUnread));
}

/** «Chiedi il gradino N»: il responsabile. */
export async function requestStepAction(workspaceId: string, caseId: string, input: { to: string; why: string; version: number }): Promise<UcActionResult<unknown>> {
  return onCase(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, ({ o, actor, target }) => requestStep(o.executor, target, actor, input, ls()), () => DONE.requested);
}

/** «Approva il gradino N» (l'AI Board) o «Registra l'ok dell'AI Board» (il responsabile, con la nota). */
export async function approveStepAction(workspaceId: string, caseId: string, input: { to: string; note: string; version: number }): Promise<UcActionResult<unknown>> {
  return onCase(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, ({ o, actor, target }) => approveStep(o.executor, target, actor, input, ls()), (v) =>
    (v as { rodaggio?: boolean }).rodaggio ? (reads(v) ? DONE.approvedRodaggio : DONE.approvedRodaggioUnread) : reads(v) ? DONE.approved : DONE.approvedUnread,
  );
}

/** «Chiedi una modifica» sul gradino chiesto: l'AI Board. */
export async function askStepChangeAction(workspaceId: string, caseId: string, input: { note: string; version: number }): Promise<UcActionResult<unknown>> {
  return onCase(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, ({ o, actor, target }) => askStepChange(o.executor, target, actor, input, ls()), () => DONE.changeSent);
}

/** Accendere (con il tetto e l'ok del titolare) o spegnere i giudici: il responsabile. */
export async function switchJudgesAction(workspaceId: string, caseId: string, input: { on: boolean; capUsd?: string; sample?: string; ownerOk?: string }): Promise<UcActionResult<unknown>> {
  return onCase(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, ({ o, actor, target }) => switchJudges(o.executor, target, actor, { on: input.on, capUsd: input.capUsd, sample: input.sample, ownerOk: input.ownerOk }), () => (input.on ? DONE.judgesOn : DONE.judgesOff));
}

/** G2: porta il caso «In sviluppo» in «Prova sul passato», con le evals di main sopra le soglie. Il responsabile. */
export async function approveG2Action(workspaceId: string, caseId: string): Promise<UcActionResult<unknown>> {
  return onCase(
    await requireWorkspaceAccess(workspaceId),
    workspaceId,
    caseId,
    ({ o, actor, target }) =>
      approveG2(o.executor, { ...target, caseId: o.ctx.caseId, dossierStatus: o.caseAccess.status as CaseStatus, roles: actor.roles, readOnly: actor.readOnly, actorUserId: actor.userId }),
    () => DONE.g2,
  );
}

// ─── La chiave dell'agente (solo Lateral Space) ──────────────────────

/** La chiave appena creata o ruotata, da mostrare **una volta**. */
export interface AgentKeyShown {
  key: string;
  prefix: string;
  expiresAt: string;
  oldUntil: string | null;
}

const shown = (k: AgentKeyIssued): AgentKeyShown => ({ key: k.key, prefix: k.prefix, expiresAt: k.expiresAt.toISOString(), oldUntil: k.replaced ? k.replaced.until.toISOString() : null });

/**
 * Le azioni della chiave: solo Lateral Space (e-mail verificata) prima di toccare il database; la regola intera la rilegge
 * l'SQL della scrittura (`agentKeyManagersSql`).
 */
async function onKey<T>(guard: { session: Session; access: WorkspaceAccess }, workspaceId: string, caseId: string, run: (i: { workspaceId: string; useCaseId: string; actorUserId: string; lsDomains: readonly string[] }, o: OpenedUcCase) => Promise<Result<T>>): Promise<UcActionResult<T>> {
  if (!viewerFromSession(guard.session.user, guard.access.role).isLateralSpace) return ucFailure("permesso_negato", AGENT_KEY_ACTION_TEXT.permesso_negato);
  const opened = await openUcCase({ session: guard.session, access: guard.access, workspaceId, caseId, write: false });
  if (!opened.ok) return opened.result;
  const useCase = await findUseCaseOfCase(opened.value.executor, workspaceId, opened.value.ctx.caseId);
  if (!useCase) return ucFailure("non_trovato", DONE.noUseCase);
  const result = await run({ workspaceId, useCaseId: useCase.useCaseId, actorUserId: guard.session.user.id, lsDomains: ls() }, opened.value);
  if (result.ok) revalidatePath(PROJECT_PATH, "page");
  return fromResult(result);
}

/** «Collega l'agente» › «Crea la chiave». */
export async function createAgentKeyAction(workspaceId: string, caseId: string): Promise<UcActionResult<AgentKeyShown>> {
  const r = await onKey(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, (i, o) => createAgentKey(o.executor, i));
  return r.ok ? { ok: true, data: shown(r.data), message: AGENT_KEY_ACTION_TEXT.creata } : r;
}

/** «Ruota la chiave». */
export async function rotateAgentKeyAction(workspaceId: string, caseId: string): Promise<UcActionResult<AgentKeyShown>> {
  const r = await onKey(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, (i, o) => rotateAgentKey(o.executor, i));
  return r.ok ? { ok: true, data: shown(r.data), message: AGENT_KEY_ACTION_TEXT.creata } : r;
}

/** «Revoca la chiave». */
export async function revokeAgentKeyAction(workspaceId: string, caseId: string): Promise<UcActionResult<{ revoked: number }>> {
  const r = await onKey(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, (i, o) => revokeAgentKeys(o.executor, i));
  return r.ok ? { ...r, message: AGENT_KEY_ACTION_TEXT.revocata } : r;
}
