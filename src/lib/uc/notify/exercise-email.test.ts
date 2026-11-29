// Le e-mail dell'esercizio (rilascio 8.3a, RILASCIO-8.3-SPEC.md §4.2 «Testi: e-mail» e «Notifiche ed e-mail»): cinque
// modelli, nella coda solo id; all'invio i fatti si rileggono. L'ok ai sub-responsabili del workspace vale per tutti,
// Lateral Space compreso; chi non è più nel pubblico non la riceve; un caso chiuso annulla, uno sospeso tiene (tranne
// «l'agente è fermo»). Il modello del rilascio 10: oggetto al massimo di 55 caratteri senza codice, corpo corto, «caso
// d'uso» fuori dalla dashboard, il link alla sezione «Esercizio».
import test from "node:test";
import assert from "node:assert/strict";
import { EMAIL_TEMPLATES, WINDOWED_TEMPLATES, planDelivery, planExercise, type ClaimedNotification, type DeliveryFacts } from "./dispatch.ts";
import { EMAIL_BODY_MAX_WORDS, EMAIL_SUBJECT_MAX, emailBodyWords } from "./email-render.ts";
import {
  EXERCISE_EMAIL_TEMPLATE_KEYS,
  EXERCISE_SUBPROCESSORS_MISSING,
  isExerciseEmailTemplate,
  planExerciseDelivery,
  renderExerciseEmail,
  type ExerciseEmailInput,
  type ExerciseEmailTemplateKey,
  type ExerciseMailFacts,
} from "./exercise-email.ts";
import { UC_NOTIFICATION_TEMPLATES } from "../../db/queries/uc-notifications.ts";
import { EXERCISE_EMAIL_TEMPLATES as STORE_TEMPLATES } from "../../db/queries/use-case-esercizio-notify.ts";

const WS = "11111111-1111-4111-8111-111111111111";
const UC = "22222222-2222-4222-8222-222222222222";
const USER = "77777777-7777-4777-8777-777777777777";
const NOW = new Date("2027-03-12T10:45:00.000Z");
const ORIGIN = "https://app.unbundle.test";
const CASE = { clientName: "Cliente di prova", title: "Risposte ai preventivi", status: "stabilizzazione" };

function mail(o: Partial<ExerciseMailFacts> = {}): ExerciseMailFacts {
  return {
    ack: true,
    ready: true,
    inAudience: true,
    useCaseId: UC,
    event: null,
    alert: null,
    requestedStep: null,
    limits: null,
    ...o,
  };
}

const EVENTS: Record<Exclude<ExerciseEmailTemplateKey, "allarme_esercizio">, ExerciseMailFacts["event"]> = {
  agente_fermo: { kind: "fermato", fromStep: null, toStep: null, side: "cliente", note: "Risposte con il listino vecchio", at: new Date("2027-03-12T09:42:00.000Z"), measures: null, unread: false },
  agente_acceso: { kind: "riacceso", fromStep: null, toStep: "2_approva_una_persona", side: "team", note: "Listino aggiornato", at: new Date("2027-03-12T10:42:00.000Z"), measures: null, unread: false },
  gradino_da_approvare: { kind: "chiesto", fromStep: "2_approva_una_persona", toStep: "3_da_solo_con_soglia", side: "team", note: "Misure sopra la soglia", at: NOW, measures: { adesso: 0.96, settimane: 4 }, unread: false },
  gradino_cambiato: { kind: "approvato", fromStep: "2_approva_una_persona", toStep: "3_da_solo_con_soglia", side: "cliente", note: "Ok del board", at: NOW, measures: null, unread: false },
};

function factsFor(template: ExerciseEmailTemplateKey, o: Partial<ExerciseMailFacts> = {}): ExerciseMailFacts {
  if (template === "allarme_esercizio") return mail({ alert: { kind: "errori", severity: "critico", open: true, facts: { valore: 0.08, finestra: 50 }, judge: null }, ...o });
  if (template === "gradino_da_approvare") return mail({ event: EVENTS.gradino_da_approvare, requestedStep: "3_da_solo_con_soglia", limits: "risposte sotto i 500 €", ...o });
  return mail({ event: EVENTS[template], ...o });
}

const plan = (template: ExerciseEmailTemplateKey, f: ExerciseMailFacts | null, c: typeof CASE | null = CASE, recipientIsUser = true) =>
  planExerciseDelivery({ template, to: "persona@cliente.test", recipientIsUser, workspaceId: WS, c, f, origin: ORIGIN, now: NOW });
