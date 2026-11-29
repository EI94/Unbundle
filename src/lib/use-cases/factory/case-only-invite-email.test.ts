// Le e-mail di «Solo questo use case» (rilascio 8.0d-2, RILASCIO-8.0d-ESTERNI-FASE-2.md §2.2 punto 6, §2.8, §2.9), senza
// database né rete: `invito_caso` parte subito e fuori dalla coda, solo con l'ok del cliente ai sub-responsabili, solo
// all'invitato, con il link che contiene il token; `invito_accettato` dalla coda, interna, solo a Lateral Space, con il
// nome, il codice e i repository nel corpo e mai nell'oggetto. Dati inventati, codici XX-00NN.
import test from "node:test";
import assert from "node:assert/strict";
import { EMAIL_TEMPLATES, planDelivery, type ClaimedNotification, type DeliveryFacts, type MailResult, type OutgoingEmail, type UcMailer } from "../../uc/notify/dispatch.ts";
import { checkEmailLink, renderEmail } from "../../uc/notify/email-templates.ts";
import { UC_NOTIFICATION_TEMPLATES } from "../../db/queries/uc-notifications.ts";
import { CASE_ONLY_INVITE_TEMPLATE, caseOnlyInvitePath, sendCaseOnlyInviteEmail } from "./case-only-invite-email.ts";

const WS = "11111111-1111-4111-8111-111111111111";
const LEAD = "77777777-7777-4777-8777-777777777777";
const TOKEN = "A".repeat(40) + "b-_";
const ORIGIN = "https://app.unbundle.test";
const ENV = { RESEND_API_KEY: "re_test_finto", UC_EMAIL_FROM: "Lateral Space via Unbundle <test@example.test>", NEXT_PUBLIC_APP_URL: ORIGIN };
const INVITE = {
  invitationId: "22222222-2222-4222-8222-222222222222",
  token: TOKEN,
  email: "nuova@altra.test",
  expiresAt: new Date("2026-12-08T10:00:00Z"),
  code: "XX-0012",
  title: "Preventivi ai clienti",
  clientName: "Cliente Demo",
};

/** Un esecutore finto: la sola lettura dell'ok ai sub-responsabili (`loadSubprocessorAck`). */
function executor(ack: boolean) {
  return {
    async batch() {
      return [ack ? [{ list_version: "2026-10", declared_at: new Date("2026-11-01T10:00:00Z"), declared_by_role: "transformation_lead", statement_head: "Autorizzo", declared_by_name: "Prova" }] : []];
    },
  };
}

function fakeMailer(result: MailResult = { ok: true }): UcMailer & { outbox: { email: OutgoingEmail; key: string }[] } {
  const outbox: { email: OutgoingEmail; key: string }[] = [];
  return {
    outbox,
    async send(email, o) {
      outbox.push({ email, key: o.idempotencyKey });
      return result;
    },
  };
}

test("`invito_caso` non passa mai dalla coda; `invito_accettato` sì, ed è nel registro della coda", () => {
  assert.equal(CASE_ONLY_INVITE_TEMPLATE, "invito_caso");
  assert.ok(!(EMAIL_TEMPLATES as readonly string[]).includes("invito_caso"), "una riga `invito_caso` in coda si annullerebbe");
  assert.ok((EMAIL_TEMPLATES as readonly string[]).includes("invito_accettato"));
  assert.ok((UC_NOTIFICATION_TEMPLATES as readonly string[]).includes("invito_accettato"));
  // Il link dell'invito: solo `/invite/<token>` di 43 caratteri, mai con parametri.
  assert.equal(checkEmailLink(`${ORIGIN}${caseOnlyInvitePath(TOKEN)}`, "invito"), `${ORIGIN}/invite/${TOKEN}`);
  assert.throws(() => checkEmailLink(`${ORIGIN}/invite/${TOKEN}?x=1`, "invito"));
  assert.throws(() => checkEmailLink(`${ORIGIN}/invite/corto`, "invito"));
  assert.throws(() => checkEmailLink(`${ORIGIN}/dashboard/${WS}/agent-factory`, "invito"));
});

