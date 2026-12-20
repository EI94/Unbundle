import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import * as nodeModule from "node:module";

/** `module.registerHooks` di Node 24 (i tipi di @types/node del progetto non lo hanno ancora). */
type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: object, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

// La misura del mese nei casi limite (rilascio 8.3b, le correzioni B6b delle revisioni, sezione «Misura del mese»), sul
// database del pacchetto: la misura dentro una richiesta viva e le sue e-mail, le richieste che si completano, il ritorno
// indietro. Ogni use case ha il suo referente (una persona sola per use case: le e-mail di una persona stanno insieme).
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1). Nessuna e-mail vera
//   (mailer finto). Dati sintetici, creati e cancellati qui: i casi sono `XL-…`.
const url = process.env.DATABASE_URL;
const enabled = process.env.HUB_TEST_ISOLATED === "true" && Boolean(url);
if (enabled) {
  const parsed = new URL(url!);
  if (parsed.hostname !== "127.0.0.1" || process.env.UC_TEST_DATABASE_URL !== url) {
    throw new Error("Hub DB tests need a loopback DATABASE_URL equal to UC_TEST_DATABASE_URL");
  }
  if (!/^\/hub_[a-z0-9][a-z0-9_]{0,39}$/.test(parsed.pathname)) {
    throw new Error("Run this suite only on a package database hub_<id>");
  }
  if ((globalThis.fetch as { name?: string }).name !== "localNeonFetch") {
    throw new Error("Preload scripts/uc-test/local-neon.cjs to reach the local test database");
  }
}
const opts = { skip: !enabled };

type Row = Record<string, unknown>;
type Mail = import("../../uc/notify/dispatch.ts").OutgoingEmail;
type Ctx = import("../../use-cases/service.ts").WriteContext;
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let exec: import("../uc-executor.ts").UcExecutor;
let misura: typeof import("./use-case-misura.ts");
let referents: typeof import("./use-case-referents.ts");
let dispatch: typeof import("./use-case-referent-dispatch.ts");
let pub: typeof import("./use-case-referent-public.ts");
let thread: typeof import("./use-case-referent-thread.ts");

const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
const BASE = "http://localhost:3000";
const storageDir = mkdtempSync(join(tmpdir(), "misura-limiti-"));
const ids = { org: randomUUID(), ws: randomUUID(), template: randomUUID(), lead: randomUUID(), reviewer: randomUUID() };
const COMPANY = "Cliente limiti";
const EMAIL = { lead: `responsabile.limiti.${suffix}@ls.test`, reviewer: `revisora.limiti.${suffix}@cliente.test` };
const ENV: Record<string, string | undefined> = {
  USE_CASE_HUB_WORKSPACES: "",
  UC_LS_EMAIL_DOMAINS: "ls.test",
  RESEND_API_KEY: "re_test_finto",
  UC_EMAIL_FROM: "Lateral Space via Unbundle <test@example.test>",
  NEXT_PUBLIC_APP_URL: BASE,
  UC_LOCAL_STORAGE_DIR: storageDir,
};
const ENV_KEYS = ["USE_CASE_HUB_WORKSPACES", "UC_LS_EMAIL_DOMAINS", "NEXT_PUBLIC_APP_URL", "UC_LOCAL_STORAGE_DIR", "UC_SECRET", "VERCEL_ENV", "USE_CASE_REFERENTS"] as const;
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

/** Il primo giorno lavorativo di gennaio 2027, in orario d'ufficio: si prepara e si chiede dicembre. */
const NOW_DEC = new Date("2027-01-04T10:00:00+01:00");
const MODEL = { v: 1, primary: "tempo", components: [{ key: "registrare", lever: "tempo", label: "Registrare le fatture", confidence: "ipotesi", kind: "ore", volumeYear: 12000, unit: "fatture", minutesPerUnit: 12, automatablePct: 90 }] };
const ME = { mese: "2026-12", beneficio: "registrare" } as const;

function fakeMailer() {
  const outbox: Mail[] = [];
  return { outbox, async send(m: Mail) { outbox.push(m); return { ok: true as const }; } };
}

/** Uno use case con l'agente al lavoro: il dossier «In rodaggio» da ottobre, il referente con la 5.1 inviata, le esecuzioni di dicembre. */
interface Case {
  useCase: string;
  caseId: string;
  contact: string;
  email: string;
  star: string;
  /** La richiesta viva al referente, con una domanda aperta, partita da giorni (se c'è). */
  live: string | null;
  need: string | null;
}
const cases: Record<string, Case> = {};
let seq = 0;

/** R*: la richiesta al referente, completata, con la 5.1 inviata il 15/10 («Sì», 12 minuti per fattura). */
async function addStar(c: Case) {
  await q(
    `INSERT INTO use_case_referent_requests (id, workspace_id, use_case_id, contact_id, requester_name, status, created_at, expires_at, completed_at)
     VALUES ($1, $2, $3, $4, 'Il team di prova', 'completata', now() - interval '90 days', now() - interval '60 days', now() - interval '80 days')`,
    [c.star, ids.ws, c.useCase, c.contact],
  );
  await q(`INSERT INTO use_case_referent_checks (request_id, workspace_id, use_case_id, confirm, benefits, submitted_at) VALUES ($1, $2, $3, 'si', true, '2026-10-15T10:00:00Z')`, [c.star, ids.ws, c.useCase]);
  await q(
    `INSERT INTO use_case_referent_check_benefits (request_id, component_key, workspace_id, position, kind, label, team_volume_year, team_minutes, answer)
     VALUES ($1, 'registrare', $2, 1, 'ore', 'Registrare le fatture', 12000, 12, 'si')`,
    [c.star, ids.ws],
  );
}