const outcome = (p: ReturnType<typeof plan>) => (p.action === "send" ? "send" : `${p.action}:${p.reason}`);

function built(template: ExerciseEmailTemplateKey, o: Partial<ExerciseMailFacts> = {}): ExerciseEmailInput {
  const p = plan(template, factsFor(template, o));
  assert.equal(p.action, "send", template);
  if (p.action !== "send") throw new Error("non parte");
  return p.email;
}

test("i cinque modelli sono nella coda, nel motore e nel modulo delle notifiche; partono subito, senza finestra", () => {
  assert.deepEqual([...EXERCISE_EMAIL_TEMPLATE_KEYS], ["allarme_esercizio", "agente_fermo", "agente_acceso", "gradino_da_approvare", "gradino_cambiato"]);
  assert.deepEqual([...STORE_TEMPLATES], [...EXERCISE_EMAIL_TEMPLATE_KEYS]);
  for (const tpl of EXERCISE_EMAIL_TEMPLATE_KEYS) {
    assert.ok((UC_NOTIFICATION_TEMPLATES as readonly string[]).includes(tpl), `coda: ${tpl}`);
    assert.ok((EMAIL_TEMPLATES as readonly string[]).includes(tpl), `motore: ${tpl}`);
    assert.ok(!(WINDOWED_TEMPLATES as readonly string[]).includes(tpl), "un allarme non aspetta la finestra");
    assert.equal(isExerciseEmailTemplate(tpl), true);
  }
  assert.equal(isExerciseEmailTemplate("chiave_ci_creata"), false);
  // (Con la 8.0d-2) Le due serie nella stessa coda e nello stesso motore: `invito_accettato` ha il suo piano, mai quello
  // dell'esercizio; l'invito stesso (`invito_caso`) non passa mai dalla coda.
  for (const registry of [UC_NOTIFICATION_TEMPLATES, EMAIL_TEMPLATES] as readonly (readonly string[])[]) {
    assert.ok(registry.includes("invito_accettato") && EXERCISE_EMAIL_TEMPLATE_KEYS.every((tpl) => registry.includes(tpl)));
    assert.ok(!registry.includes("invito_caso"));
    assert.equal(new Set(registry).size, registry.length, "nessun doppione");
  }
  assert.equal(isExerciseEmailTemplate("invito_accettato"), false);
});

test("l'ok ai sub-responsabili vale per tutti, Lateral Space compreso: senza, si annulla e resta la campanella", () => {
  for (const tpl of EXERCISE_EMAIL_TEMPLATE_KEYS) {
    assert.equal(outcome(plan(tpl, factsFor(tpl))), "send", tpl);
    assert.equal(outcome(plan(tpl, factsFor(tpl, { ack: false }))), `cancel:${EXERCISE_SUBPROCESSORS_MISSING}`, tpl);
  }
});

test("all'invio: chi non è più nel pubblico no; le concessioni non lette aspettano; un contatto, un caso assente o chiuso no", () => {
  const tpl = "agente_fermo";
  assert.equal(outcome(plan(tpl, factsFor(tpl, { inAudience: false }))), "cancel:destinatario_cambiato");
  assert.equal(outcome(plan(tpl, factsFor(tpl, { ready: false }))), "hold:concessioni_non_lette");
  assert.equal(outcome(plan(tpl, factsFor(tpl), CASE, false)), "cancel:destinatario_non_utente");
  assert.equal(outcome(plan(tpl, factsFor(tpl), null)), "cancel:caso_assente");
  assert.equal(outcome(plan(tpl, null)), "cancel:fatti_assenti");
  for (const t of EXERCISE_EMAIL_TEMPLATE_KEYS) assert.equal(outcome(plan(t, factsFor(t), { ...CASE, status: "chiuso" })), "cancel:caso_chiuso", t);
  // Sospeso: «l'agente è fermo» parte (Unbundle l'ha fermato), le altre aspettano la ripresa.
  assert.equal(outcome(plan("agente_fermo", factsFor("agente_fermo"), { ...CASE, status: "sospeso" })), "send");
  assert.equal(outcome(plan("gradino_cambiato", factsFor("gradino_cambiato"), { ...CASE, status: "sospeso" })), "hold:caso_sospeso");
});

