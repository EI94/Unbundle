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

// La misura del mese sul database del pacchetto (rilascio 8.3b, B2; RILASCIO-8.3-SPEC.md §2.6, §4.3, §5.2; il contratto §B2):
// - la preparazione: gli use case con l'agente al lavoro (dossier da «In rodaggio», lavoro nel mese), il volume dalle esecuzioni,
//   i minuti di prima dalla 5.1 (con il giorno) o dalla stima del team, i minuti di adesso dall'ultimo mese che conta, il costo
//   orario del workspace; una misura per mese e beneficio, anche rilanciando; niente prima del primo giorno lavorativo;
// - la richiesta: con la sola misura (nessuna domanda, nessuna conferma: la riconosce la SQL del ritorno indietro), oppure dentro
//   la richiesta viva dello stesso referente (un link solo, il link rinnovato, l'e-mail della novità); senza referente niente;
// - le e-mail: `richiesta` con il testo della misura, la novità con la misura, il promemoria che la conta come una domanda;
// - la pagina del referente: la vista (le chiavi del contratto, mai euro), le risposte dal link (la rotta vera, con le sue
//   difese), «Non so», la misura chiusa, la campanella `misura` (mai a chi ha risposto), la richiesta che si completa;
// - la scadenza che dà `senza_risposta`, «Chiedi di nuovo», «Da fare per te», il pannello, la CLI, il ritorno indietro.
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1). Nessuna e-mail vera
//   (mailer finto). Dati sintetici, creati e cancellati qui: i casi sono `XM-…`.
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
type Handler = (request: Request, ctx: { params: Promise<{ token: string }> }) => Promise<Response>;
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let exec: import("../uc-executor.ts").UcExecutor;
let misura: typeof import("./use-case-misura.ts");
let pub: typeof import("./use-case-referent-public.ts");
let referents: typeof import("./use-case-referents.ts");
let dispatch: typeof import("./use-case-referent-dispatch.ts");
let valoreDdl: typeof import("../use-case-hub-valore-ddl.ts");
let measureRoute: { POST: Handler };
let cliRoute: { GET: (request: Request) => Promise<Response> };
let cliAuth: typeof import("./use-case-cli-auth.ts");

const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
const BASE = "http://localhost:3000";
const storageDir = mkdtempSync(join(tmpdir(), "misura-"));
const ids = {
  org: randomUUID(),
  ws: randomUUID(),
  template: randomUUID(),
  ucA: randomUUID(),
  ucB: randomUUID(),
  ucC: randomUUID(),
  ucD: randomUUID(),
  ucE: randomUUID(),
  caseA: randomUUID(),
  caseB: randomUUID(),
  caseC: randomUUID(),
  caseD: randomUUID(),
  caseE: randomUUID(),
  lead: randomUUID(),
  reviewer: randomUUID(),
  carla: randomUUID(),
  outsider: randomUUID(),
  contactCarla: randomUUID(),
  contactDario: randomUUID(),
  starA: randomUUID(),
  starE: randomUUID(),
  liveE: randomUUID(),
  needE: randomUUID(),
};
/** I codici degli use case (`XM-NNNN`, solo cifre): il workspace della prova è nuovo, i codici non si scontrano. */
const DIGITS = String(100 + Math.floor(Math.random() * 900));
const CODE = { A: `XM-1${DIGITS}`, B: `XM-2${DIGITS}`, C: `XM-3${DIGITS}`, D: `XM-4${DIGITS}`, E: `XM-5${DIGITS}` };
const EMAIL = {
  lead: `responsabile.${suffix}@ls.test`,
  reviewer: `revisore.${suffix}@cliente.test`,
  carla: `carla.referente.${suffix}@cliente.test`,
  outsider: `contributore.${suffix}@cliente.test`,
  dario: `dario.referente.${suffix}@cliente.test`,
};
const COMPANY = "Cliente misura";
const ENV: Record<string, string | undefined> = {
  USE_CASE_HUB_WORKSPACES: "",
  UC_LS_EMAIL_DOMAINS: "ls.test",
  RESEND_API_KEY: "re_test_finto",
  UC_EMAIL_FROM: "Lateral Space via Unbundle <test@example.test>",
  NEXT_PUBLIC_APP_URL: BASE,
  UC_LOCAL_STORAGE_DIR: storageDir,
};
const ENV_KEYS = ["USE_CASE_HUB_WORKSPACES", "UC_LS_EMAIL_DOMAINS", "NEXT_PUBLIC_APP_URL", "UC_LOCAL_STORAGE_DIR", "UC_SECRET", "VERCEL_ENV", "USE_CASE_REFERENTS", "UC_ENABLED", "UC_WORKSPACE_IDS"] as const;
const CLI_BASE = "http://127.0.0.1:53147";
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

/** Il primo giorno lavorativo di gennaio 2027 (il 1° è festa, poi il fine settimana), in orario d'ufficio: si prepara dicembre. */
const NOW_DEC = new Date("2027-01-04T10:00:00+01:00");
/** Il primo giorno lavorativo di febbraio 2027, in orario d'ufficio: si prepara gennaio. */
const NOW_JAN = new Date("2027-02-01T10:00:00+01:00");
const HOURLY = 40;

function fakeMailer() {
  const outbox: Mail[] = [];
  return { outbox, async send(m: Mail) { outbox.push(m); return { ok: true as const }; } };
}
const tokenOf = (m: Mail) => /\/rispondi\/(ucq_[A-Za-z0-9_-]{32})/.exec(m.text)?.[1] ?? null;

const oreModel = (components: unknown[]) => ({ v: 1, primary: "tempo", components });
const MODEL_A = oreModel([
  { key: "preparare_risposta", lever: "tempo", label: "Preparare la risposta", confidence: "ipotesi", kind: "ore", volumeYear: 36000, unit: "richieste", minutesPerUnit: 40, automatablePct: 80 },
  { key: "archiviare", lever: "tempo", label: "Archiviare", confidence: "ipotesi", kind: "ore", volumeYear: 36000, minutesPerUnit: 5, automatablePct: 80 },
  { key: "margine", lever: "ricavi", label: "Margine", confidence: "ipotesi", kind: "euro", eurYear: 24000 },
  { key: "qualita", lever: "qualita", label: "Risposte migliori", confidence: "ipotesi", kind: "qualitativo" },
]);
const MODEL_B = oreModel([{ key: "contare", lever: "tempo", label: "Contare le righe", confidence: "ipotesi", kind: "ore", volumeYear: 1000, unit: "righe", minutesPerUnit: 20, automatablePct: 100 }]);
const MODEL_E = oreModel([{ key: "registrare", lever: "tempo", label: "Registrare le fatture", confidence: "ipotesi", kind: "ore", volumeYear: 12000, unit: "fatture", minutesPerUnit: 12, automatablePct: 90 }]);

