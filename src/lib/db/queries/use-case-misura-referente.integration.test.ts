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

// La misura del mese dopo la realizzazione (rilascio 8.3b, le correzioni della revisione B6b): sul database del pacchetto, con
// le fasi vere degli use case («In realizzazione» con il dossier avviato, «In uso»), non con una scheda che finge di poter
// ancora scegliere il referente.
// - «Da fare per te» legge gli ultimi mesi di ogni use case, mai un taglio globale che ne lascia fuori qualcuno (B45-8).
// - La Storia dice che la misura è entrata in una richiesta viva con il suo codice, mai «domande aggiunte»; «Non so» ha la sua
//   campanella, che non dice «il valore misurato è nella scheda» (B2-9).
// - Dopo la realizzazione la scheda non sceglie più il referente: la misura aspetterebbe per sempre. Il referente della misura
//   si sceglie in «Misura del mese», dallo stesso elenco di «Chiedi al referente» (anche chi segue solo un corso), con le sue
//   regole e l'e-mail verificata di chi chiede; la prima richiesta o «Chiedi di nuovo» a quella persona la fa referente della
//   misura, e i mesi dopo vanno a lei. «Da fare per te» porta a «Misura del mese» (B2-1, B2-8).
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1). Nessuna e-mail vera.
//   Dati sintetici, creati e cancellati qui: i casi sono `XR-…`.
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
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let exec: import("../uc-executor.ts").UcExecutor;
let misura: typeof import("./use-case-misura.ts");
let picker: typeof import("./use-case-misura-referente.ts");
let referents: typeof import("./use-case-referents.ts");

const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
const BASE = "http://localhost:3000";
const storageDir = mkdtempSync(join(tmpdir(), "misura-referente-"));
/** Lo use case con tante misure ha l'id più piccolo del workspace: nell'ordine per use case viene prima degli altri. */
const BIG = `00000000-0000-4000-8000-${randomBytes(6).toString("hex")}`;
const ids = {
  org: randomUUID(),
  ws: randomUUID(),
  template: randomUUID(),
  ucP: randomUUID(),
  ucR: randomUUID(),
  ucJ: randomUUID(),
  ucBig: BIG,
  caseP: randomUUID(),
  caseR: randomUUID(),
  caseJ: randomUUID(),
  caseBig: randomUUID(),
  lead: randomUUID(),
  reviewer: randomUUID(),
  learner: randomUUID(),
  outsider: randomUUID(),
  contactDario: randomUUID(),
  contactLs: randomUUID(),
  contactGemma: randomUUID(),
  starJ: randomUUID(),
  liveJ: randomUUID(),
  needJ: randomUUID(),
};
/** I codici degli use case (`XR-NNNN`): il workspace della prova è nuovo, i codici non si scontrano. */
const DIGITS = String(100 + Math.floor(Math.random() * 900));
const CODE = { P: `XR-1${DIGITS}`, R: `XR-2${DIGITS}`, J: `XR-3${DIGITS}`, BIG: `XR-4${DIGITS}` };
const EMAIL = {
  lead: `responsabile.${suffix}@ls.test`,
  reviewer: `revisore.${suffix}@cliente.test`,
  learner: `corsista.${suffix}@cliente.test`,
  outsider: `contributore.${suffix}@cliente.test`,
  nora: `nora.${suffix}@cliente.test`,
  dario: `dario.${suffix}@cliente.test`,
  ls: `sviluppo.${suffix}@ls.test`,
  gemma: `gemma.${suffix}@cliente.test`,
};
const COMPANY = "Cliente misura referente";
const ENV: Record<string, string | undefined> = {
  USE_CASE_HUB_WORKSPACES: "",
  UC_LS_EMAIL_DOMAINS: "ls.test",
  RESEND_API_KEY: "re_test_finto",
  UC_EMAIL_FROM: "Lateral Space via Unbundle <test@example.test>",
  NEXT_PUBLIC_APP_URL: BASE,
  UC_LOCAL_STORAGE_DIR: storageDir,
};
const ENV_KEYS = ["USE_CASE_HUB_WORKSPACES", "UC_LS_EMAIL_DOMAINS", "NEXT_PUBLIC_APP_URL", "UC_LOCAL_STORAGE_DIR", "UC_SECRET", "VERCEL_ENV", "USE_CASE_REFERENTS", "UC_ENABLED", "UC_WORKSPACE_IDS"] as const;
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

