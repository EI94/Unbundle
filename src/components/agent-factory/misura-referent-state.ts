/**
 * (8.3b, B6b) Il selettore del referente della misura in «Misura del mese»: la bozza, le righe, i controlli prima dell'invio
 * e il contenuto dell'action. Modulo puro, senza React: lo prova `misura-section.test.ts`.
 *
 * L'elenco è quello di «Chiedi al referente» (`AskPeopleStep`, con i referenti, le persone del workspace e «Una persona
 * nuova»), con i suoi aiuti (`ask-dialog-state.ts`): qui solo quello che cambia per la misura. Nessun conteggio né
 * ordinamento per persona: le persone restano nell'ordine del server.
 */
import type { ReferentContactOption, SendReferentRequestInput } from "../../lib/use-cases/referent/contract.ts";
import { REFERENT_ASSIGN_TEXT, REFERENT_ERROR_MESSAGES } from "../../lib/use-cases/referent/labels.ts";
import { MEASURE_TEXT, fillMeasureText } from "../../lib/use-cases/misura/text.ts";
import type { MeasurePicker } from "../../lib/use-cases/misura/picker.ts";
import type { MonthCode } from "../../lib/use-cases/valore/contract.ts";
import { NEW_CONTACT, chosenContact, chosenMember, contactRowLine, memberIdOf, type AskDraft } from "../use-cases/detail/referent/ask-dialog-state.ts";

const P = MEASURE_TEXT.picker;
const lower = (id: string) => id.toLowerCase();

/** La persona scelta e i campi di «Una persona nuova». */
export type MeasureDraft = Pick<AskDraft, "choice" | "name" | "email" | "role">;

/** Che cosa apre il selettore: la prima richiesta del mese che aspetta, o «Chiedi di nuovo» su un mese. */
export interface MeasureDialogMode {
  again: boolean;
  month: MonthCode;
  /** «marzo». */
  monthLabel: string;
}

/** Il titolo: «Indica il referente» la prima volta, «Chiedi di nuovo» dopo. */
export function measureTitle(mode: Pick<MeasureDialogMode, "again">): string {
  return mode.again ? P.titleAgain : P.titleFirst;
}

/** La riga sotto il titolo: che cosa riceve la persona, e che i mesi dopo vanno a lei. */
export function measureLead(mode: Pick<MeasureDialogMode, "monthLabel">): string {
  return fillMeasureText(P.lead, { mese: mode.monthLabel });
}

/** La bozza di partenza: in «Chiedi di nuovo» il referente della misura di adesso, se si può scegliere; se no nessuno. */
export function initialMeasureDraft(picker: Pick<MeasurePicker, "contacts" | "referentContactId">, mode: Pick<MeasureDialogMode, "again">): MeasureDraft {
  const current = mode.again && picker.referentContactId ? picker.contacts.find((c) => lower(c.id) === lower(picker.referentContactId!)) : undefined;
  return { choice: current?.selectable ? lower(current.id) : null, name: "", email: "", role: "" };
}

/** La riga grigia di un referente: quella della scheda, con «(è il referente)» per il referente della misura di adesso. */
export function measureRowLine(option: ReferentContactOption, picker: Pick<MeasurePicker, "referentContactId">): string | null {
  const base = contactRowLine(option);
  const current = picker.referentContactId !== null && lower(option.id) === lower(picker.referentContactId);
  return [base, current ? REFERENT_ASSIGN_TEXT.isReferent : null].filter((part): part is string => Boolean(part)).join(" ") || null;
}

/** Il nome della persona scelta, per «Chiedi a {Nome}»; null senza una persona (o con una persona nuova senza nome). */
export function measureChosenName(draft: MeasureDraft, picker: Pick<MeasurePicker, "contacts" | "members">): string | null {
  if (draft.choice === NEW_CONTACT) return draft.name.trim() || null;
  return chosenMember(picker, draft)?.displayName ?? chosenContact(picker, draft)?.displayName ?? null;
}

/** «Chiedi a {Nome}», oppure «Chiedi la misura». */
export function measureSendLabel(name: string | null): string {
  return name ? fillMeasureText(P.send, { Nome: name }) : P.sendNobody;
}

/** I controlli prima dell'invio, con i testi del server: il server rifà tutto. Chiavi: `contact`, `displayName`, `email`. */
export function measureDraftErrors(draft: MeasureDraft, picker: Pick<MeasurePicker, "contacts" | "members" | "limits">): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!draft.choice) errors.contact = P.whoMissing;
  else if (memberIdOf(draft.choice)) {
    if (!chosenMember(picker, draft)) errors.contact = REFERENT_ERROR_MESSAGES.persona_non_disponibile;
  } else if (draft.choice === NEW_CONTACT) {
    const name = draft.name.trim();
    if (name.length < picker.limits.contactNameMin || name.length > picker.limits.contactNameMax) errors.displayName = REFERENT_ERROR_MESSAGES.dati_non_validi;
    if (!draft.email.trim()) errors.email = REFERENT_ERROR_MESSAGES.email_mancante;
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) errors.email = REFERENT_ERROR_MESSAGES.email_non_valida;
  } else {
    const contact = chosenContact(picker, draft);
    if (!contact) errors.contact = REFERENT_ERROR_MESSAGES.referente_non_valido;
    else if (!contact.selectable) {
      errors.contact =
        contact.reason === "sei_tu" ? MEASURE_TEXT.refusals.referente_sei_tu : contact.reason === "senza_email" ? REFERENT_ERROR_MESSAGES.email_mancante_esistente : REFERENT_ERROR_MESSAGES.referente_non_valido;
    }
  }
  return errors;
}

/** La persona per `askMeasureAction`, nella forma di «A chi»: un referente, una persona del workspace, una persona nuova. */
export function measureChoicePayload(draft: MeasureDraft): SendReferentRequestInput["contact"] {
  const memberId = memberIdOf(draft.choice);
  if (draft.choice === NEW_CONTACT) return { kind: "nuovo", displayName: draft.name.trim(), email: draft.email.trim(), roleLabel: draft.role.trim() || null };
  if (memberId) return { kind: "membro", userId: memberId };
  return { kind: "esistente", contactId: draft.choice ?? "" };
}
