"use server";

import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/redirect-to-login";
import { getCollaboratorAccess } from "@/lib/workspace-access";
import { canManageWorkspaceSettings } from "@/lib/workspace-permissions";
import {
  AREA_DONE,
  AREA_ERRORS,
  placeArea,
  planAdd,
  planCopy,
  planDelete,
  planMove,
  planOptions,
  planRename,
  planResolve,
  planRespondentArea,
  summarizeAreas,
  type AreaPlan,
} from "@/lib/ai-readiness/areas";
import { applyAreaPlan, listAreaPeople, listAreaSources, moveRespondentArea, readAreas, type AreasSnapshot } from "@/lib/db/queries/ai-readiness-areas";
import { createAiReadinessAuditEvent, recomputeAiReadinessScores } from "@/lib/db/queries/ai-readiness";
import { logSafeError } from "@/lib/log/safe-error";
import type { AiReadinessActionState } from "./ai-readiness";

/**
 * Le azioni delle aree aziendali predefinite (docs/ai-readiness/AREE-PREDEFINITE.md, Parte A), dal blocco «Aree
 * aziendali» di Impostazioni e dalla riga di una persona in «Raccolta». Solo chi gestisce il workspace, come le altre
 * azioni della raccolta. Le regole stanno in `src/lib/ai-readiness/areas.ts` (`plan…`); qui si controlla chi agisce, si
 * scrive (`applyAreaPlan`: l'elenco e le persone da spostare, con le grafie che la lettura trova, in un'istruzione sola), si registra senza dati personali e si
 * ricalcolano i punteggi salvati. I risultati per area si leggono a ogni richiesta: si aggiornano da soli (RF-7, CA-9).
 */

type State = AiReadinessActionState;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (message: string, fieldErrors: Record<string, string> = {}): State => ({ ok: false, message, fieldErrors });

type Managed = { ok: true; snapshot: AreasSnapshot; organizationId: string; userId: string } | { ok: false; state: State };

/**
 * La porta di `assertAssessmentManager` di `ai-readiness.ts` (la sessione, l'accesso a quel workspace, gestirlo), con
 * gli stessi messaggi; in più la rilevazione di quel workspace, letta adesso.
 */
async function assertAssessmentManager(workspaceId: string, assessmentId: string): Promise<Managed> {
  const session = await requireSession();
  const access = await getCollaboratorAccess(session.user.id, workspaceId);
  if (!access) return { ok: false, state: fail("Workspace non trovato o non accessibile.") };
  if (!canManageWorkspaceSettings(access.role)) return { ok: false, state: fail("Non hai i permessi per gestire la rilevazione.") };
  const snapshot = typeof assessmentId === "string" && UUID.test(assessmentId) ? await readAreas(assessmentId) : null;
  if (!snapshot || snapshot.workspaceId !== workspaceId) return { ok: false, state: fail(AREA_ERRORS.assessment) };
  return { ok: true, snapshot, organizationId: access.workspace.organizationId, userId: session.user.id };
}

/** I punteggi salvati seguono le aree; un errore qui non toglie il cambio, che è già scritto. */
async function recompute(assessmentId: string) {
  try {
    await recomputeAiReadinessScores(assessmentId);
  } catch (error) {
    logSafeError("ai-readiness", "areas_recompute_failed", error, { assessmentId });
  }
}

/** Scrive un cambio deciso da `plan…`: l'elenco e, nella stessa istruzione, le persone da spostare. */
async function apply(workspaceId: string, assessmentId: string, m: Extract<Managed, { ok: true }>, plan: AreaPlan): Promise<State> {
  if (!plan.ok) return fail(plan.error, plan.field ? { [plan.field]: plan.error } : {});
  const written = await applyAreaPlan({ assessmentId, before: m.snapshot, plan });
  if (!written.ok) {
    // (Decisione del titolare: si blocca quando rivela) Il controllo unico della scrittura: il motivo, e che cosa si può fare
    // invece, dove si è agito (l'interruttore, il nome, la destinazione, l'abbinamento).
    // (P6) A rivelare possono essere anche i conteggi di una domanda a scelta limitata ad alcune aree. Il messaggio dice
    // quale gruppo e per quante persone (decisione del titolare, 12/12/2026: i messaggi spiegano).
    const message = written.reason === "reveals" ? AREA_ERRORS.revealsChange(plan.op, written.people, plan.after.enabled, Boolean(written.question)) : AREA_ERRORS.changed;
    const field = plan.op === "match" || plan.op === "new_from_unmatched" || plan.op === "transversal" ? "resolve" : plan.op.startsWith("delete") ? "destination" : plan.op === "rename" ? "name" : "areas";
    return fail(message, { [field]: message });
  }
  await recompute(assessmentId);
  await createAiReadinessAuditEvent({
    organizationId: m.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: m.userId,
    eventType: "areas_updated",
    eventPayload: { op: plan.op, areas: plan.after.list.length, enabled: plan.after.enabled, allowOther: plan.after.allowOther, moved: written.moved },
  });
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  return { ok: true, message: plan.message, fieldErrors: {} };
}