/** Il primo giorno lavorativo di gennaio 2027 (il 1° è festa, poi il fine settimana), in orario d'ufficio: si prepara dicembre. */
const NOW_DEC = new Date("2027-01-04T10:00:00+01:00");
/** Il primo giorno lavorativo di febbraio 2027: si prepara gennaio. */
const NOW_JAN = new Date("2027-02-01T10:00:00+01:00");
/** Il primo giorno lavorativo di marzo 2027: si prepara febbraio. */
const NOW_FEB = new Date("2027-03-01T10:00:00+01:00");

const oreModel = (key: string, label: string, unit: string) => ({
  v: 1,
  primary: "tempo",
  components: [{ key, lever: "tempo", label, confidence: "ipotesi", kind: "ore", volumeYear: 12000, unit, minutesPerUnit: 12, automatablePct: 90 }],
});

/** Le sintesi di un mese: tante esecuzioni accettate da una persona, dal giorno 2 del mese. */
async function runs(useCaseId: string, month: string, n: number) {
  await q(
    `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at, step, human_outcome, human_outcome_at)
     SELECT $1::uuid, $2::uuid, 'fatto', 1000, ($3::text || '-02T10:00:00+01:00')::timestamptz + (g * interval '1 hour'), '2_approva_una_persona', 'accettata',
       ($3::text || '-02T12:00:00+01:00')::timestamptz
     FROM generate_series(1, $4::int) AS g`,
    [ids.ws, useCaseId, month, n],
  );
}

