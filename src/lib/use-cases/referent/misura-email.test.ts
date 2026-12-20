import test from "node:test";
import assert from "node:assert/strict";
import { romeLocalToUtc } from "../../uc/calendar.ts";
import { EMAIL_BODY_MAX_WORDS, EMAIL_SUBJECT_MAX, emailBodyWords } from "../../uc/notify/email-render.ts";
import { planReferentDelivery, type ClaimedReferentEmail, type ReferentDeliveryFacts, type ReferentRequestFacts } from "./dispatch.ts";
import { referentNewsParts, renderReferentEmail, type ReferentEmailInput, type ReminderEntry } from "./email.ts";
import { toPublicView, type PublicRows } from "./view.ts";
import type { ReferentMeasureView } from "./contract.ts";
import type { MonthCode } from "../valore/contract.ts";

// (Rilascio 8.3b, B2) La misura del mese nelle e-mail e nella pagina del referente: il modello `richiesta` con il testo della
// misura per una richiesta che porta solo la misura (B1, scelta 3), la novità quando la misura entra in una richiesta aperta
// (mai «{Nome} ha aggiunto»), i promemoria che la contano come una domanda, la vista che resta aperta finché una misura
// aspetta. Fuori dalla dashboard «caso d'uso», mai «use case»; il modello della casa: 55 caratteri, 60 parole. Dati inventati.

const LINK = `https://app.example.test/rispondi/ucq_${"A".repeat(32)}`;
const EXPIRES = new Date("2027-04-15T10:00:00Z");
const UC = { code: "XX-0049", title: "Risposte ai preventivi" };
const NOW = romeLocalToUtc("2027-04-01", 10);

function clean(m: { subject: string; text: string }) {
  assert.doesNotMatch(`${m.subject}\n${m.text}`, /use case|€|euro del team/i);
  assert.match(m.subject, /^Azienda di prova: /);
  assert.ok(m.subject.length <= EMAIL_SUBJECT_MAX, `${m.subject.length}: ${m.subject}`);
  assert.doesNotMatch(m.subject, /XX-0049/, "mai il codice nell'oggetto");
  assert.ok(emailBodyWords(m.text) <= EMAIL_BODY_MAX_WORDS, `${emailBodyWords(m.text)} parole:\n${m.text}`);
}

const measureRequest = (over: Partial<Extract<ReferentEmailInput, { template: "richiesta" }>> = {}): ReferentEmailInput => ({
  template: "richiesta",
  company: "Azienda di prova",
  useCase: UC,
  requesterName: "Il team di Azienda di prova",
  questions: 1,
  message: null,
  expiresAt: EXPIRES,
  link: LINK,
  replyToKnown: false,
  kind: "misura",
  measure: { month: "2027-03" as MonthCode, work: 3100, unit: "richieste" },
  ...over,
});

test("la richiesta con la sola misura: «la misura di marzo», il lavoro del mese, «Conferma la misura», la riga del link, il codice in fondo", () => {
  const m = renderReferentEmail(measureRequest());
  clean(m);
  assert.equal(m.subject, "Azienda di prova: la misura di marzo per «Risposte ai…»");
  assert.equal(
    m.text,
    [
      "Buongiorno,",
      "A marzo l'agente del caso d'uso «Risposte ai preventivi» ha lavorato 3.100 richieste. Ti chiediamo di confermare quanto tempo ha fatto risparmiare: bastano due tocchi.",
      `Conferma la misura: ${LINK}`,
      "Il link è solo tuo e vale fino al 15 aprile.",
      "Riferimento XX-0049",
      "",
    ].join("\n\n").trimEnd() + "\n",
  );
  // Senza l'unità della voce: «volte»; in euro: la cifra, senza lavoro.
  assert.match(renderReferentEmail(measureRequest({ measure: { month: "2027-03" as MonthCode, work: 120, unit: null } })).text, /ha lavorato 120 volte\./);
  const euro = renderReferentEmail(measureRequest({ measure: { month: "2026-12" as MonthCode, work: null, unit: null } }));
  clean(euro);
  assert.match(euro.text, /Ti chiediamo quanto ha portato a dicembre l'agente del caso d'uso «Risposte ai preventivi»: bastano due tocchi\./);
  // Con le righe per chi ha già accesso (o un account): sempre entro le 60 parole.
  const card = "https://app.example.test/dashboard/3f2a9c1e-0000-4000-8000-0000000000a1/use-cases/3f2a9c1e-0000-4000-8000-0000000000b1?capitolo=cosa-serve";
  clean(renderReferentEmail(measureRequest({ cardLink: card, replyToKnown: true })));
  clean(renderReferentEmail(measureRequest({ accountNotice: true, replyToKnown: true })));
  // Senza i fatti della misura, i testi di prima («domande»).
  assert.match(renderReferentEmail(measureRequest({ measure: undefined })).text, /ti fa una domanda/);
});