/** RF-1, RF-3: «Usa aree predefinite» e «Consenti "Un'altra area"». */
export async function setReadinessAreasOptionsAction(workspaceId: string, assessmentId: string, input: { enabled: boolean; allowOther: boolean }): Promise<State> {
  const m = await assertAssessmentManager(workspaceId, assessmentId);
  if (!m.ok) return m.state;
  return apply(workspaceId, assessmentId, m, planOptions(m.snapshot.config, { enabled: input?.enabled === true, allowOther: input?.allowOther === true }));
}

/** RF-2: una o più aree, una per riga. */
export async function addReadinessAreasAction(workspaceId: string, assessmentId: string, text: string): Promise<State> {
  const m = await assertAssessmentManager(workspaceId, assessmentId);
  if (!m.ok) return m.state;
  return apply(workspaceId, assessmentId, m, planAdd(m.snapshot.config, typeof text === "string" ? text : ""));
}

/** RF-2, RF-7: rinomina, per tutte le risposte e gli inviti collegati. */
export async function renameReadinessAreaAction(workspaceId: string, assessmentId: string, areaId: string, name: string): Promise<State> {
  const m = await assertAssessmentManager(workspaceId, assessmentId);
  if (!m.ok) return m.state;
  return apply(workspaceId, assessmentId, m, planRename(m.snapshot.config, String(areaId ?? ""), typeof name === "string" ? name : ""));
}

/** RF-2: l'ordine del menu. */
export async function moveReadinessAreaAction(workspaceId: string, assessmentId: string, areaId: string, direction: "su" | "giu"): Promise<State> {
  const m = await assertAssessmentManager(workspaceId, assessmentId);
  if (!m.ok) return m.state;
  return apply(workspaceId, assessmentId, m, planMove(m.snapshot.config, String(areaId ?? ""), direction === "su" ? "su" : "giu"));
}

/** RF-7, CA-10: elimina; con persone collegate, solo con la destinazione (un'area o «Da abbinare»). */
export async function deleteReadinessAreaAction(workspaceId: string, assessmentId: string, areaId: string, destination: string | null): Promise<State> {
  const m = await assertAssessmentManager(workspaceId, assessmentId);
  if (!m.ok) return m.state;
  const summary = summarizeAreas(await listAreaPeople(assessmentId), m.snapshot.config);
  return apply(workspaceId, assessmentId, m, planDelete(m.snapshot.config, summary, String(areaId ?? ""), typeof destination === "string" ? destination : null));
}

/** RF-7: un'area libera da abbinare: a un'area, come area nuova o «Trasversale». */
export async function resolveUnmatchedAreaAction(workspaceId: string, assessmentId: string, key: string, resolution: string): Promise<State> {
  const m = await assertAssessmentManager(workspaceId, assessmentId);
  if (!m.ok) return m.state;
  const summary = summarizeAreas(await listAreaPeople(assessmentId), m.snapshot.config);
  return apply(workspaceId, assessmentId, m, planResolve(m.snapshot.config, summary, String(key ?? ""), String(resolution ?? "")));
}

/** D4: copia le aree da un'altra rilevazione dello stesso workspace. */
export async function copyReadinessAreasAction(workspaceId: string, assessmentId: string, fromAssessmentId: string): Promise<State> {
  const m = await assertAssessmentManager(workspaceId, assessmentId);
  if (!m.ok) return m.state;
  const source = (await listAreaSources(workspaceId, assessmentId)).find((s) => s.id === fromAssessmentId);
  if (!source) return fail(AREA_ERRORS.assessment);
  return apply(workspaceId, assessmentId, m, planCopy(m.snapshot.config, source.areas));
}

/**
 * RF-5, CA-9: l'area di un invito già creato, anche con le aree spente. Prima della risposta sempre; dopo, solo se non
 * rende riconoscibile un punteggio (la decisione del titolare: una delle due aree non mostra punteggi né prima né dopo).
 */
export async function changeRespondentAreaAction(workspaceId: string, assessmentId: string, respondentId: string, value: string): Promise<State> {
  const m = await assertAssessmentManager(workspaceId, assessmentId);
  if (!m.ok) return m.state;
  const plan = planRespondentArea(m.snapshot.config, typeof value === "string" ? value : "");
  if (!plan.ok) return fail(plan.error, { area: plan.error });
  // (Decisione del titolare) Dopo la risposta, mai uno spostamento che renderebbe riconoscibile un punteggio: la regola
  // si decide con le risposte di adesso e si ricontrolla nella scrittura.
  const moved = await moveRespondentArea({ assessmentId, respondentId: String(respondentId ?? ""), unit: plan.unit });
  if (!moved.ok) {
    // (P6) Il motivo dice quale gruppo cambierebbe: il punteggio di un'area o i conteggi di una domanda a scelta.
    const message = moved.reason === "reveals" ? (moved.question ? AREA_ERRORS.revealsChoice : AREA_ERRORS.reveals) : moved.reason === "changed" ? AREA_ERRORS.retry : AREA_ERRORS.person;
    return fail(message, { area: message });
  }
  await recompute(assessmentId);
  await createAiReadinessAuditEvent({
    organizationId: m.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: m.userId,
    respondentId,
    // Dove sta ora, mai il nome dell'area scritto a mano.
    eventType: "respondent_area_changed",
    eventPayload: { placement: placeArea(plan.unit, m.snapshot.config)?.kind ?? "testo" },
  });
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  return { ok: true, message: AREA_DONE.person, fieldErrors: {} };
}