test("i fatti riletti: l'allarme rientrato o non critico no; il gradino non più chiesto no; un evento diverso no", () => {
  const critical = factsFor("allarme_esercizio").alert;
  assert.ok(critical);
  assert.equal(outcome(plan("allarme_esercizio", mail({ alert: { ...critical, open: false } }))), "cancel:allarme_rientrato");
  assert.equal(outcome(plan("allarme_esercizio", mail({ alert: { ...critical, severity: "da_guardare" } }))), "cancel:allarme_non_critico");
  assert.equal(outcome(plan("gradino_da_approvare", factsFor("gradino_da_approvare", { requestedStep: null }))), "cancel:richiesta_chiusa");
  assert.equal(outcome(plan("agente_fermo", mail({ event: EVENTS.agente_acceso }))), "cancel:evento_assente");
  assert.equal(outcome(plan("gradino_cambiato", mail({ event: { ...EVENTS.gradino_cambiato!, kind: "modifica" } }))), "cancel:evento_assente");
});

test("il motore: le e-mail dell'esercizio passano solo dal loro piano; un destinatario non raggiungibile no", () => {
  const n: ClaimedNotification = {
    id: "88888888-8888-4888-8888-888888888888",
    workspaceId: WS,
    caseId: "99999999-9999-4999-8999-999999999999",
    requestId: null,
    recipientContactId: null,
    recipientUserId: USER,
    templateKey: "agente_fermo",
    payload: { useCase: UC, eventId: "66666666-6666-4666-8666-666666666666" },
    attempts: 0,
    dedupeKey: `agente_fermo:99999999-9999-4999-8999-999999999999:${USER}:66666666-6666-4666-8666-666666666666`,
  };
  const f = {
    clientName: CASE.clientName,
    case: { title: CASE.title, status: CASE.status },
    recipient: { kind: "user", id: USER, email: "Persona@Cliente.test", reachable: true, digestOptOut: false, lateralSpace: false },
    request: null,
    exercise: factsFor("agente_fermo"),
  } as unknown as DeliveryFacts;
  const sent = planExercise(n, f, { origin: ORIGIN, now: NOW });
  assert.ok(sent.action === "send" && sent.to === "persona@cliente.test");
  const unreachable = planExercise(n, { ...f, recipient: { ...f.recipient!, reachable: false } } as DeliveryFacts, { origin: ORIGIN, now: NOW });
  assert.deepEqual(unreachable, { action: "cancel", reason: "destinatario_non_raggiungibile" });
  const generic = planDelivery(n, f, { origin: ORIGIN, lsDomains: ["ls.test"], now: NOW } as Parameters<typeof planDelivery>[2]);
  assert.equal(generic.action === "cancel" ? generic.reason : generic.action, "modello_dell_esercizio");
});

test("i testi: oggetto al massimo di 55 caratteri, senza codice; «caso d'uso», mai «use case»; corpo corto; il link a «Esercizio»", () => {
  const subjects: Record<string, string> = {};
  for (const tpl of EXERCISE_EMAIL_TEMPLATE_KEYS) {
    const email = built(tpl);
    const r = renderExerciseEmail(email);
    subjects[tpl] = r.subject;
    assert.ok(r.subject.length <= EMAIL_SUBJECT_MAX, `${tpl}: ${r.subject}`);
    assert.ok(r.subject.startsWith("Cliente di prova: "), r.subject);
    for (const text of [r.subject, r.text, r.html]) {
      assert.ok(!/XX-\d{4}/.test(text), `${tpl}: nessun codice`);
      assert.ok(!/use case/i.test(text), `${tpl}: fuori dalla dashboard si dice «caso d'uso»`);
      assert.ok(!/ub_run_|ub_ci_/.test(text), `${tpl}: mai una chiave`);
    }
    assert.ok(r.text.includes("caso d'uso"), tpl);
    assert.ok(emailBodyWords(r.text) <= EMAIL_BODY_MAX_WORDS, `${tpl}: ${emailBodyWords(r.text)} parole`);
    assert.ok(r.text.includes(`${ORIGIN}/dashboard/${WS}/use-cases/${UC}/progetto#esercizio`), `${tpl}: il link alla sezione`);
    assert.ok(r.text.includes("Email automatica di Unbundle."), tpl);
  }
  assert.deepEqual(subjects, {
    allarme_esercizio: "Cliente di prova: un allarme in esercizio «Risposte a…»",
    agente_fermo: "Cliente di prova: l'agente è fermo «Risposte ai preve…»",
    agente_acceso: "Cliente di prova: l'agente è di nuovo acceso «Rispost…»",
    gradino_da_approvare: "Cliente di prova: un gradino da approvare «Risposte a…»",
    gradino_cambiato: "Cliente di prova: al gradino 3 «Risposte ai preventivi»",
  });
});

