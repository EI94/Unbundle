/**
 * Le notifiche dell'esercizio (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2 «Notifiche ed e-mail»): la riga
 * della campanella (`use_case_notifications`) e l'e-mail in coda (`uc_notifications`), in SQL, nella stessa transazione
 * dell'azione o del controllo che le fa nascere.
 *
 * | Evento | Campanella | E-mail | A chi |
 * |---|---|---|---|
 * | Allarme critico aperto | `allarme` | `allarme_esercizio` (una al giorno per caso e tipo) | chi costruisce il caso, il responsabile |
 * | Allarme «da guardare» | `allarme` | — | chi costruisce il caso |
 * | Agente fermato | `agente_fermo` | `agente_fermo` | team del caso, AI Board, responsabile del cliente; mai chi ha agito |
 * | Agente riacceso | `agente_acceso` | `agente_acceso` | gli stessi; mai chi ha agito |
 * | Misure pronte per il gradino dopo | `gradino_pronto` | — | il responsabile |
 * | Gradino chiesto | `gradino_chiesto` | `gradino_da_approvare` | l'AI Board (o il responsabile, se nel team non c'è) |
 * | Gradino approvato, sceso, sceso da solo | `gradino_nuovo` | `gradino_cambiato` | team, AI Board, responsabile del cliente; mai chi ha agito |
 * | Modifica chiesta sul gradino | `gradino_modifica` | — | il responsabile |
 * | Prova al 10 % finita | `prova_finita` | — | chi costruisce il caso |
 *
 * - Chi costruisce il caso da fuori riceve con il predicato unico (`caseRecipientsSql` con `builder_esterno`).
 * - Le e-mail non portano testi nella coda: solo l'id dell'evento o dell'allarme. La nota e il gradino si rileggono
 *   all'invio, che controlla anche l'ok ai sub-responsabili del workspace per tutti, Lateral Space compreso
 *   (`planExerciseDelivery`).
 * - Una riga della campanella al giorno per persona, caso e tipo (l'indice della 0024): ricapitando, torna non letta.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import type { EsercizioNoticeKind } from "../use-case-hub-esercizio-ddl.ts";
import { cast, raw, toStatement, ucSql, type SqlFragment, type UcStatement } from "../../uc/sql/statement.ts";
import type { FactoryRole } from "../../use-cases/factory/builders.ts";
import { EXERCISE_RECIPIENTS } from "../../use-cases/esercizio/rules.ts";
import { romeToday } from "../../use-cases/quarter.ts";
import { caseRecipientsSql, type BuilderScope } from "./use-case-builders.ts";

/** Le cinque e-mail dell'esercizio (§4.2 «Testi: e-mail»). */
export const EXERCISE_EMAIL_TEMPLATES = ["allarme_esercizio", "agente_fermo", "agente_acceso", "gradino_da_approvare", "gradino_cambiato"] as const;
export type ExerciseEmailTemplate = (typeof EXERCISE_EMAIL_TEMPLATES)[number];

/** Lo use case e il workspace. */
export interface ExerciseTarget {
  workspaceId: string;
  useCaseId: string;
}

/** A chi: i ruoli della fabbrica (con `builder_esterno`, chi costruisce da fuori adesso) o il gradino chiesto (AI Board o responsabile). */
export type ExerciseAudience = { roles: readonly FactoryRole[] } | { board: true };

/** Le persone del caso `c` (colonna `user_id`). Il gradino chiesto: l'AI Board; senza AI Board nel team, il responsabile. */
function audienceSql(to: ExerciseAudience, scope: BuilderScope): SqlFragment {
  if ("roles" in to) return caseRecipientsSql(to.roles, scope);
  return ucSql`(SELECT xa_m.user_id FROM uc_case_members xa_m WHERE xa_m.case_id = c.id AND xa_m.role = 'ai_board'
  UNION
  SELECT xa_l.user_id FROM uc_case_members xa_l WHERE xa_l.case_id = c.id AND xa_l.role = 'ls_lead'
    AND NOT EXISTS (SELECT 1 FROM uc_case_members xa_b WHERE xa_b.case_id = c.id AND xa_b.role = 'ai_board'))`;
}

const ALWAYS = raw("true");

/** Chi ha agito e non riceve: una persona, o nessuno (Unbundle da solo). */
function actorSql(actorUserId: string | null): SqlFragment {
  return cast(actorUserId, "uuid");
}