async function addCase(
  key: string,
  o: { live: boolean; checked?: number; id?: string; referent?: boolean; runs?: "contano" | "rifiutate"; runsFrom?: string; rodaggio?: string },
): Promise<Case> {
  seq++;
  const c: Case = {
    useCase: o.id ?? randomUUID(),
    caseId: randomUUID(),
    contact: randomUUID(),
    email: `referente.${key}.${suffix}@cliente.test`,
    star: randomUUID(),
    live: o.live ? randomUUID() : null,
    need: o.live ? randomUUID() : null,
  };
  const code = `XL-${String(1000 + seq * 7 + Math.floor(Math.random() * 7)).padStart(4, "0")}`;
  await q(`INSERT INTO use_cases (id, workspace_id, title, code, value_model) VALUES ($1, $2, $3, $4, $5::jsonb)`, [c.useCase, ids.ws, `Fatture ${key}`, code, JSON.stringify(MODEL)]);
  await q(
    `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova limiti', 'stabilizzazione', now())`,
    [c.caseId, ids.ws, ids.org, c.useCase, ids.template, `XD-${SUFFIX}-${c.caseId.slice(0, 4).toUpperCase()}`],
  );
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [c.caseId, ids.lead]);
  // Il primo «In rodaggio» (di solito a ottobre: le esecuzioni di dicembre contano tutte).
  await q(
    `INSERT INTO uc_events (workspace_id, case_id, actor_type, event_type, target_type, target_id, from_state, to_state, payload, created_at)
     VALUES ($1, $2, 'sistema', 'caso.stato_cambiato', 'caso', $2, 'collaudo', 'stabilizzazione', '{}'::jsonb, $3::timestamptz)`,
    [ids.ws, c.caseId, o.rodaggio ?? "2026-10-01T10:00:00Z"],
  );
  await q(`INSERT INTO uc_contacts (id, workspace_id, display_name, email) VALUES ($1, $2, $3, $4)`, [c.contact, ids.ws, `Referente ${key}`, c.email]);
  if (o.referent !== false) await addStar(c);
  if (c.live && c.need) {
    await q(`INSERT INTO use_case_needs (id, workspace_id, type, title, status) VALUES ($1, $2, 'requisito', 'Da dove arrivano le fatture', 'chiesta')`, [c.need, ids.ws]);
    await q(`INSERT INTO use_case_need_links (need_id, use_case_id) VALUES ($1, $2)`, [c.need, c.useCase]);
    await q(
      `INSERT INTO use_case_referent_requests (id, workspace_id, use_case_id, contact_id, requester_name, status, created_at, expires_at, sent_at, last_email_at)
       VALUES ($1, $2, $3, $4, 'Giulia Team', 'inviata', now() - interval '12 days', now() + interval '10 days', now() - interval '10 days', now() - interval '10 days')`,
      [c.live, ids.ws, c.useCase, c.contact],
    );
    await q(`INSERT INTO use_case_referent_request_items (request_id, need_id, workspace_id, position, question, added_at) VALUES ($1, $2, $3, 1, 'Da dove arrivano le fatture', now() - interval '12 days')`, [
      c.live,
      c.need,
      ids.ws,
    ]);
  }
  // Le esecuzioni di dicembre: tutte controllate da una persona (o tutte rifiutate: lavoro che non conta).
  await q(
    `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at, step, human_outcome, human_outcome_at)
     SELECT $1::uuid, $2::uuid, 'fatto', 1000, $5::timestamptz + (g * interval '1 hour'), '2_approva_una_persona', $4::text, $5::timestamptz + interval '1 day'
     FROM generate_series(1, $3::int) AS g`,
    [ids.ws, c.useCase, o.checked ?? 20, o.runs === "rifiutate" ? "rifiutata" : "accettata", o.runsFrom ?? "2026-12-14T10:00:00+01:00"],
  );
  cases[key] = c;
  return c;
}

const as = (userId: string, role: string): Ctx => ({ workspaceId: ids.ws, actor: { userId, role, isLateralSpace: false, kind: "persona" }, channel: "pagina" }) as Ctx;
const answer = (c: Case, requestId: string) => misura.saveMeasureAnswer(exec, { workspaceId: ids.ws, useCaseId: c.useCase, requestId }, { ...ME, risposta: "si", minutiAdesso: 4 }, NOW_DEC);
const statusOf = async (requestId: string) => String((await q(`SELECT status FROM use_case_referent_requests WHERE id = $1`, [requestId]))[0]?.status);