/** Le sintesi di un mese: tante esecuzioni uguali (esito, esito della persona, gradino, unità), dal giorno 2 del mese. */
async function runs(useCaseId: string, month: string, n: number, over: { outcome?: string; human?: string | null; step?: string | null; units?: number | null }) {
  await q(
    `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at, step, units, human_outcome, human_outcome_at)
     SELECT $1::uuid, $2::uuid, $3::text, 1000, ($4::text || '-02T10:00:00+01:00')::timestamptz + (g * interval '1 hour'), $5::text, $6::int, $7::text,
       CASE WHEN $7::text IS NULL THEN NULL ELSE ($4::text || '-02T12:00:00+01:00')::timestamptz END
     FROM generate_series(1, $8::int) AS g`,
    [ids.ws, useCaseId, over.outcome ?? "fatto", month, over.step === undefined ? "2_approva_una_persona" : over.step, over.units === undefined ? null : over.units, over.human ?? null, n],
  );
}

const measuresOf = async (useCaseId: string, month?: string) =>
  (await q(`SELECT ${`month, benefit_key, kind, status, work_alone, work_checked, minutes_before::float8 AS minutes_before, to_char(minutes_before_on, 'YYYY-MM-DD') AS minutes_before_on,
    minutes_now::float8 AS minutes_now, hourly_cost_eur::float8 AS hourly, value_eur::float8 AS value, answer_work, answer_minutes_now::float8 AS answer_minutes_now,
    answer_eur::float8 AS answer_eur, request_id, asked_at IS NOT NULL AS asked, answered_at IS NOT NULL AS answered`}
    FROM use_case_value_measures WHERE use_case_id = $1 ${month ? "AND month = $2" : ""} ORDER BY month, benefit_key`, month ? [useCaseId, month] : [useCaseId]));

async function linkOf(requestId: string, mailer: ReturnType<typeof fakeMailer>, now = new Date()) {
  await dispatch.dispatchReferentEmails({ requestId, env: ENV, mailer, sendIntervalMs: 0, now });
  return mailer.outbox.map(tokenOf).find((t): t is string => t !== null) ?? null;
}

async function resolved(token: string) {
  const r = await pub.resolveReferentToken(token, new Date());
  assert.equal(r.access, "ok", "il link vale");
  if (r.access !== "ok") throw new Error("link");
  return r.link;
}

async function postMeasure(token: string, body: unknown, origin: string | null = BASE): Promise<{ status: number; json: Row }> {
  const headers = new Headers({ "content-type": "application/json" });
  if (origin) headers.set("origin", origin);
  const response = await measureRoute.POST(new Request(`${BASE}/api/rispondi/${token}/misura`, { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ token }) });
  return { status: response.status, json: (await response.json()) as Row };
}

