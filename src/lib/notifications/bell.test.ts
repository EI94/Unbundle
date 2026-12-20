import test from "node:test";
import assert from "node:assert/strict";
import type { UcBellItem } from "../uc/notify/bell.ts";
import { FACTORY_NOTICE_KINDS } from "../db/use-case-hub-factory-ddl.ts";
import { ESERCIZIO_NOTICE_KINDS } from "../db/use-case-hub-esercizio-ddl.ts";
import { VALORE_NOTICE_KINDS } from "../db/use-case-hub-valore-ddl.ts";
import {
  BELL_MAX_ENTRIES,
  BELL_TEXT,
  bellAriaLabel,
  bellBadgeText,
  CASE_ONLY_BELL_KINDS,
  CASE_TEAM_BELL_KINDS,
  dossierEntry,
  emptyBellPayload,
  FACTORY_BELL_KINDS,
  isNewEntry,
  laterIso,
  mergeBell,
  noticeEntry,
  noticeHref,
  parseBellReadRef,
  parseBellWriteBody,
  parseUpTo,
  signalEntry,
  signalHref,
  type BellEntry,
} from "./bell.ts";

// La campanella per persona (SPEC §P2.3.2, §P2.5). Dati inventati.
const WS = "3f2a9c1e-0000-4000-8000-0000000000a1";
const UC = "3f2a9c1e-0000-4000-8000-0000000000b1";
const ID = (n: number) => `3f2a9c1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const NOW = new Date("2026-10-27T12:00:00.000Z");

function entry(n: number, activityAt: string, unread = true): BellEntry {
  return { key: `s:${ID(n)}`, source: "segnale", ref: { source: "segnale", id: ID(n) }, context: null, title: `t${n}`, description: null, href: null, activityAt, when: "", unread };
}

test("numero rosso: «9+» da 10; nome accessibile verbatim", () => {
  assert.equal(bellBadgeText(0), null);
  assert.equal(bellBadgeText(1), "1");
  assert.equal(bellBadgeText(9), "9");
  assert.equal(bellBadgeText(10), "9+");
  assert.equal(bellBadgeText(25), "9+");
  assert.equal(bellBadgeText(Number.NaN), null);
  assert.equal(bellAriaLabel(0), "Notifiche");
  assert.equal(bellAriaLabel(1), "Notifiche, 1 nuova");
  assert.equal(bellAriaLabel(3), "Notifiche, 3 nuove");
  assert.equal(BELL_TEXT.readAll, "Segna tutte come lette");
});

test("nuove: non lette e dopo «visto fino a»; lo stesso istante non è nuovo; senza seenAt ogni non letta è nuova", () => {
  const e = entry(1, "2026-10-27T10:00:00.000Z");
  assert.equal(isNewEntry(e, null), true);
  assert.equal(isNewEntry(e, "2026-10-27T10:00:00.000Z"), false);
  assert.equal(isNewEntry(e, "2026-10-27T09:59:59.999Z"), true);
  assert.equal(isNewEntry({ ...e, unread: false }, null), false);
});

test("mergeBell: ordine per attività poi chiave, taglio a 40 prima di contare", () => {
  const signals = Array.from({ length: 30 }, (_, i) => entry(i + 1, new Date(Date.UTC(2026, 9, 27, 10, i)).toISOString()));
  const useCase = Array.from({ length: 30 }, (_, i) => ({ ...entry(100 + i, new Date(Date.UTC(2026, 9, 26, 10, i)).toISOString()), key: `n:${ID(100 + i)}` }));
  const tie = [entry(500, "2026-10-27T10:29:00.000Z", false)];
  const p = mergeBell({ workspaceId: WS, signals: [...signals, ...tie], dossier: [], useCase, seenAt: new Date("2026-10-27T10:15:00.000Z"), emailAlerts: { shown: false, on: true }, now: NOW });
  assert.equal(p.entries.length, BELL_MAX_ENTRIES);
  assert.equal(p.entries[0].activityAt, "2026-10-27T10:29:00.000Z");
  assert.ok(p.entries[0].key < p.entries[1].key, "a parità di istante, la chiave");
  for (let i = 1; i < p.entries.length; i++) assert.ok(Date.parse(p.entries[i - 1].activityAt) >= Date.parse(p.entries[i].activityAt));
  assert.equal(p.unreadCount, p.entries.filter((e) => e.unread).length);
  assert.equal(p.unreadCount, 39, "conta solo le righe che si vedono");
  assert.equal(p.newCount, 14, "le 14 dopo le 10:15");
  assert.equal(p.latestAt, "2026-10-27T10:29:00.000Z");
  assert.equal(p.seenAt, "2026-10-27T10:15:00.000Z");
  assert.equal(p.generatedAt, NOW.toISOString());
  const dup = mergeBell({ workspaceId: WS, signals: [entry(1, "2026-10-27T10:00:00.000Z"), entry(1, "2026-10-27T10:00:00.000Z")], dossier: [], useCase: [], seenAt: null, emailAlerts: { shown: true, on: false }, now: NOW });
  assert.equal(dup.entries.length, 1);
  assert.deepEqual(dup.emailAlerts, { shown: true, on: false });
  const empty = emptyBellPayload(WS, NOW);
  assert.deepEqual([empty.entries.length, empty.newCount, empty.unreadCount, empty.latestAt, empty.seenAt], [0, 0, 0, null, null]);
});

test("laterIso", () => {
  assert.equal(laterIso(null, null), null);
  assert.equal(laterIso("2026-10-27T10:00:00.000Z", null), "2026-10-27T10:00:00.000Z");
  assert.equal(laterIso("2026-10-27T10:00:00.000Z", "2026-10-27T11:00:00.000Z"), "2026-10-27T11:00:00.000Z");
  assert.equal(laterIso("x", "2026-10-27T11:00:00.000Z"), "2026-10-27T11:00:00.000Z");
});

test("signalHref: le regole della barra in alto, ad area accesa e spenta", () => {
  const item = { signalType: "new_portfolio_item", relatedEntityType: "use_case", relatedEntityId: UC };
  assert.equal(signalHref(WS, item, true), `/dashboard/${WS}/use-cases/${UC}`);
  assert.equal(signalHref(WS, item, false), `/dashboard/${WS}/portfolio/review/${UC}`);
  assert.equal(signalHref(WS, { ...item, relatedEntityType: null, relatedEntityId: null }, true), null);
  assert.equal(signalHref(WS, { ...item, relatedEntityType: null, relatedEntityId: null }, false), null);
  assert.equal(signalHref(WS, { signalType: "use_case_digest", relatedEntityType: null, relatedEntityId: null }, true), `/dashboard/${WS}/use-cases?vista=da-decidere`);
  assert.equal(signalHref(WS, { signalType: "use_case_quarter", relatedEntityType: null, relatedEntityId: null }, true), `/dashboard/${WS}/use-cases?vista=panoramica`);
  assert.equal(signalHref(WS, { signalType: "use_case_digest", relatedEntityType: null, relatedEntityId: null }, false), null);
  assert.equal(signalHref(WS, { signalType: "risk_alert", relatedEntityType: null, relatedEntityId: null }, true), null);
});

test("(mappatura board) una mappatura completata apre la board dell'unità su «Classificazione», ad area accesa e spenta", () => {
  const UNIT = ID(7);
  const done = { signalType: "mapping_completed", relatedEntityType: "department", relatedEntityId: UNIT };
  for (const useCaseHub of [true, false]) {
    assert.equal(signalHref(WS, done, useCaseHub), `/dashboard/${WS}/mapping/${UNIT}#classificazione`);
    // Senza l'unità la riga resta senza link.
    assert.equal(signalHref(WS, { ...done, relatedEntityId: null }, useCaseHub), null);
    assert.equal(signalHref(WS, { ...done, relatedEntityType: "use_case" }, useCaseHub), null);
  }
  const s = signalEntry(WS, { id: ID(8), title: "Mappatura completata: Ufficio acquisti", description: "6 passi, 28,5 ore a settimana.", ...done, createdAt: "2026-11-16T09:30:00.000Z", read: false }, false);
  assert.equal(s.href, `/dashboard/${WS}/mapping/${UNIT}#classificazione`);
});

