import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import * as nodeModule from "node:module";
import { EXERCISE_REFUSALS, EXERCISE_TEXT } from "./text.ts";
import { CI_ERRORS } from "../ci/api.ts";
import { installFakeGithubOidc, type FakeGithubOidc } from "../ci/oidc-test-kit.ts";
/** `module.registerHooks` di Node 24 (i tipi di @types/node del progetto non lo hanno ancora). */
type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: object, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

// L'esercizio dalla CLI, dalla CI e dalla fabbrica sul database del pacchetto (rilascio 8.3a, RILASCIO-8.3a-CONTRATTO.md §3.6,
// §4, §6; RILASCIO-8.3-SPEC.md §4.2):
// - `GET /api/cli/esercizio`: tutto «Esercizio» a chi legge il progetto, il blocco di testo, lo stato della chiave (mai la
//   chiave; la chiave e la prova mai ai ruoli del cliente); `POST`: le azioni con `Idempotency-Key`, i rifiuti con il loro
//   stato, le impostazioni mai (solo dalla CI); chi rivede un giudizio non resta nel registro dell'idempotenza;
// - `POST /api/ci/impostazioni`: la CI di main scrive le impostazioni del caso registrato, solo con il token OIDC di un push
//   su main (GitHub finto di oidc-test-kit.ts: le chiavi generate qui, nessuna rete); quelle di prima non si leggono;
// - i giudici accesi con il tetto e l'ok del titolare, attivi finché la spesa del mese sta sotto il tetto; la revisione;
// - l'Agent Factory («Da fare per te», la coda), la riga del brief, «Collega l'agente» a chi gestisce la chiave;
// - le e-mail dell'allarme critico e del gradino chiesto con il finto mailer; l'MCP dell'agente (`report_run`, `esito`, `stato`).
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1).
//   Dati sintetici, creati e cancellati qui. Chiavi e token non si stampano mai.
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
}
const opts = { skip: !enabled };

type Row = Record<string, unknown>;
type Handler = (request: Request) => Promise<Response>;
type Answer = { status: number; json: Row; text: string; headers: Headers };
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let exec: import("../../db/uc-executor.ts").UcExecutor;
let keys: typeof import("../../db/queries/use-case-agent-keys.ts");
let ex: typeof import("../../db/queries/use-case-esercizio.ts");
let check: typeof import("../../db/queries/use-case-esercizio-check.ts");
let factory: typeof import("../../db/queries/use-case-esercizio-factory.ts");
let dispatch: typeof import("../../db/queries/uc-notifications-dispatch.ts");
let ciKeys: typeof import("../../db/queries/use-case-ci-keys.ts");
let auth: typeof import("../../db/queries/use-case-cli-auth.ts");
const routes = {} as Record<"cli" | "ci" | "stato" | "mcp", { GET: Handler; POST: Handler }>;
let github: FakeGithubOidc | null = null;

const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
const LS = ["ls.test"];
const ORIGIN = "http://127.0.0.1:53150";
const REPO = `Voltaen/esercizio-${suffix}`;
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const ids = {
  org: randomUUID(),
  ws: randomUUID(),
  template: randomUUID(),
  uc1: randomUUID(),
  uc2: randomUUID(),
  case1: randomUUID(),
  case2: randomUUID(),
  manager: randomUUID(),
  lead: randomUUID(),
  dev: randomUUID(),
  outside: randomUUID(),
  board: randomUUID(),
  watcher: randomUUID(),
};
const CODE = { uc1: "XX-0001", uc2: "XX-0002" };
type Person = "manager" | "lead" | "dev" | "outside" | "board" | "watcher";
const PEOPLE: readonly Person[] = ["manager", "lead", "dev", "outside", "board", "watcher"];
const EMAIL: Record<Person, string> = {
  manager: `gestione-${suffix}@ls.test`,
  lead: `responsabile-${suffix}@ls.test`,
  dev: `sviluppo-${suffix}@ls.test`,
  outside: `da-fuori-${suffix}@esterni.test`,
  board: `board-${suffix}@cliente.test`,
  watcher: `osserva-${suffix}@cliente.test`,
};
const NAME: Record<Person, string> = { manager: "Marta Gestione", lead: "Luca Guida", dev: "Sara Sviluppo", outside: "Elio Esterno", board: "Bianca Board", watcher: "Oscar Osserva" };
const ROLE: Record<Person, string> = { manager: "transformation_lead", lead: "contributor", dev: "contributor", outside: "analyst", board: "contributor", watcher: "contributor" };
const tokens: Partial<Record<Person, string>> = {};
const issuedKeyIds: string[] = [];
const ciKeyIds: string[] = [];
const T1 = () => ({ workspaceId: ids.ws, useCaseId: ids.uc1 });
const afterQueue = () => ((globalThis as { __exerciseCliAfter?: (() => Promise<void>)[] }).__exerciseCliAfter ??= []);
let idem = 0;
const newIdem = () => `esercizio-${suffix}-${String(++idem).padStart(4, "0")}`;

async function call(handler: Handler, path: string, init: { method?: string; key?: string | null; body?: unknown; headers?: Record<string, string> } = {}): Promise<Answer> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.key) headers.authorization = `Bearer ${init.key}`;
  if (init.body !== undefined) headers["content-type"] ??= "application/json";
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);
  const response = await handler(new Request(`${ORIGIN}/api/${path}`, { method, headers, body }));
  const text = await response.text();
  for (const person of PEOPLE) assert.ok(!text.includes(NAME[person]) && !text.includes(EMAIL[person]), `${path}: nessuna persona nella risposta`);
  assert.ok(!/ub_run_[A-Za-z0-9_-]{20,}/.test(text) && !text.includes("ub_ci_"), `${path}: mai una chiave nella risposta`);
  return { status: response.status, json: text ? (JSON.parse(text) as Row) : {}, text, headers: response.headers };
}
const codeOf = (a: Answer) => (a.json.errore as Row | undefined)?.codice;
const cliGet = (person: Person, code = CODE.uc1) => call(routes.cli.GET, `cli/esercizio?caso=${code}`, { key: tokens[person]! });
const cliPost = (person: Person, body: Row, key: string | null = newIdem()) =>
  call(routes.cli.POST, "cli/esercizio", { method: "POST", key: tokens[person]!, body: { caso: CODE.uc1, ...body }, headers: key ? { "idempotency-key": key } : {} });

