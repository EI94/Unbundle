"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { dispatchDue } from "@/lib/db/queries/uc-notifications-dispatch";
import { requireWorkspaceAccess } from "@/lib/auth/require-workspace";
import { ucLsDomains } from "@/lib/db/queries/uc-access";
import { viewerFromSession } from "@/lib/db/queries/use-case-hub";
import { isCaseOnlyMember, readExternalGrant } from "@/lib/db/queries/use-case-builders";
import {
  createCaseOnlyInvite,
  resendCaseOnlyInvite,
  revokeCaseOnlyInvite,
  type CaseOnlyInviteCreated,
  type CaseOnlyInviteFailure,
} from "@/lib/db/queries/use-case-builder-invites";
import { addExternalBuilder, addWorkspaceTeamMember, removeExternalBuilder, removeWorkspaceTeamMember } from "@/lib/db/queries/use-case-workspace-team";
import { getAppUcExecutor, type UcExecutor } from "@/lib/db/uc-executor";
import { learningBaseUrl } from "@/lib/learning/join-url";
import { ucLogError } from "@/lib/uc/log";
import { emailOrigin } from "@/lib/uc/notify/dispatch";
import { EXTERNAL_BUILDER_ROLE } from "@/lib/use-cases/factory/builders";
import {
  CASE_ONLY_TEXT,
  caseOnlyAddedText,
  caseOnlyRefusalText,
  caseOnlyRemovedText,
  externalAddedText,
  externalRemovedText,
  lsAddedText,
  lsRemovedText,
} from "@/lib/use-cases/factory/builders-text";
import { caseOnlyInvitePath, sendCaseOnlyInviteEmail } from "@/lib/use-cases/factory/case-only-invite-email";
import { isUseCaseHubWorkspace } from "@/lib/use-cases/rollout";
import { canReviewWorkspacePortfolio } from "@/lib/workspace-permissions";
import { fromResult, ucFailure, ucSectionAvailable, type UcActionResult } from "./uc-action-context";

type WorkspaceAccess = Awaited<ReturnType<typeof requireWorkspaceAccess>>;

/**
 * «Chi costruisce» i casi del cliente (rilascio 8.1b; 8.0c anche da fuori Lateral Space; 8.0d-2 «Solo questo use case»),
 * dalla pagina «Agent Factory»: aggiungere una persona, cambiarle il «Dove», toglierla; invitare da fuori per un solo use
 * case, rimandare e annullare l'invito. Lo fa il manager di Lateral Space del workspace; un esterno non aggiunge mai un
 * esterno, e il cliente non invita mai «Solo questo use case» (da Persone si invitano solo collaboratori). Nei casi lo
 * scrivono i comandi del dossier, con i ruoli di chi agisce (`use-case-workspace-team.ts`). L'accesso al workspace lo
 * verifica ogni azione per prima cosa (`requireWorkspaceAccess`, senza opzioni: chiusa a «Solo questo use case», la
 * regola di src/lib/auth/workspace-isolation.test.ts) e lo passa qui, per il resto dei controlli.
 */
async function guard(
  workspaceId: string,
  { session, access }: WorkspaceAccess,
): Promise<{ ok: true; actorUserId: string } | { ok: false; result: UcActionResult<never> }> {
  if (!isUseCaseHubWorkspace(workspaceId) || process.env.UC_ENABLED !== "true") return { ok: false, result: ucFailure("non_disponibile", "Non disponibile in questo workspace.") };
  const available = await ucSectionAvailable(workspaceId);
  if (!available.ok) return { ok: false, result: available };
  const viewer = viewerFromSession(session.user, access.role);
  if (!(viewer.isLateralSpace && canReviewWorkspacePortfolio(access.role))) {
    return { ok: false, result: ucFailure("permesso_negato", "Chi costruisce i casi del cliente lo decide il manager di Lateral Space del workspace.") };
  }
  return { ok: true, actorUserId: session.user.id };
}

/**
 * L'e-mail di chi entra o esce, subito dopo la risposta (come «CLI collegata»): senza l'ok ai sub-responsabili del cliente
 * resta in coda (o si annulla) e la riprende il cron.
 */
function sendAfter(workspaceId: string, noticeId: string | null): void {
  if (!noticeId) return;
  after(async () => {
    try {
      await dispatchDue({ notificationId: noticeId });
    } catch (error) {
      ucLogError({ area: "uc", op: "chi_costruisce_email", workspaceId }, error);
    }
  });
}

/**
 * «Aggiungi» a chi costruisce: la persona dall'elenco dei collaboratori, il ruolo, e per chi viene da fuori il «Dove»
 * (`"tutti"` o gli use case scelti). Una persona già presente da fuori: cambia il «Dove». (8.0d-2) Una persona «Solo
 * questo use case»: un caso in più, con la spunta del cliente (`consent`), mai «tutti».
 */