before(async () => {
  if (!enabled) return;
  const stub = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const stubs: Record<string, string> = {
    "next/cache": stub("export function revalidatePath() {}\nexport function revalidateTag() {}\nexport function unstable_cache(fn) { return fn; }\nexport function unstable_noStore() {}"),
    "next/server": stub("export function after(task) { (globalThis.__misuraReferenteAfter ??= []).push(task); }"),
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
  // I dossier accesi per il workspace: la fase degli use case viene dal dossier avviato, come in produzione.
  process.env.UC_ENABLED = "true";
  process.env.UC_WORKSPACE_IDS = ids.ws;
  delete process.env.USE_CASE_REFERENTS;
  delete process.env.VERCEL_ENV;
  delete process.env.UC_SECRET;

  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  await (await import("../ensure-schema.ts")).ensureDbSchema();
  exec = (await import("../uc-executor.ts")).ucExecutorForUrl(url!);
  misura = await import("./use-case-misura.ts");
  picker = await import("./use-case-misura-referente.ts");
  referents = await import("./use-case-referents.ts");
  assert.equal(await misura.measureStoreReady(exec), true, "la 0046 c'è");

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione misura referente', $2)`, [ids.org, `org-misura-ref-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, $3)`, [ids.ws, ids.org, COMPANY]);
  await q(`INSERT INTO workspace_scoring_models (workspace_id, config) VALUES ($1, $2::jsonb)`, [ids.ws, JSON.stringify({ valueParams: { hourlyCostEur: 40 } })]);
  // Il responsabile dei casi (Lateral Space, contributore nel workspace), chi rivede il portafoglio del cliente (sceglie il
  // referente della misura), una persona che segue solo un corso del workspace.
  const people: Array<[string, string, string, string]> = [
    [ids.lead, EMAIL.lead, "Luca Responsabile", "contributor"],
    [ids.reviewer, EMAIL.reviewer, "Rita Revisora", "transformation_lead"],
    [ids.learner, EMAIL.learner, "Lia Corsista", "learner"],
    [ids.outsider, EMAIL.outsider, "Olga Contributrice", "contributor"],
  ];
  for (const [id, email, name, role] of people) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [id, email, name]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, id, role]);
  }
  // P e J: avviati come caso, il dossier «In rodaggio» («In realizzazione» nel portafoglio). R: «In uso» (realizzato). BIG: un
  // caso con tante misure vecchie, per «Da fare per te».
  const cards: Array<[string, string, string, string, unknown]> = [
    [ids.ucP, CODE.P, "Preventivi dei clienti", "in_progress", oreModel("preparare_preventivo", "Preparare il preventivo", "preventivi")],
    [ids.ucR, CODE.R, "Registrazione delle fatture", "implemented", oreModel("registrare_fattura", "Registrare la fattura", "fatture")],
    [ids.ucJ, CODE.J, "Risposte ai reclami", "in_progress", oreModel("rispondere_reclamo", "Rispondere al reclamo", "reclami")],
    [ids.ucBig, CODE.BIG, "Archivio dei contratti", "in_progress", oreModel("archiviare", "Archiviare il contratto", "contratti")],
  ];
  for (const [id, code, title, status, model] of cards) {
    await q(`INSERT INTO use_cases (id, workspace_id, title, code, status, value_model) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`, [id, ids.ws, title, code, status, JSON.stringify(model)]);
  }
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova misura referente', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.misura_ref_${suffix}`, randomBytes(32).toString("hex")],
  );
  const dossiers: Array<[string, string, string]> = [
    [ids.caseP, ids.ucP, "stabilizzazione"],
    [ids.caseR, ids.ucR, "in_esercizio"],
    [ids.caseJ, ids.ucJ, "stabilizzazione"],
    [ids.caseBig, ids.ucBig, "stabilizzazione"],
  ];
  for (const [caseId, uc, status] of dossiers) {
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova misura referente', $7, now())`,
      [caseId, ids.ws, ids.org, uc, ids.template, `XE-${SUFFIX}-${caseId.slice(0, 4).toUpperCase()}`, status],
    );
    await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [caseId, ids.lead]);
  }
  await q(`INSERT INTO uc_subprocessor_acks (workspace_id, list_version, statement_text, declared_by_user_id, declared_by_role) VALUES ($1::uuid, '2026-10', 'Autorizzazione di prova', $2::uuid, 'transformation_lead')`, [
    ids.ws,
    ids.reviewer,
  ]);
  // I referenti del workspace: Dario (del cliente), uno sviluppatore di Lateral Space (mai referente), Gemma (la referente di
  // J, scelta prima della realizzazione: la 5.1 inviata).
  await q(`INSERT INTO uc_contacts (id, workspace_id, display_name, email) VALUES ($1, $4, 'Dario Esempio', $5), ($2, $4, 'Sviluppo Prova', $6), ($3, $4, 'Gemma Esempio', $7)`, [
    ids.contactDario,
    ids.contactLs,
    ids.contactGemma,
    ids.ws,
    EMAIL.dario,
    EMAIL.ls,
    EMAIL.gemma,
  ]);
  await q(
    `INSERT INTO use_case_referent_requests (id, workspace_id, use_case_id, contact_id, requester_name, status, created_at, expires_at, completed_at)
     VALUES ($1, $2, $3, $4, 'Il team di prova', 'completata', now() - interval '90 days', now() - interval '60 days', now() - interval '80 days')`,
    [ids.starJ, ids.ws, ids.ucJ, ids.contactGemma],
  );
  await q(`INSERT INTO use_case_referent_checks (request_id, workspace_id, use_case_id, confirm, benefits, submitted_at) VALUES ($1, $2, $3, 'si', true, '2026-10-15T10:00:00Z')`, [ids.starJ, ids.ws, ids.ucJ]);
  // J: una richiesta viva a Gemma con una domanda aperta, già partita: la misura entra lì.
  await q(`INSERT INTO use_case_needs (id, workspace_id, type, title, status) VALUES ($1, $2, 'requisito', 'Da dove arrivano i reclami', 'chiesta')`, [ids.needJ, ids.ws]);
  await q(`INSERT INTO use_case_need_links (need_id, use_case_id) VALUES ($1, $2)`, [ids.needJ, ids.ucJ]);
  await q(
    `INSERT INTO use_case_referent_requests (id, workspace_id, use_case_id, contact_id, requester_name, status, expires_at, sent_at, last_email_at)
     VALUES ($1, $2, $3, $4, 'Rita Revisora', 'inviata', now() + interval '3 days', now() - interval '20 days', now() - interval '20 days')`,
    [ids.liveJ, ids.ws, ids.ucJ, ids.contactGemma],
  );
  await q(`INSERT INTO use_case_referent_request_items (request_id, need_id, workspace_id, position, question) VALUES ($1, $2, $3, 1, 'Da dove arrivano i reclami')`, [ids.liveJ, ids.needJ, ids.ws]);
  // Le esecuzioni di dicembre 2026 (a Roma).
  await runs(ids.ucP, "2026-12", 40);
  await runs(ids.ucR, "2026-12", 60);
  await runs(ids.ucJ, "2026-12", 30);
});