async function tokenFor(person: Person): Promise<string> {
  const started = await auth.startCliLogin(exec, { clientLabel: `CLI di prova esercizio ${suffix}` });
  const decided = await auth.decideCliLogin(exec, { userCode: started.userCode, userId: ids[person], workspaceId: ids.ws, confirm: true });
  assert.ok(decided.ok);
  const delivered = await auth.deliverCliLogin(exec, started.deviceCode);
  assert.equal(delivered.status, "consegnato");
  return (delivered as { token: string }).token;
}
async function reset(status = "collaudo"): Promise<void> {
  for (const table of ["use_case_agent_runs", "use_case_agent_events", "use_case_alerts", "use_case_judgments", "use_case_agent_settings", "use_case_agent_state", "use_case_agent_keys"]) {
    await q(`DELETE FROM ${table} WHERE workspace_id = $1`, [ids.ws]);
  }
  await q(`DELETE FROM use_case_notifications WHERE workspace_id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_notifications WHERE workspace_id = $1`, [ids.ws]);
  await q(`UPDATE uc_cases SET status = $2, status_before_suspension = NULL WHERE id = $1`, [ids.case1, status]);
  afterQueue().splice(0);
}
const state = async () => (await q(`SELECT active, step, version, stopped_side, judges_on FROM use_case_agent_state WHERE use_case_id = $1`, [ids.uc1]))[0];

before(async () => {
  if (!enabled) return;
  const stub = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const stubs: Record<string, string> = {
    "next/cache": stub("export function revalidatePath() {}\nexport function revalidateTag() {}\nexport function unstable_cache(fn) { return fn; }\nexport function unstable_noStore() {}"),
    "next/server": stub("export function after(task) { (globalThis.__exerciseCliAfter ??= []).push(task); }"),
  };
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(stubs, specifier)) return { url: stubs[specifier], shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  github = installFakeGithubOidc();
  process.env.UC_ENABLED = "true";
  process.env.UC_WORKSPACE_IDS = ids.ws;
  process.env.UC_LS_EMAIL_DOMAINS = "ls.test";
  process.env.USE_CASE_HUB_WORKSPACES = ids.ws;
  delete process.env.USE_CASE_HUB_EXCLUDE;
  delete process.env.VERCEL_ENV;
  delete process.env.NEXT_PUBLIC_APP_URL;

  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  await (await import("../../db/ensure-schema.ts")).ensureDbSchema();
  exec = (await import("../../db/uc-executor.ts")).ucExecutorForUrl(url!);
  keys = await import("../../db/queries/use-case-agent-keys.ts");
  ex = await import("../../db/queries/use-case-esercizio.ts");
  check = await import("../../db/queries/use-case-esercizio-check.ts");
  factory = await import("../../db/queries/use-case-esercizio-factory.ts");
  dispatch = await import("../../db/queries/uc-notifications-dispatch.ts");
  ciKeys = await import("../../db/queries/use-case-ci-keys.ts");
  auth = await import("../../db/queries/use-case-cli-auth.ts");
  routes.cli = (await import("../../../app/api/cli/esercizio/route.ts")) as unknown as { GET: Handler; POST: Handler };
  routes.ci = (await import("../../../app/api/ci/impostazioni/route.ts")) as unknown as { GET: Handler; POST: Handler };
  routes.stato = (await import("../../../app/api/agente/stato/route.ts")) as unknown as { GET: Handler; POST: Handler };
  routes.mcp = (await import("../../../app/api/agente/mcp/route.ts")) as unknown as { GET: Handler; POST: Handler };

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova CLI esercizio', $2)`, [ids.org, `org-esercizio-cli-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Cliente di prova CLI esercizio')`, [ids.ws, ids.org]);
  for (const person of PEOPLE) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [ids[person], EMAIL[person], NAME[person]]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, ids[person], ROLE[person]]);
  }
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $3, 'Risposte ai preventivi', $4), ($2, $3, 'Ordini in arrivo', $5)`, [ids.uc1, ids.uc2, ids.ws, CODE.uc1, CODE.uc2]);
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova CLI esercizio', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.esercizio_cli_${suffix}`, randomBytes(32).toString("hex")],
  );
  for (const [caseId, uc, status] of [
    [ids.case1, ids.uc1, "collaudo"],
    [ids.case2, ids.uc2, "in_sviluppo"],
  ] as const) {
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Risposte ai preventivi', $7, now())`,
      [caseId, ids.ws, ids.org, uc, ids.template, `XC-${SUFFIX}-${caseId.slice(0, 4).toUpperCase()}`, status],
    );
  }
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead'), ($1, $3, 'ls_sviluppatore'), ($1, $4, 'ai_board'), ($1, $5, 'osservatore'), ($1, $6, 'osservatore')`, [
    ids.case1,
    ids.lead,
    ids.dev,
    ids.board,
    ids.watcher,
    ids.outside,
  ]);
  await q(`INSERT INTO use_case_external_builders (workspace_id, user_id, use_case_id, added_by_user_id) VALUES ($1, $2, $3, $4)`, [ids.ws, ids.outside, ids.uc1, ids.manager]);
  await q(`INSERT INTO use_case_repos (use_case_id, workspace_id, repo, folder) VALUES ($1, $2, $3, 'casi/xx-0001')`, [ids.uc1, ids.ws, REPO]);
  const { SUBPROCESSORS_VERSION } = await import("../../uc/legal/subprocessors.ts");
  await q(`INSERT INTO uc_subprocessor_acks (workspace_id, list_version, statement_text, declared_by_user_id, declared_by_role) VALUES ($1::uuid, $2, 'Autorizzazione di prova', $3::uuid, 'function_lead')`, [
    ids.ws,
    SUBPROCESSORS_VERSION,
    ids.board,
  ]);
  for (const person of ["lead", "dev", "outside", "board", "watcher"] as const) tokens[person] = await tokenFor(person);
});

