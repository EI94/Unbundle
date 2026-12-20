// «Esercizio» › «Misura del mese» resa in HTML (rilascio 8.3b, B2; le correzioni B6b): senza referente della misura la riga e
// «Indica il referente» bordato; «Chiedi di nuovo» bordato; il selettore con l'elenco di «Chiedi al referente» (i referenti,
// le persone del workspace, anche chi segue solo un corso, «Una persona nuova») e un solo pulsante pieno, «Chiedi a {Nome}»;
// con un motivo che ferma l'invio solo «Chiudi». Azioni e router finti; dati inventati.
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installAppModules } from "../../lib/ai/claude-test-kit.ts";
import { REFERENT_LIMITS, type ReferentContactOption, type ReferentGate, type ReferentMemberOption } from "../../lib/use-cases/referent/contract.ts";
import { REFERENT_ERROR_MESSAGES, REFERENT_UI_TEXT } from "../../lib/use-cases/referent/labels.ts";
import { MEASURE_TEXT } from "../../lib/use-cases/misura/text.ts";
import type { MeasurePicker } from "../../lib/use-cases/misura/picker.ts";
import { measureContactOptions } from "../../lib/use-cases/misura/picker.ts";
import type { MeasurePanelView } from "../../lib/use-cases/misura/view.ts";
import { findHubForbiddenIn } from "../../lib/use-cases/copy-guard.ts";
import { NEW_CONTACT, memberValue } from "../use-cases/detail/referent/ask-dialog-state.ts";
import { enableTsxImports } from "../use-cases/detail/referent/tsx-test-loader.ts";
import { initialMeasureDraft, measureChoicePayload, measureChosenName, measureDraftErrors, measureLead, measureRowLine, measureSendLabel, measureTitle } from "./misura-referent-state.ts";

const stubAction = (name: string) => `export async function ${name}() { return { ok: false, code: "permesso_mancante", message: "no" }; }`;
await installAppModules({
  "next/navigation": `export function useRouter() { return { push() {}, refresh() {}, replace() {} }; }
    export function usePathname() { return "/"; }
    export function useSearchParams() { return new URLSearchParams(); }`,
  sonner: `export const toast = Object.assign(() => {}, { success() {}, error() {} });`,
  "@/lib/actions/use-case-misura": ["listMeasurePeopleAction", "askMeasureAction"].map(stubAction).join("\n"),
});
await enableTsxImports();
const { MeasureSection } = await import("./misura-section.tsx");
const { MeasureReferentForm } = await import("./misura-referent-dialog.tsx");

const WS = "0b5e0000-0000-4000-8000-000000000001";
const CASE = "0b5e0000-0000-4000-8000-000000000201";
const readable = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
/** I controlli pieni (`[data-slot=button].bg-primary`), con il loro testo. */
function filled(html: string): string[] {
  return [...html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)]
    .filter(([, , attrs]) => /\sdata-slot="button"/.test(attrs) && (/\sclass="([^"]*)"/.exec(attrs)?.[1].split(/\s+/) ?? []).includes("bg-primary"))
    .map(([, , , body]) => readable(body.replace(/<[^>]+>/g, "")).trim());
}
/** I testi che si leggono, a pezzi (per le parole ritirate dalla dashboard). */
const visible = (html: string) =>
  html
    .replace(/<span [^>]*class="sr-only"[^>]*>[\s\S]*?<\/span>/g, " ")
    .split(/<[^>]+>/)
    .map((p) => p.trim())
    .filter(Boolean);
