import "server-only";
import { getAppUcExecutor } from "@/lib/db/uc-executor";
import { workspaceBuilderEmails } from "@/lib/db/queries/use-case-builders";
import { askMeasure, askMeasureAgain, measureAskGates, measureMonthToAsk, measureRefusalMessage, readMeasureReferent, type MeasureAskMode } from "@/lib/db/queries/use-case-misura";
import { isUuid, lsDomainsOf, readLsMemberEmails, referentBatch, referentWriter, type Env, type ReferentFailure } from "@/lib/db/queries/use-case-referent-base";
import { listReferentPickerPeople, loadUseCaseReferentPanel, parseReferentChoice, resolveReferentChoice } from "@/lib/db/queries/use-case-referents";
import { contactInsertSql } from "@/lib/uc/sql/request-commands";
import { MEASURE_TEXT } from "@/lib/use-cases/misura/text";
import { measureContactOptions, measureGates, type MeasurePicker } from "@/lib/use-cases/misura/picker";
import { linkNewContactUserSql } from "@/lib/use-cases/referent/people";
import { abilitiesForUseCase, type UseCaseViewer } from "@/lib/use-cases/permissions";
import type { WriteContext } from "@/lib/use-cases/service";
import type { MonthCode } from "@/lib/use-cases/valore/contract";

/**
 * (8.3b, B6b) Il referente della misura dopo la realizzazione, scelto in «Misura del mese» (RILASCIO-8.3-SPEC.md §4.3
 * «Permessi»: «Chiedere di nuovo, cambiare referente: chi può già usare «Chiedi al referente» su quello use case»).
 *
 * - **L'elenco** è quello di «Chiedi al referente» della scheda, con i suoi caricatori: i referenti dal pannello della scheda
 *   (`loadUseCaseReferentPanel`, senza le esigenze: qui non servono) e le persone del workspace, anche chi segue solo un
 *   corso (`listReferentPickerPeople`); in più il referente della misura di adesso (`readMeasureReferent`).
 * - **La scelta** passa dalle regole di «A chi» (`resolveReferentChoice`): un referente attivo con l'email, mai di Lateral
 *   Space né chi costruisce i casi del cliente, mai chi chiede; una persona del workspace diventa (o ritrova) il suo
 *   referente; una persona nuova ne crea uno, collegato al suo account se è del workspace.
 * - **La richiesta** è quella della misura (`askMeasure` la prima volta, `askMeasureAgain` di nuovo), con le porte di
 *   «Chiedi al referente» e l'e-mail verificata di chi chiede: da lì quella persona è il referente della misura e i mesi dopo
 *   vanno a lei. Un referente nuovo si scrive prima della richiesta, dopo le porte e dopo aver visto che c'è qualcosa da
 *   chiedere; se la richiesta poi non parte (una corsa), il referente resta fra quelli del workspace.
 * - Chi sceglie: chi rivede il portafoglio (`canEditNeeds`, riletto qui da `referentWriter`), con «Chiedi al referente»
 *   acceso per il workspace.
 */

/** Un rifiuto per la dashboard: il codice, il testo (quello della misura quando c'è) e i campi della persona nuova. */
export type MeasurePickerFailure = { ok: false; code: string; message: string; fieldErrors?: Record<string, string> };

const NO_NEEDS = Object.freeze({ requirements: [], steps: [], linkable: [] });

/** Da un rifiuto del referente a quello della misura: i testi che parlano della scheda hanno quello della misura. */
function measureFailure(f: Pick<ReferentFailure, "error" | "message" | "fieldErrors">): MeasurePickerFailure {
  const message = measureRefusalMessage(f.error, f.message);
  const fieldErrors = f.fieldErrors ? Object.fromEntries(Object.entries(f.fieldErrors).map(([k, v]) => [k, f.error === "referente_sei_tu" ? message : v])) : undefined;
  return fieldErrors && Object.keys(fieldErrors).length ? { ok: false, code: f.error, message, fieldErrors } : { ok: false, code: f.error, message };
}

const refused = (code: string, message?: string): MeasurePickerFailure => ({ ok: false, code, message: measureRefusalMessage(code, message ?? MEASURE_TEXT.refusals.non_disponibile) });

/**
 * Il selettore, quando si apre: i referenti e le persone del workspace di «Chiedi al referente», i motivi che fermano l'invio
 * e il referente della misura di adesso. Solo a chi può chiedere al referente su quello use case.
 */
