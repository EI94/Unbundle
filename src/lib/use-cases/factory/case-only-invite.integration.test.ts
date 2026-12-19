import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";

// «Solo questo use case», la 8.0d-2 (RILASCIO-8.0d-ESTERNI-FASE-2.md §2.2-§2.4, §2.8, §2.10) sulle query vere, sul
// database del pacchetto: l'invito da «Chi costruisce» e i suoi controlli in ordine, il token mai salvato, «Rimanda» e
// «Annulla», l'accettazione con l'invito vero (B10), le e-mail `invito_caso` e `invito_accettato` (B14), «Aggiungi» un caso
// in più, le righe di «Chi costruisce», il to-do «Aggiungi … al team» che si completa da Persone, «Togli» anche senza
// concessioni (B9), il repository suo all'invito (B8).
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1). Dati sintetici
//   («Cliente Demo», XI-…, e-mail `.test`), creati e cancellati qui. Le e-mail passano da un trasporto finto: niente rete.
//   I token non si stampano mai.
const url = process.env.DATABASE_URL;
const enabled = process.env.HUB_TEST_ISOLATED === "true" && Boolean(url);
if (enabled) {
  const parsed = new URL(url!);
  if (parsed.hostname !== "127.0.0.1" || process.env.UC_TEST_DATABASE_URL !== url) throw new Error("Hub DB tests need a loopback DATABASE_URL equal to UC_TEST_DATABASE_URL");
  if (!/^\/hub_[a-z0-9][a-z0-9_]{0,39}$/.test(parsed.pathname)) throw new Error("Run this suite only on a package database hub_<id>");
}
const opts = { skip: !enabled };

type Row = Record<string, unknown>;
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let exec: import("../../db/uc-executor.ts").UcExecutor;
let invites: typeof import("../../db/queries/use-case-builder-invites.ts");
let team: typeof import("../../db/queries/use-case-workspace-team.ts");
let builders: typeof import("../../db/queries/use-case-builders.ts");
let ucCases: typeof import("../../db/queries/uc-cases.ts");
let mail: typeof import("./case-only-invite-email.ts");

const LS = "ls.test";
const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
/**
 * Il workspace A (organizzazione A) e il workspace B.
 * - lead: Lateral Space, manager (Responsabile della trasformazione) e responsabile di A1, A2, A4, A7 e B1;
 * - lead2: Lateral Space, Analista in A, responsabile solo di A3;
 * - c: Contributore in A; p: segue un corso in A; om: membro dell'organizzazione A;
 * - x1, x2, x3: persone nuove, da invitare; other: l'account sbagliato;
 * - e5: «Solo questo use case» in A con la concessione per A1 e senza la riga (il to-do «Aggiungi … al team»);
 * - e6: «Solo questo use case» in A senza concessioni (lo use case cancellato);
 * - y1, y2: persone da fuori per le gare di «Togli» e per gli inviti di un'uscita da un caso solo (in fondo).
 */
const people = ["lead", "lead2", "c", "p", "om", "x1", "x2", "x3", "other", "e5", "e6", "y1", "y2"] as const;
type Person = (typeof people)[number];
const ids = {
  orgA: randomUUID(),
  orgB: randomUUID(),
  wsA: randomUUID(),
  wsB: randomUUID(),
  template: randomUUID(),
  ...(Object.fromEntries(["A1", "A2", "A3", "A4", "A5", "A6", "A7", "B1"].map((k) => [`uc${k}`, randomUUID()])) as Record<`uc${"A1" | "A2" | "A3" | "A4" | "A5" | "A6" | "A7" | "B1"}`, string>),
  ...(Object.fromEntries(["A1", "A2", "A3", "A4", "A7", "B1"].map((k) => [`case${k}`, randomUUID()])) as Record<`case${"A1" | "A2" | "A3" | "A4" | "A7" | "B1"}`, string>),
  ...(Object.fromEntries(people.map((p) => [p, randomUUID()])) as Record<Person, string>),
};
const EMAIL: Record<Person, string> = Object.fromEntries(
  people.map((p) => [p, p === "lead" || p === "lead2" ? `${p}-${suffix}@${LS}` : `${p}-${suffix}@altra.test`]),
) as Record<Person, string>;
const CODE = { A1: "XI-0011", A2: "XI-0012", A3: "XI-0013", A4: "XI-0014", A5: "XI-0015", A6: "XI-0016", A7: "XI-0017", B1: "XJ-0011" };
const OWN_REPO = `Prova/solo-${suffix}`;
const FAMILY_REPO = `Prova/famiglia-${suffix}`;
/** I token creati qui: nessuno deve finire nel database. */
const tokens: string[] = [];
const outbox: { to: string; subject: string; text: string; key: string }[] = [];
const mailer = {
  async send(email: { to: string; subject: string; text: string }, o: { idempotencyKey: string }) {
    outbox.push({ to: email.to, subject: email.subject, text: email.text, key: o.idempotencyKey });
    return { ok: true as const };
  },
};
const ENV = { UC_ENABLED: "true", RESEND_API_KEY: "re_test_finto", UC_EMAIL_FROM: "Lateral Space via Unbundle <test@example.test>", NEXT_PUBLIC_APP_URL: "http://localhost:3000", UC_LS_EMAIL_DOMAINS: LS };

/** Un invito con i controlli veri; il token resta in memoria (e nell'elenco `tokens`, per la prova che non è nel database). */
async function invite(email: string, useCaseId: string, o: { by?: Person; consent?: unknown } = {}) {
  const created = await invites.createCaseOnlyInvite(exec, { workspaceId: ids.wsA, actorUserId: ids[o.by ?? "lead"], email, useCaseId, consent: o.consent ?? true, lsDomains: [LS] });
  if (created.ok) tokens.push(created.value.token);
  return created;
}
const code = (r: { ok: boolean; code?: string }) => (r.ok ? "ok" : r.code);
const membership = async (person: Person) => (await q(`SELECT role::text AS role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2`, [ids.wsA, ids[person]]))[0]?.role ?? null;
const grants = async (person: Person) =>
  (await q(`SELECT use_case_id FROM use_case_external_builders WHERE workspace_id = $1 AND user_id = $2 ORDER BY use_case_id`, [ids.wsA, ids[person]])).map((r) => String(r.use_case_id));
const liveInvites = async (email: string) =>
  (await q(`SELECT id FROM workspace_invitations WHERE workspace_id = $1 AND lower(email) = lower($2) AND revoked_at IS NULL AND used_count < max_uses`, [ids.wsA, email])).map((r) => String(r.id));