after(async () => {
  if (!enabled) return;
  github?.restore();
  await q(`DELETE FROM use_case_cli_logins WHERE client_label LIKE $1`, [`%${suffix}%`]);
  await q(`DELETE FROM connector_rate_limits WHERE bucket = ANY($1::text[])`, [[...issuedKeyIds.flatMap((id) => [`agente:r:${id}`, `agente:w:${id}`]), ...ciKeyIds.flatMap((id) => [`ci:r:${id}`, `ci:w:${id}`])]]);
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [PEOPLE.map((p) => ids[p])]);
});

test("GET /api/cli/esercizio: tutto «Esercizio» a chi legge il progetto, il testo della CLI, lo stato della chiave, mai la chiave", opts, async () => {
  await reset();
  const created = await keys.createAgentKey(exec, { ...T1(), actorUserId: ids.manager, lsDomains: LS });
  assert.ok(created.ok);
  issuedKeyIds.push(created.value.keyId);
  await q(`INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at, cost_usd) SELECT $1, $2, 'fatto', 900, now() - make_interval(mins => g), 0.004 FROM generate_series(1, 30) g`, [ids.ws, ids.uc1]);
  const lead = await cliGet("lead");
  assert.equal(lead.status, 200, lead.text);
  assert.equal(lead.json.caso, CODE.uc1);
  // L'agente non ha mai letto lo stato: la riga che lo dice, subito sotto lo stato.
  assert.ok(
    String(lead.json.testo).startsWith(`${CODE.uc1} · acceso · gradino 0 di 4 (in ombra) · nessun allarme\n${EXERCISE_TEXT.notReadYet}\nUltimi 7 giorni: 30 esecuzioni`),
    String(lead.json.testo),
  );
  assert.deepEqual(lead.json.chiave, { stato: "mai_usata", prefisso: created.value.prefix, scade: created.value.expiresAt.toISOString(), ultimoUso: null });
  assert.ok(!lead.text.includes(created.value.key));
  assert.deepEqual(lead.json.puoi, { fermare: true, riaccendere: true, chiedere: true, approvare: false, chiedereModifica: false, scendere: true, chiudereAllarmi: true, rivedereGiudizi: true });
  const watcher = await cliGet("watcher");
  assert.equal(watcher.status, 200, "l'osservatore legge");
  assert.ok(Object.values(watcher.json.puoi as Row).every((v) => v === false), "e non fa niente");
  // Come la pagina: ai ruoli del cliente né lo stato della chiave né la prova al 10 %.
  for (const person of ["watcher", "board"] as const) {
    const client = await cliGet(person);
    assert.deepEqual([client.json.chiave, client.json.prova], [null, null], person);
    assert.ok(!client.text.includes(created.value.prefix), `${person}: nemmeno il prefisso`);
  }
  assert.notEqual((await cliGet("outside")).json.chiave, null, "chi costruisce da fuori vede lo stato della chiave");
  assert.deepEqual((await cliGet("board", CODE.uc2)).status, 404, "un caso dove non ha un ruolo: come uno che non c'è");
});