test("righe: segnale, dossier, use case", () => {
  const s = signalEntry(WS, { id: ID(1), title: "Nuovo use case", description: "x", signalType: "risk_alert", relatedEntityType: null, relatedEntityId: null, createdAt: "2026-10-27T09:30:00.123Z", read: false }, true);
  assert.deepEqual([s.key, s.source, s.activityAt, s.unread, s.href], [`s:${ID(1)}`, "segnale", "2026-10-27T09:30:00.123Z", true, null]);
  assert.equal(s.when, "27 ott, 10:30");
  const item: UcBellItem = { id: ID(2), ids: [ID(2)], workspaceId: WS, caseId: null, templateKey: "x", createdAt: "2026-10-27T09:00:00.000Z", when: "3 ore fa", context: null, title: "Riepilogo", description: null, href: null } as UcBellItem;
  assert.equal(dossierEntry(item, true).context, null);
  assert.equal(dossierEntry(item, false).context, "Realizzazioni");
  assert.equal(dossierEntry({ ...item, context: "XX-0012 · Smistamento" }, false).context, "XX-0012 · Smistamento");
  assert.equal(dossierEntry(item, true).unread, true);
  const n = noticeEntry(WS, { id: ID(3), useCaseId: UC, code: "RD-0004", title: "Fatture fornitori", kind: "risposte", answers: 2, unknowns: 0, documents: 0, followUp: null, lastEventAt: new Date("2026-10-27T11:00:00.456Z"), readAt: null }, NOW);
  assert.deepEqual(n.ref, { source: "use_case", id: ID(3), at: "2026-10-27T11:00:00.456Z" });
  assert.equal(n.context, "RD-0004 · Fatture fornitori");
  assert.equal(n.title, "Risposte arrivate");
  assert.equal(n.description, "2 risposte da verificare in «Cosa serve».");
  assert.equal(n.href, `/dashboard/${WS}/use-cases/${UC}?capitolo=cosa-serve`);
  assert.equal(n.unread, true);
});