before(async () => {
  if (!enabled) return;
  process.env.UC_ENABLED = "true";
  process.env.UC_WORKSPACE_IDS = `${ids.wsA},${ids.wsB}`;
  process.env.UC_LS_EMAIL_DOMAINS = LS;
  process.env.USE_CASE_HUB_WORKSPACES = `${ids.wsA},${ids.wsB}`;
  delete process.env.VERCEL_ENV;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  await (await import("../../db/ensure-schema.ts")).ensureDbSchema();
  exec = (await import("../../db/uc-executor.ts")).ucExecutorForUrl(url!);
  invites = await import("../../db/queries/use-case-builder-invites.ts");
  team = await import("../../db/queries/use-case-workspace-team.ts");
  builders = await import("../../db/queries/use-case-builders.ts");
  ucCases = await import("../../db/queries/uc-cases.ts");
  mail = await import("./case-only-invite-email.ts");

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Cliente Demo A', $2), ($3, 'Cliente Demo B', $4)`, [ids.orgA, `org-inv-a-${suffix}`, ids.orgB, `org-inv-b-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Cliente Demo'), ($3, $4, 'Cliente Demo B')`, [ids.wsA, ids.orgA, ids.wsB, ids.orgB]);
  for (const person of people) {
    if (person === "x1" || person === "x2" || person === "x3") continue; // l'account nasce dopo l'invito
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [ids[person], EMAIL[person], `Prova ${person}`]);
  }
  const wsRole: Partial<Record<Person, string>> = { lead: "transformation_lead", lead2: "analyst", c: "contributor", p: "learner", e5: "esterno_caso", e6: "esterno_caso" };
  for (const [person, role] of Object.entries(wsRole) as [Person, string][]) {
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.wsA, ids[person], role]);
  }
  await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, 'transformation_lead'::member_role)`, [ids.wsB, ids.lead]);
  await q(`INSERT INTO memberships (organization_id, user_id, role) VALUES ($1::uuid, $2::uuid, 'contributor'::member_role)`, [ids.orgA, ids.om]);
  const ucRows = (["A1", "A2", "A3", "A4", "A5", "A6", "A7"] as const).map((k) => [ids[`uc${k}`], ids.wsA, `Caso di prova ${k}`, CODE[k]] as const);
  for (const [id, ws, title, c] of [...ucRows, [ids.ucB1, ids.wsB, "Caso di prova B1", CODE.B1] as const]) {
    await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, $3, $4)`, [id, ws, title, c]);
  }
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova inviti', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.inviti_${suffix}`, randomBytes(32).toString("hex")],
  );
  const dossiers: [string, string, string, string, string, string, Person][] = [
    [ids.caseA1, ids.wsA, ids.orgA, ids.ucA1, `XI1-${SUFFIX}`, "pronto_sviluppo", "lead"],
    [ids.caseA2, ids.wsA, ids.orgA, ids.ucA2, `XI2-${SUFFIX}`, "pronto_sviluppo", "lead"],
    [ids.caseA3, ids.wsA, ids.orgA, ids.ucA3, `XI3-${SUFFIX}`, "pronto_sviluppo", "lead2"],
    [ids.caseA4, ids.wsA, ids.orgA, ids.ucA4, `XI4-${SUFFIX}`, "pronto_sviluppo", "lead"],
    [ids.caseA7, ids.wsA, ids.orgA, ids.ucA7, `XI7-${SUFFIX}`, "chiuso", "lead"],
    [ids.caseB1, ids.wsB, ids.orgB, ids.ucB1, `XJ1-${SUFFIX}`, "pronto_sviluppo", "lead"],
  ];
  for (const [caseId, ws, org, uc, c, status, lead] of dossiers) {
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova inviti', $7, now())`,
      [caseId, ws, org, uc, ids.template, c, status],
    );
    await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [caseId, ids[lead]]);
  }
  // A2 ha un repository suo; A4 sta in quello di una famiglia con A5 (D4).
  await q(`INSERT INTO use_case_repos (use_case_id, workspace_id, repo, folder) VALUES ($1, $2, $3, 'casi/a2'), ($4, $2, $5, 'casi/a4'), ($6, $2, $5, 'casi/a5')`, [
    ids.ucA2,
    ids.wsA,
    OWN_REPO,
    ids.ucA4,
    FAMILY_REPO,
    ids.ucA5,
  ]);
  // e5: la concessione per A1, la riga no.
  await q(`INSERT INTO use_case_external_builders (workspace_id, user_id, use_case_id, added_by_user_id) VALUES ($1, $2, $3, $4)`, [ids.wsA, ids.e5, ids.ucA1, ids.lead]);
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [[ids.wsA, ids.wsB]]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = ANY($1::uuid[])`, [[ids.orgA, ids.orgB]]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [people.map((p) => ids[p])]);
});

test("gli use case offerti: i dossier aperti; spenti quelli di cui non sei responsabile e quelli in un repository con altri casi", opts, async () => {
  const choices = await invites.caseOnlyInviteChoices(exec, { workspaceId: ids.wsA, actorUserId: ids.lead });
  assert.deepEqual(
    choices.map((c) => [c.code, c.blocked]),
    [
      [CODE.A1, null],
      [CODE.A2, null],
      [CODE.A3, { reason: "non_responsabile" }],
      [CODE.A4, { reason: "repo_condiviso", repo: FAMILY_REPO }],
    ],
    "A5 e A6 senza dossier, A7 chiuso, B1 di un altro workspace: non si offrono",
  );
  assert.equal(choices[0].caseId, ids.caseA1);
});

test("§2.2: i controlli in ordine (sonda, e-mail, responsabile, repository, spunta) e niente scritto quando rifiuta", opts, async () => {
  assert.equal(code(await invite("non-una-email", ids.ucA1)), "dati_non_validi");
  assert.equal(code(await invite(EMAIL.x1, "non-uno-uuid")), "dati_non_validi");
  // L'e-mail prima del caso e della spunta.
  assert.equal(code(await invite(`persona-${suffix}@${LS}`, ids.ucA3, { consent: false })), "di_lateral_space");
  assert.equal(code(await invite(EMAIL.c.toUpperCase(), ids.ucA1)), "gia_nel_workspace", "un collaboratore (anche con le maiuscole)");
  assert.equal(code(await invite(EMAIL.lead2, ids.ucA1)), "di_lateral_space");
  assert.equal(code(await invite(EMAIL.om, ids.ucA1)), "gia_nel_workspace", "un membro dell'organizzazione");
  assert.equal(code(await invite(EMAIL.p, ids.ucA3)), "segue_un_corso", "chi segue un corso, prima del responsabile");
  // Il caso: responsabile, repository suo, aperto; poi la spunta.
  const notLead = await invite(EMAIL.x1, ids.ucA3);
  assert.deepEqual([code(notLead), !notLead.ok && notLead.facts.code], ["non_responsabile", CODE.A3]);
  const shared = await invite(EMAIL.x1, ids.ucA4, { consent: false });
  assert.deepEqual([code(shared), !shared.ok && shared.facts.repo], ["repo_condiviso", FAMILY_REPO], "B8: il repository della famiglia, prima della spunta");
  assert.equal(code(await invite(EMAIL.x1, ids.ucA6)), "caso_non_aperto", "senza dossier");
  assert.equal(code(await invite(EMAIL.x1, ids.ucA7)), "caso_non_aperto", "dossier chiuso");
  assert.equal(code(await invite(EMAIL.x1, ids.ucB1)), "caso_assente", "lo use case di un altro workspace");
  assert.equal(code(await invite(EMAIL.x1, ids.ucA1, { consent: false })), "spunta_mancante");
  assert.equal(code(await invite(EMAIL.x1, ids.ucA1, { consent: "true" })), "spunta_mancante", "la spunta è un sì vero, non un testo");
  assert.deepEqual(await liveInvites(EMAIL.x1), [], "nessun rifiuto scrive un invito");
  // Il manager che non è responsabile di A3 non invita lì; lead2, che lo è, sì (la guardia del manager la fa l'azione).
  assert.equal(code(await invite(EMAIL.x2, ids.ucA1, { by: "lead2" })), "non_responsabile");
  // La sonda: senza la 0043 (o se non risponde) si chiude.
  const broken = { batch: async () => Promise.reject(new Error("sonda giù")) };
  assert.equal(await invites.caseOnlyInvitesReady(broken as never), false);
  assert.equal(code(await invites.createCaseOnlyInvite(broken as never, { workspaceId: ids.wsA, actorUserId: ids.lead, email: EMAIL.x1, useCaseId: ids.ucA1, consent: true, lsDomains: [LS] })), "non_disponibile");
});

test("§2.2: l'invito e il suo caso in una transazione; un uso, 7 giorni, l'e-mail; il token mai nel database; un link vivo per persona e caso", opts, async () => {
  const created = await invite(`  ${EMAIL.x1.toUpperCase()} `, ids.ucA1);
  assert.ok(created.ok, created.ok ? "" : created.code);
  if (!created.ok) return;
  const v = created.value;
  assert.deepEqual([v.email, v.code, v.caseId, v.clientName, v.useCaseId], [EMAIL.x1, CODE.A1, ids.caseA1, "Cliente Demo", ids.ucA1]);
  assert.match(v.token, /^[A-Za-z0-9_-]{43}$/);
  const [row] = await q(
    `SELECT i.role::text AS role, i.email, i.max_uses, i.used_count, i.created_by_user_id, i.token_hash, i.revoked_at,
       abs(extract(epoch FROM (i.expires_at - (now() AT TIME ZONE 'UTC'))) - 7 * 86400) < 300 AS seven_days,
       (SELECT bi.use_case_id FROM use_case_builder_invites bi WHERE bi.invitation_id = i.id) AS use_case_id
     FROM workspace_invitations i WHERE i.id = $1`,
    [v.invitationId],
  );
  assert.deepEqual(
    [row.role, row.email, row.max_uses, row.used_count, row.created_by_user_id, row.revoked_at, row.seven_days, row.use_case_id],
    ["esterno_caso", EMAIL.x1, 1, 0, ids.lead, null, true, ids.ucA1],
  );
  assert.equal(row.token_hash, createHash("sha256").update(v.token, "utf8").digest("hex"), "solo l'impronta");
  // Lo stesso invito di nuovo: quello di prima non vale più, il link vivo è uno.
  const again = await invite(EMAIL.x1, ids.ucA1);
  assert.ok(again.ok);
  assert.deepEqual(await liveInvites(EMAIL.x1), [again.ok ? again.value.invitationId : ""]);
});

test("B14: l'e-mail `invito_caso` solo con l'ok del cliente ai sub-responsabili, solo all'invitato, con il link; senza, il link a chi invita", opts, async () => {
  const created = await invite(EMAIL.x2, ids.ucA2);
  assert.ok(created.ok);
  if (!created.ok) return;
  const before = outbox.length;
  assert.deepEqual(await mail.sendCaseOnlyInviteEmail(exec, created.value, { workspaceId: ids.wsA, env: ENV, mailer }), { sent: false, reason: "sub_responsabili_mancanti" });
  assert.equal(outbox.length, before, "senza l'ok non parte niente");
  await q(`INSERT INTO uc_subprocessor_acks (workspace_id, list_version, statement_text, declared_by_user_id, declared_by_role) VALUES ($1::uuid, '2026-10', 'Autorizzazione di prova', $2::uuid, 'transformation_lead')`, [
    ids.wsA,
    ids.lead,
  ]);
  assert.deepEqual(await mail.sendCaseOnlyInviteEmail(exec, created.value, { workspaceId: ids.wsA, env: { ...ENV, RESEND_API_KEY: "" }, mailer }), { sent: false, reason: "email_non_configurata" });
  assert.deepEqual(await mail.sendCaseOnlyInviteEmail(exec, created.value, { workspaceId: ids.wsA, env: ENV, mailer }), { sent: true });
  const sent = outbox.slice(before);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, EMAIL.x2, "solo all'e-mail dell'invito");
  assert.ok(sent[0].text.includes(`http://localhost:3000/invite/${created.value.token}`), "il link con il token, solo nell'e-mail");
  assert.match(sent[0].subject, /^Cliente Demo: costruisci il caso d'uso «/);
  assert.doesNotMatch(sent[0].subject, /XI-\d{4}/, "mai il codice nell'oggetto");
  assert.match(sent[0].text, new RegExp(`${CODE.A2} · Caso di prova A2`));
  assert.equal(sent[0].key, `invito_caso:${created.value.invitationId}:a1`);
  // Un invio che non riesce: il link resta a chi invita.
  const failing = { send: async () => ({ ok: false as const, code: "errore_invio", ambiguous: true }) };
  assert.deepEqual(await mail.sendCaseOnlyInviteEmail(exec, created.value, { workspaceId: ids.wsA, env: ENV, mailer: failing }), { sent: false, reason: "invio_non_riuscito" });
});