test("i corpi: l'allarme con il suo valore; fermo con l'ora e il perché; il gradino chiesto con le misure e i limiti", () => {
  const alarm = renderExerciseEmail(built("allarme_esercizio")).text;
  assert.ok(alarm.includes("Errori in aumento: 8 % delle ultime 50 esecuzioni."), alarm);
  const stopped = renderExerciseEmail(built("agente_fermo")).text;
  assert.ok(stopped.includes("Dalle 10:42 di oggi l'agente del caso d'uso «Risposte ai preventivi» non agisce più"), stopped);
  assert.ok(stopped.includes("Perché: «Risposte con il listino vecchio»."), stopped);
  const asked = renderExerciseEmail(built("gradino_da_approvare")).text;
  assert.ok(asked.includes("il team chiede il gradino 3, «Da solo, entro i limiti»: l'agente farebbe da solo risposte sotto i 500 €"), asked);
  assert.ok(asked.includes("Nelle ultime 4 settimane il 96 % delle sue uscite è stato accettato senza correzioni."), asked);
  const auto = renderExerciseEmail(built("gradino_cambiato", { event: { ...EVENTS.gradino_cambiato!, kind: "sceso_da_solo", toStep: "2_approva_una_persona", note: "Errori in aumento." } })).text;
  assert.ok(auto.includes("Unbundle ha riportato l'agente del caso d'uso «Risposte ai preventivi» al gradino 2 per un allarme: Errori in aumento."), auto);
  // Il giorno dopo: la data, non «di oggi».
  const later = built("agente_fermo");
  const nextDay = renderExerciseEmail({ ...(later as Extract<ExerciseEmailInput, { template: "agente_fermo" }>), now: new Date("2027-03-13T08:00:00.000Z") }).text;
  assert.ok(nextDay.includes("Dal 12/03 alle 10:42 l'agente"), nextDay);
});

test("(revisione) l'agente non legge ancora lo stato: le e-mail dicono «registrato» e non promettono che si fermi; fermato da Unbundle, il testo dell'e-mail", () => {
  const stopped = plan("agente_fermo", factsFor("agente_fermo", { event: { ...EVENTS.agente_fermo!, unread: true } }));
  assert.ok(stopped.action === "send");
  const text = renderExerciseEmail(stopped.email).text;
  assert.ok(text.includes("il fermo dell'agente del caso d'uso «Risposte ai preventivi» è registrato. Perché: «Risposte con il listino vecchio»."), text);
  assert.ok(text.includes("Registrato; l'agente non lo legge ancora. Finché non lo legge, si ferma davvero solo con il suo interruttore: lo spegne il team."), text);
  assert.ok(!text.includes("non agisce più"), "nessuna promessa");
  assert.ok(emailBodyWords(text) <= EMAIL_BODY_MAX_WORDS, String(emailBodyWords(text)));
  const restarted = plan("agente_acceso", factsFor("agente_acceso", { event: { ...EVENTS.agente_acceso!, unread: true } }));
  assert.ok(restarted.action === "send" && renderExerciseEmail(restarted.email).text.includes("la riaccensione dell'agente del caso d'uso «Risposte ai preventivi» è registrata. Registrato; l'agente non lo legge ancora. Lavora come prima."));
  const changed = plan("gradino_cambiato", factsFor("gradino_cambiato", { event: { ...EVENTS.gradino_cambiato!, unread: true } }));
  assert.ok(changed.action === "send" && renderExerciseEmail(changed.email).text.includes("Registrato; l'agente non lo legge ancora. Lavora come prima."));
  // Fermato da Unbundle per il caso sospeso: mai la nota della dashboard («Lo use case è sospeso.»), il testo dell'e-mail.
  const suspended = plan("agente_fermo", factsFor("agente_fermo", { event: { ...EVENTS.agente_fermo!, side: "unbundle", note: "Lo use case è sospeso." } }), { ...CASE, status: "sospeso" });
  assert.ok(suspended.action === "send");
  const body = renderExerciseEmail(suspended.email).text;
  assert.ok(body.includes("Lo ha fermato Unbundle: il caso d'uso è sospeso.") && !/use case/i.test(body), body);
});