test("(0025) «Pronto da avviare» porta a «Realizzazione», «Autorizza i fornitori» a Impostazioni, «Nessuna risposta» (senza_risposta) a «Richieste inviate»; risposte, documenti e informazioni complete a «Cosa serve»", () => {
  const row = (kind: Parameters<typeof noticeEntry>[1]["kind"]) =>
    noticeEntry(WS, { id: ID(4), useCaseId: UC, code: "RD-0004", title: "Fatture fornitori", kind, answers: 0, unknowns: 0, documents: 0, followUp: kind === "senza_risposta" ? "scaduta" : null, lastEventAt: new Date("2026-10-27T11:00:00.456Z"), readAt: null }, NOW);
  const ready = row("pronto");
  assert.deepEqual([ready.context, ready.title, ready.description, ready.href], [
    "RD-0004 · Fatture fornitori",
    "Pronto da avviare",
    "Non manca niente dal cliente: si può avviare la realizzazione.",
    `/dashboard/${WS}/use-cases/${UC}?capitolo=realizzazione`,
  ]);
  const suppliers = row("fornitori");
  assert.deepEqual([suppliers.context, suppliers.title, suppliers.description, suppliers.href], [
    "RD-0004 · Fatture fornitori",
    "Autorizza i fornitori",
    "Serve il tuo ok sui fornitori, in Impostazioni, per chiedere le informazioni di questo use case.",
    `/dashboard/${WS}/settings#sub-responsabili`,
  ]);
  for (const kind of ["risposte", "documenti", "complete"] as const) {
    assert.equal(row(kind).href, `/dashboard/${WS}/use-cases/${UC}?capitolo=cosa-serve`, kind);
    assert.equal(noticeHref(WS, { kind, useCaseId: UC }), `/dashboard/${WS}/use-cases/${UC}?capitolo=cosa-serve`, kind);
  }
  // «Nessuna risposta»: dove si chiede di nuovo, «Richieste inviate» di «Cosa serve» (rilascio 3: una piega chiusa).
  const silent = row("senza_risposta");
  assert.deepEqual([silent.title, silent.description, silent.href], [
    "Nessuna risposta",
    "Il link è scaduto e restano domande senza risposta.",
    `/dashboard/${WS}/use-cases/${UC}?capitolo=richieste`,
  ]);
  assert.equal(noticeHref(WS, { kind: "senza_risposta", useCaseId: UC }), `/dashboard/${WS}/use-cases/${UC}?capitolo=richieste`);
  // (8.0a) L'Agent Factory: il progetto dell'agente del dossier, dall'indirizzo breve dello use case.
  assert.deepEqual([...FACTORY_BELL_KINDS], [...FACTORY_NOTICE_KINDS], "gli stessi tipi della 0030");
  for (const kind of FACTORY_NOTICE_KINDS) {
    assert.equal(noticeHref(WS, { kind, useCaseId: UC }), `/dashboard/${WS}/use-cases/${UC}/progetto`, kind);
  }
});