test("«Chi costruisce»: gli inviti in attesa e quelli scaduti (con «Rimanda»), mai quelli usati o annullati", opts, async () => {
  const pending = await invite(EMAIL.x2, ids.ucA1);
  const expired = await invite(`scaduto-${suffix}@altra.test`, ids.ucA1);
  const revoked = await invite(`annullato-${suffix}@altra.test`, ids.ucA1);
  assert.ok(pending.ok && expired.ok && revoked.ok);
  if (!pending.ok || !expired.ok || !revoked.ok) return;
  await q(`UPDATE workspace_invitations SET expires_at = (now() AT TIME ZONE 'UTC') - interval '1 day' WHERE id = $1`, [expired.value.invitationId]);
  assert.deepEqual(await invites.revokeCaseOnlyInvite(exec, { workspaceId: ids.wsA, invitationId: revoked.value.invitationId }), { ok: true, value: { revoked: true } });
  assert.deepEqual(await invites.revokeCaseOnlyInvite(exec, { workspaceId: ids.wsA, invitationId: revoked.value.invitationId }), { ok: true, value: { revoked: false } }, "di nuovo: va bene lo stesso");
  const rows = await invites.listCaseOnlyInvites(exec, ids.wsA);
  const find = (id: string) => rows.find((r) => r.invitationId === id);
  assert.deepEqual([find(pending.value.invitationId)?.code, find(pending.value.invitationId)?.expired], [CODE.A1, false]);
  assert.equal(find(expired.value.invitationId)?.expired, true);
  assert.equal(find(revoked.value.invitationId), undefined);
  assert.ok(rows.every((r) => !JSON.stringify(r).includes("token")), "nessun token nelle righe");
  // Un invito di un altro workspace non si annulla da qui.
  assert.equal(code(await invites.revokeCaseOnlyInvite(exec, { workspaceId: ids.wsB, invitationId: pending.value.invitationId })), "non_trovato");
});