test("POST /api/cli/esercizio: le azioni con Idempotency-Key, ripetute una volta; i rifiuti con il loro stato; le impostazioni mai, solo dalla CI", opts, async () => {
  await reset();
  assert.deepEqual([(await cliPost("board", { azione: "ferma", perche: "Prezzi vecchi" }, null)).status], [400], "senza Idempotency-Key");
  const key = newIdem();
  const stopped = await cliPost("board", { azione: "ferma", perche: "Prezzi vecchi" }, key);
  assert.deepEqual([stopped.status, stopped.json], [200, { fatto: true, azione: "ferma" }], stopped.text);
  assert.deepEqual((await cliPost("board", { azione: "ferma", perche: "Prezzi vecchi" }, key)).json, { fatto: true, azione: "ferma", ripetuta: true });
  assert.deepEqual([(await state()).active, (await state()).stopped_side], [false, "cliente"]);
  assert.ok(afterQueue().length > 0, "le e-mail partono dopo la risposta");
  afterQueue().splice(0);
  const watcher = await cliPost("watcher", { azione: "ferma", perche: "Anche io" });
  assert.deepEqual([watcher.status, codeOf(watcher)], [403, "permesso_negato"]);
  const again = await cliPost("dev", { azione: "ferma", perche: "Di nuovo" });
  assert.deepEqual([again.status, codeOf(again)], [409, "gia_fermo"]);
  const noOk = await cliPost("lead", { azione: "riaccendi", perche: "Listino nuovo", versione: Number((await state()).version) });
  assert.equal(codeOf(noOk), "ok_obbligatorio");
  const restarted = await cliPost("lead", { azione: "riaccendi", perche: "Listino nuovo", okAiBoard: "Bianca, oggi alle 10", versione: Number((await state()).version) });
  assert.equal(restarted.status, 200, restarted.text);
  const outside = await cliPost("outside", { azione: "chiedi_gradino", gradino: "1_propone", perche: "Misure", versione: Number((await state()).version) });
  assert.deepEqual([outside.status, codeOf(outside)], [403, "esterno"]);
  const unknown = await cliPost("lead", { azione: "spegni" });
  assert.deepEqual([unknown.status, codeOf(unknown)], [400, "azione"]);
  // Le impostazioni (soglie, «critico», profilo, tracce, limiti): solo dalla CI di main, con la chiave della CI. Dalla CLI
  // nessuno, nemmeno chi costruisce e nemmeno con `ramo: main`: 403 con il testo che porta alla CI.
  const settings = { azione: "impostazioni", commit: SHA, versioneModello: "1.9.0", profilo: "codice", gradini: { riserva: "1_propone", obiettivo: "2_approva_una_persona" }, allarmi: { errori: 0.5 } };
  for (const person of ["lead", "dev", "outside", "board"] as const) {
    const refused = await cliPost(person, { ...settings, ramo: "main" });
    assert.deepEqual([refused.status, codeOf(refused)], [403, "solo_ci"], person);
    assert.equal((refused.json.errore as Row).messaggio, EXERCISE_REFUSALS.solo_ci);
  }
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_agent_settings WHERE use_case_id = $1`, [ids.uc1]))[0].n, 0, "niente scritto");
  afterQueue().splice(0);
});

test("POST /api/ci/impostazioni: solo da un push su main (il token di GitHub), con il segno «da main»; quelle di prima non si leggono; ripetuta una volta; un caso di fuori 404", opts, async () => {
  await reset();
  const created = await ciKeys.createCiKey(exec, { workspaceId: ids.ws, repo: REPO, actor: { userId: ids.manager }, lsDomains: LS });
  assert.ok(created.ok, created.ok ? "" : created.code);
  ciKeyIds.push(created.value.keyId);
  const body = {
    caso: CODE.uc1,
    commit: SHA,
    versioneModello: "1.9.0",
    ricetta: "rispondi@2",
    gradini: { soglie: { "3_da_solo_con_soglia": { senzaCorrezioni: 0.96, settimane: 5 } } },
    allarmi: { errori: 0.08 },
    giudici: [{ chiave: "fonte_prezzo", domanda: "Il prezzo ha la sua fonte?", soglia: 0.95, critico: true, tuttaLUscita: false }],
    tracce: "https://tracce.example.test/progetto/",
  };
  const gh = github!;
  const oidc = (o: { claims?: Row; signer?: "altra"; kid?: string; sha?: string; repository?: string } = {}) =>
    gh.header({ repository: o.repository ?? REPO, sha: o.sha ?? SHA, claims: o.claims, signer: o.signer, kid: o.kid });
  let runs = 0;
  const newRun = (code = CODE.uc1) => `gh-${71234567000 + ++runs}-${code}-impostazioni`;
  const send = (headers: Record<string, string>, run = newRun(), b: Row = body, key = created.value.key) =>
    call(routes.ci.POST, "ci/impostazioni", { method: "POST", key, body: b, headers: { "idempotency-key": run, ...headers } });
  const pinOf = async () => ((await q(`SELECT step_thresholds FROM use_case_agent_settings WHERE use_case_id = $1`, [ids.uc1]))[0]?.step_thresholds as Row | undefined)?._da_main as Row | undefined;
  const count = async () => (await q(`SELECT count(*)::int AS n FROM use_case_agent_settings WHERE use_case_id = $1`, [ids.uc1]))[0].n;

  // La chiave della CI è un segreto che ogni ramo legge: senza il token di un push su main del repository della chiave,
  // sul commit del corpo, 403 «solo da main» e niente scritto (il motivo solo nel log).
  const refusals: [string, Record<string, string>][] = [
    ["senza token (la CI del modello 1.8.0, o un ramo)", {}],
    ["un token vuoto", { "x-unbundle-oidc": " " }],
    ["un altro ramo", oidc({ claims: { ref: "refs/heads/xx-0001/prova" } })],
    ["una pull request", oidc({ claims: { event_name: "pull_request", ref: "refs/pull/7/merge" } })],
    ["lanciato a mano su main", oidc({ claims: { event_name: "workflow_dispatch" } })],
    ["un altro repository", oidc({ repository: `Voltaen/altro-${suffix}` })],
    ["un altro commit", oidc({ sha: "b".repeat(40) })],
    ["un'altra audience", oidc({ claims: { aud: "sigstore" } })],
    ["scaduto", oidc({ claims: { iat: Math.floor(Date.now() / 1000) - 900, nbf: Math.floor(Date.now() / 1000) - 900, exp: Math.floor(Date.now() / 1000) - 600 } })],
    ["un altro emittente", oidc({ claims: { iss: "https://token.actions.githubusercontent.com.esempio.test" } })],
    ["firmato con una chiave che GitHub non ha", oidc({ signer: "altra" })],
    ["un kid che GitHub non ha", oidc({ kid: "kid-sconosciuto" })],
  ];
  for (const [label, headers] of refusals) {
    const r = await send(headers);
    assert.deepEqual([r.status, codeOf(r)], [403, "solo_da_main"], `${label}: ${r.text}`);
    assert.equal((r.json.errore as Row).messaggio, CI_ERRORS.solo_da_main.message, label);
  }
  assert.equal(await count(), 0, "niente scritto");

  // Il push su main: le impostazioni con il segno (i fatti dell'esecuzione di GitHub, mai la persona).
  const run = `gh-71234567890-${CODE.uc1}-impostazioni`;
  const sent = await send(oidc(), run);
  assert.deepEqual([sent.status, sent.json], [200, { ricevute: true }], sent.text);
  // Il job rilanciato (tentativo 2, un token nuovo): lo stesso invio, «ripetuta».
  assert.deepEqual((await send(oidc({ claims: { run_attempt: "2" } }), run)).json, { ricevute: true, ripetuta: true });
  // La stessa chiave d'idempotenza senza token: prima di tutto il token.
  assert.equal((await send({}, run)).status, 403);
  const [saved] = await q(`SELECT source, recipe, template_version, step_thresholds, alert_thresholds, judges FROM use_case_agent_settings WHERE use_case_id = $1`, [ids.uc1]);
  const { _da_main: stamp, ...steps } = saved.step_thresholds as Row;
  assert.deepEqual({ ...saved, step_thresholds: steps }, {
    source: "ci",
    recipe: "rispondi@2",
    template_version: "1.9.0",
    step_thresholds: { "3_da_solo_con_soglia": { ratio: 0.96, weeks: 5 } },
    alert_thresholds: { errori: 0.08 },
    judges: [{ key: "fonte_prezzo", question: "Il prezzo ha la sua fonte?", threshold: 0.95, critical: true, wholeOutput: false }],
  });
  const { at, ...facts } = stamp as Row;
  assert.deepEqual(facts, { commit: SHA, repository: REPO, repositoryId: "123456789", ref: "refs/heads/main", run: "71234567890", attempt: "1", keyId: created.value.keyId });
  assert.ok(Math.abs(Date.parse(String(at)) - Date.now()) < 120_000, String(at));
  assert.ok(!JSON.stringify(saved).includes("persona-della-ci"), "mai chi ha unito");
  const read = await ex.loadExerciseFacts(exec, T1());
  assert.deepEqual([read.settings?.templateVersion, read.settings?.recipe, read.settings?.stepThresholds, read.settings?.alertThresholds], [
    "1.9.0",
    "rispondi@2",
    { "3_da_solo_con_soglia": { ratio: 0.96, weeks: 5 } },
    { errori: 0.08 },
  ]);

  // (Revisione del modello 1.9.0) Con le impostazioni di main a 1.9.0, le sintesi degli ultimi 7 giorni del modello 1.N
  // (con `id` o `rilascio`) senza gradino si dicono a chi costruisce (CLI e pagina), non al cliente. Quelle della 1.6.0
  // (senza i campi nuovi) no, anche nei giorni subito dopo il passaggio; quelle più vecchie di 7 giorni no.
  await q(
    `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at, run_ref, release_ref, step)
     SELECT $1, $2, 'fatto', 900, now() - make_interval(mins => g),
       CASE WHEN g IN (1, 3) THEN 'run_senza_gradino_' || g END,
       CASE WHEN g IN (2, 3) THEN 'abcdef0' END,
       CASE WHEN g <= 3 THEN NULL ELSE '1_propone' END
     FROM generate_series(1, 6) g`,
    [ids.ws, ids.uc1],
  );
  await q(`INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at) VALUES ($1, $2, 'fatto', 900, now() - interval '2 hours')`, [ids.ws, ids.uc1]);
  await q(`INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at, run_ref) VALUES ($1, $2, 'fatto', 900, now() - interval '8 days', 'run_vecchia_0001')`, [ids.ws, ids.uc1]);
  assert.equal((await ex.loadExerciseFacts(exec, T1())).steplessWeek, 3, "le tre del modello 1.N degli ultimi 7 giorni; non quella della 1.6.0, non quella di 8 giorni fa");
  assert.ok(String((await cliGet("lead")).json.testo).split("\n").includes(EXERCISE_TEXT.stepMissing(3)), "a chi costruisce");
  assert.ok(!String((await cliGet("board")).json.testo).includes(EXERCISE_TEXT.stepMissing(3)), "al cliente no");

  // Le impostazioni ricevute prima di questo rilascio (senza il segno): restano nella tabella, ma non si leggono; le soglie
  // tornano quelle del catalogo finché main non le manda di nuovo (e senza la versione del modello niente riga del gradino).
  await q(`UPDATE use_case_agent_settings SET step_thresholds = step_thresholds - '_da_main' WHERE use_case_id = $1`, [ids.uc1]);
  assert.equal(await count(), 1, "la riga resta");
  assert.equal((await ex.loadExerciseFacts(exec, T1())).settings, null, "non si legge");
  assert.ok(!String((await cliGet("lead")).json.testo).includes(EXERCISE_TEXT.stepMissing(3)));
  // Un segno scritto da un corpo non c'è: le chiavi delle soglie sono solo gradini.
  const forged = await send(oidc(), newRun(), { ...body, gradini: { soglie: { _da_main: { senzaCorrezioni: 0.5 } } } });
  assert.equal(forged.status, 400, forged.text);
  // Main le rimanda: valgono di nuovo.
  assert.equal((await send(oidc())).status, 200);
  assert.equal((await ex.loadExerciseFacts(exec, T1())).settings?.templateVersion, "1.9.0");

  const other = await send(oidc(), newRun(CODE.uc2), { ...body, caso: CODE.uc2 });
  assert.equal(other.status, 404, "un caso che non è del repository della chiave");
  const extra = await send(oidc(), newRun(), { ...body, ramo: "main" });
  assert.equal(extra.status, 400);

  // GitHub non risponde: un token con una chiave mai vista non si verifica (503, riprova); con la chiave già letta sì.
  gh.down(true);
  gh.later(61_000);
  try {
    const rotated = await send(oidc({ kid: "github-ruotata-2" }));
    assert.deepEqual([rotated.status, codeOf(rotated), rotated.headers.get("retry-after")], [503, "oidc_non_disponibile", "60"], rotated.text);
    assert.equal((rotated.json.errore as Row).messaggio, CI_ERRORS.oidc_non_disponibile.message);
    const known = await send(oidc());
    assert.equal(known.status, 200, known.text);
  } finally {
    gh.down(false);
    gh.later(-61_000);
  }

  // La chiave è legata al repository del suo primo token verificato (`repository_id` 123456789): un repository cancellato e
  // ricreato da altri con lo stesso nome ha un altro id, e con la chiave rubata non manda niente (403, niente cambia).
  const recreated = await send(oidc({ claims: { repository_id: "987654321" } }));
  assert.deepEqual([recreated.status, codeOf(recreated)], [403, "altro_repository"], recreated.text);
  assert.equal((recreated.json.errore as Row).messaggio, CI_ERRORS.altro_repository.message);
  assert.deepEqual([(await pinOf())?.repositoryId, (await pinOf())?.keyId], ["123456789", created.value.keyId]);
  // Una chiave nuova (qui la rotazione) parte libera: si lega al suo primo token verificato, e da lì vale lo stesso.
  const rotatedKey = await ciKeys.rotateCiKey(exec, { workspaceId: ids.ws, repo: REPO, actor: { userId: ids.manager }, lsDomains: LS });
  assert.ok(rotatedKey.ok, rotatedKey.ok ? "" : rotatedKey.code);
  ciKeyIds.push(rotatedKey.value.keyId);
  const fresh = await send(oidc({ claims: { repository_id: "987654321" } }), newRun(), body, rotatedKey.value.key);
  assert.equal(fresh.status, 200, fresh.text);
  assert.deepEqual([(await pinOf())?.repositoryId, (await pinOf())?.keyId], ["987654321", rotatedKey.value.keyId]);
  const back = await send(oidc(), newRun(), body, rotatedKey.value.key);
  assert.deepEqual([back.status, codeOf(back)], [403, "altro_repository"], "la chiave nuova è legata al suo primo repository");
  afterQueue().splice(0);
});

test("i giudici: accesi con il tetto e l'ok del titolare; attivi finché la spesa del mese sta sotto il tetto; la revisione di chi costruisce", opts, async () => {
  await reset();
  const key = await keys.createAgentKey(exec, { ...T1(), actorUserId: ids.manager, lsDomains: LS });
  assert.ok(key.ok);
  issuedKeyIds.push(key.value.keyId);
  const lead = { userId: ids.lead, roles: ["ls_lead"] as const, readOnly: false };
  const noOk = await ex.switchJudges(exec, T1(), lead, { on: true, capUsd: 1, sample: null, ownerOk: "ok" });
  assert.equal(noOk.ok ? null : noOk.code, "ok_obbligatorio");
  assert.ok((await ex.switchJudges(exec, T1(), lead, { on: true, capUsd: 1, sample: 0.1, ownerOk: "Titolare, e-mail del 12/03" })).ok);
  assert.equal((await state()).judges_on, true);
  const stato = async () => (await call(routes.stato.GET, `agente/stato?caso=${CODE.uc1}`, { key: key.value.key })).json.giudici as Row;
  assert.deepEqual(await stato(), { attivi: true, campione: 0.1 });
  await q(`INSERT INTO use_case_judgments (workspace_id, use_case_id, run_ref, judge, passed, model, cost_usd) VALUES ($1, $2, 'run_00000001', 'fonte_prezzo', false, 'anthropic/claude-haiku-5-5', 1.5)`, [ids.ws, ids.uc1]);
  assert.deepEqual(await stato(), { attivi: false, campione: 0.1 }, "il tetto del mese è raggiunto");
  // La revisione: chi costruisce; il primo vale; mai chi rivede.
  const [judgment] = await q(`SELECT id FROM use_case_judgments WHERE use_case_id = $1`, [ids.uc1]);
  const board = { userId: ids.board, roles: ["ai_board"] as const, readOnly: false };
  assert.equal((await ex.reviewJudgment(exec, T1(), board, { judgmentId: judgment.id, right: true })).ok, false);
  const dev = { userId: ids.dev, roles: ["ls_sviluppatore"] as const, readOnly: false };
  assert.ok((await ex.reviewJudgment(exec, T1(), dev, { judgmentId: judgment.id, right: false })).ok);
  const again = await ex.reviewJudgment(exec, T1(), dev, { judgmentId: judgment.id, right: true });
  assert.equal(again.ok ? null : again.code, "gia_rivisto");
  assert.deepEqual((await q(`SELECT agrees, agreement_source FROM use_case_judgments WHERE id = $1`, [judgment.id]))[0], { agrees: false, agreement_source: "revisione" });
  // Dalla CLI: la revisione con `Idempotency-Key`, ripetuta una volta; nel registro dell'idempotenza mai chi l'ha fatta (D9).
  await q(`INSERT INTO use_case_judgments (workspace_id, use_case_id, run_ref, judge, passed, model, cost_usd) VALUES ($1, $2, 'run_00000002', 'fonte_prezzo', true, 'anthropic/claude-haiku-5-5', 0)`, [ids.ws, ids.uc1]);
  const [second] = await q(`SELECT id FROM use_case_judgments WHERE use_case_id = $1 AND run_ref = 'run_00000002'`, [ids.uc1]);
  const once = newIdem();
  const reviewed = await cliPost("dev", { azione: "giudica", giudizio: second.id, ragione: true }, once);
  assert.deepEqual([reviewed.status, reviewed.json], [200, { fatto: true, azione: "giudica" }], reviewed.text);
  assert.deepEqual((await cliPost("dev", { azione: "giudica", giudizio: second.id, ragione: true }, once)).json, { fatto: true, azione: "giudica", ripetuta: true });
  const registry = await q(`SELECT principal_key, result FROM use_case_mcp_requests WHERE workspace_id = $1 AND tool = 'esercizio.giudica'`, [ids.ws]);
  assert.equal(registry.length, 1);
  assert.equal(registry[0].principal_key, `esercizio-giudica:${ids.uc1}`, "il caso, non la persona né il suo token");
  assert.ok(!JSON.stringify(registry).includes(ids.dev), "mai chi ha rivisto");
  assert.deepEqual((await q(`SELECT agrees, agreement_source FROM use_case_judgments WHERE id = $1`, [second.id]))[0], { agrees: true, agreement_source: "revisione" });
  assert.ok((await ex.switchJudges(exec, T1(), lead, { on: false, capUsd: null, sample: null, ownerOk: null })).ok);
  assert.deepEqual(await stato(), { attivi: false, campione: 0.1 });
  afterQueue().splice(0);
});

test("l'Agent Factory e il brief: «Da fare per te» di chi guarda, la coda dei giudici, «Collega l'agente», la riga «In esercizio»", opts, async () => {
  await reset();
  // Nessuna chiave con il caso in collaudo: «Collega l'agente» a chi gestisce la chiave (il responsabile), non a chi sviluppa.
  const todosOf = async (person: Person, builder: boolean) =>
    factory.loadExerciseLine(exec, { workspaceId: ids.ws, cases: [{ useCaseId: ids.uc1, code: CODE.uc1 }], userId: ids[person], builderOf: new Set(builder ? [ids.uc1] : []), lsDomains: LS });
  assert.deepEqual((await todosOf("lead", true)).todos.map((t) => `${t.kind}:${t.key ?? ""}`), ["chiave:collega"]);
  assert.deepEqual((await todosOf("dev", true)).todos, []);
  // Fermo da 3 giorni, un allarme critico, un giudice da tarare (10 volte d'accordo su 20).
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id, active, stopped_at, stopped_side, stopped_note) VALUES ($1, $2, false, now() - interval '3 days', 'team', 'Prezzi vecchi')`, [ids.uc1, ids.ws]);
  await q(`INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, facts) VALUES ($1, $2, 'errori', 'critico', '{"valore": 0.08, "finestra": 50}')`, [ids.ws, ids.uc1]);
  await q(
    `INSERT INTO use_case_judgments (workspace_id, use_case_id, run_ref, judge, passed, model, agrees, agreement_source, agreement_at)
     SELECT $1, $2, 'run_' || lpad(g::text, 8, '0'), 'fonte_prezzo', true, 'anthropic/claude-haiku-5-5', g % 2 = 0, 'esito', now() - make_interval(mins => g) FROM generate_series(1, 20) g`,
    [ids.ws, ids.uc1],
  );
  const forLead = await todosOf("lead", true);
  assert.deepEqual(forLead.todos.map((t) => t.kind).sort(), ["allarme", "chiave", "fermo"]);
  assert.equal(forLead.todos.find((t) => t.kind === "fermo")?.text, "L'agente è fermo da 3 giorni: riaccendilo o lascia una nota.");
  assert.equal(forLead.todos.find((t) => t.kind === "allarme")?.text, "Errori in aumento: 8 % delle ultime 50 esecuzioni.");
  assert.deepEqual(forLead.byCase.get(ids.uc1)?.line.active, false);
  assert.equal(forLead.byCase.get(ids.uc1)?.rodaggio, false, "in collaudo, non ancora in rodaggio");
  assert.deepEqual(forLead.queue, [
    { key: `giudice:${ids.uc1}:fonte_prezzo`, code: CODE.uc1, useCaseId: ids.uc1, text: "Il giudice «fonte prezzo» è d'accordo con le persone 5 volte su 10: rivedi la rubrica." },
  ]);
  assert.equal(forLead.more, 0, "sotto il massimo nessun «e altri»");
  const forDev = await todosOf("dev", true);
  assert.deepEqual(forDev.todos.map((t) => t.kind), ["allarme"], "chi sviluppa: l'allarme, non il fermo né la chiave");
  const forBoard = await todosOf("board", false);
  assert.deepEqual(forBoard.todos, [], "l'AI Board non ha cose da fare qui");
  // La riga del brief.
  assert.deepEqual(await ex.exerciseBriefFacts(exec, T1()), { active: false, step: "0_ombra", openAlerts: ["errori"] });
  assert.equal(await ex.exerciseBriefFacts(exec, { workspaceId: ids.ws, useCaseId: ids.uc2 }), null, "senza agente nessuna riga");

  // (Revisione del modello 1.9.0: una chiave scaduta ferma l'agente) La chiave che scade: «Da fare per te» lo dice a chi la
  // gestisce da 14 giorni prima, come la chiave della CI, e la piega «Chiave dell'agente» (lo stato della CLI) pure; prima
  // no. Nessuna e-mail.
  const created = await keys.createAgentKey(exec, { ...T1(), actorUserId: ids.manager, lsDomains: LS });
  assert.ok(created.ok);
  issuedKeyIds.push(created.value.keyId);
  const keyTodo = async (person: Person) => (await todosOf(person, true)).todos.find((t) => t.kind === "chiave");
  const expiresIn = async (days: number) => {
    const [row] = await q(`UPDATE use_case_agent_keys SET expires_at = now() + make_interval(days => $2) WHERE id = $1 RETURNING expires_at`, [created.value.keyId, days]);
    return new Date(String(row.expires_at));
  };
  await expiresIn(15);
  assert.equal(await keyTodo("lead"), undefined, "a 15 giorni niente");
  assert.equal(((await cliGet("lead")).json.chiave as Row).stato, "mai_usata");
  const on = await expiresIn(13);
  assert.deepEqual(await keyTodo("lead"), { kind: "chiave", useCaseId: ids.uc1, key: "ruota", text: `Ruota la chiave dell'agente: scade il ${ex.EXERCISE_FORMAT.day(on)}.` });
  assert.equal(await keyTodo("dev"), undefined, "a chi la gestisce, non a chi sviluppa");
  assert.deepEqual([((await cliGet("lead")).json.chiave as Row).stato, ((await cliGet("lead")).json.chiave as Row).scade], ["in_scadenza", on.toISOString()]);
  assert.equal(await q(`SELECT count(*)::int AS n FROM uc_notifications WHERE workspace_id = $1`, [ids.ws]).then((r) => r[0].n), 0, "nessuna e-mail");
});