after(async () => {
  for (const key of ENV_KEYS) {
    const value = envBefore[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(storageDir, { recursive: true, force: true });
  if (!enabled) return;
  await q(`DELETE FROM uc_rate_limits WHERE bucket LIKE 'ucq:%'`);
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ids.lead, ids.reviewer, ids.learner, ids.outsider]]);
});

test("dicembre: la misura entra nella richiesta viva della referente di J; P e R (dopo la realizzazione) restano senza referente", opts, async () => {
  const counts = await misura.runMeasureCron(exec, { now: NOW_DEC, env: ENV, lsDomains: ["ls.test"] });
  assert.deepEqual(counts, { prepared: 3, requests: 0, joined: 1, noReferent: 2, unanswered: 0, errors: 0 });
  const [j] = await q(`SELECT request_id, status FROM use_case_value_measures WHERE use_case_id = $1`, [ids.ucJ]);
  assert.deepEqual([j.request_id, j.status], [ids.liveJ, "proposta"]);
  // La Storia di J: la misura è entrata nella richiesta viva (Unbundle), con il suo codice e il suo testo.
  const events = await q(`SELECT phase_after, actor_kind FROM use_case_events WHERE use_case_id = $1 AND fields @> ARRAY['richiesta_referente']`, [ids.ucJ]);
  assert.deepEqual(events.map((e) => `${e.phase_after}:${e.actor_kind}`), ["misura_aggiunta:sistema"]);
  const { referentHistoryText } = await import("../../use-cases/referent/history.ts");
  assert.equal(referentHistoryText({ phaseAfter: "misura_aggiunta" }), "Chiedi al referente: misura del mese aggiunta alla richiesta");
  for (const uc of [ids.ucP, ids.ucR]) {
    const [m] = await q(`SELECT request_id, asked_at, status FROM use_case_value_measures WHERE use_case_id = $1`, [uc]);
    assert.deepEqual([m.request_id, m.asked_at, m.status], [null, null, "proposta"]);
  }
});