before(async () => {
  if (!enabled) return;
  const stub = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const stubs: Record<string, string> = {
    "next/cache": stub("export function revalidatePath() {}\nexport function revalidateTag() {}\nexport function unstable_cache(fn) { return fn; }\nexport function unstable_noStore() {}"),
    "next/server": stub("export function after(task) { (globalThis.__misuraAfter ??= []).push(task); }"),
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
  // La CLI legge il caso con i dossier accesi per il workspace.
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
  pub = await import("./use-case-referent-public.ts");
  referents = await import("./use-case-referents.ts");
  dispatch = await import("./use-case-referent-dispatch.ts");
  valoreDdl = await import("../use-case-hub-valore-ddl.ts");
  measureRoute = (await import("../../../app/api/rispondi/[token]/misura/route.ts")) as unknown as { POST: Handler };
  cliRoute = (await import("../../../app/api/cli/misura/route.ts")) as unknown as { GET: (request: Request) => Promise<Response> };
  cliAuth = await import("./use-case-cli-auth.ts");
  assert.equal(await misura.measureStoreReady(exec), true, "la 0046 c'è");

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione misura', $2)`, [ids.org, `org-misura-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, $3)`, [ids.ws, ids.org, COMPANY]);
  await q(`INSERT INTO workspace_scoring_models (workspace_id, config) VALUES ($1, $2::jsonb)`, [ids.ws, JSON.stringify({ valueParams: { hourlyCostEur: HOURLY } })]);
  // Il responsabile del caso (Lateral Space, contributore nel workspace), chi rivede il portafoglio, la referente che è anche
  // una revisora (non riceve la campanella della sua risposta), un contributore senza ruoli nel caso.
  const people: Array<[string, string, string, string]> = [
    [ids.lead, EMAIL.lead, "Luca Responsabile", "contributor"],
    [ids.reviewer, EMAIL.reviewer, "Rita Revisora", "transformation_lead"],
    [ids.carla, EMAIL.carla, "Carla Referente", "analyst"],
    [ids.outsider, EMAIL.outsider, "Olga Contributrice", "contributor"],
  ];
  for (const [id, email, name, role] of people) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [id, email, name]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, id, role]);
  }
  const cards: Array<[string, string, string, unknown]> = [
    [ids.ucA, CODE.A, "Risposte ai preventivi", MODEL_A],
    [ids.ucB, CODE.B, "Inventario di magazzino", MODEL_B],
    [ids.ucC, CODE.C, "In collaudo", MODEL_B],
    [ids.ucD, CODE.D, "Senza esecuzioni", MODEL_B],
    [ids.ucE, CODE.E, "Fatture dei fornitori", MODEL_E],
  ];
  for (const [id, code, title, model] of cards) {
    await q(`INSERT INTO use_cases (id, workspace_id, title, code, value_model) VALUES ($1, $2, $3, $4, $5::jsonb)`, [id, ids.ws, title, code, JSON.stringify(model)]);
  }
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova misura', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.misura_${suffix}`, randomBytes(32).toString("hex")],
  );
  const dossiers: Array<[string, string, string]> = [
    [ids.caseA, ids.ucA, "stabilizzazione"],
    [ids.caseB, ids.ucB, "in_esercizio"],
    [ids.caseC, ids.ucC, "collaudo"],
    [ids.caseD, ids.ucD, "misura_roi"],
    [ids.caseE, ids.ucE, "stabilizzazione"],
  ];
  for (const [caseId, uc, status] of dossiers) {
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova misura', $7, now())`,
      [caseId, ids.ws, ids.org, uc, ids.template, `XD-${SUFFIX}-${caseId.slice(0, 4).toUpperCase()}`, status],
    );
    await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [caseId, ids.lead]);
  }
  // `misure.benefici` di agent.yaml per A: la voce «preparare_risposta» e la voce in euro, non «archiviare».
  await q(`INSERT INTO use_case_agent_settings (use_case_id, workspace_id, commit_sha, source, benefits) VALUES ($1, $2, $3, 'ci', $4::jsonb)`, [
    ids.ucA,
    ids.ws,
    "a".repeat(40),
    JSON.stringify(["preparare_risposta", "margine"]),
  ]);
  await q(`INSERT INTO uc_subprocessor_acks (workspace_id, list_version, statement_text, declared_by_user_id, declared_by_role) VALUES ($1::uuid, '2026-10', 'Autorizzazione di prova', $2::uuid, 'transformation_lead')`, [
    ids.ws,
    ids.reviewer,
  ]);
  // I referenti: Carla (anche una revisora, per email) per A, Dario per E. B non ne ha.
  await q(`INSERT INTO uc_contacts (id, workspace_id, display_name, email) VALUES ($1, $3, 'Carla Referente', $4), ($2, $3, 'Dario Referente', $5)`, [
    ids.contactCarla,
    ids.contactDario,
    ids.ws,
    EMAIL.carla,
    EMAIL.dario,
  ]);
  // R* di A: la richiesta al referente, completata, con la 5.1 inviata il 15/10: «È di meno», 36 minuti per «preparare_risposta».
  for (const [request, uc, contact] of [
    [ids.starA, ids.ucA, ids.contactCarla],
    [ids.starE, ids.ucE, ids.contactDario],
  ]) {
    await q(
      `INSERT INTO use_case_referent_requests (id, workspace_id, use_case_id, contact_id, requester_name, status, created_at, expires_at, completed_at)
       VALUES ($1, $2, $3, $4, 'Il team di prova', 'completata', now() - interval '90 days', now() - interval '60 days', now() - interval '80 days')`,
      [request, ids.ws, uc, contact],
    );
    await q(`INSERT INTO use_case_referent_checks (request_id, workspace_id, use_case_id, confirm, benefits, submitted_at) VALUES ($1, $2, $3, 'si', true, '2026-10-15T10:00:00Z')`, [request, ids.ws, uc]);
  }
  await q(
    `INSERT INTO use_case_referent_check_benefits (request_id, component_key, workspace_id, position, kind, label, team_volume_year, team_minutes, answer, minutes_each)
     VALUES ($1, 'preparare_risposta', $2, 1, 'ore', 'Preparare la risposta', 36000, 40, 'meno', 36)`,
    [ids.starA, ids.ws],
  );
  // E: una richiesta viva a Dario con una domanda aperta, già partita: la misura entra lì.
  await q(`INSERT INTO use_case_needs (id, workspace_id, type, title, status) VALUES ($1, $2, 'requisito', 'Da dove arrivano le fatture', 'chiesta')`, [ids.needE, ids.ws]);
  await q(`INSERT INTO use_case_need_links (need_id, use_case_id) VALUES ($1, $2)`, [ids.needE, ids.ucE]);
  await q(
    `INSERT INTO use_case_referent_requests (id, workspace_id, use_case_id, contact_id, requester_name, status, expires_at, sent_at, last_email_at)
     VALUES ($1, $2, $3, $4, 'Giulia Team', 'inviata', now() + interval '3 days', now() - interval '20 days', now() - interval '20 days')`,
    [ids.liveE, ids.ws, ids.ucE, ids.contactDario],
  );
  await q(`INSERT INTO use_case_referent_request_items (request_id, need_id, workspace_id, position, question) VALUES ($1, $2, $3, 1, 'Da dove arrivano le fatture')`, [ids.liveE, ids.needE, ids.ws]);

  // Le esecuzioni di dicembre 2026 (a Roma).
  // A: 30 accettate da 10 unità e 5 corrette senza unità (305 controllate), 10 da sole al gradino 3 da 2 unità (20), e quelle
  //    che non contano: rifiutate, in ombra, senza gradino e senza esito, un errore.
  await runs(ids.ucA, "2026-12", 30, { human: "accettata", units: 10 });
  await runs(ids.ucA, "2026-12", 5, { human: "corretta" });
  await runs(ids.ucA, "2026-12", 10, { step: "3_da_solo_con_soglia", units: 2 });
  await runs(ids.ucA, "2026-12", 3, { human: "rifiutata", units: 50 });
  await runs(ids.ucA, "2026-12", 4, { human: "uguale", step: "0_ombra", units: 50 });
  await runs(ids.ucA, "2026-12", 2, { step: null, units: 50 });
  await runs(ids.ucA, "2026-12", 1, { outcome: "errore", step: "4_da_solo", units: 50 });
  // Una sintesi di novembre e una di gennaio non sono di dicembre.
  await runs(ids.ucA, "2026-11", 7, { human: "accettata", units: 100 });
  // B: 8 esecuzioni da sole da 5 unità (40), nessun referente.
  await runs(ids.ucB, "2026-12", 8, { step: "4_da_solo", units: 5 });
  // C è in collaudo: non si misura. D non ha esecuzioni a dicembre.
  await runs(ids.ucC, "2026-12", 10, { human: "accettata" });
  await runs(ids.ucD, "2026-11", 10, { human: "accettata" });
  // E: 90 accettate (90 controllate).
  await runs(ids.ucE, "2026-12", 90, { human: "accettata" });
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
  await q(`DELETE FROM use_case_cli_logins WHERE client_label LIKE $1`, [`%${suffix}%`]);
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ids.lead, ids.reviewer, ids.carla, ids.outsider]]);
});

const state = { requestA: "", tokenA: "", requestAJan: "", tokenAJan: "" };

