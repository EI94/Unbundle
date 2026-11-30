/**
 * I fatti delle e-mail dell'esercizio all'invio (rilascio 8.3a, §4.2 «Notifiche ed e-mail»): la coda porta solo l'id
 * dell'evento o dell'allarme; qui si rileggono, nel workspace e nel caso della riga, con l'ok ai sub-responsabili del
 * workspace (per tutti, Lateral Space compreso) e se chi riceve è ancora nel pubblico del modello. Il piano sta in
 * `src/lib/uc/notify/exercise-email.ts`.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`): lo usa il motore delle e-mail dei dossier.
 */
import type { UcExecutor } from "../uc-executor.ts";
import { rowDate } from "../../uc/sql/readiness.ts";
import { cast, raw, toStatement, ucSql } from "../../uc/sql/statement.ts";
import type { ExerciseMailFacts } from "../../uc/notify/exercise-email.ts";
import { ALERT_KINDS, SIDES, isStep, type AlertKind, type Side } from "../../use-cases/esercizio/vocab.ts";
import { probeExternalBuilders } from "./use-case-builders.ts";
import { exerciseAudienceMemberSql, type ExerciseEmailTemplate } from "./use-case-esercizio-notify.ts";
import { esercizioStoreReady } from "./use-case-esercizio-ready.ts";
import { fromMainSql } from "../../use-cases/ci/from-main.ts";
import { loadSubprocessorAck } from "./uc-subprocessors.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** I fatti di un'e-mail dell'esercizio; null se la riga non è leggibile (niente caso, niente 0045, niente persona). */
export async function exerciseMailFacts(
  executor: UcExecutor,
  i: { workspaceId: string; caseId: string | null; recipientUserId: string | null; template: ExerciseEmailTemplate; payload: Record<string, unknown>; lsDomains: readonly string[] },
): Promise<ExerciseMailFacts | null> {
  if (!i.caseId || !UUID.test(i.caseId) || !i.recipientUserId || !UUID.test(i.recipientUserId)) return null;
  if (!(await esercizioStoreReady(executor))) return null;
  const eventId = typeof i.payload.eventId === "string" && UUID.test(i.payload.eventId) ? i.payload.eventId : null;
  const alertId = typeof i.payload.alertId === "string" && UUID.test(i.payload.alertId) ? i.payload.alertId : null;
  const [probe, ack] = await Promise.all([probeExternalBuilders(executor), loadSubprocessorAck(executor, i.workspaceId).catch(() => null)]);
  const scope = { lsDomains: [...i.lsDomains], externalReady: i.lsDomains.length > 0 && probe === "pronta" };
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT c.portfolio_use_case_id AS use_case_id,
  ${exerciseAudienceMemberSql(i.template, scope, cast(i.recipientUserId, "uuid"))} AS in_audience,
  e.kind AS event_kind, e.from_step, e.to_step, e.side, e.note, e.created_at AS event_at, e.measures, e.unread_by_agent,
  a.kind AS alert_kind, a.severity, a.status AS alert_status, a.facts AS alert_facts, a.judge,
  s.requested_step, st.limits
FROM uc_cases c
LEFT JOIN use_case_agent_events e ON e.id = ${cast(eventId, "uuid")} AND e.use_case_id = c.portfolio_use_case_id AND e.workspace_id = c.workspace_id
LEFT JOIN use_case_alerts a ON a.id = ${cast(alertId, "uuid")} AND a.use_case_id = c.portfolio_use_case_id AND a.workspace_id = c.workspace_id
LEFT JOIN use_case_agent_state s ON s.use_case_id = c.portfolio_use_case_id AND s.workspace_id = c.workspace_id
LEFT JOIN use_case_agent_settings st ON st.use_case_id = c.portfolio_use_case_id AND st.workspace_id = c.workspace_id AND ${raw(fromMainSql("st.step_thresholds"))}
WHERE c.id = ${cast(i.caseId, "uuid")} AND c.workspace_id = ${cast(i.workspaceId, "uuid")}${raw("")}`),
  ]);
  const r = rows[0];
  if (!r?.use_case_id) return null;
  const side = (SIDES as readonly unknown[]).includes(r.side) ? (r.side as Side) : "team";
  return {
    ack: ack !== null,
    // Una sonda delle concessioni che non risponde: non si sa chi costruisce da fuori, e l'e-mail aspetta il giro dopo.
    ready: probe !== "guasta",
    inAudience: r.in_audience === true,
    useCaseId: String(r.use_case_id),
    event: r.event_kind
      ? {
          kind: String(r.event_kind),
          fromStep: isStep(r.from_step) ? r.from_step : null,
          toStep: isStep(r.to_step) ? r.to_step : null,
          side,
          note: r.note === null || r.note === undefined ? null : String(r.note),
          at: rowDate(r.event_at) ?? new Date(),
          measures: r.measures ? obj(r.measures) : null,
          unread: r.unread_by_agent === true,
        }
      : null,
    alert:
      r.alert_kind && (ALERT_KINDS as readonly unknown[]).includes(r.alert_kind)
        ? { kind: r.alert_kind as AlertKind, severity: r.severity === "critico" ? "critico" : "da_guardare", open: r.alert_status === "aperto", facts: obj(r.alert_facts), judge: r.judge ? String(r.judge) : null }
        : null,
    requestedStep: isStep(r.requested_step) ? r.requested_step : null,
    limits: r.limits ? String(r.limits) : null,
  };
}