const entry = (over: Partial<ReminderEntry> = {}): ReminderEntry => ({
  useCase: UC,
  requesterName: "Giulia Neri",
  kind: "nuove",
  openQuestions: 2,
  newQuestions: 1,
  expiresAt: EXPIRES,
  link: LINK,
  ...over,
});

test("la misura entrata in una richiesta aperta: la novità dice la misura, mai «{Nome} ha aggiunto»; con altre novità, quante sono", () => {
  const only = referentNewsParts(entry({ measureNews: 1, measureMonth: "2027-03" as MonthCode }), { company: "Azienda di prova", replyToKnown: true });
  assert.equal(only.subject, "Azienda di prova: la misura di marzo per «Risposte ai…»");
  const text = only.blocks.map((b) => ("p" in b ? b.p : "link" in b ? b.link.label : "small" in b ? b.small : "")).join("\n");
  assert.match(text, /C'è la misura di marzo da confermare per il caso d'uso «Risposte ai preventivi»: la trovi con lo stesso link\./);
  assert.match(text, /Conferma la misura/);
  assert.doesNotMatch(text, /Giulia|ha aggiunto|domand/);
  // Una domanda nuova del team e la misura: «2 novità», mai la persona.
  const mixed = referentNewsParts(entry({ newQuestions: 2, measureNews: 1, measureMonth: "2027-03" as MonthCode }), { company: "Azienda di prova", replyToKnown: true });
  assert.equal(mixed.subject, "Azienda di prova: 2 novità su «Risposte ai preventivi»");
  assert.doesNotMatch(JSON.stringify(mixed.blocks), /Giulia/);
  // Senza la misura, come prima.
  assert.match(JSON.stringify(referentNewsParts(entry(), { company: "Azienda di prova", replyToKnown: true }).blocks), /Giulia Neri ha aggiunto una domanda/);
  // Nel promemoria di più casi d'uso la misura è una novità, mai «domande nuove».
  const many = renderReferentEmail({
    template: "promemoria",
    company: "Azienda di prova",
    replyToKnown: false,
    replyName: null,
    entries: [entry({ measureNews: 1, measureMonth: "2027-03" as MonthCode }), entry({ kind: "primo", useCase: { code: "XX-0012", title: "Prezzi e sconti" }, newQuestions: 0 })],
  });
  assert.match(many.text, /«Risposte ai preventivi», chiede Giulia Neri: 2 domande aperte, con novità per te/);
});