test("la preparazione: prima del primo giorno lavorativo niente; poi una riga per beneficio, con il volume, i minuti e il costo orario", opts, async () => {
  const early = await misura.runMeasureCron(exec, { now: new Date("2027-01-03T10:00:00+01:00"), env: ENV, lsDomains: ["ls.test"] });
  assert.deepEqual(early, { prepared: 0, requests: 0, joined: 0, noReferent: 0, unanswered: 0, errors: 0 });
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_value_measures WHERE workspace_id = $1`, [ids.ws]))[0].n, 0);
  // Di sera, fuori dalla finestra d'invio: si prepara, non si chiede.
  const night = await misura.runMeasureCron(exec, { now: new Date("2027-01-04T21:00:00+01:00"), env: ENV, lsDomains: ["ls.test"] });
  assert.deepEqual(night, { prepared: 4, requests: 0, joined: 0, noReferent: 0, unanswered: 0, errors: 0 });
  // A: «preparare_risposta» e «margine» (misure.benefici), mai «archiviare» né il qualitativo.
  assert.deepEqual(await measuresOf(ids.ucA), [
    {
      month: "2026-12",
      benefit_key: "margine",
      kind: "euro",
      status: "proposta",
      work_alone: null,
      work_checked: null,
      minutes_before: null,
      minutes_before_on: null,
      minutes_now: null,
      hourly: null,
      value: null,
      answer_work: null,
      answer_minutes_now: null,
      answer_eur: null,
      request_id: null,
      asked: false,
      answered: false,
    },
    {
      month: "2026-12",
      benefit_key: "preparare_risposta",
      kind: "ore",
      status: "proposta",
      // 30 × 10 + 5 × 1 controllate; 10 × 2 da sole; il resto non conta.
      work_alone: 20,
      work_checked: 305,
      // I minuti confermati dal referente nella 5.1 («È di meno»: 36), con il loro giorno.
      minutes_before: 36,
      minutes_before_on: "2026-10-15",
      // La prima volta i minuti di adesso li dice il referente: le ore (e il valore) non si sanno ancora.
      minutes_now: null,
      hourly: HOURLY,
      value: null,
      answer_work: null,
      answer_minutes_now: null,
      answer_eur: null,
      request_id: null,
      asked: false,
      answered: false,
    },
  ]);
  // B: tutti i benefici «ore» (senza misure.benefici), i minuti della stima del team, tutto da solo: le ore si sanno.
  const [b] = await measuresOf(ids.ucB);
  assert.deepEqual([b.benefit_key, b.work_alone, b.work_checked, b.minutes_before, b.minutes_before_on, b.minutes_now, b.value], ["contare", 40, 0, 20, null, null, 533.33]);
  // C (in collaudo) e D (nessuna esecuzione a dicembre): niente.
  assert.equal((await measuresOf(ids.ucC)).length + (await measuresOf(ids.ucD)).length, 0);
  // Una misura per mese e beneficio: rilanciare non cambia niente.
  const before = JSON.stringify(await measuresOf(ids.ucA));
  const again = await misura.runMeasureCron(exec, { now: new Date("2027-01-04T21:30:00+01:00"), env: ENV, lsDomains: ["ls.test"] });
  assert.equal(again.prepared, 0);
  assert.equal(JSON.stringify(await measuresOf(ids.ucA)), before);
});

test("la richiesta: con la sola misura (la riconosce il ritorno indietro), dentro la richiesta viva dello stesso referente, mai senza referente", opts, async () => {
  const counts = await misura.runMeasureCron(exec, { now: NOW_DEC, env: ENV, lsDomains: ["ls.test"] });
  assert.deepEqual(counts, { prepared: 0, requests: 1, joined: 1, noReferent: 1, unanswered: 0, errors: 0 });
  // A: una richiesta nuova a Carla, con le due misure di dicembre, il link di 14 giorni, la richiesta in coda, nessuna domanda né conferma.
  const [request] = await q(
    `SELECT r.id, r.contact_id, r.status, r.requested_by_user_id, r.requester_name, round(extract(epoch FROM r.expires_at - r.created_at) / 86400)::int AS days,
       (SELECT count(*)::int FROM use_case_referent_request_items i WHERE i.request_id = r.id) AS items,
       (SELECT count(*)::int FROM use_case_referent_checks k WHERE k.request_id = r.id) AS checks,
       (SELECT array_agg(e.template ORDER BY e.template) FROM use_case_referent_emails e WHERE e.request_id = r.id) AS emails
     FROM use_case_referent_requests r WHERE r.use_case_id = $1 AND r.status = 'inviata'`,
    [ids.ucA],
  );
  state.requestA = String(request.id);
  assert.deepEqual(
    { contact: request.contact_id, status: request.status, by: request.requested_by_user_id, name: request.requester_name, days: request.days, items: request.items, checks: request.checks, emails: request.emails },
    { contact: ids.contactCarla, status: "inviata", by: null, name: `Il team di ${COMPANY}`, days: 14, items: 0, checks: 0, emails: ["richiesta"] },
  );
  assert.ok((await measuresOf(ids.ucA)).every((m) => m.request_id === state.requestA && m.asked === true));
  // E: la misura entra nella richiesta viva di Dario (un link solo): niente richieste nuove, il link vale almeno 14 giorni,
  // la versione sale, l'e-mail della novità è in coda.
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_referent_requests WHERE use_case_id = $1`, [ids.ucE]))[0].n, 2, "R* e quella viva");
  const [live] = await q(`SELECT status, version, expires_at > now() + interval '13 days' AS renewed FROM use_case_referent_requests WHERE id = $1`, [ids.liveE]);
  assert.deepEqual(live, { status: "inviata", version: 2, renewed: true });
  const [e] = await measuresOf(ids.ucE);
  assert.deepEqual([e.request_id, e.asked, e.status, e.work_checked, e.minutes_before, e.minutes_before_on], [ids.liveE, true, "proposta", 90, 12, null]);
  const [news] = await q(
    `SELECT it.kind, it.new_questions, e.template, e.status FROM use_case_referent_email_items it JOIN use_case_referent_emails e ON e.id = it.email_id WHERE it.request_id = $1`,
    [ids.liveE],
  );
  assert.deepEqual(news, { kind: "nuove", new_questions: 1, template: "promemoria", status: "in_coda" });
  // B: senza referente la misura resta da chiedere.
  assert.deepEqual((await measuresOf(ids.ucB)).map((m) => [m.status, m.request_id, m.asked]), [["proposta", null, false]]);
  // La Storia: Unbundle ha chiesto (A) e aggiunto alla richiesta (E).
  const events = await q(`SELECT use_case_id, phase_after, actor_kind, channel FROM use_case_events WHERE use_case_id = ANY($1::uuid[]) AND fields @> ARRAY['richiesta_referente'] ORDER BY phase_after`, [[ids.ucA, ids.ucE]]);
  assert.deepEqual(
    events.map((r) => `${r.use_case_id === ids.ucA ? "A" : "E"}:${r.phase_after}:${r.actor_kind}:${r.channel}`),
    ["A:inviata:sistema:altro", "E:misura_aggiunta:sistema:altro"],
  );
  // La regola del ritorno indietro la riconosce: con la sola misura sì (A), con una domanda no (E). (In una transazione annullata.)
  const marker = `misura-ritorno-${suffix}`;
  await assert.rejects(
    q(`${valoreDdl.VALORE_ROLLBACK_REVOKE_SQL}
DO $$ BEGIN
  IF (SELECT status FROM use_case_referent_requests WHERE id = '${state.requestA}') <> 'revocata' THEN RAISE EXCEPTION 'A non revocata'; END IF;
  IF (SELECT status FROM use_case_referent_requests WHERE id = '${ids.liveE}') <> 'inviata' THEN RAISE EXCEPTION 'E revocata'; END IF;
  IF EXISTS (SELECT 1 FROM use_case_value_measures WHERE request_id = '${state.requestA}' AND status <> 'senza_risposta') THEN RAISE EXCEPTION 'misure di A aperte'; END IF;
  RAISE EXCEPTION '${marker}';
END $$;`),
    (error: unknown) => String((error as { message?: unknown })?.message ?? error).includes(marker),
  );
  assert.equal((await q(`SELECT status FROM use_case_referent_requests WHERE id = $1`, [state.requestA]))[0].status, "inviata", "annullata: tutto come prima");
});