/** Il link personale del referente per la richiesta, con l'informativa già letta. */
async function linkFor(c: Case, requestId: string) {
  const { newReferentToken, recipientHash } = await import("../../use-cases/referent/tokens.ts");
  const { REFERENT_PRIVACY_NOTICE } = await import("../../use-cases/referent/labels.ts");
  const t = newReferentToken();
  await q(`INSERT INTO use_case_referent_tokens (request_id, workspace_id, token_hash, recipient_hash, issued_for, expires_at) VALUES ($1, $2, $3, $4, 'richiesta', now() + interval '14 days')`, [
    requestId,
    ids.ws,
    t.hash,
    recipientHash(c.email),
  ]);
  await q(`UPDATE use_case_referent_requests SET privacy_accepted_at = now(), privacy_notice_version = $2 WHERE id = $1`, [requestId, REFERENT_PRIVACY_NOTICE.version]);
  const resolved = await pub.resolveReferentToken(t.token, new Date());
  if (resolved.access !== "ok") throw new Error(`link: ${resolved.access}`);
  return resolved.link;
}

const newsItem = async (requestId: string) =>
  (await q(`SELECT it.kind, it.state, it.drop_reason, it.new_questions, e.status, e.cancel_reason FROM use_case_referent_email_items it JOIN use_case_referent_emails e ON e.id = it.email_id
     WHERE it.request_id = $1 AND it.kind = 'nuove'`, [requestId]))[0];

before(async () => {
  if (!enabled) return;
  const stub = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const stubs: Record<string, string> = {
    "next/cache": stub("export function revalidatePath() {}\nexport function revalidateTag() {}\nexport function unstable_cache(fn) { return fn; }\nexport function unstable_noStore() {}"),
    "next/server": stub("export function after(task) { (globalThis.__misuraLimitiAfter ??= []).push(task); }"),
  };
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(stubs, specifier)) return { url: stubs[specifier], shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  ENV.USE_CASE_HUB_WORKSPACES = ids.ws;
  process.env.USE_CASE_HUB_WORKSPACES = ids.ws;
  process.env.UC_LS_EMAIL_DOMAINS = "ls.test";
  process.env.NEXT_PUBLIC_APP_URL = BASE;
  process.env.UC_LOCAL_STORAGE_DIR = storageDir;
  delete process.env.USE_CASE_REFERENTS;
  delete process.env.VERCEL_ENV;
  delete process.env.UC_SECRET;

  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  await (await import("../ensure-schema.ts")).ensureDbSchema();
  exec = (await import("../uc-executor.ts")).ucExecutorForUrl(url!);
  misura = await import("./use-case-misura.ts");
  referents = await import("./use-case-referents.ts");
  dispatch = await import("./use-case-referent-dispatch.ts");
  pub = await import("./use-case-referent-public.ts");
  thread = await import("./use-case-referent-thread.ts");
  assert.equal(await misura.measureStoreReady(exec), true, "la 0046 c'è");

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione limiti', $2)`, [ids.org, `org-limiti-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, $3)`, [ids.ws, ids.org, COMPANY]);
  await q(`INSERT INTO workspace_scoring_models (workspace_id, config) VALUES ($1, $2::jsonb)`, [ids.ws, JSON.stringify({ valueParams: { hourlyCostEur: 40 } })]);
  for (const [id, email, name, role] of [
    [ids.lead, EMAIL.lead, "Luca Responsabile", "contributor"],
    [ids.reviewer, EMAIL.reviewer, "Rita Revisora", "transformation_lead"],
  ]) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [id, email, name]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, id, role]);
  }
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova limiti', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.limiti_${suffix}`, randomBytes(32).toString("hex")],
  );
  await q(`INSERT INTO uc_subprocessor_acks (workspace_id, list_version, statement_text, declared_by_user_id, declared_by_role) VALUES ($1::uuid, '2026-10', 'Autorizzazione di prova', $2::uuid, 'transformation_lead')`, [
    ids.ws,
    ids.reviewer,
  ]);
  // (B2-2) La misura entra nella richiesta viva: risposta prima che parta la novità; con una domanda aggiunta dopo.
  await addCase("novita", { live: true });
  await addCase("mista", { live: true });
  // (B2-3) Le due strade che completavano una richiesta con la misura ancora aperta: la risposta del team dalla scheda, la
  // risposta del referente all'ultimo chiarimento.
  await addCase("scheda", { live: true });
  await addCase("filo", { live: true });
  // (B2-4) Una richiesta con la sola misura che «Chiedi di nuovo» svuota.
  await addCase("svuotata", { live: false });
  // (B2-8) Una richiesta con la sola misura: il filo chiuso anche sul server.
  await addCase("solo-misura", { live: false });
  // (B2-8) All'ultimo promemoria resta aperta solo la misura: niente «Nessuna risposta».
  await addCase("ultimo", { live: true });
  // (B2-8) La novità dice il mese entrato, non il più recente ancora aperto.
  await addCase("mesi", { live: true });
  // (B2-8) La richiesta viva ha già avuto i suoi due promemoria: la misura che entra li fa ripartire.
  const reminded = await addCase("promemoria-finiti", { live: true });
  await q(`UPDATE use_case_referent_requests SET reminder_count = 2, last_reminder_at = now() - interval '5 days' WHERE id = $1`, [reminded.live]);
  // (B2-8) La richiesta viva del referente non è ancora partita: la misura aspetta la sua prima e-mail.
  const first = await addCase("primo-invio", { live: true });
  await q(`UPDATE use_case_referent_requests SET sent_at = NULL, last_email_at = NULL WHERE id = $1`, [first.live]);
  await q(`INSERT INTO use_case_referent_emails (workspace_id, contact_id, request_id, template, dedupe_key) VALUES ($1, $2, $3, 'richiesta', $4)`, [
    ids.ws,
    first.contact,
    first.live,
    `ric:${first.live}:1`,
  ]);

  // Il cron di dicembre: prepara e chiede (le misure entrano nelle richieste vive, le novità sono in coda).
  await misura.runMeasureCron(exec, { now: NOW_DEC, env: ENV, lsDomains: ["ls.test"] });
});

