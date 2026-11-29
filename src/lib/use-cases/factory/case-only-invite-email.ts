/**
 * L'e-mail `invito_caso` (rilascio 8.0d-2, docs/rilascio-8/RILASCIO-8.0d-ESTERNI-FASE-2.md §2.2 punto 6, §2.8, §2.9):
 * l'invito «Solo questo caso d'uso», alla persona invitata, **subito e fuori dalla coda**: il link contiene il token, che
 * non si salva mai (né in `workspace_invitations`, dove resta l'impronta, né in `uc_notifications`).
 *
 * - Solo con l'ok del cliente ai sub-responsabili della versione di oggi (Resend è uno di loro): senza, l'e-mail non
 *   parte e chi invita riceve il link da mandare a mano.
 * - Solo all'e-mail dell'invito. Senza la configurazione delle e-mail (`ucEmailConfig`) o con un invio non riuscito, lo
 *   stesso: il link a chi invita. Un esito incerto (rete, 5xx) può dare al massimo un doppione dello stesso link, che
 *   vale per un solo uso.
 * - Nessun log dell'indirizzo, del link o del token.
 *
 * Modulo senza import dell'app: lo usano l'azione di «Chi costruisce» e le prove sul database (con un `mailer` finto).
 */
import type { CaseOnlyInviteCreated } from "../../db/queries/use-case-builder-invites.ts";
import { loadSubprocessorAck } from "../../db/queries/uc-subprocessors.ts";
import type { UcExecutor } from "../../db/uc-executor.ts";
import { createResendMailer, idempotencyKeyFor, ucEmailConfig, type DispatchEnv, type UcMailer } from "../../uc/notify/dispatch.ts";
import { emailBrand } from "../../uc/notify/email-render.ts";
import { renderEmail } from "../../uc/notify/email-templates.ts";

/** Il modello dell'e-mail dell'invito: mai in `EMAIL_TEMPLATES` (la coda lo annullerebbe, `modello_non_previsto`). */
export const CASE_ONLY_INVITE_TEMPLATE = "invito_caso";

/**
 * Com'è andata l'e-mail dell'invito:
 * - `sub_responsabili_mancanti`: il cliente non ha l'ok della versione di oggi, l'e-mail non parte;
 * - `email_non_configurata`: mancano la chiave, il mittente o l'indirizzo pubblico dell'app;
 * - `invio_non_riuscito`: il fornitore ha detto di no, o non si sa.
 * In tutti e tre i casi chi invita riceve il link da mandare a mano.
 */
export type CaseOnlyInviteMailOutcome = { sent: true } | { sent: false; reason: "sub_responsabili_mancanti" | "email_non_configurata" | "invio_non_riuscito" };

/** Il percorso dell'invito, per il link da copiare e per l'e-mail. */
export function caseOnlyInvitePath(token: string): string {
  return `/invite/${encodeURIComponent(token)}`;
}

/**
 * Manda `invito_caso` all'e-mail dell'invito, se si può. Il token arriva qui in memoria e va solo nel link dell'e-mail.
 * La chiave di idempotenza è quella dell'invito: lo stesso invito non parte due volte per un nuovo tentativo.
 */
export async function sendCaseOnlyInviteEmail(
  executor: UcExecutor,
  invite: Pick<CaseOnlyInviteCreated, "invitationId" | "token" | "email" | "expiresAt" | "code" | "title" | "clientName">,
  o: { workspaceId: string; env: DispatchEnv; mailer?: UcMailer },
): Promise<CaseOnlyInviteMailOutcome> {
  if (!(await loadSubprocessorAck(executor, o.workspaceId))) return { sent: false, reason: "sub_responsabili_mancanti" };
  const configured = ucEmailConfig(o.env);
  if (!configured.ok) return { sent: false, reason: "email_non_configurata" };
  const { config } = configured;
  let rendered;
  try {
    rendered = renderEmail(
      {
        template: CASE_ONLY_INVITE_TEMPLATE,
        clientName: invite.clientName,
        code: invite.code,
        caseTitle: invite.title,
        expiresAt: invite.expiresAt,
        link: `${config.origin}${caseOnlyInvitePath(invite.token)}`,
      },
      emailBrand(config.origin),
    );
  } catch {
    return { sent: false, reason: "invio_non_riuscito" };
  }
  const mailer = o.mailer ?? createResendMailer(config.apiKey);
  const result = await mailer.send(
    { from: config.from, to: invite.email, subject: rendered.subject, text: rendered.text, html: rendered.html, ...(config.replyTo ? { replyTo: config.replyTo } : {}) },
    { idempotencyKey: idempotencyKeyFor(`${CASE_ONLY_INVITE_TEMPLATE}:${invite.invitationId.toLowerCase()}`, 1) },
  );
  return result.ok ? { sent: true } : { sent: false, reason: "invio_non_riuscito" };
}