const ID = "3f2a9c1e-0000-4000-8000-0000000000d1";
const claimed = (over: Partial<ClaimedReferentEmail> = {}): ClaimedReferentEmail => ({ id: "e1", workspaceId: "3f2a9c1e-0000-4000-8000-0000000000a1", contactId: "c1", requestId: ID, template: "richiesta", attempts: 0, dedupeKey: `ric:${ID}:1`, dueAt: NOW, ...over });
const fact = (over: Partial<ReferentRequestFacts> = {}): ReferentRequestFacts => ({
  id: ID,
  useCase: UC,
  status: "inviata",
  live: true,
  expiresAt: EXPIRES,
  sentAt: null,
  reminderCount: 0,
  lastEmailAt: null,
  message: null,
  requesterName: "Il team di Azienda di prova",
  requesterUserId: null,
  openItems: 1,
  newQuestions: 0,
  item: null,
  ...over,
});
const deliveryFacts = (request: ReferentRequestFacts): ReferentDeliveryFacts => ({
  company: "Azienda di prova",
  featureOn: true,
  subprocessorsAuthorized: true,
  recipient: { email: "referente@cliente.test", active: true, anonymized: false, linkedUserIsLateralSpace: false },
  replyTo: null,
  requests: [request],
  contactRemindedToday: false,
});
const MEASURE = { month: "2027-03" as MonthCode, work: 3100, unit: "richieste", open: 1, only: true, news: 0 };

test("l'invio: una richiesta con la sola misura parte con il testo della misura; con domande o la conferma, i testi di prima", () => {
  const plan = planReferentDelivery(claimed(), deliveryFacts(fact({ measure: MEASURE })), { lsDomains: [], now: NOW });
  assert.equal(plan.action, "send");
  if (plan.action !== "send") return;
  const input = plan.build({ [ID]: LINK });
  assert.ok(input.template === "richiesta" && input.kind === "misura");
  if (input.template === "richiesta") assert.deepEqual(input.measure, { month: "2027-03", work: 3100, unit: "richieste" });
  const mixed = planReferentDelivery(claimed(), deliveryFacts(fact({ openItems: 2, measure: { ...MEASURE, only: false } })), { lsDomains: [], now: NOW });
  assert.ok(mixed.action === "send");
  if (mixed.action === "send") {
    const built = mixed.build({ [ID]: LINK });
    // (B6b) La misura entrata prima della prima e-mail: le domande sono una, e la misura la dice a parte.
    assert.ok(built.template === "richiesta" && built.kind === "domande");
    if (built.template === "richiesta") assert.deepEqual([built.questions, built.measure], [1, { month: "2027-03", work: 3100, unit: "richieste" }]);
  }
  const referent = planReferentDelivery(claimed(), deliveryFacts(fact({ referentRequest: true, checkPending: true, measure: { ...MEASURE, only: false } })), { lsDomains: [], now: NOW });
  assert.ok(referent.action === "send" && referent.build({ [ID]: LINK }).template === "richiesta");
  if (referent.action === "send") assert.equal((referent.build({ [ID]: LINK }) as { kind?: string }).kind, "referente");
  // Senza niente di aperto (la misura già risposta) l'e-mail non parte.
  assert.deepEqual(planReferentDelivery(claimed(), deliveryFacts(fact({ openItems: 0, measure: null })), { lsDomains: [], now: NOW }), { action: "cancel", reason: "nessuna_domanda_aperta" });
  // La voce «nuove» porta la novità della misura solo quando c'è.
  const news = planReferentDelivery(
    claimed({ template: "promemoria", requestId: null, dedupeKey: "pm:x" }),
    deliveryFacts(fact({ item: { kind: "nuove", alreadySent: false }, newQuestions: 1, sentAt: romeLocalToUtc("2027-03-20", 10), measure: { ...MEASURE, only: false, news: 1 } })),
    { lsDomains: [], now: NOW },
  );
  assert.ok(news.action === "send");
  if (news.action === "send") {
    const built = news.build({ [ID]: LINK });
    assert.ok(built.template === "promemoria");
    if (built.template === "promemoria") assert.deepEqual([built.entries[0].measureNews, built.entries[0].measureMonth], [1, "2027-03"]);
  }
});