export async function addBuilderAction(workspaceId: string, input: unknown): Promise<UcActionResult<{ userId: string }>> {
  const workspace = await requireWorkspaceAccess(workspaceId);
  const g = await guard(workspaceId, workspace);
  if (!g.ok) return g.result;
  const i = (input ?? {}) as Record<string, unknown>;
  try {
    const executor = await getAppUcExecutor();
    const lsDomains = ucLsDomains();
    if (i.role === EXTERNAL_BUILDER_ROLE) {
      const result = await addExternalBuilder(executor, { workspaceId, actorUserId: g.actorUserId, userId: i.userId, where: i.where, consent: i.consent, lsDomains });
      if (!result.ok) return fromResult(result);
      revalidatePath(`/dashboard/${workspaceId}/agent-factory`);
      sendAfter(workspaceId, result.value.noticeId);
      return fromResult({ ok: true, value: { userId: result.value.userId } }, undefined, result.value.caseOnly ? caseOnlyAddedText(result.value) : externalAddedText(result.value));
    }
    const result = await addWorkspaceTeamMember(executor, { workspaceId, actorUserId: g.actorUserId, userId: i.userId, role: i.role, lsDomains });
    if (!result.ok) return fromResult(result);
    revalidatePath(`/dashboard/${workspaceId}/agent-factory`);
    return fromResult({ ok: true, value: { userId: result.value.userId } }, undefined, lsAddedText(result.value));
  } catch (error) {
    ucLogError({ area: "uc", op: "chi_costruisce_aggiungi", workspaceId }, error);
    return ucFailure("non_riuscito", "Non è stato possibile aggiungere la persona: riprova tra poco.");
  }
}

/**
 * «Togli» da chi costruisce. Da fuori: da subito non scrive più (concessioni, token, compiti che tornano da prendere),
 * poi esce dai casi. (8.0d-2) «Solo questo use case» esce anche dal workspace, anche senza concessioni (lo use case
 * cancellato). Di Lateral Space: esce dai casi aperti dal ruolo del team e i suoi compiti lì tornano da prendere.
 */
export async function removeBuilderAction(workspaceId: string, userId: string): Promise<UcActionResult<{ cases: number }>> {
  const workspace = await requireWorkspaceAccess(workspaceId);
  const g = await guard(workspaceId, workspace);
  if (!g.ok) return g.result;
  try {
    const executor = await getAppUcExecutor();
    const lsDomains = ucLsDomains();
    const external =
      typeof userId === "string" && ((await readExternalGrant(executor, workspaceId, userId)) !== null || (await isCaseOnlyMember(executor, { workspaceId, userId })));
    if (external) {
      const result = await removeExternalBuilder(executor, { workspaceId, actorUserId: g.actorUserId, userId, lsDomains });
      if (!result.ok) return fromResult(result);
      revalidatePath(`/dashboard/${workspaceId}/agent-factory`);
      sendAfter(workspaceId, result.value.noticeId);
      return fromResult({ ok: true, value: { cases: result.value.left.length } }, undefined, result.value.caseOnly ? caseOnlyRemovedText(result.value) : externalRemovedText(result.value));
    }
    const result = await removeWorkspaceTeamMember(executor, { workspaceId, actorUserId: g.actorUserId, userId, lsDomains });
    if (!result.ok) return fromResult(result);
    revalidatePath(`/dashboard/${workspaceId}/agent-factory`);
    return fromResult({ ok: true, value: { cases: result.value.done.length } }, undefined, lsRemovedText(result.value));
  } catch (error) {
    ucLogError({ area: "uc", op: "chi_costruisce_togli", workspaceId }, error);
    return ucFailure("non_riuscito", "Non è stato possibile togliere la persona: riprova tra poco.");
  }
}

// ─── (8.0d-2) «Invita da fuori, per un solo use case» ────────────────

/**
 * L'esito di un invito (o di «Rimanda»): l'e-mail partita, oppure il link da mandare a mano. Il link c'è solo quando
 * l'e-mail non parte: il token resta in memoria, non si salva.
 */
export interface CaseOnlyInviteOutcome {
  invitationId: string;
  email: string;
  sent: boolean;
  /** `/invite/<token>` da copiare, solo se l'e-mail non è partita. */
  link: string | null;
  /** Il messaggio (§2.9), anche accanto al link da copiare. */
  note: string;
}

function inviteFailure(failure: CaseOnlyInviteFailure): UcActionResult<never> {
  return ucFailure(failure.code, caseOnlyRefusalText(failure.code, failure.facts));
}

/**
 * Manda `invito_caso` (con l'ok del cliente) o prepara il link da copiare; il messaggio dice quale delle due (§2.9). Un
 * errore dell'e-mail non annulla l'invito: il link resta a chi invita.
 */