after(async () => {
  for (const key of ENV_KEYS) {
    const value = envBefore[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(storageDir, { recursive: true, force: true });
  if (!enabled) return;
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ids.lead, ids.reviewer]]);
});

test("(B2-2) la misura entrata in una richiesta viva e risposta prima che parta la novità: la voce «nuove» si toglie, nessuna e-mail", opts, async () => {
  const c = cases.novita;
  assert.deepEqual(await newsItem(c.live!), { kind: "nuove", state: "in_coda", drop_reason: null, new_questions: 1, status: "in_coda", cancel_reason: null }, "la novità della misura in coda");
  const answered = await answer(c, c.live!);
  assert.ok(answered.ok, JSON.stringify(answered));
  assert.equal((await q(`SELECT status FROM use_case_referent_requests WHERE id = $1`, [c.live]))[0].status, "inviata", "la domanda è ancora aperta");
  const mailer = fakeMailer();
  await dispatch.dispatchReferentEmails({ requestId: c.live, env: ENV, mailer, sendIntervalMs: 0, now: NOW_DEC });
  assert.deepEqual(mailer.outbox.map((m) => m.text), [], "mai «Giulia Team ha aggiunto una domanda»");
  // L'e-mail aveva solo questa voce: si annulla, e la voce con lei.
  assert.deepEqual(await newsItem(c.live!), { kind: "nuove", state: "tolta", drop_reason: "nessuna_voce", new_questions: 1, status: "annullata", cancel_reason: "nessuna_voce" });
});