test("`invito_caso`: senza l'ok del cliente non parte; senza configurazione nemmeno; con l'ok solo all'invitato, una volta per invito", async () => {
  const none = fakeMailer();
  assert.deepEqual(await sendCaseOnlyInviteEmail(executor(false) as never, INVITE, { workspaceId: WS, env: ENV, mailer: none }), { sent: false, reason: "sub_responsabili_mancanti" });
  assert.equal(none.outbox.length, 0);
  assert.deepEqual(await sendCaseOnlyInviteEmail(executor(true) as never, INVITE, { workspaceId: WS, env: { ...ENV, UC_EMAIL_FROM: "" }, mailer: none }), { sent: false, reason: "email_non_configurata" });
  assert.equal(none.outbox.length, 0);
  const mailer = fakeMailer();
  assert.deepEqual(await sendCaseOnlyInviteEmail(executor(true) as never, INVITE, { workspaceId: WS, env: ENV, mailer }), { sent: true });
  assert.equal(mailer.outbox.length, 1);
  const [{ email, key }] = mailer.outbox;
  assert.equal(email.to, "nuova@altra.test");
  assert.equal(key, `invito_caso:${INVITE.invitationId}:a1`);
  assert.equal(email.subject, "Cliente Demo: costruisci il caso d'uso «Preventivi ai…»");
  assert.ok(email.subject.length <= 55);
  assert.ok(email.text.includes(`Accetta l'invito: ${ORIGIN}/invite/${TOKEN}`));
  assert.match(email.text, /Lateral Space ti invita a costruire un caso d'uso di Cliente Demo: XX-0012 · Preventivi ai clienti\./);
  assert.match(email.text, /Vedrai solo questo caso d'uso; il progetto lo approva Lateral Space\./);
  assert.match(email.text, /L'invito è solo tuo e vale fino all'8 dicembre\./);
  assert.doesNotMatch(`${email.subject}\n${email.text}`, /use case/i, "fuori dalla dashboard «caso d'uso»");
  // Un invio che non riesce: il link resta a chi invita.
  assert.deepEqual(await sendCaseOnlyInviteEmail(executor(true) as never, INVITE, { workspaceId: WS, env: ENV, mailer: fakeMailer({ ok: false, code: "validation_error", ambiguous: false }) }), {
    sent: false,
    reason: "invio_non_riuscito",
  });
});

const claimed: ClaimedNotification = {
  id: "88888888-8888-4888-8888-888888888888",
  workspaceId: WS,
  caseId: null,
  requestId: null,
  recipientContactId: null,
  recipientUserId: LEAD,
  templateKey: "invito_accettato",
  payload: { useCase: "33333333-3333-4333-8333-333333333333", builder: "44444444-4444-4444-8444-444444444444", queuedAt: "2026-11-29T10:00:00.000Z" },
  attempts: 0,
  dedupeKey: "invito_accettato:22222222-2222-4222-8222-222222222222",
};
const facts = (over: Partial<DeliveryFacts> = {}): DeliveryFacts => ({
  clientName: "Cliente Demo",
  case: null,
  recipient: { kind: "user", id: LEAD, email: "lead@ls.test", reachable: true, digestOptOut: false, lateralSpace: true },
  request: null,
  caseOnlyAccepted: { name: "Giulia Neri", code: "XX-0012", title: "Preventivi ai clienti", repos: ["Esempio/xx-0012"], granted: true },
  ...over,
});
const OPTS = { origin: ORIGIN, lsDomains: ["ls.test"], now: new Date("2026-11-29T10:00:00Z") };
const action = (p: ReturnType<typeof planDelivery>) => (p.action === "send" ? "send" : `${p.action}:${p.reason}`);

test("`invito_accettato`: solo a Lateral Space e solo se la concessione c'è ancora; nome e repository nel corpo, mai nell'oggetto", () => {
  const plan = planDelivery(claimed, facts(), OPTS);
  assert.equal(action(plan), "send");
  if (plan.action !== "send") return;
  assert.equal(plan.to, "lead@ls.test");
  const email = renderEmail(plan.build(null));
  assert.equal(email.subject, "Cliente Demo: invito accettato «Preventivi ai clienti»");
  assert.match(email.text, /^Buongiorno,\n\nGiulia Neri ha accettato l'invito e costruisce XX-0012 da fuori\./);
  assert.match(email.text, /Su GitHub dai la scrittura su Esempio\/xx-0012, con un accesso da collaboratore esterno\. Se serve, una chiave dell'AI Gateway con un tetto\./);
  assert.ok(email.text.includes(`Apri l'Agent Factory: ${ORIGIN}/dashboard/${WS}/agent-factory`));
  assert.match(email.text, /Email interna di Lateral Space\./);
  // Senza repository: quando c'è, la scrittura.
  const noRepo = planDelivery(claimed, facts({ caseOnlyAccepted: { name: "Giulia Neri", code: "XX-0012", title: "Preventivi", repos: [], granted: true } }), OPTS);
  assert.ok(noRepo.action === "send" && /Il repository di XX-0012 non c'è ancora: quando lo crei, dai la scrittura/.test(renderEmail(noRepo.build(null)).text));
  // Mai fuori da Lateral Space; niente dopo un «Togli»; niente se il caso non c'è più.
  assert.equal(action(planDelivery(claimed, facts({ recipient: { kind: "user", id: LEAD, email: "x@altra.test", reachable: true, digestOptOut: false, lateralSpace: false } }), OPTS)), "cancel:destinatario_non_lateral_space");
  assert.equal(action(planDelivery(claimed, facts({ caseOnlyAccepted: { name: "G", code: "XX-0012", title: "P", repos: [], granted: false } }), OPTS)), "cancel:concessione_tolta");
  assert.equal(action(planDelivery(claimed, facts({ caseOnlyAccepted: null }), OPTS)), "cancel:caso_assente");
});