test("«Da fare per te» legge gli ultimi mesi di ogni use case: tante misure di un caso non tolgono le voci degli altri", opts, async () => {
  // BIG: 105 mesi × 20 voci = 2.100 righe, tutte da chiedere, e il suo id viene prima di quelli degli altri use case.
  await q(
    `INSERT INTO use_case_value_measures (workspace_id, use_case_id, month, benefit_key, kind)
     SELECT $1::uuid, $2::uuid, to_char(date '2015-01-01' + make_interval(months => mo), 'YYYY-MM'), 'voce_' || v, 'euro'
     FROM generate_series(0, 104) AS mo, generate_series(1, 20) AS v`,
    [ids.ws, ids.ucBig],
  );
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_value_measures WHERE use_case_id = $1`, [ids.ucBig]))[0].n, 2100);
  const cases = [
    { useCaseId: ids.ucBig, caseId: ids.caseBig, code: CODE.BIG },
    { useCaseId: ids.ucP, caseId: ids.caseP, code: CODE.P },
    { useCaseId: ids.ucR, caseId: ids.caseR, code: CODE.R },
  ];
  const todos = await misura.measureTodos(exec, { workspaceId: ids.ws, userId: ids.lead, cases, builderOf: new Set<string>(), lsDomains: ["ls.test"], now: NOW_DEC });
  assert.deepEqual(
    todos.map((t) => [t.kind, t.useCaseId]),
    [
      ["valore_referente", ids.ucBig],
      ["valore_referente", ids.ucP],
      ["valore_referente", ids.ucR],
    ],
    "una voce per ogni use case senza referente, anche dopo le 2.100 righe di BIG",
  );
  await q(`DELETE FROM use_case_value_measures WHERE use_case_id = $1`, [ids.ucBig]);
});

test("«Non so» sulla misura: la campanella ha il suo tipo e il suo testo, al responsabile e a chi rivede; mai «il valore misurato»", opts, async () => {
  const answered = await misura.saveMeasureAnswer(exec, { workspaceId: ids.ws, useCaseId: ids.ucJ, requestId: ids.liveJ }, { mese: "2026-12", beneficio: "rispondere_reclamo", risposta: "non_so" }, new Date());
  assert.ok(answered.ok, JSON.stringify(answered));
  const bell = await q(`SELECT kind, recipient_user_id AS u FROM use_case_notifications WHERE use_case_id = $1 ORDER BY kind, recipient_user_id`, [ids.ucJ]);
  assert.deepEqual(
    bell.map((r) => `${r.kind}:${r.u}`),
    [ids.lead, ids.reviewer].sort().map((u) => `misura_non_so:${u}`),
    "solo il tipo di «Non so», mai `misura`",
  );
});

/** Il contesto di chi scrive dalla pagina: il servizio rilegge ruolo e «Lateral Space». */
const ctxOf = (userId: string, role: string) => ({ workspaceId: ids.ws, actor: { userId, role, isLateralSpace: false, kind: "persona" as const }, channel: "pagina" as const });
const REVIEWER = { name: "Rita Revisora", emailVerified: true };
const requestOf = async (requestId: string) =>
  (
    await q(
      `SELECT r.contact_id, r.status, r.requested_by_user_id AS by, c.user_id AS contact_user, c.display_name AS contact_name,
         (SELECT count(*)::int FROM use_case_referent_request_items i WHERE i.request_id = r.id) AS items,
         (SELECT count(*)::int FROM use_case_referent_checks k WHERE k.request_id = r.id) AS checks,
         (SELECT array_agg(e.template ORDER BY e.template) FROM use_case_referent_emails e WHERE e.request_id = r.id) AS emails
       FROM use_case_referent_requests r JOIN uc_contacts c ON c.id = r.contact_id WHERE r.id = $1`,
      [requestId],
    )
  )[0];
const measureOf = async (useCaseId: string, month: string) => (await q(`SELECT status, request_id, asked_at IS NOT NULL AS asked FROM use_case_value_measures WHERE use_case_id = $1 AND month = $2`, [useCaseId, month]))[0];
/**
 * La prima e-mail della richiesta partita, come la segna l'invio (`use-case-referent-dispatch.ts`): il giro del cron non mette
 * una misura in una richiesta viva che non ha ancora mandato la sua prima e-mail (B6b, B2-8), aspetta il giro dopo.
 */
async function firstEmailSent(requestId: string) {
  await q(`UPDATE use_case_referent_emails SET status = 'inviata', sent_at = now(), lease_until = NULL, updated_at = now() WHERE request_id = $1 AND template = 'richiesta' AND status = 'in_coda'`, [requestId]);
  await q(`UPDATE use_case_referent_requests SET sent_at = coalesce(sent_at, now()), last_email_at = now() WHERE id = $1`, [requestId]);
}

test("dopo la realizzazione la scheda non sceglie il referente; «Misura del mese» lo dice e «Da fare per te» porta lì", opts, async () => {
  // Le fasi vere: P è avviato come caso («In realizzazione»), R è «In uso». La scheda rifiuta un referente a tutti e due.
  for (const uc of [ids.ucP, ids.ucR]) {
    const sent = await referents.sendReferentRequest(ctxOf(ids.reviewer, "transformation_lead"), uc, { kind: "referente", expectedReferentRequestId: null, contact: { kind: "esistente", contactId: ids.contactDario }, needIds: [] }, { env: ENV, requester: REVIEWER });
    assert.equal(sent.ok ? "inviata" : sent.error, "referente_non_previsto");
  }
  const panel = await misura.loadMeasurePanel(exec, { workspaceId: ids.ws, useCaseId: ids.ucP }, { userId: ids.reviewer, seesEuros: true, canAsk: true }, NOW_DEC);
  assert.ok(panel);
  assert.deepEqual([panel.noReferent, panel.firstAsk], ["Nessun referente per la misura.", { month: "2026-12", monthLabel: "dicembre" }]);
  assert.equal((await misura.loadMeasurePanel(exec, { workspaceId: ids.ws, useCaseId: ids.ucP }, { userId: ids.lead, seesEuros: false, canAsk: false }, NOW_DEC))?.firstAsk, null, "a chi non può chiedere, solo la riga");
  const todos = await misura.measureTodos(exec, {
    workspaceId: ids.ws,
    userId: ids.lead,
    cases: [{ useCaseId: ids.ucP, caseId: ids.caseP, code: CODE.P }],
    builderOf: new Set<string>(),
    lsDomains: ["ls.test"],
    now: NOW_DEC,
  });
  assert.deepEqual(
    todos.map((t) => [t.kind, t.text, t.button, t.href]),
    [["valore_referente", "Nessun referente per la misura: indicalo in «Misura del mese».", "Indica il referente", `/dashboard/${ids.ws}/casi-duso/${ids.caseP}/costruzione#misura`]],
  );
});