test("dal client: riferimenti, corpi e istanti si controllano", () => {
  assert.deepEqual(parseBellReadRef({ source: "segnale", id: ID(1).toUpperCase() }), { source: "segnale", id: ID(1) });
  assert.deepEqual(parseBellReadRef({ source: "dossier", id: ID(1) }), { source: "dossier", id: ID(1) });
  assert.deepEqual(parseBellReadRef({ source: "use_case", id: ID(1), at: "2026-10-27T11:00:00.456Z" }), { source: "use_case", id: ID(1), at: "2026-10-27T11:00:00.456Z" });
  assert.equal(parseBellReadRef({ source: "use_case", id: ID(1) }), null, "senza at");
  assert.equal(parseBellReadRef({ source: "altro", id: ID(1) }), null);
  assert.equal(parseBellReadRef({ source: "segnale", id: "1" }), null);
  assert.equal(parseBellReadRef(null), null);
  assert.deepEqual(parseBellWriteBody({ op: "seen" }), { op: "seen" });
  assert.equal(parseBellWriteBody({ op: "seen", at: "x" }), null);
  assert.deepEqual(parseBellWriteBody({ op: "read", ref: { source: "segnale", id: ID(1) } }), { op: "read", ref: { source: "segnale", id: ID(1) } });
  assert.equal(parseBellWriteBody({ op: "read", ref: { source: "segnale", id: ID(1) }, extra: 1 }), null);
  assert.equal(parseBellWriteBody({ op: "read" }), null);
  assert.equal(parseBellWriteBody([]), null);
  assert.equal(parseUpTo("2026-10-27T11:00:00.456Z")?.toISOString(), "2026-10-27T11:00:00.456Z");
  assert.equal(parseUpTo("ieri"), null);
  assert.equal(parseUpTo(12), null);
  assert.equal(parseUpTo("2026-10-27"), null, "serve un istante");
});

