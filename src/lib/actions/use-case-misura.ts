"use server";

/**
 * (Rilascio 8.3b, B2) «Chiedi di nuovo» la misura del mese, da «Esercizio» › «Misura del mese» nel progetto dell'agente
 * (RILASCIO-8.3-SPEC.md §4.3 «Permessi»: «Chiedere di nuovo, cambiare referente: chi può già usare «Chiedi al referente» su
 * quello use case»).
 *
 * - Chi: chi rivede il portafoglio del workspace (`canEditNeeds`, riletto adesso), con «Chiedi al referente» acceso per il
 *   workspace, e il caso aperto con il predicato (`openUcCase`). Mai «Solo questo use case»: `requireWorkspaceAccess` senza
 *   opzioni.
 * - Che cosa: un mese senza una risposta che conta («senza risposta» o «Non so») torna da chiedere, al referente dello use
 *   case (per cambiarlo: il blocco «Referente» della scheda). Dentro la sua richiesta viva, se c'è; altrimenti una richiesta
 *   nuova con la sola misura. L'e-mail parte dopo la risposta (`scheduleReferentDispatch`).
 */
import { revalidatePath } from "next/cache";
import { requireWorkspaceAccess } from "@/lib/auth/require-workspace";
import { findUseCaseOfCase } from "@/lib/db/queries/use-case-factory";
import { viewerFromSession } from "@/lib/db/queries/use-case-hub";
import { askMeasureAgain } from "@/lib/db/queries/use-case-misura";
import { scheduleReferentDispatch } from "@/lib/db/queries/use-case-referent-public";
import { abilitiesForUseCase } from "@/lib/use-cases/permissions";
import { referentAskEnabled } from "@/lib/use-cases/referent/availability";
import { MEASURE_TEXT } from "@/lib/use-cases/misura/text";
import type { MonthCode } from "@/lib/use-cases/valore/contract";
import { MEASURE_MONTH_RE } from "@/lib/use-cases/valore/vocab";
import { fromResult, openUcCase, ucFailure, type UcActionResult } from "./uc-action-context";

const PROJECT_PATH = "/(dashboard)/dashboard/[workspaceId]/casi-duso/[caseId]/costruzione";
const R = MEASURE_TEXT.refusals;

/** «Chiedi di nuovo» per il mese `month` (`AAAA-MM`) dello use case del caso. */
export async function askMeasureAgainAction(workspaceId: string, caseId: string, month: string): Promise<UcActionResult<{ requestId: string }>> {
  const { session, access } = await requireWorkspaceAccess(workspaceId);
  if (!abilitiesForUseCase(viewerFromSession(session.user, access.role)).canEditNeeds) return ucFailure("permesso_mancante", R.permesso_mancante);
  if (!referentAskEnabled(workspaceId, process.env)) return ucFailure("funzione_spenta", R.funzione_spenta);
  if (typeof month !== "string" || !MEASURE_MONTH_RE.test(month)) return ucFailure("niente_da_chiedere", R.niente_da_chiedere);
  const opened = await openUcCase({ session, access, workspaceId, caseId, write: false });
  if (!opened.ok) return opened.result;
  const o = opened.value;
  const useCase = await findUseCaseOfCase(o.executor, workspaceId, o.ctx.caseId);
  if (!useCase) return ucFailure("non_disponibile", R.non_disponibile);
  const result = await askMeasureAgain(
    o.executor,
    { workspaceId, useCaseId: useCase.useCaseId },
    { userId: session.user.id, requesterName: session.user.name ?? null },
    { month: month as MonthCode, contactId: null },
    new Date(),
  );
  if (result.ok) {
    scheduleReferentDispatch(result.value.requestId);
    revalidatePath(PROJECT_PATH, "page");
  }
  return fromResult(result, (v) => ({ requestId: v.requestId }), result.ok ? MEASURE_TEXT.panel.asked : undefined);
}