/** Una riga nella campanella per ogni persona del pubblico, mai a chi ha agito. Una al giorno per persona, caso e tipo. */
export function exerciseNoticeSql(target: ExerciseTarget, kind: EsercizioNoticeKind, to: ExerciseAudience, scope: BuilderScope, actorUserId: string | null, now: Date, when: SqlFragment = ALWAYS): UcStatement {
  return toStatement(ucSql`INSERT INTO use_case_notifications (workspace_id, use_case_id, recipient_user_id, kind, rome_day)
SELECT DISTINCT c.workspace_id, c.portfolio_use_case_id, r.user_id, ${cast(kind, "text")}, ${cast(romeToday(now), "date")}
FROM uc_cases c CROSS JOIN LATERAL ${audienceSql(to, scope)} r
WHERE c.workspace_id = ${cast(target.workspaceId, "uuid")} AND c.portfolio_use_case_id = ${cast(target.useCaseId, "uuid")}
  AND r.user_id IS DISTINCT FROM ${actorSql(actorUserId)} AND ${when}
ON CONFLICT (recipient_user_id, use_case_id, kind, rome_day) DO UPDATE SET last_event_at = now(), read_at = NULL`);
}

/**
 * Un'e-mail in coda per ogni persona del pubblico, mai a chi ha agito. Nella coda solo id: `ref` è l'evento dello storico o
 * l'allarme (`{ eventId }` o `{ alertId }`). `dedupe`: la parte della chiave che fa una e-mail sola (per l'allarme, il tipo e
 * il giorno: una al giorno per caso e tipo). La manda il giro dopo la risposta, o il cron.
 */
export function exerciseEmailSql(
  target: ExerciseTarget,
  template: ExerciseEmailTemplate,
  to: ExerciseAudience,
  scope: BuilderScope,
  actorUserId: string | null,
  ref: { eventId: SqlFragment } | { alertId: SqlFragment },
  dedupe: SqlFragment,
  when: SqlFragment = ALWAYS,
): UcStatement {
  const payload = "eventId" in ref ? ucSql`jsonb_build_object('useCase', c.portfolio_use_case_id::text, 'eventId', (${ref.eventId})::text)` : ucSql`jsonb_build_object('useCase', c.portfolio_use_case_id::text, 'alertId', (${ref.alertId})::text)`;
  return toStatement(ucSql`INSERT INTO uc_notifications (workspace_id, case_id, recipient_user_id, channel, template_key, payload, status, dedupe_key, scheduled_at)
SELECT DISTINCT ON (r.user_id) c.workspace_id, c.id, r.user_id, 'email', ${cast(template, "text")}, ${payload}, 'in_coda',
  ${cast(template, "text")} || ':' || c.id::text || ':' || r.user_id::text || ':' || ${dedupe}, now()
FROM uc_cases c CROSS JOIN LATERAL ${audienceSql(to, scope)} r
WHERE c.workspace_id = ${cast(target.workspaceId, "uuid")} AND c.portfolio_use_case_id = ${cast(target.useCaseId, "uuid")}
  AND c.status <> 'chiuso' AND r.user_id IS DISTINCT FROM ${actorSql(actorUserId)} AND ${when}
ON CONFLICT (dedupe_key) DO NOTHING
RETURNING id`);
}

/** Il pubblico di ogni notifica (§4.2). */
export const EXERCISE_AUDIENCE = Object.freeze({
  allarme: { roles: EXERCISE_RECIPIENTS.allarme } as ExerciseAudience,
  team: { roles: EXERCISE_RECIPIENTS.team } as ExerciseAudience,
  board: { board: true } as ExerciseAudience,
  lead: { roles: EXERCISE_RECIPIENTS.lead } as ExerciseAudience,
  builders: { roles: EXERCISE_RECIPIENTS.builders } as ExerciseAudience,
});

/** Il pubblico di ogni e-mail (lo stesso della campanella che nasce con lei). */
export const EXERCISE_EMAIL_AUDIENCE: Readonly<Record<ExerciseEmailTemplate, ExerciseAudience>> = Object.freeze({
  allarme_esercizio: { roles: EXERCISE_RECIPIENTS.allarme },
  agente_fermo: { roles: EXERCISE_RECIPIENTS.team },
  agente_acceso: { roles: EXERCISE_RECIPIENTS.team },
  gradino_da_approvare: { board: true },
  gradino_cambiato: { roles: EXERCISE_RECIPIENTS.team },
});

/** Vero se la persona `userId` è ancora nel pubblico dell'e-mail, per il caso `c` (riletto all'invio). */
export function exerciseAudienceMemberSql(template: ExerciseEmailTemplate, scope: BuilderScope, userId: SqlFragment): SqlFragment {
  return ucSql`EXISTS (SELECT 1 FROM ${audienceSql(EXERCISE_EMAIL_AUDIENCE[template], scope)} am WHERE am.user_id = ${userId})`;
}

/** Il giorno di Roma, per la chiave di deduplica. */
export function romeDaySql(now: Date): SqlFragment {
  return cast(romeToday(now), "text");
}