test("il selettore: l'elenco di «Chiedi al referente» (anche chi segue solo un corso), a chi può chiedere; l'e-mail verificata", opts, async () => {
  const session = { id: ids.reviewer, name: "Rita Revisora", email: EMAIL.reviewer, emailVerified: true };
  const viewer = { userId: ids.reviewer, email: EMAIL.reviewer, emailVerified: true, role: "transformation_lead", isLateralSpace: false };
  const read = await picker.loadMeasurePicker({ ctx: ctxOf(ids.reviewer, "transformation_lead"), useCaseId: ids.ucP, viewer, session, env: ENV });
  assert.ok(read.ok, JSON.stringify(read));
  if (!read.ok) return;
  // I referenti del workspace, con i motivi della scheda (l'ordine è quello del pannello: qui si guarda chi c'è).
  assert.deepEqual(
    read.value.contacts.map((c) => [c.displayName, c.selectable, c.reason]).sort(),
    [
      ["Dario Esempio", true, null],
      ["Gemma Esempio", true, null],
      ["Sviluppo Prova", false, "lateral_space"],
    ],
  );
  // Le persone del workspace: chi segue solo un corso c'è, mai chi guarda né Lateral Space.
  assert.deepEqual(read.value.members.map((m) => m.displayName).sort(), ["Lia Corsista", "Olga Contributrice"]);
  assert.deepEqual([read.value.membersFailed, read.value.gates, read.value.referentContactId], [false, [], null]);
  // A chi non può usare «Chiedi al referente»: niente elenco, niente richiesta.
  const outsider = await picker.loadMeasurePicker({ ctx: ctxOf(ids.outsider, "contributor"), useCaseId: ids.ucP, viewer: { ...viewer, userId: ids.outsider, email: EMAIL.outsider, role: "contributor" }, session: { ...session, id: ids.outsider }, env: ENV });
  assert.equal(outsider.ok ? "letto" : outsider.code, "permesso_mancante");
  const ask = (over: Partial<Parameters<typeof picker.askMeasureFromPicker>[0]>) =>
    picker.askMeasureFromPicker({ ctx: ctxOf(ids.reviewer, "transformation_lead"), useCaseId: ids.ucP, month: "2026-12", choice: { kind: "membro", userId: ids.learner }, mode: "prima", requester: REVIEWER, env: ENV, now: NOW_DEC, ...over });
  const byOutsider = await ask({ ctx: ctxOf(ids.outsider, "contributor") });
  assert.equal(byOutsider.ok ? "chiesta" : byOutsider.code, "permesso_mancante");
  // L'e-mail verificata di chi chiede, come «Chiedi al referente»: senza, niente parte.
  const unverified = await ask({ requester: { name: "Rita Revisora", emailVerified: false } });
  assert.deepEqual(unverified.ok ? null : [unverified.code, unverified.message], ["email_non_verificata", "Per chiedere serve un account con l'email verificata: le risposte all'email arrivano a te."]);
  // Le regole di «A chi»: mai Lateral Space.
  const ls = await ask({ choice: { kind: "esistente", contactId: ids.contactLs } });
  assert.equal(ls.ok ? null : ls.code, "referente_lateral_space");
  // «Chiedi di nuovo» su un mese che aspetta ancora la prima richiesta: niente da chiedere di nuovo.
  const early = await ask({ mode: "di_nuovo" });
  assert.equal(early.ok ? null : early.code, "niente_da_chiedere");
  assert.deepEqual(await measureOf(ids.ucP, "2026-12"), { status: "proposta", request_id: null, asked: false }, "niente è cambiato");
  assert.equal((await q(`SELECT count(*)::int AS n FROM uc_contacts WHERE workspace_id = $1`, [ids.ws]))[0].n, 3, "nessun referente nuovo");
});