test("§2.4 «Rimanda»: un invito nuovo con gli stessi controlli e il vecchio revocato insieme; uno scaduto si rimanda, uno usato o annullato no", opts, async () => {
  const old = await invite(`rimanda-${suffix}@altra.test`, ids.ucA2);
  assert.ok(old.ok);
  if (!old.ok) return;
  await q(`UPDATE workspace_invitations SET expires_at = (now() AT TIME ZONE 'UTC') - interval '1 day' WHERE id = $1`, [old.value.invitationId]);
  const resent = await invites.resendCaseOnlyInvite(exec, { workspaceId: ids.wsA, actorUserId: ids.lead, invitationId: old.value.invitationId, lsDomains: [LS] });
  assert.ok(resent.ok, resent.ok ? "" : resent.code);
  if (!resent.ok) return;
  tokens.push(resent.value.token);
  assert.notEqual(resent.value.invitationId, old.value.invitationId);
  assert.deepEqual([resent.value.replacedId, resent.value.code], [old.value.invitationId, CODE.A2]);
  const [was] = await q(`SELECT revoked_at IS NOT NULL AS revoked FROM workspace_invitations WHERE id = $1`, [old.value.invitationId]);
  assert.equal(was.revoked, true);
  assert.equal(code(await invites.resendCaseOnlyInvite(exec, { workspaceId: ids.wsA, actorUserId: ids.lead, invitationId: old.value.invitationId, lsDomains: [LS] })), "annullato");
  // Chi non è responsabile del caso non lo rimanda.
  assert.equal(code(await invites.resendCaseOnlyInvite(exec, { workspaceId: ids.wsA, actorUserId: ids.lead2, invitationId: resent.value.invitationId, lsDomains: [LS] })), "non_responsabile");
  // Nel frattempo il repository del caso è entrato in una famiglia: «Rimanda» rifiuta, come l'invito (D4).
  await q(`INSERT INTO use_case_repos (use_case_id, workspace_id, repo, folder) VALUES ($1, $2, $3, 'casi/a5-bis')`, [ids.ucA5, ids.wsA, OWN_REPO]);
  try {
    assert.equal(code(await invites.resendCaseOnlyInvite(exec, { workspaceId: ids.wsA, actorUserId: ids.lead, invitationId: resent.value.invitationId, lsDomains: [LS] })), "repo_condiviso");
  } finally {
    await q(`DELETE FROM use_case_repos WHERE use_case_id = $1 AND folder = 'casi/a5-bis'`, [ids.ucA5]);
  }
});