test("le e-mail: «la misura di dicembre» con il lavoro del mese; la novità con la misura, mai «{Nome} ha aggiunto»", opts, async () => {
  const { EMAIL_SUBJECT_MAX, EMAIL_BODY_MAX_WORDS, emailBodyWords } = await import("../../uc/notify/email-render.ts");
  const mailer = fakeMailer();
  const token = await linkOf(state.requestA, mailer);
  assert.ok(token);
  state.tokenA = token;
  const [m] = mailer.outbox;
  assert.equal(m.to, EMAIL.carla);
  assert.match(m.subject, new RegExp(`^${COMPANY}: la misura di dicembre per «Risposte`));
  assert.ok(m.subject.length <= EMAIL_SUBJECT_MAX, m.subject);
  assert.match(m.text, /^Buongiorno,\n/);
  assert.match(m.text, /A dicembre l'agente del caso d'uso «Risposte ai preventivi» ha lavorato 325 richieste\. Ti chiediamo di confermare quanto tempo ha fatto risparmiare: bastano due tocchi\./);
  // Carla ha già accesso a Unbundle (è una revisora): la riga e il link alla scheda, entro le 60 parole.
  assert.match(m.text, /Hai già accesso a Unbundle/);
  assert.match(m.text, /Conferma la misura: http:\/\/localhost:3000\/rispondi\/ucq_/);
  assert.match(m.text, new RegExp(`Riferimento ${CODE.A}`));
  assert.ok(emailBodyWords(m.text) <= EMAIL_BODY_MAX_WORDS, String(emailBodyWords(m.text)));
  assert.doesNotMatch(m.text, /use case|€|Carla|Il team di|domand/);
  // E: l'e-mail della novità dice la misura (la manda il giro dell'invio all'ora decisa: in orario d'ufficio, il giorno del cron).
  const [scheduled] = await q(`SELECT e.scheduled_at FROM use_case_referent_emails e JOIN use_case_referent_email_items it ON it.email_id = e.id WHERE it.request_id = $1`, [ids.liveE]);
  assert.equal(new Date(String(scheduled.scheduled_at)).toISOString(), NOW_DEC.toISOString());
  const news = fakeMailer();
  await dispatch.dispatchReferentEmails({ requestId: ids.liveE, env: ENV, mailer: news, sendIntervalMs: 0, now: NOW_DEC });
  assert.equal(news.outbox.length, 1);
  const n = news.outbox[0];
  assert.match(n.subject, new RegExp(`^${COMPANY}: la misura di dicembre per «Fatture`));
  assert.match(n.text, /C'è la misura di dicembre da confermare per il caso d'uso «Fatture dei fornitori»: la trovi con lo stesso link\./);
  assert.doesNotMatch(n.text, /Giulia|ha aggiunto|domand/);
});