test("la prima richiesta a chi segue solo un corso: nasce il suo referente, la misura va a lei, e anche gennaio", opts, async () => {
  const asked = await picker.askMeasureFromPicker({ ctx: ctxOf(ids.reviewer, "transformation_lead"), useCaseId: ids.ucP, month: "2026-12", choice: { kind: "membro", userId: ids.learner }, mode: "prima", requester: REVIEWER, env: ENV, now: NOW_DEC });
  assert.ok(asked.ok, JSON.stringify(asked));
  if (!asked.ok) return;
  assert.equal(asked.value.contactName, "Lia Corsista");
  const request = await requestOf(asked.value.requestId);
  // Una richiesta con la sola misura, chiesta da chi ha scelto, al referente nuovo collegato al suo account.
  assert.deepEqual(
    { status: request.status, by: request.by, user: request.contact_user, name: request.contact_name, items: request.items, checks: request.checks, emails: request.emails },
    { status: "inviata", by: ids.reviewer, user: ids.learner, name: "Lia Corsista", items: 0, checks: 0, emails: ["richiesta"] },
  );
  assert.deepEqual(await measureOf(ids.ucP, "2026-12"), { status: "proposta", request_id: asked.value.requestId, asked: true });
  // Da qui è il referente della misura: il pannello non lo chiede più, «Da fare per te» nemmeno.
  const panel = await misura.loadMeasurePanel(exec, { workspaceId: ids.ws, useCaseId: ids.ucP }, { userId: ids.reviewer, seesEuros: true, canAsk: true }, NOW_DEC);
  assert.deepEqual([panel?.noReferent, panel?.firstAsk], [null, null]);
  assert.equal(await misura.readMeasureReferent(exec, { workspaceId: ids.ws, useCaseId: ids.ucP }), request.contact_id);
  // Gennaio: il giro del cron chiede la misura alla stessa persona (dentro la sua richiesta viva, partita). R non ha lavorato a
  // gennaio: il suo dicembre, mai chiesto, passa «senza risposta».
  await firstEmailSent(asked.value.requestId);
  await runs(ids.ucP, "2027-01", 25);
  const counts = await misura.runMeasureCron(exec, { now: NOW_JAN, env: ENV, lsDomains: ["ls.test"] });
  assert.deepEqual([counts.prepared, counts.requests, counts.joined, counts.noReferent], [1, 0, 1, 0]);
  const jan = await measureOf(ids.ucP, "2027-01");
  assert.deepEqual([jan.request_id, jan.asked], [asked.value.requestId, true], "i mesi dopo vanno alla persona scelta");
  assert.equal((await measureOf(ids.ucR, "2026-12")).status, "senza_risposta");
});

