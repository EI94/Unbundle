/**
 * (8.3b, B6b) Il selettore del referente della misura in «Misura del mese»: chi conferma la misura del mese dopo la
 * realizzazione, quando la scheda non sceglie più il referente (`eligibleForReferent`).
 *
 * - L'elenco è quello di «Chiedi al referente» della scheda, letto con i suoi stessi caricatori: i referenti del workspace
 *   (`loadUseCaseReferentPanel`, con i loro motivi: senza email, di Lateral Space, chi costruisce i casi, «(sei tu)»), le
 *   persone del workspace con chi segue solo un corso (`listReferentPickerPeople`) e «Una persona nuova». Le regole della
 *   scelta sono quelle di «A chi» (`resolveReferentChoice`).
 * - Una cosa sola cambia: un referente con una richiesta viva su questo use case («(richiesta già aperta)» nella scheda) qui
 *   si sceglie, perché la misura entra in quella richiesta (un link solo).
 * - Chi sceglie: chi può già usare «Chiedi al referente» su quello use case (`canEditNeeds`), con l'e-mail verificata.
 *
 * Modulo puro: solo tipi del referente.
 */
import type { ReferentContactOption, ReferentGate, ReferentMemberOption, UseCaseReferentPanel } from "../referent/contract.ts";

/** Quello che il selettore legge quando si apre. */
export interface MeasurePicker {
  /** I referenti del workspace, nell'ordine del pannello della scheda, già con la regola della misura. */
  contacts: ReferentContactOption[];
  /** Le persone del workspace (anche chi segue solo un corso), mai chi guarda né Lateral Space. */
  members: ReferentMemberOption[];
  /** Le persone del workspace non si sono lette adesso: l'elenco ha i referenti e «Una persona nuova». */
  membersFailed: boolean;
  /** I motivi che fermano l'invio (l'ok ai sub-responsabili, le e-mail, l'e-mail verificata di chi chiede), nell'ordine. */
  gates: ReferentGate[];
  limits: UseCaseReferentPanel["limits"];
  /** Il referente della misura di adesso (il contatto), oppure null. */
  referentContactId: string | null;
}

/** I referenti per la misura: chi ha una richiesta viva su questo use case si sceglie (la misura entra lì). */
export function measureContactOptions(contacts: readonly ReferentContactOption[]): ReferentContactOption[] {
  return contacts.map((option) => (option.reason === "richiesta_aperta" ? { ...option, selectable: true, reason: null } : option));
}

/** I motivi che fermano l'invio, senza «nessuna domanda» (la misura non ha domande). */
export function measureGates(gates: readonly ReferentGate[]): ReferentGate[] {
  return gates.filter((gate) => gate.code !== "nessuna_domanda");
}