test("la pagina del referente: la vista della misura (le chiavi del contratto, mai euro); dopo l'informativa le risposte dal link", opts, async () => {
  const page = await pub.loadReferentAskPage(state.tokenA, { env: ENV, now: new Date() });
  assert.equal(page.access, "ok");
  if (page.access !== "ok") return;
  const view = page.view;
  assert.equal(view.state, "aperta");
  assert.equal(view.thread.open, false, "una richiesta con la sola misura non apre il filo");
  assert.deepEqual(
    view.measures?.map((m) => [m.benefitKey, m.kind, m.unit, m.work, m.minutesBefore, m.minutesBeforeOn, m.minutesNow, m.hours, m.label, m.open, m.answer]),
    [
      ["preparare_risposta", "ore", "richieste", 325, 36, "2026-10-15", null, null, "Preparare la risposta", true, null],
      ["margine", "euro", "volte", null, null, null, null, null, "Margine", true, null],
    ],
    "nell'ordine delle voci",
  );
  const { PUBLIC_VIEW_KEYS, keyPaths } = await import("../../use-cases/referent/view.ts");
  assert.deepEqual(keyPaths(view).filter((k) => !PUBLIC_VIEW_KEYS.includes(k)), []);
  assert.doesNotMatch(JSON.stringify(view), /hourly|valueEur|requestId|contactId|6580/i, "mai il costo orario, il valore, la richiesta, la persona");
  // Prima dell'informativa niente si salva; poi le difese della rotta: l'origine, i dati con il campo.
  const waiting = await postMeasure(state.tokenA, { mese: "2026-12", beneficio: "preparare_risposta", risposta: "si", minutiAdesso: 6 });
  assert.deepEqual([waiting.status, waiting.json.error], [409, "informativa_da_leggere"]);
  const link = await resolved(state.tokenA);
  const { REFERENT_PRIVACY_NOTICE } = await import("../../use-cases/referent/labels.ts");
  const version = REFERENT_PRIVACY_NOTICE.version;
  assert.ok((await pub.acceptReferentPrivacy(link, { version, shown: version }, new Date())).ok);
  assert.equal((await postMeasure(state.tokenA, { mese: "2026-12", beneficio: "preparare_risposta", risposta: "si" }, "https://altro.example")).status, 403);
  const missing = await postMeasure(state.tokenA, { mese: "2026-12", beneficio: "preparare_risposta", risposta: "si" });
  assert.deepEqual([missing.status, missing.json.error, (missing.json.issues as Row[])?.[0]?.field], [400, "dati_non_validi", "minutiAdesso"], "la prima volta servono i minuti di adesso");
  const strict = await postMeasure(state.tokenA, { mese: "2026-12", beneficio: "preparare_risposta", risposta: "si", minutiAdesso: 6, nota: "ok" });
  assert.deepEqual([strict.status, (strict.json.issues as Row[])?.[0]?.field], [400, "nota"]);
  const other = await postMeasure(state.tokenA, { mese: "2026-11", beneficio: "preparare_risposta", risposta: "non_so" });
  assert.deepEqual([other.status, (other.json.issues as Row[])?.[0]?.field], [400, "beneficio"], "un mese che la richiesta non porta");
  assert.equal((await postMeasure(`ucq_${"x".repeat(32)}`, { mese: "2026-12", beneficio: "margine", risposta: "non_so" })).status, 404);
  // «Sì» con i minuti di adesso: confermata; 20 × 36 + 305 × 30 minuti = 164,5 ore, 6.580 €.
  const yes = await postMeasure(state.tokenA, { mese: "2026-12", beneficio: "preparare_risposta", risposta: "si", minutiAdesso: 6 });
  assert.deepEqual([yes.status, yes.json.data], [200, { stato: "confermata", ore: 165 }]);
  const [row] = (await measuresOf(ids.ucA)).filter((r) => r.benefit_key === "preparare_risposta");
  assert.deepEqual([row.status, row.answer_minutes_now, row.minutes_now, row.value, row.answered], ["confermata", 6, null, 6580, true]);
  // La campanella `misura`: il responsabile del caso e chi rivede il portafoglio; mai la referente (anche revisora), mai chi non c'entra.
  const bell = await q(`SELECT recipient_user_id AS u FROM use_case_notifications WHERE use_case_id = $1 AND kind = 'misura' ORDER BY 1`, [ids.ucA]);
  assert.deepEqual(bell.map((r) => r.u), [ids.lead, ids.reviewer].sort());
  // La richiesta resta viva finché la misura in euro aspetta; poi «Non so» la completa (senza e-mail).
  assert.equal((await q(`SELECT status FROM use_case_referent_requests WHERE id = $1`, [state.requestA]))[0].status, "inviata");
  const dunno = await postMeasure(state.tokenA, { mese: "2026-12", beneficio: "margine", risposta: "non_so" });
  assert.deepEqual(dunno.json.data, { stato: "non_so", ore: null });
  assert.equal((await q(`SELECT status FROM use_case_referent_requests WHERE id = $1`, [state.requestA]))[0].status, "completata");
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_referent_emails WHERE request_id = $1 AND template = 'conferma'`, [state.requestA]))[0].n, 0);
  // Si cambia finché il link vale: la cifra in euro, poi «Di meno» con il lavoro giusto (diviso: 16 da sole, 244 controllate).
  assert.deepEqual((await postMeasure(state.tokenA, { mese: "2026-12", beneficio: "margine", risposta: "euro", euro: 1200 })).json.data, { stato: "confermata", ore: null });
  // La proposta non ha i minuti di adesso: con il solo lavoro corretto servono di nuovo (l'ultima risposta riscrive tutto).
  const noMinutes = await postMeasure(state.tokenA, { mese: "2026-12", beneficio: "preparare_risposta", risposta: "meno", lavoro: 260 });
  assert.deepEqual([noMinutes.status, (noMinutes.json.issues as Row[])?.[0]?.field], [400, "minutiAdesso"]);
  const less = await postMeasure(state.tokenA, { mese: "2026-12", beneficio: "preparare_risposta", risposta: "meno", lavoro: 260, minutiAdesso: 6 });
  // (16 × 36 + 244 × 30) / 60 = 131,6 ore, 5.264 €.
  assert.deepEqual(less.json.data, { stato: "corretta", ore: 132 });
  const rows = await measuresOf(ids.ucA, "2026-12");
  assert.deepEqual(
    rows.map((r) => [r.benefit_key, r.status, r.answer_work, r.answer_minutes_now, r.answer_eur, r.value]),
    [
      ["margine", "confermata", null, null, 1200, 1200],
      ["preparare_risposta", "corretta", 260, 6, null, 5264],
    ],
    "l'ultima risposta vale",
  );
  // La Storia: una riga per la prima risposta di ogni misura, e il completamento.
  const events = await q(`SELECT phase_after, channel FROM use_case_events WHERE use_case_id = $1 AND fields @> ARRAY['richiesta_referente'] AND channel = 'web' ORDER BY phase_after`, [ids.ucA]);
  assert.deepEqual(events.map((r) => r.phase_after), ["completata", "risposte", "risposte"]);
  // Dopo: la vista è «completata», le risposte si leggono e si cambiano.
  const after = await pub.loadReferentAskPage(state.tokenA, { env: ENV, now: new Date() });
  assert.ok(after.access === "ok" && after.view.state === "completata");
  if (after.access === "ok") assert.deepEqual(after.view.measures?.map((m) => [m.answer?.status, m.open]), [["corretta", true], ["confermata", true]]);
  // Una misura chiusa (senza risposta) non si cambia più, anche con il link valido.
  await q(`UPDATE use_case_value_measures SET status = 'senza_risposta', answered_at = NULL, answer_eur = NULL WHERE request_id = $1 AND benefit_key = 'margine'`, [state.requestA]);
  const closed = await postMeasure(state.tokenA, { mese: "2026-12", beneficio: "margine", risposta: "euro", euro: 5 });
  assert.deepEqual([closed.status, closed.json.error], [409, "misura_chiusa"]);
  await q(`UPDATE use_case_value_measures SET status = 'confermata', answered_at = now(), answer_eur = 1200 WHERE request_id = $1 AND benefit_key = 'margine'`, [state.requestA]);
});

test("il mese dopo: i minuti di adesso dall'ultimo mese che conta; i promemoria contano la misura come una domanda; la scadenza dà «senza risposta»", opts, async () => {
  await runs(ids.ucA, "2027-01", 20, { human: "accettata", units: 5 });
  await runs(ids.ucE, "2027-01", 10, { human: "accettata" });
  const counts = await misura.runMeasureCron(exec, { now: NOW_JAN, env: ENV, lsDomains: ["ls.test"] });
  // B non ha lavorato a gennaio: niente da chiedere per lui questo mese. La sua misura di dicembre, mai chiesta (nessun
  // referente), passa «senza risposta» ora che il suo mese per chiederla è finito: «Chiedi di nuovo» la riprende.
  assert.deepEqual([counts.prepared, counts.requests, counts.joined, counts.noReferent, counts.unanswered], [3, 1, 1, 0, 1]);
  assert.deepEqual((await measuresOf(ids.ucB)).map((m) => [m.month, m.status, m.asked]), [["2026-12", "senza_risposta", false]]);
  const [jan] = (await measuresOf(ids.ucA, "2027-01")).filter((r) => r.benefit_key === "preparare_risposta");
  // I minuti di adesso dell'ultimo mese che conta (dicembre, corretto con 6): 100 controllate × (36 − 6) / 60 = 50 ore, 2.000 €.
  assert.deepEqual([jan.work_checked, jan.minutes_before, jan.minutes_now, jan.value, jan.asked], [100, 36, 6, 2000, true]);
  state.requestAJan = String(jan.request_id);
  assert.notEqual(state.requestAJan, state.requestA, "una richiesta nuova: quella di dicembre è completata");
  // Il promemoria: la richiesta con la sola misura, partita da giorni, ne riceve uno (la misura conta come una domanda) e non si
  // completa (nessuna domanda, ma una misura aperta).
  const mailer = fakeMailer();
  state.tokenAJan = (await linkOf(state.requestAJan, mailer)) ?? "";
  assert.ok(state.tokenAJan);
  await q(`UPDATE use_case_referent_requests SET sent_at = now() - interval '6 days', last_email_at = now() - interval '6 days', expires_at = '2027-02-20T10:00:00Z' WHERE id = $1`, [state.requestAJan]);
  const reminders = fakeMailer();
  await referents.runReferentCron({ env: ENV, now: NOW_JAN, mailer: reminders });
  const [item] = await q(`SELECT kind FROM use_case_referent_email_items WHERE request_id = $1`, [state.requestAJan]);
  assert.equal(item?.kind, "primo", "il primo promemoria per la misura");
  const reminder = reminders.outbox.find((m) => m.to === EMAIL.carla);
  assert.ok(reminder, "il promemoria parte");
  // Le due misure del mese (le due voci) contano come due domande.
  assert.match(reminder.text, /ci sono ancora 2 domande aperte/);
  assert.equal((await q(`SELECT status FROM use_case_referent_requests WHERE id = $1`, [state.requestAJan]))[0].status, "inviata", "una misura aperta: la richiesta non si completa");
  // L'ultimo promemoria (il primo è di due giorni fa): per una richiesta con la sola misura niente «Nessuna risposta» (né la
  // campanella a chi rivede né l'avviso): il responsabile lo vede in «Da fare per te» dopo due mesi senza una risposta che conta.
  await q(
    `UPDATE use_case_referent_emails SET sent_at = now() - interval '2 days'
     WHERE template = 'promemoria' AND id IN (SELECT email_id FROM use_case_referent_email_items WHERE request_id = $1)`,
    [state.requestAJan],
  );
  await q(`UPDATE use_case_referent_requests SET last_email_at = now() - interval '2 days' WHERE id = $1`, [state.requestAJan]);
  await referents.runReferentCron({ env: ENV, now: new Date(NOW_JAN.getTime() + 86_400_000), mailer: fakeMailer() });
  const kinds = await q(`SELECT it.kind, it.state FROM use_case_referent_email_items it WHERE it.request_id = $1 ORDER BY it.kind`, [state.requestAJan]);
  assert.deepEqual(kinds.map((r) => `${r.kind}:${r.state}`), ["primo:inviata", "ultimo:inviata"]);
  assert.equal((await q(`SELECT reminder_count FROM use_case_referent_requests WHERE id = $1`, [state.requestAJan]))[0].reminder_count, 2);
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_notifications WHERE use_case_id = $1 AND kind = 'senza_risposta'`, [ids.ucA]))[0].n, 0, "niente «Nessuna risposta»");
  // La scadenza: la misura ancora da rispondere di una richiesta scaduta passa «senza risposta».
  await q(`UPDATE use_case_referent_requests SET expires_at = now() - interval '1 minute', created_at = now() - interval '20 days' WHERE id = $1`, [state.requestAJan]);
  const swept = await misura.runMeasureCron(exec, { now: NOW_JAN, env: ENV, lsDomains: ["ls.test"] });
  assert.ok(swept.unanswered >= 2, JSON.stringify(swept));
  assert.deepEqual((await measuresOf(ids.ucA, "2027-01")).map((r) => r.status), ["senza_risposta", "senza_risposta"]);
  assert.equal((await pub.resolveReferentToken(state.tokenAJan, new Date())).access, "scaduto");
});