test("(B6b, B2-2) la misura entrata in una richiesta viva e già risposta non è più una novità: mai «{Nome} ha aggiunto una domanda»", () => {
  const promemoria = claimed({ template: "promemoria", requestId: null, dedupeKey: "pm:x" });
  const SENT = romeLocalToUtc("2027-03-20", 10);
  // La voce «nuove» nata per la sola misura (una novità), già risposta dal vecchio link: niente da dire, la voce si toglie.
  const answered = fact({ item: { kind: "nuove", alreadySent: false }, newQuestions: 1, sentAt: SENT, lastEmailAt: SENT, openItems: 1, measure: null, news: { measures: 1, questions: 0 } });
  assert.deepEqual(planReferentDelivery(promemoria, deliveryFacts(answered), { lsDomains: [], now: NOW }), { action: "cancel", reason: "nessuna_voce" });
  // Con un'altra voce della stessa persona, quella parte e questa si toglie con il suo motivo.
  const other = fact({ id: "3f2a9c1e-0000-4000-8000-0000000000d2", useCase: { code: "XX-0012", title: "Prezzi e sconti" }, item: { kind: "primo", alreadySent: false }, sentAt: SENT, lastEmailAt: SENT, openItems: 2 });
  const both = planReferentDelivery(promemoria, { ...deliveryFacts(answered), requests: [answered, other] }, { lsDomains: [], now: NOW });
  assert.ok(both.action === "send");
  if (both.action === "send") assert.deepEqual(both.drop, [{ requestId: ID, reason: "misura_gia_risposta" }]);
  // Una domanda nuova del team e la misura, già risposta: la novità è la domanda sola.
  const mixed = planReferentDelivery(
    promemoria,
    deliveryFacts(fact({ item: { kind: "nuove", alreadySent: false }, newQuestions: 2, sentAt: SENT, lastEmailAt: SENT, openItems: 1, measure: null, news: { measures: 1, questions: 1 } })),
    { lsDomains: [], now: NOW },
  );
  assert.ok(mixed.action === "send");
  if (mixed.action === "send") {
    const built = mixed.build({ [ID]: LINK });
    assert.ok(built.template === "promemoria");
    if (built.template === "promemoria") {
      assert.deepEqual([built.entries[0].newQuestions, built.entries[0].measureNews], [1, undefined]);
      assert.match(renderReferentEmail(built).text, /Il team di Azienda di prova ha aggiunto una domanda sul caso d'uso/);
    }
  }
  // Una misura ancora aperta, entrata prima della domanda nuova: la novità della voce è la domanda, non la misura.
  const before = planReferentDelivery(
    promemoria,
    deliveryFacts(fact({ item: { kind: "nuove", alreadySent: false }, newQuestions: 1, sentAt: SENT, lastEmailAt: SENT, openItems: 2, measure: { ...MEASURE, only: false, news: 1 }, news: { measures: 1, questions: 1 } })),
    { lsDomains: [], now: NOW },
  );
  assert.ok(before.action === "send");
  if (before.action === "send") {
    const built = before.build({ [ID]: LINK });
    if (built.template === "promemoria") assert.match(renderReferentEmail(built).text, /ha aggiunto una domanda/);
  }
  // La misura entrata e ancora aperta: come prima, la novità dice la misura.
  const open = planReferentDelivery(
    promemoria,
    deliveryFacts(fact({ item: { kind: "nuove", alreadySent: false }, newQuestions: 1, sentAt: SENT, lastEmailAt: SENT, openItems: 2, measure: { ...MEASURE, only: false, news: 1 }, news: { measures: 1, questions: 0 } })),
    { lsDomains: [], now: NOW },
  );
  assert.ok(open.action === "send");
  if (open.action === "send") {
    const built = open.build({ [ID]: LINK });
    if (built.template === "promemoria") assert.doesNotMatch(renderReferentEmail(built).text, /ha aggiunto|domand/);
  }
});

test("(B6b, B2-8) la misura entrata in una richiesta prima della sua prima e-mail: l'e-mail la dice, mai come «una domanda»", () => {
  const requestOf = (facts: Partial<ReferentRequestFacts>) => {
    const plan = planReferentDelivery(claimed(), deliveryFacts(fact(facts)), { lsDomains: [], now: NOW });
    assert.ok(plan.action === "send");
    if (plan.action !== "send") throw new Error("send");
    const built = plan.build({ [ID]: LINK });
    if (built.template !== "richiesta") throw new Error("richiesta");
    return { built, mail: renderReferentEmail(built) };
  };
  // Una domanda e la misura: «una domanda», e la misura a parte, nel modello della casa.
  const mixed = requestOf({ openItems: 2, requesterName: "Giulia Neri", measure: { ...MEASURE, only: false } });
  assert.equal(mixed.built.questions, 1);
  assert.match(mixed.mail.subject, /: una domanda su «/);
  assert.match(mixed.mail.text, /Giulia Neri ti fa una domanda sul caso d'uso «Risposte ai preventivi»/);
  assert.match(mixed.mail.text, /C'è anche la misura di marzo da confermare\./);
  clean(mixed.mail);
  // Due domande e due misure (due voci): «2 domande».
  assert.match(requestOf({ openItems: 4, requesterName: "Giulia Neri", measure: { ...MEASURE, open: 2, only: false } }).mail.text, /ti fa 2 domande sul caso d'uso/);
  // La conferma del referente e la misura: la misura non è una domanda (alle 60 parole del modello non c'è posto per dirla).
  const referent = requestOf({ referentRequest: true, checkPending: true, openItems: 2, measure: { ...MEASURE, only: false } });
  assert.deepEqual([referent.built.kind, referent.built.questions], ["referente", 0]);
  assert.match(referent.mail.text, /confermi la descrizione e alcune stime\./);
  clean(referent.mail);
  // La domanda già risposta (dalla scheda) prima che l'e-mail parta: resta solo la misura, l'e-mail è quella della misura.
  const measureLeft = requestOf({ openItems: 1, requesterName: "Giulia Neri", measure: { ...MEASURE, only: false } });
  assert.equal(measureLeft.built.kind, "misura");
  assert.match(measureLeft.mail.text, /A marzo l'agente del caso d'uso «Risposte ai preventivi» ha lavorato 3\.100 richieste/);
  assert.doesNotMatch(measureLeft.mail.text, /domand|Giulia/);
});

const block = (over: Partial<ReferentMeasureView> = {}): ReferentMeasureView => ({
  month: "2027-03" as MonthCode,
  monthLabel: "marzo",
  benefitKey: "preparare_risposta",
  kind: "ore",
  unit: "richieste",
  work: 3100,
  minutesBefore: 42,
  minutesBeforeOn: "2027-01-12",
  minutesNow: 6,
  hours: 1860,
  status: "proposta",
  label: "Preparare la risposta",
  workAlone: 0,
  workChecked: 3100,
  answer: null,
  open: true,
  ...over,
});
const rows = (measures: ReferentMeasureView[] | undefined, status: "inviata" | "completata" = "inviata"): PublicRows => ({
  request: { status, expiresAt: EXPIRES, privacyAcceptedAt: null, privacyNoticeVersion: null, requesterName: "Il team di Azienda di prova", message: null },
  company: "Azienda di prova",
  useCase: UC,
  items: [],
  privacyContact: "privacy@example.test",
  clientMode: false,
  now: NOW,
  thread: { open: false, messages: [] },
  measures,
});

test("la vista: una misura da rispondere tiene aperta la pagina; risposta, la pagina è completata; senza misure la vista di prima", () => {
  assert.equal(toPublicView(rows([block()])).state, "aperta");
  const answered = toPublicView(rows([block({ status: "confermata", answer: { status: "confermata", work: null, minutesNow: null, eur: null } })], "completata"));
  assert.deepEqual([answered.state, answered.thread.followUp, answered.measures?.length], ["completata", true, 1]);
  // Una misura chiusa (la richiesta non è più attiva) non tiene aperto niente.
  assert.equal(toPublicView(rows([block({ open: false })])).state, "vuota");
  assert.equal("measures" in toPublicView(rows(undefined)), false, "senza misure la chiave non c'è");
  assert.equal("measures" in toPublicView(rows([])), false);
});