export async function loadMeasurePicker(i: {
  ctx: WriteContext;
  useCaseId: string;
  viewer: UseCaseViewer;
  session: { id: string; name: string | null; email: string; emailVerified: boolean };
  env?: Env;
}): Promise<{ ok: true; value: MeasurePicker } | MeasurePickerFailure> {
  const env = i.env ?? process.env;
  const writer = await referentWriter(i.ctx, env);
  if (!writer.ok) return measureFailure(writer);
  if (!isUuid(i.useCaseId)) return refused("non_disponibile");
  // Come la scheda: il pannello dei referenti solo a chi vede «Cosa serve» (chi può chiedere lo vede sempre).
  const abilities = abilitiesForUseCase(i.viewer);
  const panel = abilities.canSeeNeeds
    ? await loadUseCaseReferentPanel({
        workspaceId: i.ctx.workspaceId,
        useCaseId: i.useCaseId,
        viewer: i.viewer,
        session: i.session,
        role: i.ctx.actor.role,
        needs: NO_NEEDS,
        eligible: false,
        env,
      })
    : null;
  if (!panel || !panel.canAsk) return refused("permesso_mancante");
  if (!panel.available) return refused("non_disponibile");
  const people = await listReferentPickerPeople(i.ctx, i.useCaseId, env);
  const referentContactId = await readMeasureReferent(await getAppUcExecutor(), { workspaceId: i.ctx.workspaceId, useCaseId: i.useCaseId });
  return {
    ok: true,
    value: {
      contacts: measureContactOptions(panel.contacts),
      members: people.ok ? people.value.members : [],
      membersFailed: !people.ok,
      gates: measureGates(panel.gates),
      limits: panel.limits,
      referentContactId,
    },
  };
}

/**
 * La misura del mese `month` alla persona scelta nel selettore (`choice`: `esistente`, `membro`, `nuovo`, come «A chi»): la
 * prima volta (`prima`) o di nuovo (`di_nuovo`). Da lì quella persona è il referente della misura.
 */
export async function askMeasureFromPicker(i: {
  ctx: WriteContext;
  useCaseId: string;
  month: MonthCode;
  choice: unknown;
  mode: MeasureAskMode;
  requester: { name: string | null; emailVerified: boolean };
  env?: Env;
  now?: Date;
}): Promise<{ ok: true; value: { requestId: string; contactName: string } } | MeasurePickerFailure> {
  const env = i.env ?? process.env;
  const now = i.now ?? new Date();
  const writer = await referentWriter(i.ctx, env);
  if (!writer.ok) return measureFailure(writer);
  if (!isUuid(i.useCaseId)) return refused("non_disponibile");
  const choice = parseReferentChoice(i.choice);
  if (!choice) return refused("referente_non_valido");
  const executor = await getAppUcExecutor();
  const target = { workspaceId: i.ctx.workspaceId.toLowerCase(), useCaseId: i.useCaseId.toLowerCase() };
  const actor = { userId: writer.userId, requesterName: i.requester.name, emailVerified: i.requester.emailVerified };
  // Prima di scrivere un referente nuovo: c'è qualcosa da chiedere e niente ferma l'invio.
  const toAsk = await measureMonthToAsk(executor, target, i.month, i.mode);
  if (!toAsk.ok) return refused(toAsk.code, toAsk.message);
  const gates = await measureAskGates(executor, target.workspaceId, actor, env);
  if (!gates.ok) return refused(gates.code, gates.message);
  const lsDomains = lsDomainsOf(env);
  const [lsMembers, builders] = await Promise.all([readLsMemberEmails(executor, target.workspaceId), workspaceBuilderEmails(executor, target.workspaceId)]);
  let contact: { contactId: string; contactName: string } | null = null;
  for (let attempt = 0; attempt < 2 && contact === null; attempt++) {
    const chosen = await resolveReferentChoice(executor, { workspaceId: target.workspaceId, writerUserId: writer.userId, contact: choice, lsDomains, lsMembers, builders });
    if (!chosen.ok) return measureFailure(chosen);
    const fresh = chosen.value.newContact;
    if (fresh) {
      const created = await referentBatch(executor, [
        contactInsertSql({ id: fresh.id, workspaceId: target.workspaceId, draft: fresh.draft, createdByUserId: writer.userId }),
        ...(fresh.userId ? [linkNewContactUserSql(target.workspaceId, fresh.id, fresh.userId)] : []),
      ]);
      // (Corsa) Un'altra persona ha appena creato il referente con la stessa email: il secondo giro lo ritrova e usa quello.
      if (!created.ok && created.error === "email_in_uso" && attempt === 0) continue;
      if (!created.ok) return measureFailure(created);
    }
    contact = { contactId: chosen.value.contactId, contactName: chosen.value.contactName };
  }
  if (!contact) return refused("riprova");
  const input = { month: i.month, contactId: contact.contactId };
  const asked = i.mode === "prima" ? await askMeasure(executor, target, actor, input, now, env) : await askMeasureAgain(executor, target, actor, input, now, env);
  if (!asked.ok) return refused(asked.code, asked.message);
  return { ok: true, value: { requestId: asked.value.requestId, contactName: contact.contactName } };
}