test("B10 con l'invito vero: e-mail diversa, non verificata, invito annullato: niente; poi membership e concessione insieme, il doppio clic no", opts, async () => {
  const { acceptWorkspaceInvitation } = await import("../../db/queries/workspace-collaboration.ts");
  await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, 'Prova x1', now())`, [ids.x1, EMAIL.x1]);
  const accept = (token: string, person: Person, email = EMAIL[person], emailVerified = true) => acceptWorkspaceInvitation({ token, userId: ids[person], userEmail: email, emailVerified });
  const live = await invite(EMAIL.x1, ids.ucA1);
  assert.ok(live.ok);
  if (!live.ok) return;
  assert.deepEqual(await accept(live.value.token, "other"), { ok: false, reason: "email_mismatch" });
  assert.deepEqual(await accept(live.value.token, "x1", EMAIL.x1, false), { ok: false, reason: "email_unverified" });
  const cancelled = await invite(EMAIL.x1, ids.ucA2);
  assert.ok(cancelled.ok);
  if (!cancelled.ok) return;
  await invites.revokeCaseOnlyInvite(exec, { workspaceId: ids.wsA, invitationId: cancelled.value.invitationId });
  assert.deepEqual(await accept(cancelled.value.token, "x1"), { ok: false, reason: "revoked" });
  assert.equal(await membership("x1"), null);
  assert.deepEqual(await grants("x1"), []);
  // L'invito giusto: la membership `esterno_caso` e la concessione per A1, insieme; il doppio clic trova il link usato.
  assert.deepEqual(await accept(live.value.token, "x1"), { ok: true, workspaceId: ids.wsA, outcome: "joined", role: "esterno_caso", caseOnlyUseCaseId: ids.ucA1 });
  assert.deepEqual(await accept(live.value.token, "x1"), { ok: false, reason: "used" });
  assert.equal(await membership("x1"), "esterno_caso");
  assert.deepEqual(await grants("x1"), [ids.ucA1]);
  assert.equal(code(await invites.revokeCaseOnlyInvite(exec, { workspaceId: ids.wsA, invitationId: live.value.invitationId })), "gia_usato", "un invito usato non si annulla");
  assert.equal(code(await invites.resendCaseOnlyInvite(exec, { workspaceId: ids.wsA, actorUserId: ids.lead, invitationId: live.value.invitationId, lsDomains: [LS] })), "gia_usato");
  // La riga del dossier, con chi ha invitato come attore: una volta sola.
  assert.equal(await team.joinCaseOnlyDossier(exec, { workspaceId: ids.wsA, userId: ids.x1, useCaseId: ids.ucA1, lsDomains: [LS] }), "aggiunto");
  assert.equal(await team.joinCaseOnlyDossier(exec, { workspaceId: ids.wsA, userId: ids.x1, useCaseId: ids.ucA1, lsDomains: [LS] }), "gia_dentro");
  assert.equal(await builders.isExternalBuilderOfCase(exec, { caseId: ids.caseA1, userId: ids.x1, lsDomains: [LS] }), true);
});

test("§2.8 `invito_accettato`: in coda una volta a chi ha invitato, solo id; parte a Lateral Space con il nome, il caso e il repository", opts, async () => {
  const live = (await q(`SELECT i.id FROM workspace_invitations i JOIN workspace_invitation_acceptances a ON a.invitation_id = i.id WHERE a.user_id = $1`, [ids.x1]))[0];
  assert.ok(live);
  const noticeId = await invites.queueCaseOnlyAccepted(exec, { workspaceId: ids.wsA, invitationId: String(live.id), userId: ids.x1 });
  assert.ok(noticeId);
  assert.equal(await invites.queueCaseOnlyAccepted(exec, { workspaceId: ids.wsA, invitationId: String(live.id), userId: ids.x1 }), null, "una per invito");
  assert.equal(await invites.queueCaseOnlyAccepted(exec, { workspaceId: ids.wsA, invitationId: String(live.id), userId: ids.x2 }), null, "solo per chi l'ha accettato");
  const [row] = await q(`SELECT recipient_user_id, template_key, case_id, payload FROM uc_notifications WHERE id = $1`, [noticeId]);
  assert.deepEqual([row.recipient_user_id, row.template_key, row.case_id], [ids.lead, "invito_accettato", null]);
  assert.deepEqual(Object.keys(row.payload as Row).sort(), ["builder", "queuedAt", "useCase"]);
  // Il repository suo per A1, poi l'invio con il trasporto finto.
  await q(`INSERT INTO use_case_repos (use_case_id, workspace_id, repo, folder) VALUES ($1, $2, $3, 'casi/a1')`, [ids.ucA1, ids.wsA, `Prova/a1-${suffix}`]);
  const dispatch = await import("../../db/queries/uc-notifications-dispatch.ts");
  const before = outbox.length;
  await dispatch.dispatchQueue(exec, { env: ENV, mailer, sendIntervalMs: 0, notificationId: noticeId! });
  const [status] = await q(`SELECT status, error FROM uc_notifications WHERE id = $1`, [noticeId]);
  assert.equal(status.status, "inviata", JSON.stringify(status));
  const sent = outbox.slice(before);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, EMAIL.lead);
  assert.match(sent[0].subject, /^Cliente Demo: invito accettato «/);
  assert.doesNotMatch(sent[0].subject, /Prova x1|XI-\d{4}/, "né il nome né il codice nell'oggetto");
  assert.match(sent[0].text, /Prova x1 ha accettato l'invito e costruisce XI-0011 da fuori\./);
  assert.ok(sent[0].text.includes(`Su GitHub dai la scrittura su Prova/a1-${suffix}`));
  assert.match(sent[0].text, /\/dashboard\/[0-9a-f-]{36}\/agent-factory/);
});

test("§2.2 punto 7: «Aggiungi» un caso in più a «Solo questo use case», con gli stessi controlli e la spunta; mai «tutti»; gli altri casi restano", opts, async () => {
  const add = (where: unknown, consent: unknown = true, by: Person = "lead") => team.addExternalBuilder(exec, { workspaceId: ids.wsA, actorUserId: ids[by], userId: ids.x1, where, consent, lsDomains: [LS] });
  assert.equal(code(await add("tutti")), "solo_questo_use_case");
  assert.equal(code(await add([ids.ucA2], false)), "spunta_mancante");
  assert.equal(code(await add([ids.ucA3])), "non_responsabile");
  assert.equal(code(await add([ids.ucA4])), "repo_condiviso");
  assert.equal(code(await add([ids.ucA6])), "caso_non_aperto");
  assert.deepEqual(await grants("x1"), [ids.ucA1], "nessun rifiuto scrive");
  const added = await add([ids.ucA2]);
  assert.ok(added.ok, added.ok ? "" : added.message);
  if (!added.ok) return;
  assert.deepEqual([added.value.caseOnly, added.value.entered, added.value.left], [true, [CODE.A2], []]);
  assert.deepEqual(await grants("x1"), [ids.ucA1, ids.ucA2].sort());
  assert.equal(await membership("x1"), "esterno_caso");
  assert.equal(await builders.isExternalBuilderOfCase(exec, { caseId: ids.caseA2, userId: ids.x1, lsDomains: [LS] }), true, "costruisce anche A2");
  const [notice] = await q(`SELECT count(*)::int AS n FROM uc_notifications WHERE recipient_user_id = $1 AND template_key = 'team_aggiunto'`, [ids.x1]);
  assert.equal(notice.n, 0, "`team_aggiunto` mai a chi entra con un invito, né per un caso in più");
});

test("«Aggiungi»: la scrittura rilegge responsabile, dossier aperto e repository suo (uc_require), anche senza i controlli di prima", opts, async () => {
  const { runUcBatch } = await import("../../db/uc-executor.ts");
  // Le istruzioni da sole, come se i controlli fossero passati un attimo prima e poi le cose fossero cambiate.
  const write = (useCaseIds: string[], by: Person = "lead") => runUcBatch(exec, builders.addCaseOnlyGrantStatements({ workspaceId: ids.wsA, userId: ids.x1, useCaseIds, actorUserId: ids[by] }));
  for (const [label, useCaseIds, by] of [
    ["non responsabile", [ids.ucA3], "lead"],
    ["repository con altri casi", [ids.ucA4], "lead"],
    ["senza dossier", [ids.ucA6], "lead"],
    ["dossier chiuso", [ids.ucA7], "lead"],
    ["uno buono e uno no", [ids.ucA1, ids.ucA3], "lead"],
    ["chi agisce non è responsabile", [ids.ucA1], "lead2"],
  ] as const) {
    const run = await write([...useCaseIds], by);
    assert.deepEqual([run.ok, !run.ok && run.code], [false, "condizioni_cambiate"], label);
  }
  assert.deepEqual(await grants("x1"), [ids.ucA1, ids.ucA2].sort(), "niente scritto");
  // Un caso che ha già, con chi ne è responsabile: le condizioni valgono e non cambia niente.
  assert.equal((await write([ids.ucA1])).ok, true);
});

test("le righe di «Chi costruisce»: «da fuori · solo …», «da aggiungere al team di …», «… è chiuso», senza concessioni", opts, async () => {
  const rows = await team.listBuilders(exec, ids.wsA, [LS]);
  const of = (person: Person) => rows.find((r) => r.userId === ids[person])?.caseOnly ?? null;
  const x1 = of("x1");
  assert.deepEqual([x1?.codes, [...(x1?.useCaseIds ?? [])].sort(), x1?.state], [[CODE.A1, CODE.A2], [ids.ucA1, ids.ucA2].sort(), { kind: "cli", connected: false }]);
  assert.deepEqual(of("e5")?.state, { kind: "da_aggiungere", code: CODE.A1 });
  assert.deepEqual(of("e6"), { codes: [], useCaseIds: [], state: { kind: "senza_caso" } });
  await q(`UPDATE uc_cases SET status = 'chiuso' WHERE id = $1`, [ids.caseA2]);
  try {
    const closed = (await team.listBuilders(exec, ids.wsA, [LS])).find((r) => r.userId === ids.x1)?.caseOnly?.state;
    assert.deepEqual(closed, { kind: "chiuso", code: CODE.A2 });
  } finally {
    await q(`UPDATE uc_cases SET status = 'pronto_sviluppo' WHERE id = $1`, [ids.caseA2]);
  }
  // Chi costruisce nella 8.0c e il team di Lateral Space non hanno la riga «Solo questo use case».
  assert.ok(rows.filter((r) => r.caseOnly).every((r) => [ids.x1, ids.e5, ids.e6].includes(r.userId)));
});

test("il to-do «Aggiungi … al team» si completa da Persone: il responsabile sceglie e5, solo come osservatore", opts, async () => {
  const chores = await builders.caseOnlyChores(exec, { workspaceId: ids.wsA, viewerUserId: ids.lead, lsManager: true });
  assert.deepEqual(chores.add.map((c) => [c.userId, c.code]), [[ids.e5, CODE.A1]]);
  // Il team del dossier: chi è «Solo questo use case» con la concessione per A1 (x1 è dentro, e5 aspetta).
  const grantees = await builders.caseOnlyGranteesOfCase(exec, { workspaceId: ids.wsA, caseId: ids.caseA1 });
  assert.deepEqual(
    new Map(grantees.map((g) => [g.userId, [g.member, g.otherCases]])),
    new Map([
      [ids.e5, [false, false]],
      [ids.x1, [true, true]],
    ]),
  );
  assert.deepEqual(await builders.caseOnlyGranteesOfCase(exec, { workspaceId: ids.wsA, caseId: ids.caseA3 }), [], "in A3 nessuno");
  const ctx = async (person: Person, caseId: string): Promise<import("../../db/queries/uc-cases.ts").UcCommandContext> => {
    const user = await ucCases.loadUserContext(exec, ids[person], [LS]);
    assert.ok(user);
    const roles = await ucCases.loadCaseRoles(exec, caseId, user, [LS]);
    return { workspaceId: ids.wsA, caseId, actor: { type: "utente", userId: ids[person], roles: roles.effective }, user, lsDomains: [LS] };
  };
  const otherRole = await ucCases.addCaseMember(exec, await ctx("lead", ids.caseA1), { userId: ids.e5, role: "ai_board" });
  assert.deepEqual([otherRole.ok, !otherRole.ok && otherRole.code], [false, "solo_osservatore"]);
  const notLead = await ucCases.addCaseMember(exec, await ctx("lead2", ids.caseA1), { userId: ids.e5, role: "osservatore" });
  assert.deepEqual([notLead.ok, !notLead.ok && notLead.code], [false, "attore_non_ammesso"]);
  const elsewhere = await ucCases.addCaseMember(exec, await ctx("lead", ids.caseA4), { userId: ids.e5, role: "osservatore" });
  assert.deepEqual([elsewhere.ok, !elsewhere.ok && elsewhere.code], [false, "non_collaboratore"], "mai nel team di un caso senza concessione");
  const added = await ucCases.addCaseMember(exec, await ctx("lead", ids.caseA1), { userId: ids.e5, role: "osservatore" });
  assert.ok(added.ok, added.ok ? "" : added.message);
  assert.equal(await builders.isExternalBuilderOfCase(exec, { caseId: ids.caseA1, userId: ids.e5, lsDomains: [LS] }), true, "adesso costruisce A1");
  assert.deepEqual((await builders.caseOnlyChores(exec, { workspaceId: ids.wsA, viewerUserId: ids.lead, lsManager: true })).add, [], "il to-do è fatto");
});

test("B9 «Togli»: esce dal workspace, concessioni, token e membership via; anche senza concessioni; `team_tolto` in coda", opts, async () => {
  // Una CLI collegata di x1, con il login vero (costruisce A1 e A2).
  const cliAuth = await import("../../db/queries/use-case-cli-auth.ts");
  const started = await cliAuth.startCliLogin(exec, { clientLabel: `CLI di prova inviti ${suffix}` });
  const decided = await cliAuth.decideCliLogin(exec, { userCode: started.userCode, userId: ids.x1, workspaceId: ids.wsA, confirm: true });
  assert.ok(decided.ok, decided.ok ? "" : decided.message);
  assert.equal((await cliAuth.deliverCliLogin(exec, started.deviceCode)).status, "consegnato");
  const [before] = await q(`SELECT count(*)::int AS n FROM workspace_integration_tokens WHERE owner_user_id = $1 AND revoked_at IS NULL`, [ids.x1]);
  assert.equal(before.n, 1);
  // Un invito ancora aperto per l'e-mail di x1 (un altro caso, con le maiuscole): «Togli» lo revoca nella stessa transazione.
  const open = await invite(EMAIL.x1.toUpperCase(), ids.ucA2);
  assert.ok(open.ok, open.ok ? "" : open.code);
  const removed = await team.removeExternalBuilder(exec, { workspaceId: ids.wsA, actorUserId: ids.lead, userId: ids.x1, lsDomains: [LS] });
  assert.ok(removed.ok, removed.ok ? "" : removed.message);
  if (!removed.ok) return;
  assert.equal(removed.value.caseOnly, true);
  assert.deepEqual(removed.value.left.sort(), [CODE.A1, CODE.A2]);
  assert.ok(removed.value.noticeId, "`team_tolto` in coda");
  assert.equal(await membership("x1"), null);
  assert.deepEqual(await grants("x1"), []);
  const [live] = await q(`SELECT count(*)::int AS n FROM workspace_integration_tokens WHERE owner_user_id = $1 AND revoked_at IS NULL`, [ids.x1]);
  assert.equal(live.n, 0);
  assert.deepEqual(await liveInvites(EMAIL.x1), [], "B9: nessun invito vivo dopo «Togli»");
  // Il rientro da un link vecchio: rifiutato, niente membership né concessione.
  const { acceptWorkspaceInvitation } = await import("../../db/queries/workspace-collaboration.ts");
  if (open.ok) assert.deepEqual(await acceptWorkspaceInvitation({ token: open.value.token, userId: ids.x1, userEmail: EMAIL.x1, emailVerified: true }), { ok: false, reason: "revoked" });
  assert.equal(await membership("x1"), null);
  assert.deepEqual(await grants("x1"), []);
  // e6: «Solo questo use case» senza concessioni (lo use case cancellato): si toglie lo stesso.
  assert.equal(await builders.isCaseOnlyMember(exec, { workspaceId: ids.wsA, userId: ids.e6 }), true);
  const gone = await team.removeExternalBuilder(exec, { workspaceId: ids.wsA, actorUserId: ids.lead, userId: ids.e6, lsDomains: [LS] });
  assert.ok(gone.ok, gone.ok ? "" : gone.message);
  assert.equal(await membership("e6"), null);
  // Chi non è né da fuori né «Solo questo use case»: non trovato.
  assert.equal(code(await team.removeExternalBuilder(exec, { workspaceId: ids.wsA, actorUserId: ids.lead, userId: ids.c, lsDomains: [LS] })), "non_trovato");
});

test("B9 riga tolta dal team del dossier: con l'ultimo caso esce dal workspace e ogni suo invito ancora aperto si revoca", opts, async () => {
  const { acceptWorkspaceInvitation } = await import("../../db/queries/workspace-collaboration.ts");
  // e5 costruisce A1 (la riga aggiunta da Persone) e ha un invito aperto per A2.
  const open = await invite(EMAIL.e5, ids.ucA2);
  assert.ok(open.ok, open.ok ? "" : open.code);
  if (!open.ok) return;
  const user = await ucCases.loadUserContext(exec, ids.lead, [LS]);
  assert.ok(user);
  const roles = await ucCases.loadCaseRoles(exec, ids.caseA1, user, [LS]);
  const removed = await team.removeCaseMemberReleasingTasks(
    exec,
    { workspaceId: ids.wsA, caseId: ids.caseA1, actor: { type: "utente", userId: ids.lead, roles: roles.effective }, user, lsDomains: [LS] },
    { userId: ids.e5, role: "osservatore" },
  );
  assert.ok(removed.ok, removed.ok ? "" : removed.message);
  assert.equal(await membership("e5"), null, "fuori dal workspace");
  assert.deepEqual(await liveInvites(EMAIL.e5), [], "B9: nessun invito vivo");
  assert.deepEqual(await acceptWorkspaceInvitation({ token: open.value.token, userId: ids.e5, userEmail: EMAIL.e5, emailVerified: true }), { ok: false, reason: "revoked" });
  assert.equal(await membership("e5"), null, "il link vecchio non la riporta dentro");
  assert.deepEqual(await grants("e5"), []);
});

test("B9 rimozione da Persone: la membership e gli inviti «Solo questo use case» ancora aperti per la sua e-mail, insieme", opts, async () => {
  const collaboration = await import("../../db/queries/workspace-collaboration.ts");
  // x3 riceve un invito per A2, poi entra da collaboratore con un altro invito (la riga scritta qui): l'invito resta aperto.
  const open = await invite(EMAIL.x3, ids.ucA2);
  assert.ok(open.ok, open.ok ? "" : open.code);
  if (!open.ok) return;
  await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, 'Prova x3', now())`, [ids.x3, EMAIL.x3]);
  await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, 'analyst'::member_role)`, [ids.wsA, ids.x3]);
  assert.equal((await liveInvites(EMAIL.x3)).length, 1);
  // Il cliente la toglie da Persone.
  const removed = await collaboration.deleteWorkspaceMembership({ workspaceId: ids.wsA, userId: ids.x3 });
  assert.ok(removed?.id);
  assert.equal(await membership("x3"), null);
  assert.deepEqual(await liveInvites(EMAIL.x3), [], "B9: nessun invito vivo");
  // Il link vecchio non la fa rientrare da «Solo questo use case».
  assert.deepEqual(await collaboration.acceptWorkspaceInvitation({ token: open.value.token, userId: ids.x3, userEmail: EMAIL.x3, emailVerified: true }), { ok: false, reason: "revoked" });
  assert.equal(await membership("x3"), null);
  assert.deepEqual(await grants("x3"), []);
  // Gli inviti di altre persone restano com'erano.
  assert.equal((await liveInvites(EMAIL.x2)).length > 0, true);
});

test("B14: nessun token degli inviti nel database, né negli inviti né nella coda delle e-mail", opts, async () => {
  assert.ok(tokens.length >= 5, `${tokens.length} token`);
  for (const token of tokens) {
    const [found] = await q(
      `SELECT (SELECT count(*) FROM workspace_invitations WHERE token_hash = $1 OR email = $1)::int
        + (SELECT count(*) FROM uc_notifications WHERE payload::text LIKE '%' || $1 || '%' OR dedupe_key LIKE '%' || $1 || '%' OR coalesce(error, '') LIKE '%' || $1 || '%')::int AS n`,
      [token],
    );
    assert.equal(found.n, 0);
  }
});

/** Quante sessioni di questo database aspettano un lock per un'istruzione che comincia con `prefix` (o un advisory lock). */
async function waiting(what: { prefix: string } | "advisory"): Promise<number> {
  const rows =
    what === "advisory"
      ? await q(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory'`)
      : await q(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1`, [`${what.prefix}%`]);
  return Number(rows[0].n);
}
async function waitFor(check: () => Promise<boolean>, label: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`${label}: non è successo in ${ms} ms`);
}

test("(8.0d-2, gara) «Togli» mentre la persona accetta un altro invito: nessuna concessione, membership o riga rimasta indietro", opts, async () => {
  const { acceptWorkspaceInvitation } = await import("../../db/queries/workspace-collaboration.ts");
  const { Client } = await import("pg");
  const accept = (token: string) => acceptWorkspaceInvitation({ token, userId: ids.y1, userEmail: EMAIL.y1, emailVerified: true });
  // y1 è «Solo questo use case» per A2 (un invito accettato) e ha un invito ancora aperto per A1.
  const first = await invite(EMAIL.y1, ids.ucA2);
  assert.ok(first.ok, first.ok ? "" : first.code);
  if (!first.ok) return;
  assert.equal((await accept(first.value.token)).ok, true);
  const second = await invite(EMAIL.y1, ids.ucA1);
  assert.ok(second.ok, second.ok ? "" : second.code);
  if (!second.ok) return;
  // Un'altra connessione tiene ferma la concessione per A2: «Togli» parte, prende il lock della persona e si ferma a metà,
  // prima di togliere le concessioni. Intanto arriva l'accettazione dell'invito per A1.
  const held = new Client({ connectionString: url });
  await held.connect();
  let removing: ReturnType<typeof team.removeExternalBuilder> | null = null;
  let accepting: ReturnType<typeof accept> | null = null;
  try {
    await held.query("BEGIN");
    await held.query("SELECT id FROM use_case_external_builders WHERE workspace_id = $1 AND user_id = $2 FOR UPDATE", [ids.wsA, ids.y1]);
    removing = team.removeExternalBuilder(exec, { workspaceId: ids.wsA, actorUserId: ids.lead, userId: ids.y1, lsDomains: [LS] });
    await waitFor(async () => (await waiting({ prefix: "DELETE FROM use_case_external_builders" })) > 0, "«Togli» si ferma sulla concessione");
    let settled = false;
    accepting = accept(second.value.token).finally(() => {
      settled = true;
    });
    // L'accettazione finisce subito (prima della correzione) o aspetta «Togli», in fila sulla stessa persona.
    await waitFor(async () => settled || (await waiting("advisory")) > 0, "l'accettazione finisce o si mette in fila");
  } finally {
    await held.query("ROLLBACK");
    await held.end();
  }
  const [removed, accepted] = await Promise.all([removing!, accepting!]);
  assert.ok(removed.ok, removed.ok ? "" : removed.message);
  assert.deepEqual(await grants("y1"), [], "nessuna concessione rimasta indietro");
  assert.equal(await membership("y1"), null);
  assert.deepEqual(await liveInvites(EMAIL.y1), []);
  // In fila: «Togli» revoca l'invito ancora aperto, e l'accettazione dopo lo trova annullato.
  assert.deepEqual(accepted, { ok: false, reason: "revoked" });
  assert.equal(await team.joinCaseOnlyDossier(exec, { workspaceId: ids.wsA, userId: ids.y1, useCaseId: ids.ucA1, lsDomains: [LS] }), "senza_dossier", "e nessuna riga nel dossier di A1");
});

test("(8.0d-2) la riga tolta da un caso solo revoca gli inviti di quel caso, non quelli degli altri; con l'ultimo caso, tutti", opts, async () => {
  const { acceptWorkspaceInvitation } = await import("../../db/queries/workspace-collaboration.ts");
  const accept = (token: string) => acceptWorkspaceInvitation({ token, userId: ids.y2, userEmail: EMAIL.y2, emailVerified: true });
  // y2 costruisce A1 e A2 (due inviti accettati, le righe nei due dossier); ha ancora aperti un invito per A1 (rimandato
  // dal responsabile) e uno per A3, di un altro responsabile, che con A1 non c'entra.
  for (const useCaseId of [ids.ucA2, ids.ucA1]) {
    const created = await invite(EMAIL.y2, useCaseId);
    assert.ok(created.ok, created.ok ? "" : created.code);
    if (!created.ok) return;
    assert.equal((await accept(created.value.token)).ok, true);
    assert.equal(await team.joinCaseOnlyDossier(exec, { workspaceId: ids.wsA, userId: ids.y2, useCaseId, lsDomains: [LS] }), "aggiunto");
  }
  const sameCase = await invite(EMAIL.y2, ids.ucA1);
  const otherCase = await invite(EMAIL.y2, ids.ucA3, { by: "lead2" });
  assert.ok(sameCase.ok && otherCase.ok, JSON.stringify([code(sameCase), code(otherCase)]));
  if (!sameCase.ok || !otherCase.ok) return;
  const removeRow = async (caseId: string) => {
    const user = await ucCases.loadUserContext(exec, ids.lead, [LS]);
    assert.ok(user);
    const roles = await ucCases.loadCaseRoles(exec, caseId, user, [LS]);
    return team.removeCaseMemberReleasingTasks(
      exec,
      { workspaceId: ids.wsA, caseId, actor: { type: "utente", userId: ids.lead, roles: roles.effective }, user, lsDomains: [LS] },
      { userId: ids.y2, role: "osservatore" },
    );
  };
  // Fuori da A1: resta in A2 e nel workspace. Si revoca l'invito per A1 (non la riporta in A1), non quello per A3.
  const left = await removeRow(ids.caseA1);
  assert.ok(left.ok, left.ok ? "" : left.message);
  assert.equal(await membership("y2"), "esterno_caso");
  assert.deepEqual(await grants("y2"), [ids.ucA2]);
  assert.deepEqual(await liveInvites(EMAIL.y2), [otherCase.value.invitationId], "l'invito per A3 resta aperto");
  assert.deepEqual(await accept(sameCase.value.token), { ok: false, reason: "revoked" }, "il link vecchio per A1 non la riporta dentro");
  // Fuori da A2, l'ultimo caso: esce dal workspace, e ogni suo invito ancora aperto si revoca (come «Togli» e Persone).
  const out = await removeRow(ids.caseA2);
  assert.ok(out.ok, out.ok ? "" : out.message);
  assert.equal(await membership("y2"), null);
  assert.deepEqual(await grants("y2"), []);
  assert.deepEqual(await liveInvites(EMAIL.y2), []);
  assert.deepEqual(await accept(otherCase.value.token), { ok: false, reason: "revoked" });
  assert.equal(await membership("y2"), null);
});