async function deliverInvite(executor: UcExecutor, workspaceId: string, created: CaseOnlyInviteCreated): Promise<UcActionResult<CaseOnlyInviteOutcome>> {
  let outcome: Awaited<ReturnType<typeof sendCaseOnlyInviteEmail>>;
  try {
    outcome = await sendCaseOnlyInviteEmail(executor, created, { workspaceId, env: process.env });
  } catch (error) {
    ucLogError({ area: "uc", op: "solo_caso_invito_email", workspaceId }, error);
    outcome = { sent: false, reason: "invio_non_riuscito" };
  }
  revalidatePath(`/dashboard/${workspaceId}/agent-factory`);
  if (outcome.sent) {
    const note = CASE_ONLY_TEXT.sent(created.email);
    return { ok: true, data: { invitationId: created.invitationId, email: created.email, sent: true, link: null, note }, message: note };
  }
  const base = emailOrigin(process.env) ?? (await learningBaseUrl());
  const note = outcome.reason === "sub_responsabili_mancanti" ? CASE_ONLY_TEXT.notSentNoOk : CASE_ONLY_TEXT.notSentOther;
  return {
    ok: true,
    data: { invitationId: created.invitationId, email: created.email, sent: false, link: `${base}${caseOnlyInvitePath(created.token)}`, note },
    message: note,
  };
}

/**
 * «Invita da fuori, per un solo use case» (§2.2): l'e-mail, lo use case e la spunta «Il cliente è d'accordo…». Il server
 * ricontrolla tutto, in ordine, e scrive invito e caso in una transazione; poi l'e-mail `invito_caso`, subito, oppure il
 * link da mandare a mano.
 */
export async function inviteCaseOnlyAction(workspaceId: string, input: unknown): Promise<UcActionResult<CaseOnlyInviteOutcome>> {
  const workspace = await requireWorkspaceAccess(workspaceId);
  const g = await guard(workspaceId, workspace);
  if (!g.ok) return g.result;
  const i = (input ?? {}) as Record<string, unknown>;
  try {
    const executor = await getAppUcExecutor();
    const created = await createCaseOnlyInvite(executor, { workspaceId, actorUserId: g.actorUserId, email: i.email, useCaseId: i.useCaseId, consent: i.consent, lsDomains: ucLsDomains() });
    if (!created.ok) return inviteFailure(created);
    return await deliverInvite(executor, workspaceId, created.value);
  } catch (error) {
    ucLogError({ area: "uc", op: "solo_caso_invito", workspaceId }, error);
    return ucFailure("non_riuscito", "Non è stato possibile creare l'invito: riprova tra poco.");
  }
}

/** «Rimanda» (§2.4): un invito nuovo per la stessa persona e lo stesso caso, con gli stessi controlli; il vecchio non vale più. */
export async function resendCaseOnlyInviteAction(workspaceId: string, invitationId: string): Promise<UcActionResult<CaseOnlyInviteOutcome>> {
  const workspace = await requireWorkspaceAccess(workspaceId);
  const g = await guard(workspaceId, workspace);
  if (!g.ok) return g.result;
  try {
    const executor = await getAppUcExecutor();
    const created = await resendCaseOnlyInvite(executor, { workspaceId, actorUserId: g.actorUserId, invitationId, lsDomains: ucLsDomains() });
    if (!created.ok) return inviteFailure(created);
    return await deliverInvite(executor, workspaceId, created.value);
  } catch (error) {
    ucLogError({ area: "uc", op: "solo_caso_rimanda", workspaceId }, error);
    return ucFailure("non_riuscito", "Non è stato possibile rimandare l'invito: riprova tra poco.");
  }
}

/** «Annulla» (§2.4): l'invito non vale più. */
export async function revokeCaseOnlyInviteAction(workspaceId: string, invitationId: string): Promise<UcActionResult<{ revoked: boolean }>> {
  const workspace = await requireWorkspaceAccess(workspaceId);
  const g = await guard(workspaceId, workspace);
  if (!g.ok) return g.result;
  try {
    const executor = await getAppUcExecutor();
    const result = await revokeCaseOnlyInvite(executor, { workspaceId, invitationId });
    if (!result.ok) return fromResult(result);
    revalidatePath(`/dashboard/${workspaceId}/agent-factory`);
    return fromResult(result, undefined, result.value.revoked ? CASE_ONLY_TEXT.cancelled : CASE_ONLY_TEXT.cancelledAlready);
  } catch (error) {
    ucLogError({ area: "uc", op: "solo_caso_annulla", workspaceId }, error);
    return ucFailure("non_riuscito", "Non è stato possibile annullare l'invito: riprova tra poco.");
  }
}