test("(9b) «Il contesto è cambiato» porta alla sezione «Contesto» del progetto ed è per il ruolo nel caso; «Una risposta per «Cosa serve»» porta a «Cosa serve» e no", () => {
  assert.equal(noticeHref(WS, { kind: "contesto_nuovo", useCaseId: UC }), `/dashboard/${WS}/use-cases/${UC}/progetto#contesto`);
  assert.ok(CASE_TEAM_BELL_KINDS.includes("contesto_nuovo"), "arriva per il ruolo nel caso: chi costruisce, anche da fuori");
  assert.equal(noticeHref(WS, { kind: "dalla_call", useCaseId: UC }), `/dashboard/${WS}/use-cases/${UC}?capitolo=cosa-serve`);
  assert.equal(CASE_TEAM_BELL_KINDS.includes("dalla_call"), false, "solo per chi rivede il portafoglio, come «Cosa serve»");
  const entry = noticeEntry(
    WS,
    { id: ID(900), useCaseId: UC, code: "XX-0012", title: "Ordini automatici", kind: "contesto_nuovo", answers: 0, unknowns: 0, documents: 0, followUp: null, lastEventAt: new Date("2026-11-18T10:00:00.000Z"), readAt: null },
    NOW,
  );
  assert.deepEqual([entry.context, entry.title, entry.description, entry.href, entry.unread], [
    "XX-0012 · Ordini automatici",
    "Il contesto è cambiato",
    "Sono cambiati i fatti sul cliente che toccano questo use case.",
    `/dashboard/${WS}/use-cases/${UC}/progetto#contesto`,
    true,
  ]);
});

test("(8.3a) l'esercizio: otto tipi per il ruolo nel caso, alla sezione «Esercizio» del progetto; chiedere e approvare mai a chi costruisce da fuori", () => {
  assert.deepEqual([...ESERCIZIO_NOTICE_KINDS], ["allarme", "agente_fermo", "agente_acceso", "gradino_pronto", "gradino_chiesto", "gradino_nuovo", "gradino_modifica", "prova_finita"]);
  for (const kind of ESERCIZIO_NOTICE_KINDS) {
    assert.equal(noticeHref(WS, { kind, useCaseId: UC }), `/dashboard/${WS}/use-cases/${UC}/progetto#esercizio`, kind);
    assert.ok(CASE_TEAM_BELL_KINDS.includes(kind), `${kind}: per il ruolo nel caso, anche a chi non rivede il portafoglio`);
  }
  // Chi costruisce da fuori vede gli allarmi, l'agente fermo o acceso, il gradino cambiato, la prova; mai chiedere o approvare.
  for (const kind of ["allarme", "agente_fermo", "agente_acceso", "gradino_nuovo", "prova_finita"] as const) assert.ok(CASE_ONLY_BELL_KINDS.includes(kind), kind);
  for (const kind of ["gradino_pronto", "gradino_chiesto", "gradino_modifica"] as const) assert.ok(!CASE_ONLY_BELL_KINDS.includes(kind), kind);
  const entry = noticeEntry(
    WS,
    { id: ID(901), useCaseId: UC, code: "XX-0049", title: "Risposte ai preventivi", kind: "agente_fermo", answers: 0, unknowns: 0, documents: 0, followUp: null, lastEventAt: new Date("2026-10-27T10:00:00.000Z"), readAt: null },
    NOW,
  );
  assert.deepEqual([entry.context, entry.title, entry.description, entry.href], [
    "XX-0049 · Risposte ai preventivi",
    "L'agente è fermo",
    "Quello che arriva passa a una persona. Il motivo e «Riaccendi» sono in «Esercizio», nel progetto.",
    `/dashboard/${WS}/use-cases/${UC}/progetto#esercizio`,
  ]);
  // Ogni tipo dice che cosa è successo e dove guardare.
  for (const kind of ESERCIZIO_NOTICE_KINDS) {
    const e = noticeEntry(WS, { id: ID(902), useCaseId: UC, code: "XX-0049", title: "Risposte", kind, answers: 0, unknowns: 0, documents: 0, followUp: null, lastEventAt: NOW, readAt: null }, NOW);
    assert.ok(e.title.length > 0 && (e.description ?? "").length > 0, kind);
    assert.ok(e.description?.includes("«Esercizio», nel progetto"), `${kind}: dove guardare`);
  }
});