test("(B2-2) una domanda aggiunta dopo la misura, e la misura già risposta: la novità è la domanda sola", opts, async () => {
  const c = cases.mista;
  const need = randomUUID();
  await q(`INSERT INTO use_case_needs (id, workspace_id, type, title, status) VALUES ($1, $2, 'requisito', 'Quante fatture arrivano al giorno', 'da_chiedere')`, [need, ids.ws]);
  await q(`INSERT INTO use_case_need_links (need_id, use_case_id) VALUES ($1, $2)`, [need, c.useCase]);
  const [{ version }] = await q(`SELECT version FROM use_case_referent_requests WHERE id = $1`, [c.live]);
  const added = await referents.addToReferentRequest(as(ids.reviewer, "transformation_lead"), c.useCase, c.live!, Number(version), { needIds: [need] }, { env: ENV, now: NOW_DEC });
  assert.ok(added.ok, JSON.stringify(added));
  assert.equal((await newsItem(c.live!))?.new_questions, 2, "la misura e la domanda nella stessa novità");
  assert.ok((await answer(c, c.live!)).ok);
  const mailer = fakeMailer();
  await dispatch.dispatchReferentEmails({ requestId: c.live, env: ENV, mailer, sendIntervalMs: 0, now: NOW_DEC });
  assert.equal(mailer.outbox.length, 1);
  const [m] = mailer.outbox;
  assert.equal(m.to, c.email);
  assert.match(m.text, /Giulia Team ha aggiunto una domanda sul caso d'uso «Fatture mista»/);
  assert.doesNotMatch(m.text, /2 domande|novità|misura/);
});

test("(B2-3) la risposta del team dalla scheda non completa una richiesta con la misura ancora da rispondere", opts, async () => {
  const c = cases.scheda;
  assert.equal(await statusOf(c.live!), "inviata");
  const done = await referents.addReviewerAnswer(as(ids.reviewer, "transformation_lead"), c.useCase, c.need!, { text: "Arrivano dalla posta certificata." }, ENV);
  assert.ok(done.ok, JSON.stringify(done));
  assert.equal(await statusOf(c.live!), "inviata", "la misura aspetta ancora: la richiesta resta aperta, con i suoi promemoria");
  assert.ok((await answer(c, c.live!)).ok);
  assert.equal(await statusOf(c.live!), "completata", "con la misura risposta non resta niente di aperto");
});

test("(B2-3) la risposta del referente all'ultimo chiarimento non completa una richiesta con la misura ancora da rispondere", opts, async () => {
  const c = cases.filo;
  // La domanda ha già la sua risposta; restano un chiarimento del team e la misura.
  await q(`UPDATE use_case_referent_request_items SET state = 'risposta', answered_at = now() WHERE request_id = $1`, [c.live]);
  await q(`UPDATE use_case_needs SET status = 'in_verifica' WHERE id = $1`, [c.need]);
  const [m] = await q(
    `INSERT INTO use_case_referent_messages (request_id, workspace_id, use_case_id, anchor, side, kind, author_user_id, body)
     VALUES ($1, $2, $3, 'generale', 'team', 'chiarimento', $4, 'Vale anche per le note di credito?') RETURNING id`,
    [c.live, ids.ws, c.useCase, ids.reviewer],
  );
  const link = await linkFor(c, c.live!);
  const replied = await thread.replyToReferentClarification(link, { messageId: String(m.id), text: "Sì, anche per quelle." }, new Date());
  assert.ok(replied.ok, JSON.stringify(replied));
  assert.equal(await statusOf(c.live!), "inviata", "la misura aspetta ancora: la richiesta resta aperta");
  assert.ok((await answer(c, c.live!)).ok);
  assert.equal(await statusOf(c.live!), "completata");
});

test("(B2-4) «Cosa serve»: una richiesta della misura svuotata da «Chiedi di nuovo» (nessuna domanda, nessuna conferma) resta fuori", opts, async () => {
  const c = cases.svuotata;
  const [request] = await q(`SELECT DISTINCT request_id FROM use_case_value_measures WHERE use_case_id = $1`, [c.useCase]);
  const old = String(request.request_id);
  assert.notEqual(old, c.star, "una richiesta nuova con la sola misura");
  // «Non so»: la richiesta si completa; poi «Chiedi di nuovo» riprende la misura (le righe tornano «proposta», senza richiesta),
  // come fa `askMeasureAgain` prima di chiederla con una richiesta nuova.
  assert.ok((await misura.saveMeasureAnswer(exec, { workspaceId: ids.ws, useCaseId: c.useCase, requestId: old }, { ...ME, risposta: "non_so" }, NOW_DEC)).ok);
  assert.equal(await statusOf(old), "completata");
  await q(
    `UPDATE use_case_value_measures SET status = 'proposta', answered_at = NULL, answer_work = NULL, answer_minutes_now = NULL, answer_eur = NULL, value_eur = NULL,
       request_id = NULL, asked_at = NULL, updated_at = now() WHERE request_id = $1`,
    [old],
  );
  const needsQueries = await import("./use-case-needs.ts");
  const needsMod = await import("../../use-cases/needs.ts");
  const viewer = { userId: ids.reviewer, role: "transformation_lead", isLateralSpace: false, emailVerified: true, email: EMAIL.reviewer };
  const all = await needsQueries.listWorkspaceNeeds(ids.ws, viewer as never);
  const panel = await referents.loadUseCaseReferentPanel({
    workspaceId: ids.ws,
    useCaseId: c.useCase,
    viewer: viewer as never,
    session: { id: ids.reviewer, name: "Rita Revisora", email: EMAIL.reviewer, emailVerified: true },
    role: "transformation_lead",
    needs: needsMod.needListsOfUseCase(all ?? [], c.useCase),
    eligible: true,
    env: ENV,
  });
  assert.ok(panel?.available, "il pannello c'è");
  const shown = panel!.requests.map((r) => r.id.toLowerCase());
  assert.ok(!shown.includes(old), "la richiesta svuotata non torna tra le richieste");
  assert.deepEqual(shown, [c.star], "resta la richiesta al referente");
});

test("(B2-5) il cron va per pagine: i casi senza righe o senza referente non tengono fermi gli altri; un guasto si conta e non ferma il giro", opts, async () => {
  // Gli id in ordine (le pagine vanno per id): prima due use case il cui lavoro non conta (nessuna riga, restano da preparare),
  // poi due senza referente (righe che nessuno chiede), poi uno che non si scrive, uno da chiedere, uno che non si chiede.
  const id = (n: number) => `00000000-0000-4000-8${suffix.slice(0, 3)}-${suffix}${String(n).padStart(6, "0")}`;
  const zero1 = await addCase("pagine-zero-1", { live: false, id: id(1), runs: "rifiutate" });
  const zero2 = await addCase("pagine-zero-2", { live: false, id: id(2), runs: "rifiutate" });
  const alone1 = await addCase("pagine-senza-1", { live: false, id: id(3), referent: false });
  const alone2 = await addCase("pagine-senza-2", { live: false, id: id(4), referent: false });
  const broken = await addCase("pagine-guasta", { live: false, id: id(5) });
  const good = await addCase("pagine-buona", { live: false, id: id(6) });
  const unasked = await addCase("pagine-non-chiesta", { live: false, id: id(7) });
  // I guasti, a comando: la scrittura della misura di uno, la richiesta di un altro.
  const fault = () => Object.assign(new Error("guasto di prova"), { code: "XX000" });
  let faults = true;
  const faulty: typeof exec = {
    async batch(statements) {
      for (const s of faults ? statements : []) {
        if (s.text.startsWith("INSERT INTO use_case_value_measures") && s.params.includes(broken.useCase)) throw fault();
        if (s.text.includes("INSERT INTO use_case_referent_requests") && s.params.includes(unasked.useCase)) throw fault();
      }
      return exec.batch(statements);
    },
  };
  const rowsOf = async (c: Case) => q(`SELECT status, request_id IS NOT NULL AS asked FROM use_case_value_measures WHERE use_case_id = $1`, [c.useCase]);
  const counts = await misura.runMeasureCron(faulty, { now: NOW_DEC, env: ENV, lsDomains: ["ls.test"], pageSize: 2 });
  assert.deepEqual((await rowsOf(zero1)).length + (await rowsOf(zero2)).length, 0, "il lavoro che non conta non dà righe");
  assert.deepEqual([...(await rowsOf(alone1)), ...(await rowsOf(alone2))], [{ status: "proposta", asked: false }, { status: "proposta", asked: false }], "senza referente: preparate, non chieste");
  assert.deepEqual(await rowsOf(broken), [], "la scrittura non è riuscita");
  assert.deepEqual(await rowsOf(good), [{ status: "proposta", asked: true }], "dopo le pagine che non danno niente, preparata e chiesta");
  assert.deepEqual(await rowsOf(unasked), [{ status: "proposta", asked: false }], "preparata; la richiesta non è riuscita");
  assert.equal(counts.errors, 2, JSON.stringify(counts));
  assert.ok(counts.noReferent >= 2, JSON.stringify(counts));
  // Il giro dopo riprende quello che non è riuscito.
  faults = false;
  const again = await misura.runMeasureCron(faulty, { now: NOW_DEC, env: ENV, lsDomains: ["ls.test"], pageSize: 2 });
  assert.equal(again.errors, 0, JSON.stringify(again));
  assert.deepEqual(await rowsOf(broken), [{ status: "proposta", asked: true }]);
  assert.deepEqual(await rowsOf(unasked), [{ status: "proposta", asked: true }]);
});

test("(B2-6) la misura conta le esecuzioni dal primo «In rodaggio», non da tutto il mese: un collaudo a dicembre non è lavoro in esercizio", opts, async () => {
  // In rodaggio dal 15/12: dieci esecuzioni il 2/12 (in collaudo) non contano, le cinque del 20/12 sì.
  const mid = await addCase("rodaggio-metà", { live: false, checked: 10, runsFrom: "2026-12-02T10:00:00+01:00", rodaggio: "2026-12-15T09:00:00+01:00" });
  await q(
    `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at, step, human_outcome, human_outcome_at)
     SELECT $1::uuid, $2::uuid, 'fatto', 1000, '2026-12-20T10:00:00+01:00'::timestamptz + (g * interval '1 hour'), '2_approva_una_persona', 'accettata', '2026-12-21T10:00:00+01:00'
     FROM generate_series(1, 5) AS g`,
    [ids.ws, mid.useCase],
  );
  // In rodaggio dal 2/1: dicembre era tutto collaudo, niente misura di dicembre.
  const late = await addCase("rodaggio-gennaio", { live: false, checked: 10, runsFrom: "2026-12-02T10:00:00+01:00", rodaggio: "2027-01-02T09:00:00+01:00" });
  await misura.runMeasureCron(exec, { now: NOW_DEC, env: ENV, lsDomains: ["ls.test"] });
  const rows = async (c: Case) => q(`SELECT month, work_alone, work_checked FROM use_case_value_measures WHERE use_case_id = $1`, [c.useCase]);
  assert.deepEqual(await rows(mid), [{ month: "2026-12", work_alone: 0, work_checked: 5 }]);
  assert.deepEqual(await rows(late), [], "nessuna esecuzione dopo il primo «In rodaggio»");
});

test("(B2-7) «lo avevi confermato il …» solo a chi ha confermato i minuti: il referente nuovo li vede senza il giorno", opts, async () => {
  // Ada ha confermato i 12 minuti il 15/10; poi il referente è Bruno (la sua 5.1, inviata, non dice niente di questa voce).
  const ada = await addCase("referente-cambiato", { live: false });
  const bruno = { contact: randomUUID(), request: randomUUID(), email: `bruno.limiti.${suffix}@cliente.test` };
  await q(`INSERT INTO uc_contacts (id, workspace_id, display_name, email) VALUES ($1, $2, 'Bruno Referente', $3)`, [bruno.contact, ids.ws, bruno.email]);
  await q(
    `INSERT INTO use_case_referent_requests (id, workspace_id, use_case_id, contact_id, requester_name, status, created_at, expires_at, completed_at)
     VALUES ($1, $2, $3, $4, 'Il team di prova', 'completata', now() - interval '30 days', now() - interval '1 day', now() - interval '20 days')`,
    [bruno.request, ids.ws, ada.useCase, bruno.contact],
  );
  await q(`INSERT INTO use_case_referent_checks (request_id, workspace_id, use_case_id, confirm, benefits, submitted_at) VALUES ($1, $2, $3, 'si', true, '2026-11-20T10:00:00Z')`, [
    bruno.request,
    ids.ws,
    ada.useCase,
  ]);
  await misura.runMeasureCron(exec, { now: NOW_DEC, env: ENV, lsDomains: ["ls.test"] });
  const [row] = await q(
    `SELECT m.minutes_before::float8 AS minutes, to_char(m.minutes_before_on, 'YYYY-MM-DD') AS confirmed_on, r.contact_id FROM use_case_value_measures m
     JOIN use_case_referent_requests r ON r.id = m.request_id WHERE m.use_case_id = $1`,
    [ada.useCase],
  );
  assert.deepEqual(row, { minutes: 12, confirmed_on: null, contact_id: bruno.contact }, "i minuti di Ada, chiesti a Bruno senza «lo avevi confermato»");
  // A chi li ha confermati il giorno resta (lo stesso referente: la richiesta viva della prima prova).
  const [own] = await q(`SELECT to_char(minutes_before_on, 'YYYY-MM-DD') AS confirmed_on FROM use_case_value_measures WHERE use_case_id = $1`, [cases.novita.useCase]);
  assert.equal(own.confirmed_on, "2026-10-15");
});

test("(B2-8) una richiesta della misura non apre il filo: «Ho un dubbio» si rifiuta sul server, anche quando «Chiedi di nuovo» l'ha svuotata", opts, async () => {
  const only = cases["solo-misura"];
  const [request] = await q(`SELECT DISTINCT request_id FROM use_case_value_measures WHERE use_case_id = $1 AND month = '2026-12'`, [only.useCase]);
  const link = await linkFor(only, String(request.request_id));
  const view = await pub.loadReferentAskView(link, { env: ENV, now: new Date() });
  assert.equal(view.thread.open, false, "la pagina non ha «Scrivi al team»");
  const doubt = await thread.postReferentDoubt(link, { anchor: "generale", text: "Che cosa vuol dire controllate?" }, new Date());
  assert.deepEqual(doubt.ok ? null : doubt.code, "domanda_non_disponibile", "il server lo rifiuta");
  // La richiesta di «svuotata» (B2-4): senza misure, senza domande, senza conferma. Il filo resta chiuso.
  const emptied = cases.svuotata;
  const [old] = await q(
    `SELECT r.id FROM use_case_referent_requests r WHERE r.use_case_id = $1 AND r.id <> $2 AND NOT EXISTS (SELECT 1 FROM use_case_value_measures m WHERE m.request_id = r.id)`,
    [emptied.useCase, emptied.star],
  );
  const emptiedLink = await linkFor(emptied, String(old.id));
  assert.equal((await pub.loadReferentAskView(emptiedLink, { env: ENV, now: new Date() })).thread.open, false);
  const late = await thread.postReferentDoubt(emptiedLink, { anchor: "generale", text: "C'è ancora qualcosa da fare?" }, new Date());
  assert.deepEqual(late.ok ? null : late.code, "domanda_non_disponibile");
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_referent_messages WHERE request_id = ANY($1::uuid[])`, [[request.request_id, old.id]]))[0].n, 0, "nessun messaggio scritto");
});

test("(B2-8) all'ultimo promemoria di una richiesta con domande e misura, se resta aperta solo la misura, niente «Nessuna risposta»", opts, async () => {
  const c = cases.ultimo;
  // La domanda ha la sua risposta; la misura di dicembre aspetta. Il primo promemoria è partito, l'ultimo è in coda.
  await q(`UPDATE use_case_referent_request_items SET state = 'risposta', answered_at = now() WHERE request_id = $1`, [c.live]);
  await q(`UPDATE use_case_needs SET status = 'in_verifica' WHERE id = $1`, [c.need]);
  await q(`UPDATE use_case_referent_requests SET reminder_count = 1, last_email_at = now() - interval '3 days' WHERE id = $1`, [c.live]);
  // La novità della misura è partita tre giorni fa.
  await q(`UPDATE use_case_referent_email_items SET state = 'inviata' WHERE request_id = $1 AND kind = 'nuove'`, [c.live]);
  await q(
    `UPDATE use_case_referent_emails SET status = 'inviata', sent_at = now() - interval '3 days' WHERE id IN (SELECT email_id FROM use_case_referent_email_items WHERE request_id = $1 AND kind = 'nuove')`,
    [c.live],
  );
  const [e] = await q(
    `INSERT INTO use_case_referent_emails (workspace_id, contact_id, request_id, template, dedupe_key, due_at, scheduled_at) VALUES ($1, $2, NULL, 'promemoria', $3, $4, $4) RETURNING id`,
    [ids.ws, c.contact, `pa:${c.contact}:ultimo`, NOW_DEC.toISOString()],
  );
  await q(`INSERT INTO use_case_referent_email_items (email_id, request_id, workspace_id, kind) VALUES ($1, $2, $3, 'ultimo')`, [e.id, c.live, ids.ws]);
  const mailer = fakeMailer();
  await dispatch.dispatchReferentEmails({ requestId: c.live, env: ENV, mailer, sendIntervalMs: 0, now: NOW_DEC });
  assert.ok(mailer.outbox.some((m) => /ultimo promemoria/.test(m.subject)), "l'ultimo promemoria parte: la misura aspetta");
  assert.equal((await q(`SELECT reminder_count FROM use_case_referent_requests WHERE id = $1`, [c.live]))[0].reminder_count, 2);
  assert.equal(
    (await q(`SELECT count(*)::int AS n FROM use_case_notifications WHERE use_case_id = $1 AND kind = 'senza_risposta'`, [c.useCase]))[0].n,
    0,
    "le domande hanno risposta: la misura senza risposta la dice «Da fare per te», non «Nessuna risposta»",
  );
});

test("(B2-8) la novità dice il mese della misura appena entrata nella richiesta, non il più recente ancora aperto", opts, async () => {
  const c = cases.mesi;
  // Dicembre è entrato giorni fa e la sua novità è partita; adesso «Chiedi di nuovo» porta novembre nella stessa richiesta.
  await q(`UPDATE use_case_value_measures SET asked_at = now() - interval '3 days' WHERE request_id = $1 AND month = '2026-12'`, [c.live]);
  await q(`UPDATE use_case_referent_email_items SET state = 'inviata' WHERE request_id = $1 AND kind = 'nuove'`, [c.live]);
  await q(
    `UPDATE use_case_referent_emails SET status = 'inviata', sent_at = now() - interval '3 days' WHERE id IN (SELECT email_id FROM use_case_referent_email_items WHERE request_id = $1)`,
    [c.live],
  );
  await q(`UPDATE use_case_referent_requests SET last_email_at = now() - interval '3 days' WHERE id = $1`, [c.live]);
  const [e] = await q(
    `INSERT INTO use_case_referent_emails (workspace_id, contact_id, request_id, template, dedupe_key, due_at, scheduled_at) VALUES ($1, $2, NULL, 'promemoria', $3, $4, $4) RETURNING id`,
    [ids.ws, c.contact, `pm:${c.live}:novembre`, NOW_DEC.toISOString()],
  );
  await q(
    `INSERT INTO use_case_value_measures (workspace_id, use_case_id, month, benefit_key, kind, work_alone, work_checked, minutes_before, minutes_now, hourly_cost_eur, request_id, asked_at)
     VALUES ($1, $2, '2026-11', 'registrare', 'ore', 0, 12, 12, NULL, 40, $3, now())`,
    [ids.ws, c.useCase, c.live],
  );
  await q(`INSERT INTO use_case_referent_email_items (email_id, request_id, workspace_id, kind, new_questions) VALUES ($1, $2, $3, 'nuove', 1)`, [e.id, c.live, ids.ws]);
  const mailer = fakeMailer();
  await dispatch.dispatchReferentEmails({ requestId: c.live, env: ENV, mailer, sendIntervalMs: 0, now: NOW_DEC });
  assert.equal(mailer.outbox.length, 1);
  const [m] = mailer.outbox;
  assert.match(m.subject, /la misura di novembre per/);
  assert.match(m.text, /C'è la misura di novembre da confermare per il caso d'uso «Fatture mesi»/);
  assert.doesNotMatch(m.text, /dicembre/);
});

test("(B2-8) la misura non entra in una richiesta viva prima della sua prima e-mail: aspetta il giro dopo, ed entra con la sua novità", opts, async () => {
  const c = cases["primo-invio"];
  const rows = async () => q(`SELECT request_id, asked_at IS NOT NULL AS asked FROM use_case_value_measures WHERE use_case_id = $1`, [c.useCase]);
  assert.deepEqual(await rows(), [{ request_id: null, asked: false }], "preparata, non ancora chiesta: la richiesta non è partita");
  // La prima e-mail parte (il passo dell'invio dello stesso cron); il giro dopo la misura entra, con la novità che la dice.
  await q(`UPDATE use_case_referent_requests SET sent_at = now() - interval '1 day', last_email_at = now() - interval '1 day' WHERE id = $1`, [c.live]);
  await misura.runMeasureCron(exec, { now: NOW_DEC, env: ENV, lsDomains: ["ls.test"] });
  assert.deepEqual(await rows(), [{ request_id: c.live, asked: true }]);
  assert.deepEqual((await newsItem(c.live!))?.new_questions, 1, "la novità della misura in coda");
});

test("(B2-8) la misura che entra in una richiesta che ha già avuto i due promemoria li fa ripartire", opts, async () => {
  const c = cases["promemoria-finiti"];
  const [r] = await q(
    `SELECT status, sent_at, expires_at, revoked_at, reminder_count, last_email_at, reopened_at, reopened_at IS NOT NULL AS restarted FROM use_case_referent_requests WHERE id = $1`,
    [c.live],
  );
  assert.deepEqual([r.reminder_count, r.restarted], [0, true], "i promemoria ripartono da quando è entrata la misura");
  const { referentReminderDue } = await import("../../use-cases/referent/schedule.ts");
  const { addWorkingDays, romeLocalToUtc } = await import("../../uc/calendar.ts");
  // Quattro giorni lavorativi dopo, alle 10 di Roma: il link (rinnovato per 14 giorni) vale ancora.
  const later = romeLocalToUtc(addWorkingDays(new Date(String(r.reopened_at)), 4), 10);
  assert.ok(later.getTime() < new Date(String(r.expires_at)).getTime());
  const state = {
    status: "inviata" as const,
    sentAt: new Date(String(r.sent_at)),
    expiresAt: new Date(String(r.expires_at)),
    revokedAt: null,
    reminderCount: Number(r.reminder_count),
    lastEmailAt: new Date(String(r.last_email_at)),
    openItems: 2,
    remindFrom: new Date(String(r.reopened_at)),
  };
  assert.equal(referentReminderDue(state, later), "primo", "la misura ha il suo primo promemoria");
});