test("«Chiedi di nuovo»: un mese senza risposta torna da chiedere, con una richiesta nuova; un mese che conta no; senza referente no", opts, async () => {
  const actor = { userId: ids.reviewer, requesterName: "Rita Revisora", emailVerified: true };
  const T = { workspaceId: ids.ws, useCaseId: ids.ucA };
  const counted = await misura.askMeasureAgain(exec, T, actor, { month: "2026-12", contactId: null }, new Date(), ENV);
  assert.deepEqual(counted.ok ? null : counted.code, "niente_da_chiedere");
  const asked = await misura.askMeasureAgain(exec, T, actor, { month: "2027-01", contactId: null }, new Date(), ENV);
  assert.ok(asked.ok, JSON.stringify(asked));
  if (!asked.ok) return;
  assert.notEqual(asked.value.requestId, state.requestAJan);
  const [request] = await q(`SELECT status, requested_by_user_id, requester_name, contact_id FROM use_case_referent_requests WHERE id = $1`, [asked.value.requestId]);
  assert.deepEqual(request, { status: "inviata", requested_by_user_id: ids.reviewer, requester_name: "Rita Revisora", contact_id: ids.contactCarla });
  assert.equal((await q(`SELECT status FROM use_case_referent_requests WHERE id = $1`, [state.requestAJan]))[0].status, "scaduta", "la scadenza pigra della richiesta di prima");
  assert.deepEqual(
    (await measuresOf(ids.ucA, "2027-01")).map((r) => [r.status, r.request_id, r.answered, r.value]),
    [
      ["proposta", asked.value.requestId, false, null],
      ["proposta", asked.value.requestId, false, 2000],
    ],
  );
  // E di dicembre è ancora da rispondere (nella richiesta viva di Dario): niente da chiedere di nuovo.
  const pending = await misura.askMeasureAgain(exec, { workspaceId: ids.ws, useCaseId: ids.ucE }, actor, { month: "2026-12", contactId: null }, new Date(), ENV);
  assert.equal(pending.ok ? null : pending.code, "niente_da_chiedere");
  // B (dicembre «senza risposta», mai chiesto): senza referente no; a se stessi no (la persona che chiede è quella del
  // contatto: niente e-mail a se stessi).
  const none = await misura.askMeasureAgain(exec, { workspaceId: ids.ws, useCaseId: ids.ucB }, actor, { month: "2026-12", contactId: null }, new Date(), ENV);
  assert.equal(none.ok ? null : none.code, "nessun_referente");
  const self = await misura.askMeasureAgain(exec, { workspaceId: ids.ws, useCaseId: ids.ucB }, { userId: ids.carla, requesterName: null, emailVerified: true }, { month: "2026-12", contactId: ids.contactCarla }, new Date(), ENV);
  assert.equal(self.ok ? null : self.code, "referente_sei_tu");
  assert.deepEqual((await measuresOf(ids.ucB)).map((m) => m.status), ["senza_risposta"], "niente è cambiato");
});

test("«Da fare per te»: al responsabile del caso, «Nessun referente per la misura» e «non ha risposta da 2 mesi»; a chi non è responsabile niente", opts, async () => {
  // E: dicembre «Non so» e gennaio ancora da rispondere: due mesi senza una risposta che conta.
  await q(`UPDATE use_case_value_measures SET status = 'non_so', answered_at = now() WHERE use_case_id = $1 AND month = '2026-12'`, [ids.ucE]);
  const cases = [
    { useCaseId: ids.ucA, caseId: ids.caseA, code: CODE.A },
    { useCaseId: ids.ucB, caseId: ids.caseB, code: CODE.B },
    { useCaseId: ids.ucE, caseId: ids.caseE, code: CODE.E },
  ];
  const input = { workspaceId: ids.ws, userId: ids.lead, cases, builderOf: new Set<string>(), lsDomains: ["ls.test"], now: new Date() };
  const todos = await misura.measureTodos(exec, input);
  assert.deepEqual(
    todos.map((t) => [t.kind, t.useCaseId, t.text, t.button, t.href]),
    [
      ["valore_referente", ids.ucB, "Nessun referente per la misura: indicalo in «Misura del mese».", "Indica il referente", `/dashboard/${ids.ws}/casi-duso/${ids.caseB}/costruzione#misura`],
      ["valore_misura", ids.ucE, "La misura di dicembre non ha risposta da 2 mesi: chiedila di nuovo, o cambia referente.", "Chiedi di nuovo la misura", `/dashboard/${ids.ws}/casi-duso/${ids.caseE}/costruzione#misura`],
    ],
  );
  assert.deepEqual(await misura.measureTodos(exec, { ...input, userId: ids.reviewer }), [], "chi non è responsabile del caso non le riceve");
  assert.deepEqual(await misura.measureTodos(exec, { ...input, cases: cases.filter((c) => c.useCaseId !== ids.ucE) }).then((t) => t.map((x) => x.kind)), ["valore_referente"], "mai un caso fuori da quelli della pagina");
});