const buttonTexts = (html: string) => [...html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map(([, body]) => readable(body.replace(/<[^>]+>/g, "")).trim());

function contact(over: Partial<ReferentContactOption> & { id: string; displayName: string }): ReferentContactOption {
  return { roleLabel: null, emailMasked: null, selectable: true, reason: null, team: false, hasOtherRequests: false, ...over };
}
const DARIO = contact({ id: "aaaaaaaa-0000-4000-8000-000000000001", displayName: "Dario Esempio", roleLabel: "Amministrazione", emailMasked: "d•••@cliente.test" });
const GEMMA = contact({ id: "aaaaaaaa-0000-4000-8000-000000000002", displayName: "Gemma Esempio", emailMasked: "g•••@cliente.test", selectable: false, reason: "richiesta_aperta" });
const ME = contact({ id: "aaaaaaaa-0000-4000-8000-000000000003", displayName: "Rita Revisora", emailMasked: "r•••@cliente.test", selectable: false, reason: "sei_tu", team: true });
const LS = contact({ id: "aaaaaaaa-0000-4000-8000-000000000004", displayName: "Sviluppo Prova", emailMasked: "s•••@ls.test", selectable: false, reason: "lateral_space" });
const LIA: ReferentMemberOption = { userId: "cccccccc-0000-4000-8000-000000000001", displayName: "Lia Corsista", emailMasked: "l•••@cliente.test", team: false };
const PICKER: MeasurePicker = {
  contacts: measureContactOptions([DARIO, GEMMA, ME, LS]),
  members: [LIA],
  membersFailed: false,
  gates: [],
  limits: REFERENT_LIMITS,
  referentContactId: DARIO.id,
};
const IDS = { heading: "chi", error: "chi-errore", name: "nome", email: "email", role: "ruolo" };
const AGAIN = { again: true, month: "2027-02" as const, monthLabel: "febbraio" };
const FIRST = { again: false, month: "2027-03" as const, monthLabel: "marzo" };

function renderForm(over: Partial<Parameters<typeof MeasureReferentForm>[0]> = {}) {
  const props = {
    formId: "misura-form",
    ids: IDS,
    picker: { state: "ready" as const, value: PICKER },
    draft: initialMeasureDraft(PICKER, AGAIN),
    errors: {},
    formError: null,
    sending: false,
    onChoice() {},
    onField() {},
    onSubmit() {},
    onClose() {},
    ...over,
  };
  return readable(renderToStaticMarkup(createElement(MeasureReferentForm, props)));
}

function renderSection(view: MeasurePanelView) {
  return readable(renderToStaticMarkup(createElement(MeasureSection, { workspaceId: WS, caseId: CASE, view })));
}

const month = (m: string, text: string, canAskAgain: boolean) => ({ month: m as "2027-03", monthLabel: "marzo", text, status: "proposta" as const, hours: null, valueEur: null, confirmedOn: null, canAskAgain });

test("la sezione senza referente: la riga e «Indica il referente» bordato; «Chiedi di nuovo» bordato; mai un pulsante pieno", () => {
  const html = renderSection({ title: "Misura del mese", months: [month("2027-03", "Marzo: aspetta la risposta", false), month("2027-02", "Febbraio: senza risposta", true)], noReferent: MEASURE_TEXT.panel.noReferent, firstAsk: { month: "2027-03", monthLabel: "marzo" } });
  assert.match(html, /Nessun referente per la misura\./);
  assert.deepEqual(buttonTexts(html), ["Chiedi di nuovo", "Indica il referente"]);
  assert.deepEqual(filled(html), [], "il pulsante pieno sta nella finestra, mai nella pagina");
  assert.doesNotMatch(html, /dalla scheda/);
  assert.deepEqual(findHubForbiddenIn(visible(html), "area"), []);
  // A chi non può chiedere (niente `firstAsk`): solo la riga.
  const plain = renderSection({ title: "Misura del mese", months: [month("2027-03", "Marzo: aspetta la risposta", false)], noReferent: MEASURE_TEXT.panel.noReferent, firstAsk: null });
  assert.deepEqual(buttonTexts(plain), []);
  assert.match(plain, /Nessun referente per la misura\./);
});

test("il selettore: l'elenco di «Chiedi al referente», anche chi segue solo un corso; il referente di adesso già scelto in «Chiedi di nuovo»", () => {
  const html = renderForm();
  for (const name of ["Dario Esempio", "Gemma Esempio", "Rita Revisora", "Sviluppo Prova", "Lia Corsista", REFERENT_UI_TEXT.askDialog.newPerson]) assert.ok(html.includes(name), name);
  assert.ok(html.includes(MEASURE_TEXT.picker.heading));
  assert.ok(html.includes(REFERENT_UI_TEXT.askDialog.contactsGroup) && html.includes(REFERENT_UI_TEXT.askDialog.membersGroup), "i due gruppi");
  // Il referente della misura di adesso: «(è il referente)», già scelto; chi guarda e Lateral Space non si scelgono.
  assert.match(html, /Amministrazione · d•••@cliente\.test \(è il referente\)/);
  assert.match(html, /\(sei tu\)/);
  assert.match(html, /\(di Lateral Space\)/);
  assert.ok(html.includes(MEASURE_TEXT.refusals.referente_sei_tu), "il suggerimento di chi è nell'elenco: dove si conferma la misura");
  assert.deepEqual(filled(html), ["Chiedi a Dario Esempio"], "un solo pulsante pieno");
  assert.deepEqual(buttonTexts(html).filter((t) => t === "Annulla"), ["Annulla"]);
  assert.doesNotMatch(html, /\b(learner|corso|formazione|partecipant)/i, "niente che distingua chi segue un corso");
  assert.deepEqual(findHubForbiddenIn(visible(html), "area"), []);
});

test("il selettore con un motivo che ferma l'invio: la riga del motivo e solo «Chiudi»; mentre legge, solo «Chiudi»", () => {
  const gate: ReferentGate = { code: "email_non_verificata", message: REFERENT_ERROR_MESSAGES.email_non_verificata };
  const html = renderForm({ picker: { state: "ready", value: { ...PICKER, gates: [gate] } } });
  assert.ok(html.includes(REFERENT_ERROR_MESSAGES.email_non_verificata));
  assert.deepEqual(filled(html), []);
  assert.deepEqual(buttonTexts(html).filter((t) => t === "Chiudi" || t === "Annulla"), ["Chiudi"]);
  const loading = renderForm({ picker: { state: "loading" } });
  assert.ok(loading.includes(MEASURE_TEXT.picker.loading));
  assert.deepEqual(filled(loading), []);
});

test("la bozza: la prima volta nessuno, di nuovo il referente; i controlli; il contenuto dell'action come «A chi»", () => {
  assert.equal(initialMeasureDraft(PICKER, FIRST).choice, null);
  assert.equal(initialMeasureDraft(PICKER, AGAIN).choice, DARIO.id);
  assert.equal(initialMeasureDraft({ ...PICKER, referentContactId: ME.id }, AGAIN).choice, null, "un referente che non si sceglie non parte scelto");
  // Chi ha una richiesta viva qui si sceglie: la misura entra in quella richiesta.
  const gemma = PICKER.contacts.find((c) => c.id === GEMMA.id)!;
  assert.deepEqual([gemma.selectable, gemma.reason], [true, null]);
  assert.equal(measureRowLine(gemma, PICKER), "g•••@cliente.test", "niente «(richiesta già aperta)»");
  assert.equal(measureTitle(AGAIN), "Chiedi di nuovo");
  assert.equal(measureTitle(FIRST), "Indica il referente");
  assert.equal(measureLead(FIRST), "Riceve il link per confermare la misura di marzo. Anche i mesi dopo vanno a questa persona.");
  const draft = (choice: string | null, over: Partial<{ name: string; email: string }> = {}) => ({ choice, name: "", email: "", role: "", ...over });
  assert.deepEqual(measureDraftErrors(draft(null), PICKER), { contact: MEASURE_TEXT.picker.whoMissing });
  assert.deepEqual(measureDraftErrors(draft(ME.id), PICKER), { contact: MEASURE_TEXT.refusals.referente_sei_tu });
  assert.deepEqual(measureDraftErrors(draft(LS.id), PICKER), { contact: REFERENT_ERROR_MESSAGES.referente_non_valido });
  assert.deepEqual(measureDraftErrors(draft(memberValue(LIA.userId)), PICKER), {});
  assert.deepEqual(measureDraftErrors(draft(NEW_CONTACT, { name: "N", email: "nora@" }), PICKER), { displayName: REFERENT_ERROR_MESSAGES.dati_non_validi, email: REFERENT_ERROR_MESSAGES.email_non_valida });
  assert.deepEqual(measureChoicePayload(draft(memberValue(LIA.userId))), { kind: "membro", userId: LIA.userId });
  assert.deepEqual(measureChoicePayload(draft(DARIO.id)), { kind: "esistente", contactId: DARIO.id });
  assert.deepEqual(measureChoicePayload({ choice: NEW_CONTACT, name: " Nora Nuova ", email: " nora@cliente.test ", role: "" }), { kind: "nuovo", displayName: "Nora Nuova", email: "nora@cliente.test", roleLabel: null });
  assert.equal(measureChosenName(draft(memberValue(LIA.userId)), PICKER), "Lia Corsista");
  assert.equal(measureSendLabel("Lia Corsista"), "Chiedi a Lia Corsista");
  assert.equal(measureSendLabel(null), "Chiedi la misura");
});