test("(8.3a, revisione) l'agente non legge ancora lo stato: le righe di fermo, riacceso e gradino dicono «registrato»", () => {
  const row = (kind: "agente_fermo" | "agente_acceso" | "gradino_nuovo" | "allarme", agentUnaware: boolean) =>
    noticeEntry(WS, { id: ID(950), useCaseId: UC, code: "XX-0049", title: "Risposte", kind, answers: 0, unknowns: 0, documents: 0, followUp: null, lastEventAt: NOW, readAt: null, agentUnaware }, NOW);
  assert.equal(row("agente_fermo", true).description, "Registrato; l'agente non lo legge ancora: si ferma davvero con il suo interruttore. Il resto è in «Esercizio», nel progetto.");
  assert.ok(row("agente_acceso", true).description?.startsWith("Registrato; l'agente non lo legge ancora: lavora come prima."));
  assert.ok(row("gradino_nuovo", true).description?.startsWith("Registrato; l'agente non lo legge ancora"));
  assert.equal(row("agente_fermo", false).description, "Quello che arriva passa a una persona. Il motivo e «Riaccendi» sono in «Esercizio», nel progetto.");
  assert.equal(row("allarme", true).description, row("allarme", false).description, "gli allarmi non cambiano");
});

test("(8.3b) la misura del mese porta al capitolo «Valore» della scheda; la proposta di miglioramento alla coda, nel pannello «Ricette»; mai a «Solo questo use case»", () => {
  assert.deepEqual([...VALORE_NOTICE_KINDS], ["misura", "miglioramento", "misura_non_so"]);
  assert.equal(noticeHref(WS, { kind: "misura", useCaseId: UC }), `/dashboard/${WS}/use-cases/${UC}?capitolo=valore`);
  assert.equal(noticeHref(WS, { kind: "miglioramento", useCaseId: UC }), `/dashboard/${WS}/agent-factory?apri=ricette`);
  // (B6b) «Non so» non porta un valore misurato: la campanella porta a «Misura del mese», nel progetto dell'agente.
  assert.equal(noticeHref(WS, { kind: "misura_non_so", useCaseId: UC }), `/dashboard/${WS}/use-cases/${UC}/progetto#misura`);
  for (const kind of VALORE_NOTICE_KINDS) {
    assert.ok(CASE_TEAM_BELL_KINDS.includes(kind), `${kind}: per il ruolo nel caso, anche a chi non rivede il portafoglio`);
    // La misura porta gli euro, che «Solo questo use case» non vede; la proposta chiede una revisione di Lateral Space.
    assert.ok(!CASE_ONLY_BELL_KINDS.includes(kind), `${kind}: mai a chi costruisce da fuori per un solo use case`);
  }
  const row = (kind: (typeof VALORE_NOTICE_KINDS)[number]) =>
    noticeEntry(WS, { id: ID(960), useCaseId: UC, code: "XX-0049", title: "Risposte ai preventivi", kind, answers: 0, unknowns: 0, documents: 0, followUp: null, lastEventAt: NOW, readAt: null }, NOW);
  assert.deepEqual([row("misura").context, row("misura").title, row("misura").description], [
    "XX-0049 · Risposte ai preventivi",
    "La misura del mese",
    "È arrivata la risposta sulla misura: il valore misurato è nella scheda e nel «Programma».",
  ]);
  assert.deepEqual([row("miglioramento").title, row("miglioramento").description], [
    "Una proposta di miglioramento",
    "È una pull request da rivedere: la approva una persona di Lateral Space diversa da chi l'ha aperta. È nelle «Ricette» dell'Agent Factory.",
  ]);
  // (B6b) Il referente ha risposto «Non so»: il suo testo, mai «il valore misurato è nella scheda».
  assert.deepEqual([row("misura_non_so").title, row("misura_non_so").description], [
    "La misura del mese",
    "Il referente ha risposto «Non so» sulla misura. Lo stato del mese è in «Misura del mese», nel progetto.",
  ]);
});