test("«Chiedi di nuovo» a una persona nuova: nasce il suo referente, la misura va a lei, e anche febbraio", opts, async () => {
  const panel = await misura.loadMeasurePanel(exec, { workspaceId: ids.ws, useCaseId: ids.ucR }, { userId: ids.reviewer, seesEuros: true, canAsk: true }, NOW_JAN);
  assert.deepEqual(panel?.months.map((m) => [m.month, m.text, m.canAskAgain]), [["2026-12", "Dicembre: senza risposta", true]]);
  assert.equal(panel?.firstAsk, null, "niente da chiedere la prima volta: dicembre si chiede di nuovo");
  const ask = (choice: unknown) =>
    picker.askMeasureFromPicker({ ctx: ctxOf(ids.reviewer, "transformation_lead"), useCaseId: ids.ucR, month: "2026-12", choice, mode: "di_nuovo", requester: REVIEWER, env: ENV, now: NOW_JAN });
  // Un'email non valida: il campo, e niente di scritto.
  const bad = await ask({ kind: "nuovo", displayName: "Nora Nuova", email: "nora@" });
  assert.deepEqual(bad.ok ? null : [bad.code, Object.keys(bad.fieldErrors ?? {})], ["email_non_valida", ["email"]]);
  const asked = await ask({ kind: "nuovo", displayName: "Nora Nuova", email: EMAIL.nora, roleLabel: "Amministrazione" });
  assert.ok(asked.ok, JSON.stringify(asked));
  if (!asked.ok) return;
  const request = await requestOf(asked.value.requestId);
  assert.deepEqual([request.contact_name, request.contact_user, request.status, request.items, request.checks], ["Nora Nuova", null, "inviata", 0, 0]);
  assert.deepEqual(await measureOf(ids.ucR, "2026-12"), { status: "proposta", request_id: asked.value.requestId, asked: true });
  // Febbraio: il giro del cron chiede la misura alla stessa persona (la richiesta è partita).
  await firstEmailSent(asked.value.requestId);
  await runs(ids.ucR, "2027-02", 12);
  const counts = await misura.runMeasureCron(exec, { now: NOW_FEB, env: ENV, lsDomains: ["ls.test"] });
  assert.equal(counts.noReferent, 0);
  const feb = await measureOf(ids.ucR, "2027-02");
  assert.deepEqual([feb.request_id, feb.asked], [asked.value.requestId, true], "i mesi dopo vanno alla persona scelta");
});

test("«Chiedi di nuovo» senza persona chiede al referente della misura; mai a chi chiede; sempre con l'e-mail verificata", opts, async () => {
  // P: dicembre e gennaio passano senza risposta (la richiesta scade).
  await q(`UPDATE use_case_referent_requests SET expires_at = now() - interval '1 minute', created_at = now() - interval '20 days' WHERE use_case_id = $1 AND status = 'inviata'`, [ids.ucP]);
  await misura.runMeasureCron(exec, { now: NOW_FEB, env: ENV, lsDomains: ["ls.test"] });
  assert.equal((await measureOf(ids.ucP, "2027-01")).status, "senza_risposta");
  const referent = await misura.readMeasureReferent(exec, { workspaceId: ids.ws, useCaseId: ids.ucP });
  const target = { workspaceId: ids.ws, useCaseId: ids.ucP };
  const unverified = await misura.askMeasureAgain(exec, target, { userId: ids.reviewer, requesterName: "Rita Revisora", emailVerified: false }, { month: "2027-01", contactId: null }, NOW_FEB, ENV);
  assert.equal(unverified.ok ? null : unverified.code, "email_non_verificata");
  // La persona del referente della misura è chi segue il corso: a se stessa non chiede.
  const self = await misura.askMeasureAgain(exec, target, { userId: ids.learner, requesterName: null, emailVerified: true }, { month: "2027-01", contactId: referent }, NOW_FEB, ENV);
  assert.deepEqual(self.ok ? null : [self.code, self.message], ["referente_sei_tu", "Non puoi chiedere la misura a te: il referente la conferma dal link dell'e-mail. Scegli un'altra persona."]);
  const again = await misura.askMeasureAgain(exec, target, { userId: ids.reviewer, requesterName: "Rita Revisora", emailVerified: true }, { month: "2027-01", contactId: null }, NOW_FEB, ENV);
  assert.ok(again.ok, JSON.stringify(again));
  if (!again.ok) return;
  assert.equal((await requestOf(again.value.requestId)).contact_id, referent, "al referente della misura");
});