test("le e-mail dell'allarme critico e del gradino chiesto: a chi costruisce e all'AI Board, con l'ok ai sub-responsabili", opts, async () => {
  await reset("stabilizzazione");
  const env = { UC_ENABLED: "true", RESEND_API_KEY: "re_prova", UC_EMAIL_FROM: "Unbundle <notifiche@example.test>", NEXT_PUBLIC_APP_URL: "https://app.example.test", UC_LS_EMAIL_DOMAINS: "ls.test" };
  const sent: { to: string; subject: string; text: string }[] = [];
  const mailer = { send: async (email: { to: string; subject: string; text: string; html: string }) => (sent.push(email), { ok: true as const }) };
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id, step) VALUES ($1, $2, '1_propone')`, [ids.uc1, ids.ws]);
  await q(`INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at) SELECT $1, $2, CASE WHEN g <= 5 THEN 'errore' ELSE 'fatto' END, 900, now() - make_interval(mins => g) FROM generate_series(1, 50) g`, [ids.ws, ids.uc1]);
  const checked = await check.runExerciseCheck(exec, T1(), { lsDomains: LS, force: true });
  assert.deepEqual([checked.opened, checked.fellBackTo], [1, null], "al gradino 1 l'allarme critico non sposta il gradino");
  await dispatch.dispatchDue({ caseId: ids.case1, executor: exec, env, mailer });
  assert.deepEqual(sent.map((m) => m.to).sort(), [EMAIL.dev, EMAIL.lead, EMAIL.outside].sort(), "chi costruisce, il responsabile e chi costruisce da fuori");
  for (const m of sent) {
    assert.ok(m.subject.includes(": un allarme in esercizio «") && m.subject.length <= 55, m.subject);
    assert.ok(m.text.includes("Errori in aumento: 10 % delle ultime 50 esecuzioni."), m.text);
  }
  sent.splice(0);
  // Il gradino chiesto: all'AI Board, con la misura.
  await q(`DELETE FROM use_case_alerts WHERE use_case_id = $1`, [ids.uc1]);
  const version = Number((await state()).version);
  const asked = await ex.requestStep(exec, T1(), { userId: ids.lead, roles: ["ls_lead"], readOnly: false }, { to: "2_approva_una_persona", why: "Due settimane sopra il 90 %", version }, LS);
  assert.ok(asked.ok, asked.ok ? "" : asked.code);
  await dispatch.dispatchDue({ caseId: ids.case1, executor: exec, env, mailer });
  assert.deepEqual(sent.map((m) => m.to), [EMAIL.board]);
  assert.ok(sent[0].text.includes("il team chiede il gradino 2, «Una persona approva»"), sent[0].text);
  // La richiesta chiusa prima dell'invio (una modifica chiesta): l'e-mail non parte.
  sent.splice(0);
  const board = { userId: ids.board, roles: ["ai_board"] as const, readOnly: false };
  const lead = { userId: ids.lead, roles: ["ls_lead"] as const, readOnly: false };
  assert.ok((await ex.askStepChange(exec, T1(), board, { note: "Prima i casi con l'IVA", version: Number((await state()).version) }, LS)).ok);
  assert.ok((await ex.requestStep(exec, T1(), lead, { to: "2_approva_una_persona", why: "Sistemati i casi con l'IVA", version: Number((await state()).version) }, LS)).ok);
  assert.ok((await ex.askStepChange(exec, T1(), board, { note: "Ancora no", version: Number((await state()).version) }, LS)).ok);
  await dispatch.dispatchDue({ caseId: ids.case1, executor: exec, env, mailer });
  assert.equal(sent.length, 0, "la richiesta è già chiusa");
  const cancelled = await q(`SELECT status, error FROM uc_notifications WHERE workspace_id = $1 AND template_key = 'gradino_da_approvare' AND status <> 'inviata'`, [ids.ws]);
  assert.deepEqual(cancelled, [{ status: "annullata", error: "richiesta_chiusa" }]);
  afterQueue().splice(0);
});

test("l'MCP dell'agente: `report_run`, `esito` e `stato` con la chiave del caso, senza `caso` negli argomenti", opts, async () => {
  await reset();
  const created = await keys.createAgentKey(exec, { ...T1(), actorUserId: ids.manager, lsDomains: LS });
  assert.ok(created.ok);
  issuedKeyIds.push(created.value.keyId);
  const rpc = async (body: unknown) => {
    const response = await routes.mcp.POST(
      new Request(`${ORIGIN}/api/agente/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${created.value.key}` },
        body: JSON.stringify(body),
      }),
    );
    const text = await response.text();
    assert.ok(!text.includes(created.value.key), "mai la chiave");
    return { status: response.status, json: text ? (JSON.parse(text) as Row) : {} };
  };
  const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "prova", version: "1.0.0" } } });
  assert.equal(init.status, 200);
  // Un batch JSON-RPC: 400, niente scritto (il limite della chiave conta una richiesta, una chiamata).
  const batch = await rpc([
    { jsonrpc: "2.0", id: 90, method: "tools/call", params: { name: "report_run", arguments: { esito: "fatto", durata_ms: 10, quando: new Date().toISOString() } } },
    { jsonrpc: "2.0", id: 91, method: "tools/call", params: { name: "report_run", arguments: { esito: "fatto", durata_ms: 10, quando: new Date().toISOString() } } },
  ]);
  assert.deepEqual([batch.status, (batch.json.errore as Row | undefined)?.codice], [400, "batch"]);
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_agent_runs WHERE use_case_id = $1`, [ids.uc1]))[0].n, 0);
  const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  assert.deepEqual(((list.json.result as Row).tools as Row[]).map((t) => t.name).sort(), ["esito", "report_run", "stato"]);
  const toolCall = (id: number, name: string, args: Row) => rpc({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  const report = await toolCall(3, "report_run", { id: `run_${suffix}_mcp1`, esito: "passato_a_una_persona", durata_ms: 4200, quando: new Date(Date.now() - 30_000).toISOString(), versione: "1.0.0" });
  assert.deepEqual((report.json.result as Row).structuredContent, { ricevuta: true });
  const outcome = await toolCall(4, "esito", { esecuzione: `run_${suffix}_mcp1`, esito: "uguale" });
  assert.deepEqual((outcome.json.result as Row).structuredContent, { registrato: true });
  const withCase = await toolCall(5, "report_run", { caso: CODE.uc1, esito: "fatto", durata_ms: 10, quando: new Date().toISOString() });
  assert.equal((withCase.json.result as Row).isError, true, "il caso lo dà la chiave: `caso` è un campo in più");
  const stato = await toolCall(6, "stato", {});
  assert.deepEqual({ ...((stato.json.result as Row).structuredContent as Row), aggiornato: "x" }, { caso: CODE.uc1, acceso: true, motivo: null, gradino: "0_ombra", versione: 1, giudici: { attivi: false, campione: 0.05 }, aggiornato: "x" });
  const [row] = await q(`SELECT outcome, human_outcome, key_id FROM use_case_agent_runs WHERE use_case_id = $1`, [ids.uc1]);
  assert.deepEqual(row, { outcome: "passato_a_una_persona", human_outcome: "uguale", key_id: created.value.keyId });
  afterQueue().splice(0);
});