test("«Cosa serve»: il pannello delle richieste lascia fuori quelle con la sola misura, tiene quelle con una domanda", opts, async () => {
  const needsQueries = await import("./use-case-needs.ts");
  const needsMod = await import("../../use-cases/needs.ts");
  const viewer = { userId: ids.reviewer, role: "transformation_lead", isLateralSpace: false, emailVerified: true, email: EMAIL.reviewer };
  const panelOf = async (useCaseId: string) => {
    const all = await needsQueries.listWorkspaceNeeds(ids.ws, viewer as never);
    const lists = needsMod.needListsOfUseCase(all ?? [], useCaseId);
    const panel = await referents.loadUseCaseReferentPanel({
      workspaceId: ids.ws,
      useCaseId,
      viewer: viewer as never,
      session: { id: ids.reviewer, name: "Rita Revisora", email: EMAIL.reviewer, emailVerified: true },
      role: "transformation_lead",
      needs: lists,
      eligible: true,
      env: ENV,
    });
    assert.ok(panel?.available, "il pannello c'è");
    return panel!;
  };
  const measureOnly = await q(
    `SELECT r.id FROM use_case_referent_requests r WHERE r.use_case_id = $1
       AND EXISTS (SELECT 1 FROM use_case_value_measures m WHERE m.request_id = r.id)
       AND NOT EXISTS (SELECT 1 FROM use_case_referent_request_items i WHERE i.request_id = r.id)`,
    [ids.ucA],
  );
  assert.ok(measureOnly.length >= 2, "le richieste con la sola misura di A");
  const shownA = (await panelOf(ids.ucA)).requests.map((r) => r.id.toLowerCase());
  for (const r of measureOnly) assert.ok(!shownA.includes(String(r.id).toLowerCase()), "mai una richiesta con la sola misura");
  assert.ok(shownA.includes(ids.starA), "la richiesta al referente resta");
  assert.ok((await panelOf(ids.ucE)).requests.some((r) => r.id.toLowerCase() === ids.liveE), "la richiesta con una domanda e la misura resta");
});

test("il pannello e la CLI: ore e stati dal mese più recente, gli euro solo a chi li vede; la CLI mai euro", opts, async () => {
  const T = { workspaceId: ids.ws, useCaseId: ids.ucA };
  const panel = await misura.loadMeasurePanel(exec, T, { userId: ids.lead, seesEuros: false, canAsk: true }, new Date());
  assert.ok(panel);
  assert.deepEqual(
    panel.months.map((m) => [m.month, m.status, m.valueEur, m.canAskAgain]),
    [
      ["2027-01", "proposta", null, false],
      ["2026-12", "confermata", null, false],
    ],
  );
  assert.equal(panel.months[0].text, "Gennaio: aspetta la risposta");
  assert.match(panel.months[1].text, /^Dicembre: 132 ore in meno, confermate il \d\d\/\d\d$/);
  assert.equal(panel.noReferent, null);
  const euros = await misura.loadMeasurePanel(exec, T, { userId: ids.reviewer, seesEuros: true, canAsk: true }, new Date());
  assert.equal(euros?.months[1].valueEur, 5264 + 1200);
  const noReferent = await misura.loadMeasurePanel(exec, { workspaceId: ids.ws, useCaseId: ids.ucB }, { userId: ids.lead, seesEuros: false, canAsk: true }, new Date());
  assert.equal(noReferent?.noReferent, "Nessun referente per la misura.");
  assert.equal(await misura.loadMeasurePanel(exec, { workspaceId: ids.ws, useCaseId: ids.ucC }, { userId: ids.lead, seesEuros: true, canAsk: true }, new Date()), null, "senza misure niente");
  const cli = await misura.readCliMeasure(exec, { ...T, code: CODE.A }, null);
  assert.equal(cli?.mese, "2027-01");
  const dec = await misura.readCliMeasure(exec, { ...T, code: CODE.A }, "2026-12");
  assert.deepEqual(dec?.misure.map((m) => [m.beneficio, m.stato, m.ore]), [
    ["margine", "confermata", null],
    ["preparare_risposta", "corretta", 132],
  ]);
  assert.doesNotMatch(JSON.stringify(dec), /5264|1200|€|caso d'uso|use case/);
});

test("la CLI: `GET /api/cli/misura` con le difese di `/api/cli/*`, a chi legge il progetto; il mese chiesto o l'ultimo, mai euro", opts, async () => {
  const tokenFor = async (userId: string) => {
    const started = await cliAuth.startCliLogin(exec, { clientLabel: `CLI di prova misura ${suffix}` });
    const decided = await cliAuth.decideCliLogin(exec, { userCode: started.userCode, userId, workspaceId: ids.ws, confirm: true });
    assert.ok(decided.ok);
    const delivered = await cliAuth.deliverCliLogin(exec, started.deviceCode);
    assert.equal(delivered.status, "consegnato");
    return (delivered as { token: string }).token;
  };
  const get = async (query: string, token: string | null) => {
    const response = await cliRoute.GET(new Request(`${CLI_BASE}/api/cli/misura${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }));
    const text = await response.text();
    assert.doesNotMatch(text, /Carla|Dario|@cliente\.test|5264|1200|€/, "mai una persona, mai euro");
    return { status: response.status, json: JSON.parse(text) as Row };
  };
  const lead = await tokenFor(ids.lead);
  assert.equal((await get(`?caso=${CODE.A}`, null)).status, 401);
  const latest = await get(`?caso=${CODE.A}`, lead);
  assert.deepEqual([latest.status, latest.json.caso, latest.json.mese], [200, CODE.A, "2027-01"]);
  assert.equal(String(latest.json.testo).split("\n")[0], `${CODE.A} · gennaio 2027: aspetta la risposta`);
  // Un mese passato senza misure; un mese che non è ancora passato (con l'orologio vero): il campo e la regola.
  const empty = await get(`?caso=${CODE.A}&mese=2025-01`, lead);
  assert.deepEqual([empty.status, empty.json.mese, empty.json.misure, empty.json.testo], [200, "2025-01", [], `${CODE.A}: ancora nessuna misura del mese.`]);
  const future = await get(`?caso=${CODE.A}&mese=2099-01`, lead);
  assert.deepEqual([future.status, (future.json.errore as Row)?.codice], [400, "mese"]);
  // Chi non legge il progetto (nessun ruolo nel caso): come un caso che non c'è.
  const outsider = await get(`?caso=${CODE.A}`, await tokenFor(ids.outsider));
  assert.deepEqual([outsider.status, (outsider.json.errore as Row)?.codice], [404, "non_trovato"]);
});

test("il ritorno indietro sulle richieste vere: si revoca quella con la sola misura, resta quella con la domanda; poi la campanella", opts, async () => {
  const [live] = await q(`SELECT id FROM use_case_referent_requests WHERE use_case_id = $1 AND status = 'inviata'`, [ids.ucA]);
  assert.ok(live, "la richiesta di «Chiedi di nuovo»");
  assert.equal((await q(`SELECT status FROM use_case_referent_requests WHERE id = $1`, [ids.liveE]))[0].status, "inviata");
  await q(valoreDdl.VALORE_ROLLBACK_REVOKE_SQL);
  assert.equal((await q(`SELECT status FROM use_case_referent_requests WHERE id = $1`, [live.id]))[0].status, "revocata");
  assert.equal((await q(`SELECT status FROM use_case_referent_requests WHERE id = $1`, [ids.liveE]))[0].status, "inviata", "con una domanda resta viva");
  assert.deepEqual((await measuresOf(ids.ucA, "2027-01")).map((r) => r.status), ["senza_risposta", "senza_risposta"]);
  await q(valoreDdl.VALORE_ROLLBACK_SWEEP_SQL);
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_notifications WHERE workspace_id = $1 AND kind = 'misura'`, [ids.ws]))[0].n, 0);
});
