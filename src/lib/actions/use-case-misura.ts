"use server";

/**
 * (Rilascio 8.3b, B2; B6b) «Misura del mese» nel progetto dell'agente: il selettore del referente della misura, la prima
 * richiesta e «Chiedi di nuovo» (RILASCIO-8.3-SPEC.md §4.3 «Permessi»: «Chiedere di nuovo, cambiare referente: chi può già
 * usare «Chiedi al referente» su quello use case»).
 *
 * - Chi: chi rivede il portafoglio del workspace (`canEditNeeds`, riletto adesso e di nuovo dal servizio), con «Chiedi al
 *   referente» acceso per il workspace, e il caso aperto con il predicato (`openUcCase`). Mai «Solo questo use case»:
 *   `requireWorkspaceAccess` senza opzioni. Chi chiede ha l'e-mail verificata (le risposte all'e-mail arrivano a lei).
 * - Che cosa: (B6b) dopo l'avvio della realizzazione la scheda non sceglie più il referente: lo si sceglie qui, dallo stesso
 *   elenco di «Chiedi al referente» (anche chi segue solo un corso), letto quando il selettore si apre
 *   (`listMeasurePeopleAction`). La prima volta il mese che aspetta va alla persona scelta; «Chiedi di nuovo» riprende un mese
 *   senza risposta (o «Non so») con la persona di adesso o un'altra (`askMeasureAction`). Dentro la sua richiesta viva, se
 *   c'è; altrimenti una richiesta nuova con la sola misura. Da lì è il referente della misura. L'e-mail parte dopo la
 *   risposta (`scheduleReferentDispatch`).
 */
import { revalidatePath } from "next/cache";
import { requireWorkspaceAccess } from "@/lib/auth/require-workspace";
import { findUseCaseOfCase } from "@/lib/db/queries/use-case-factory";
import { viewerFromSession } from "@/lib/db/queries/use-case-hub";
import { askMeasureFromPicker, loadMeasurePicker } from "@/lib/db/queries/use-case-misura-referente";
import { scheduleReferentDispatch } from "@/lib/db/queries/use-case-referent-public";
import { abilitiesForUseCase } from "@/lib/use-cases/permissions";
import { referentAskEnabled } from "@/lib/use-cases/referent/availability";
import type { MeasurePicker } from "@/lib/use-cases/misura/picker";
import { MEASURE_TEXT, fillMeasureText } from "@/lib/use-cases/misura/text";
import type { MonthCode } from "@/lib/use-cases/valore/contract";
import { MEASURE_MONTH_RE } from "@/lib/use-cases/valore/vocab";
import type { WriteContext } from "@/lib/use-cases/service";
import { openUcCase } from "./uc-action-context";

const PROJECT_PATH = "/(dashboard)/dashboard/[workspaceId]/casi-duso/[caseId]/costruzione";
const R = MEASURE_TEXT.refusals;

/** Come i risultati delle azioni dei casi, con i campi della persona nuova (nome, email) quando il rifiuto è su di loro. */
export type MeasureActionResult<T> = { ok: true; data: T; message?: string } | { ok: false; code: string; message: string; fieldErrors?: Record<string, string> };

type Opened = { ok: true; ctx: WriteContext; useCaseId: string; session: Awaited<ReturnType<typeof requireWorkspaceAccess>>["session"] } | { ok: false; result: MeasureActionResult<never> };

/** Le porte comuni: chi può chiedere al referente, la funzione accesa, il caso aperto, lo use case del caso. */
async function openForMeasure(workspaceId: string, caseId: string): Promise<Opened> {
  const { session, access } = await requireWorkspaceAccess(workspaceId);
  const viewer = viewerFromSession(session.user, access.role);
  if (!abilitiesForUseCase(viewer).canEditNeeds) return { ok: false, result: { ok: false, code: "permesso_mancante", message: R.permesso_mancante } };
  if (!referentAskEnabled(workspaceId, process.env)) return { ok: false, result: { ok: false, code: "funzione_spenta", message: R.funzione_spenta } };
  const opened = await openUcCase({ session, access, workspaceId, caseId, write: false });
  if (!opened.ok) return { ok: false, result: opened.result };
  const useCase = await findUseCaseOfCase(opened.value.executor, workspaceId, opened.value.ctx.caseId);
  if (!useCase) return { ok: false, result: { ok: false, code: "non_disponibile", message: R.non_disponibile } };
  return {
    ok: true,
    session,
    useCaseId: useCase.useCaseId,
    // Ruolo e «Lateral Space» li rilegge il servizio (`referentWriter`): qui non danno permessi.
    ctx: { workspaceId, actor: { userId: session.user.id, role: access.role, isLateralSpace: viewer.isLateralSpace, kind: "persona" }, channel: "pagina" },
  };
}

/** (B6b) Le persone del selettore, quando si apre: lo stesso elenco di «Chiedi al referente», il referente della misura di adesso. */
export async function listMeasurePeopleAction(workspaceId: string, caseId: string): Promise<MeasureActionResult<MeasurePicker>> {
  const o = await openForMeasure(workspaceId, caseId);
  if (!o.ok) return o.result;
  const user = o.session.user;
  const viewer = viewerFromSession(user, o.ctx.actor.role);
  const read = await loadMeasurePicker({
    ctx: o.ctx,
    useCaseId: o.useCaseId,
    viewer,
    session: { id: user.id, name: user.name ?? null, email: user.email ?? "", emailVerified: user.emailVerified === true },
  });
  return read.ok ? { ok: true, data: read.value } : read;
}

/**
 * (B6b) La misura del mese `month` (`AAAA-MM`) alla persona scelta (`contact`, come «A chi»): la prima volta (`again`
 * falso: il mese che aspetta un referente) o «Chiedi di nuovo» (un mese senza risposta o «Non so»).
 */
export async function askMeasureAction(workspaceId: string, caseId: string, input: { month: string; contact: unknown; again: boolean }): Promise<MeasureActionResult<{ requestId: string }>> {
  if (!input || typeof input !== "object" || typeof input.month !== "string" || !MEASURE_MONTH_RE.test(input.month)) return { ok: false, code: "niente_da_chiedere", message: R.niente_da_chiedere };
  const o = await openForMeasure(workspaceId, caseId);
  if (!o.ok) return o.result;
  const result = await askMeasureFromPicker({
    ctx: o.ctx,
    useCaseId: o.useCaseId,
    month: input.month as MonthCode,
    choice: input.contact,
    mode: input.again === true ? "di_nuovo" : "prima",
    requester: { name: o.session.user.name ?? null, emailVerified: o.session.user.emailVerified === true },
  });
  if (!result.ok) return result;
  scheduleReferentDispatch(result.value.requestId);
  revalidatePath(PROJECT_PATH, "page");
  return { ok: true, data: { requestId: result.value.requestId }, message: fillMeasureText(MEASURE_TEXT.panel.askedTo, { Nome: result.value.contactName }) };
}
