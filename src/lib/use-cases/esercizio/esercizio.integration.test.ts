import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as nodeModule from "node:module";
import { newCiKey } from "../ci/keys.ts";
/** `module.registerHooks` di Node 24 (i tipi di @types/node del progetto non lo hanno ancora). */
type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: object, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

// L'esercizio sul database del pacchetto (rilascio 8.3a, RILASCIO-8.3-SPEC.md §4.1, §4.2; RILASCIO-8.3a-CONTRATTO.md):
// - la chiave dell'agente: la crea, la ruota e la revoca solo chi la gestisce; una per caso; la vecchia si revoca al primo
//   uso della nuova; esposta in un indirizzo, revocata; in tabella solo l'impronta;
// - le rotte vere `/api/agente/*`: il corpo del modello 1.6.0 così com'è, `id` una volta sola, un altro caso 404, le difese
//   (chiave nell'indirizzo, metodo, Origin, campi in più), lo stato con `Cache-Control`, gli esiti e i giudizi;
// - le azioni delle persone con la matrice dei permessi, la versione dello stato (due «ok» insieme: ne vince uno), il G3
//   con l'ok al primo gradino, la campanella e la coda delle e-mail (mai a chi ha agito);
// - il controllo degli allarmi (un allarme aperto per tipo, il ritorno al gradino 2, il rientro), le e-mail con il finto
//   mailer e l'ok ai sub-responsabili per tutti; la card «Agente fermo»; la conservazione dei 12 mesi.
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1).
//   Dati sintetici, creati e cancellati qui. Le chiavi non si stampano mai.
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
let dispatch: typeof import("../../db/queries/uc-notifications-dispatch.ts");
const routes = {} as Record<"esecuzioni" | "stato" | "esiti" | "giudizi" | "battito", { GET: Handler; POST: Handler }>;

const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
const LS = ["ls.test"];
const ORIGIN = "http://127.0.0.1:53140";
const ids = {
  org: randomUUID(),
  ws: randomUUID(),
  wsB: randomUUID(),
  template: randomUUID(),
  uc1: randomUUID(),
  uc2: randomUUID(),
  uc3: randomUUID(),
  ucB: randomUUID(),
  case1: randomUUID(),
  case2: randomUUID(),
  caseB: randomUUID(),
  manager: randomUUID(),
  lead: randomUUID(),
  dev: randomUUID(),
  outside: randomUUID(),
  board: randomUUID(),
  client: randomUUID(),
  watcher: randomUUID(),
};
/** I codici degli use case (`XX-0000`): ogni workspace della prova è nuovo, i codici non si scontrano. */
const CODE = { uc1: "XX-0001", uc2: "XX-0002", uc3: "XX-0003", ucB: "XX-0101" };
type Person = "manager" | "lead" | "dev" | "outside" | "board" | "client" | "watcher";
const PEOPLE: readonly Person[] = ["manager", "lead", "dev", "outside", "board", "client", "watcher"];
const EMAIL: Record<Person, string> = {
  manager: `gestione-${suffix}@ls.test`,
  lead: `responsabile-${suffix}@ls.test`,
  dev: `sviluppo-${suffix}@ls.test`,
  outside: `da-fuori-${suffix}@esterni.test`,
  board: `board-${suffix}@cliente.test`,
  client: `titolare-${suffix}@cliente.test`,
  watcher: `osserva-${suffix}@cliente.test`,
};
const NAME: Record<Person, string> = {
  manager: "Marta Gestione",
  lead: "Luca Guida",
  dev: "Sara Sviluppo",
  outside: "Elio Esterno",
  board: "Bianca Board",
  client: "Olga Cliente",
  watcher: "Oscar Osserva",
};
/** Il ruolo nel workspace: chi gestisce è revisore; chi costruisce da fuori almeno Analista; gli altri Contributori. */
const ROLE: Record<Person, string> = { manager: "transformation_lead", lead: "contributor", dev: "contributor", outside: "analyst", board: "contributor", client: "contributor", watcher: "contributor" };
/** I ruoli della fabbrica di chi agisce nel caso 1 (come li dà `loadFactoryAccess`). */
const ROLES = {
  lead: ["ls_lead"],
  dev: ["ls_sviluppatore"],
  outside: ["osservatore", "builder_esterno"],
  board: ["ai_board"],
  client: ["owner_cliente"],
  watcher: ["osservatore"],
} as const;
const actor = (p: keyof typeof ROLES) => ({ userId: ids[p], roles: ROLES[p], readOnly: false });
const T1 = () => ({ workspaceId: ids.ws, useCaseId: ids.uc1 });
const issuedKeyIds: string[] = [];
const afterQueue = () => ((globalThis as { __agentAfter?: (() => Promise<void>)[] }).__agentAfter ??= []);

/** Il corpo di oggi del modello 1.6.0 (`componenti/telemetria`), per il caso dato. */
const todayBody = (code = CODE.uc1, over: Row = {}): Row => ({
  caso: code,
  versione: "1.0.0",
  esito: "fatto",
  durata_ms: 1840,
  costo_eur: null,
  modelli: { lettura: "anthropic/claude-haiku-5-5" },
  token: { ingresso: 1200, uscita: 340 },
  traccia: "4bf92f3577b34da6a3ce929d0e0e4736",
  quando: new Date(Date.now() - 60_000).toISOString(),
  ...over,
});

async function call(handler: Handler, path: string, init: { method?: string; key?: string | null; body?: unknown; headers?: Record<string, string> } = {}): Promise<Answer> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.key) headers.authorization = `Bearer ${init.key}`;
  if (init.body !== undefined && !Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
  const body = init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body);
  const response = await handler(new Request(`${ORIGIN}/api/${path}`, { method, headers, body }));
  const text = await response.text();
  // Mai una persona, mai una chiave, in nessuna risposta.
  for (const person of PEOPLE) assert.ok(!text.includes(NAME[person]) && !text.includes(EMAIL[person]), `${path}: nessuna persona nella risposta`);
  assert.ok(!text.includes("ub_run_"), `${path}: mai una chiave nella risposta`);
  return { status: response.status, json: text ? (JSON.parse(text) as Row) : {}, text, headers: response.headers };
}
const codeOf = (a: Answer) => (a.json.errore as Row | undefined)?.codice;

async function issue(useCaseId = ids.uc1, workspaceId = ids.ws): Promise<string> {
  const r = await keys.createAgentKey(exec, { workspaceId, useCaseId, actorUserId: ids.manager, lsDomains: LS });
  if (!r.ok) assert.fail(`chiave non creata: ${r.code}`);
  issuedKeyIds.push(r.value.keyId);
  return r.value.key;
}
async function clearKeys(): Promise<void> {
  await q(`DELETE FROM use_case_agent_keys WHERE workspace_id = ANY($1::uuid[])`, [[ids.ws, ids.wsB]]);
}
async function resetExercise(useCaseId = ids.uc1, status = "collaudo"): Promise<void> {
  for (const table of ["use_case_agent_runs", "use_case_agent_events", "use_case_alerts", "use_case_judgments", "use_case_agent_settings", "use_case_agent_state"]) {
    await q(`DELETE FROM ${table} WHERE use_case_id = $1`, [useCaseId]);
  }
  await q(`DELETE FROM use_case_notifications WHERE use_case_id = $1`, [useCaseId]);
  await q(`DELETE FROM uc_notifications WHERE workspace_id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_gate_reviews WHERE case_id IN (SELECT id FROM uc_cases WHERE portfolio_use_case_id = $1)`, [useCaseId]);
  await q(`UPDATE uc_cases SET status = $2, status_before_suspension = NULL WHERE portfolio_use_case_id = $1`, [useCaseId, status]);
  afterQueue().splice(0);
}
const state = async (useCaseId = ids.uc1) => (await q(`SELECT active, step, version, stopped_side, stopped_note, requested_step FROM use_case_agent_state WHERE use_case_id = $1`, [useCaseId]))[0];
const bellTo = async (kind: string) =>
  (await q(`SELECT recipient_user_id AS u FROM use_case_notifications WHERE use_case_id = $1 AND kind = $2 ORDER BY 1`, [ids.uc1, kind])).map((r) => String(r.u));
const mailsTo = async (template: string) =>
  (await q(`SELECT recipient_user_id AS u FROM uc_notifications WHERE workspace_id = $1 AND template_key = $2 ORDER BY 1`, [ids.ws, template])).map((r) => String(r.u));
const sorted = (...people: Person[]) => people.map((p) => ids[p]).sort();

before(async () => {
  if (!enabled) return;
  const stub = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const stubs: Record<string, string> = {
    "next/cache": stub("export function revalidatePath() {}\nexport function revalidateTag() {}\nexport function unstable_cache(fn) { return fn; }\nexport function unstable_noStore() {}"),
    "next/server": stub("export function after(task) { (globalThis.__agentAfter ??= []).push(task); }"),
  };
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(stubs, specifier)) return { url: stubs[specifier], shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  const areas = `${ids.ws},${ids.wsB}`;
  process.env.UC_ENABLED = "true";
  process.env.UC_WORKSPACE_IDS = areas;
  process.env.UC_LS_EMAIL_DOMAINS = "ls.test";
  process.env.USE_CASE_HUB_WORKSPACES = areas;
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
  dispatch = await import("../../db/queries/uc-notifications-dispatch.ts");
  for (const name of ["esecuzioni", "stato", "esiti", "giudizi", "battito"] as const) {
    routes[name] = (await import(`../../../app/api/agente/${name}/route.ts`)) as unknown as { GET: Handler; POST: Handler };
  }
  assert.equal(await ex.esercizioStoreReady(exec), true, "la 0045 c'è");

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova esercizio', $2)`, [ids.org, `org-esercizio-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $3, 'Cliente di prova esercizio'), ($2, $3, 'Altro cliente di prova esercizio')`, [ids.ws, ids.wsB, ids.org]);
  for (const person of PEOPLE) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [ids[person], EMAIL[person], NAME[person]]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, ids[person], ROLE[person]]);
  }
  await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, 'transformation_lead'::member_role)`, [ids.wsB, ids.manager]);
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $5, 'Risposte ai preventivi', $6), ($2, $5, 'Ordini in arrivo', $7), ($3, $5, 'Senza dossier', $8), ($4, $9, 'Di un altro cliente', $10)`, [
    ids.uc1,
    ids.uc2,
    ids.uc3,
    ids.ucB,
    ids.ws,
    CODE.uc1,
    CODE.uc2,
    CODE.uc3,
    ids.wsB,
    CODE.ucB,
  ]);
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova esercizio', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.esercizio_${suffix}`, randomBytes(32).toString("hex")],
  );
  const dossiers: [string, string, string, string][] = [
    [ids.case1, ids.ws, ids.uc1, "collaudo"],
    [ids.case2, ids.ws, ids.uc2, "in_sviluppo"],
    [ids.caseB, ids.wsB, ids.ucB, "collaudo"],
  ];
  for (const [caseId, ws, uc, status] of dossiers) {
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova esercizio', $7, now())`,
      [caseId, ws, ids.org, uc, ids.template, `XE-${SUFFIX}-${caseId.slice(0, 4).toUpperCase()}`, status],
    );
  }
  // Il team del caso 1: il responsabile e lo sviluppatore di Lateral Space, l'AI Board, il responsabile del cliente, un
  // osservatore, e chi costruisce da fuori (osservatore nel dossier, con la concessione).
  await q(
    `INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead'), ($1, $3, 'ls_sviluppatore'), ($1, $4, 'ai_board'), ($1, $5, 'owner_cliente'), ($1, $6, 'osservatore'), ($1, $7, 'osservatore')`,
    [ids.case1, ids.lead, ids.dev, ids.board, ids.client, ids.watcher, ids.outside],
  );
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [ids.case2, ids.lead]);
  await q(`INSERT INTO use_case_external_builders (workspace_id, user_id, use_case_id, added_by_user_id) VALUES ($1, $2, $3, $4)`, [ids.ws, ids.outside, ids.uc1, ids.manager]);
});

after(async () => {
  if (!enabled) return;
  const buckets = issuedKeyIds.flatMap((id) => [`agente:r:${id}`, `agente:w:${id}`]);
  await q(`DELETE FROM connector_rate_limits WHERE bucket = ANY($1::text[])`, [buckets]);
  await q(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [[ids.ws, ids.wsB]]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [PEOPLE.map((p) => ids[p])]);
});

test("la chiave dell'agente: la crea chi la gestisce, una per caso; ruota, la vecchia cade al primo uso; revoca; solo l'impronta", opts, async () => {
  await clearKeys();
  const input = (who: Person, useCaseId = ids.uc1) => ({ workspaceId: ids.ws, useCaseId, actorUserId: ids[who], lsDomains: LS });
  for (const who of ["dev", "outside", "board", "client"] as const) {
    const r = await keys.createAgentKey(exec, input(who));
    assert.deepEqual([r.ok, r.ok ? null : r.code], [false, "permesso_negato"], who);
  }
  const noDossier = await keys.createAgentKey(exec, input("manager", ids.uc3));
  assert.equal(noDossier.ok ? null : noDossier.code, "senza_dossier");
  const created = await keys.createAgentKey(exec, input("manager"));
  assert.ok(created.ok);
  issuedKeyIds.push(created.value.keyId);
  const key = created.value.key;
  assert.ok(key.startsWith("ub_run_") && created.value.prefix === key.slice(0, 11));
  const again = await keys.createAgentKey(exec, input("lead"));
  assert.equal(again.ok ? null : again.code, "gia_collegata", "una chiave viva per caso");
  // In tabella solo l'impronta e il prefisso; mai la chiave.
  const [row] = await q(`SELECT * FROM use_case_agent_keys WHERE id = $1`, [created.value.keyId]);
  assert.equal(row.token_hash, createHash("sha256").update(key, "utf8").digest("hex"));
  assert.ok(!JSON.stringify(row).includes(key));
  const principal = await keys.authenticateAgentKey(exec, `Bearer ${key}`);
  assert.deepEqual(principal, { keyId: created.value.keyId, workspaceId: ids.ws, useCaseId: ids.uc1, code: CODE.uc1 });
  // La rotazione: il responsabile del caso; la vecchia al più 7 giorni, revocata al primo uso della nuova.
  const rotated = await keys.rotateAgentKey(exec, input("lead"));
  assert.ok(rotated.ok);
  issuedKeyIds.push(rotated.value.keyId);
  assert.ok(rotated.value.replaced && rotated.value.replaced.until.getTime() <= Date.now() + 7 * 86_400_000 + 60_000);
  const twice = await keys.rotateAgentKey(exec, input("lead"));
  assert.equal(twice.ok ? null : twice.code, "rotazione_in_corso");
  assert.ok(await keys.authenticateAgentKey(exec, `Bearer ${key}`), "la vecchia vale ancora");
  assert.ok(await keys.authenticateAgentKey(exec, `Bearer ${rotated.value.key}`));
  const [old] = await q(`SELECT revoked_reason FROM use_case_agent_keys WHERE id = $1`, [created.value.keyId]);
  assert.equal(old.revoked_reason, "ruotata");
  assert.equal(await keys.authenticateAgentKey(exec, `Bearer ${key}`), null);
  // Esposta in un indirizzo: revocata subito.
  assert.deepEqual(await keys.revokeExposedAgentKeys(exec, [rotated.value.key, "ub_ci_nonunachiave"]), { revoked: 1 });
  assert.equal(await keys.authenticateAgentKey(exec, `Bearer ${rotated.value.key}`), null);
  const [exposed] = await q(`SELECT revoked_reason, revoked_by_user_id FROM use_case_agent_keys WHERE id = $1`, [rotated.value.keyId]);
  assert.deepEqual(exposed, { revoked_reason: "esposta", revoked_by_user_id: null });
  // Una nuova, poi la revoca a mano: chi gestisce, con chi l'ha fatto solo nel registro.
  const fresh = await issue();
  const denied = await keys.revokeAgentKeys(exec, input("dev"));
  assert.equal(denied.ok ? null : denied.code, "permesso_negato");
  const revoked = await keys.revokeAgentKeys(exec, input("lead"));
  assert.deepEqual(revoked.ok ? revoked.value : null, { revoked: 1 });
  assert.equal(await keys.authenticateAgentKey(exec, `Bearer ${fresh}`), null);
  const rows = await keys.loadAgentKeyRows(exec, T1());
  assert.equal(rows.length, 3);
  assert.ok(rows.every((k) => !("token_hash" in k) && k.prefix.startsWith("ub_run_") && k.prefix.length === 11), "date e prefissi, mai l'impronta");
});

test("le rotte dell'agente: il corpo del modello 1.6.0, `id` una volta, un altro caso 404, le difese, lo stato, esiti, giudizi, battito", opts, async () => {
  await clearKeys();
  await resetExercise();
  const key = await issue();
  const keyB = await issue(ids.ucB, ids.wsB);
  const send = (k: string | null, body: unknown, extra: { query?: string; headers?: Record<string, string>; method?: string } = {}) =>
    call(extra.method === "GET" ? routes.esecuzioni.GET : routes.esecuzioni.POST, `agente/esecuzioni${extra.query ?? ""}`, { method: extra.method ?? "POST", key: k, body, headers: extra.headers });
  // Senza chiave, con una chiave inventata o della CI: 401.
  assert.deepEqual([(await send(null, todayBody())).status, codeOf(await send(null, todayBody()))], [401, "chiave"]);
  assert.equal((await send(`ub_run_${"a".repeat(43)}`, todayBody())).status, 401);
  assert.equal((await send(newCiKey(), todayBody())).status, 401, "una chiave della CI non entra");
  // Il corpo di oggi, così com'è.
  const first = await send(key, todayBody());
  assert.deepEqual([first.status, first.json], [200, { ricevuta: true }], first.text);
  const [run] = await q(`SELECT outcome, duration_ms, case_version, key_id, run_ref, step, models FROM use_case_agent_runs WHERE use_case_id = $1`, [ids.uc1]);
  assert.deepEqual(run, { outcome: "fatto", duration_ms: 1840, case_version: "1.0.0", key_id: issuedKeyIds.at(-2), run_ref: null, step: null, models: { lettura: "anthropic/claude-haiku-5-5" } });
  // Con `id`: una volta sola.
  const withId = todayBody(CODE.uc1, { id: `run_${suffix}_0001`, rilascio: "abcdef0", gradino: "0_ombra" });
  assert.deepEqual((await send(key, withId)).json, { ricevuta: true });
  assert.deepEqual((await send(key, withId)).json, { ricevuta: true, ripetuta: true });
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_agent_runs WHERE use_case_id = $1`, [ids.uc1]))[0].n, 2);
  // Un altro caso, o la chiave di un altro workspace: come un caso che non c'è.
  assert.deepEqual([(await send(key, todayBody(CODE.uc2))).status, codeOf(await send(key, todayBody(CODE.ucB)))], [404, "non_trovato"]);
  assert.equal((await send(keyB, todayBody(CODE.uc1))).status, 404);
  // (Revisione del modello 1.9.0) L'area spenta o esclusa per il workspace della chiave non è «un caso che non c'è»: 503
  // `area_spenta` con Retry-After (il modello lo legge come «Unbundle non risponde», al gradino di riserva; 401 e 404 lo
  // fermano), a ogni rotta, niente scritto. Riaccesa, tutto torna.
  const runsBefore = (await q(`SELECT count(*)::int AS n FROM use_case_agent_runs WHERE use_case_id = $1`, [ids.uc1]))[0].n;
  for (const off of [
    () => (process.env.USE_CASE_HUB_EXCLUDE = ids.ws),
    () => (process.env.UC_WORKSPACE_IDS = ids.wsB),
  ]) {
    const saved = { exclude: process.env.USE_CASE_HUB_EXCLUDE, uc: process.env.UC_WORKSPACE_IDS };
    off();
    try {
      const run = await send(key, todayBody());
      assert.deepEqual([run.status, codeOf(run), run.headers.get("retry-after")], [503, "area_spenta", "300"], run.text);
      assert.equal((run.json.errore as Row).messaggio, "Unbundle non è attivo per questo workspace: riprova più tardi.");
      const state = await call(routes.stato.GET, `agente/stato?caso=${CODE.uc1}`, { key });
      assert.deepEqual([state.status, codeOf(state), state.headers.get("retry-after")], [503, "area_spenta", "300"]);
      assert.equal(codeOf(await send(null, todayBody())), "chiave", "senza chiave resta 401: la chiave prima dell'area");
    } finally {
      if (saved.exclude === undefined) delete process.env.USE_CASE_HUB_EXCLUDE;
      else process.env.USE_CASE_HUB_EXCLUDE = saved.exclude;
      process.env.UC_WORKSPACE_IDS = saved.uc;
    }
  }
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_agent_runs WHERE use_case_id = $1`, [ids.uc1]))[0].n, runsBefore, "niente scritto");
  assert.deepEqual((await send(key, withId)).json, { ricevuta: true, ripetuta: true }, "riaccesa");
  // Un campo fuori elenco: 400, niente scritto.
  const extra = await send(key, todayBody(CODE.uc1, { testo: "la risposta al cliente" }));
  assert.deepEqual([extra.status, codeOf(extra)], [400, "dati_non_validi"]);
  // Le difese: il metodo (anche lui passa dalle difese), Origin, JSON.
  const get = await send(key, undefined, { method: "GET" });
  assert.deepEqual([get.status, get.headers.get("allow")], [405, "POST"]);
  assert.equal(codeOf(await send(key, todayBody(), { headers: { origin: "https://altro.test" } })), "origine");
  assert.equal(codeOf(await send(key, "caso=XX", { headers: { "content-type": "text/plain" } })), "json");
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_agent_runs WHERE use_case_id = $1`, [ids.uc1]))[0].n, 2, "niente scritto");
  // La chiave nell'indirizzo: 400 e revocata, anche con il metodo sbagliato.
  const leaked = await issue(ids.uc2);
  const inUrl = await send(null, undefined, { query: `?k=${leaked}`, method: "GET" });
  assert.deepEqual([inUrl.status, codeOf(inUrl)], [400, "chiave_nell_indirizzo"]);
  assert.equal(await keys.authenticateAgentKey(exec, `Bearer ${leaked}`), null);
  // Lo stato: acceso, il gradino, i giudici; `Cache-Control: private, max-age=30`; un altro caso 404.
  const stato = await call(routes.stato.GET, `agente/stato?caso=${CODE.uc1}`, { key });
  assert.equal(stato.status, 200);
  assert.deepEqual({ ...stato.json, aggiornato: "x" }, { caso: CODE.uc1, acceso: true, motivo: null, gradino: "0_ombra", versione: 1, giudici: { attivi: false, campione: 0.05 }, aggiornato: "x" });
  assert.equal(stato.headers.get("cache-control"), "private, max-age=30");
  assert.equal((await call(routes.stato.GET, `agente/stato?caso=${CODE.ucB}`, { key })).status, 404);
  assert.ok((await q(`SELECT last_read_at FROM use_case_agent_state WHERE use_case_id = $1`, [ids.uc1]))[0].last_read_at, "la lettura si segna");
  assert.ok(afterQueue().length > 0, "il controllo degli allarmi dopo la risposta");
  afterQueue().splice(0);
  // Gli esiti: prima la sintesi; il primo vale.
  const outcome = (esecuzione: string, esito = "accettata") => call(routes.esiti.POST, "agente/esiti", { method: "POST", key, body: { caso: CODE.uc1, esecuzione, esito } });
  const early = await outcome(`run_${suffix}_9999`);
  assert.deepEqual([early.status, codeOf(early)], [409, "esecuzione_sconosciuta"]);
  assert.deepEqual((await outcome(`run_${suffix}_0001`)).json, { registrato: true });
  assert.deepEqual((await outcome(`run_${suffix}_0001`, "rifiutata")).json, { registrato: false, ripetuto: true });
  assert.equal((await q(`SELECT human_outcome FROM use_case_agent_runs WHERE run_ref = $1`, [`run_${suffix}_0001`]))[0].human_outcome, "accettata");
  // I giudizi: uno per esecuzione e giudice.
  const judgments = { caso: CODE.uc1, esecuzione: `run_${suffix}_0001`, giudizi: [{ giudice: "fonte_prezzo", passa: true, criterio: null, modello: "anthropic/claude-haiku-5-5", costoUsd: 0.001 }] };
  assert.deepEqual((await call(routes.giudizi.POST, "agente/giudizi", { method: "POST", key, body: judgments })).json, { registrati: 1, ripetuti: 0 });
  assert.deepEqual((await call(routes.giudizi.POST, "agente/giudizi", { method: "POST", key, body: judgments })).json, { registrati: 0, ripetuti: 1 });
  const [judged] = await q(`SELECT release_ref, agrees FROM use_case_judgments WHERE use_case_id = $1`, [ids.uc1]);
  assert.deepEqual(judged, { release_ref: "abcdef0", agrees: null }, "il rilascio della sintesi; l'accordo solo per i giudici di tutta l'uscita");
  // Il battito.
  assert.deepEqual((await call(routes.battito.POST, "agente/battito", { method: "POST", key, body: { caso: CODE.uc1, rilascio: "abcdef0" } })).json, { ricevuto: true });
  assert.equal((await q(`SELECT heartbeat_release FROM use_case_agent_state WHERE use_case_id = $1`, [ids.uc1]))[0].heartbeat_release, "abcdef0");
  // Nessuna persona nelle righe dell'agente.
  const [persons] = await q(`SELECT count(*)::int AS n FROM use_case_agent_events WHERE use_case_id = $1`, [ids.uc1]);
  assert.equal(persons.n, 0, "l'agente non scrive lo storico");
  afterQueue().splice(0);
});

test("fermare e riaccendere: la matrice dei permessi, il lato, la versione; la campanella e le e-mail mai a chi ha agito", opts, async () => {
  await resetExercise();
  const t = T1();
  const denied = await ex.stopAgent(exec, t, actor("watcher"), { why: "Non mi piace" }, LS);
  assert.equal(denied.ok ? null : denied.code, "permesso_negato", "chi legge non ferma");
  const stopped = await ex.stopAgent(exec, t, actor("client"), { why: "Risposte con il listino vecchio" }, LS);
  assert.ok(stopped.ok, stopped.ok ? "" : stopped.code);
  assert.deepEqual(await state(), { active: false, step: "0_ombra", version: 2, stopped_side: "cliente", stopped_note: "Risposte con il listino vecchio", requested_step: null });
  const [event] = await q(`SELECT kind, side, note, actor_user_id FROM use_case_agent_events WHERE use_case_id = $1`, [ids.uc1]);
  assert.deepEqual(event, { kind: "fermato", side: "cliente", note: "Risposte con il listino vecchio", actor_user_id: ids.client });
  // Il team, l'AI Board e chi costruisce da fuori lo sanno; mai chi ha agito, mai l'osservatore.
  const team = sorted("lead", "dev", "outside", "board");
  assert.deepEqual(await bellTo("agente_fermo"), team);
  assert.deepEqual(await mailsTo("agente_fermo"), team);
  const [payload] = await q(`SELECT payload FROM uc_notifications WHERE workspace_id = $1 AND template_key = 'agente_fermo' LIMIT 1`, [ids.ws]);
  assert.deepEqual(Object.keys(payload.payload as Row).sort(), ["eventId", "useCase"], "nella coda solo id");
  // Già fermo: «L'agente è già fermo», nessuna riga nello storico; la versione sale (un «riaccendi» di prima non passa).
  const twice = await ex.stopAgent(exec, t, actor("dev"), { why: "Di nuovo" }, LS);
  assert.equal(twice.ok ? null : twice.code, "gia_fermo");
  assert.equal((await state()).version, 3);
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_agent_events WHERE use_case_id = $1`, [ids.uc1]))[0].n, 1);
  // Riaccendere: il responsabile; fermato dal cliente, con l'ok dell'AI Board; con la versione della pagina.
  for (const [who, code] of [["dev", "permesso_negato"], ["outside", "esterno"], ["board", "permesso_negato"]] as const) {
    const r = await ex.restartAgent(exec, t, actor(who), { why: "Sistemato", boardOk: "Bianca, oggi alle 10", version: 2 }, LS);
    assert.equal(r.ok ? null : r.code, code, who);
  }
  const noOk = await ex.restartAgent(exec, t, actor("lead"), { why: "Sistemato", boardOk: null, version: 2 }, LS);
  assert.equal(noOk.ok ? null : noOk.code, "ok_obbligatorio");
  const stale = await ex.restartAgent(exec, t, actor("lead"), { why: "Sistemato", boardOk: "Bianca, oggi alle 10", version: 1 }, LS);
  assert.equal(stale.ok ? null : stale.code, "conflitto");
  const fromBefore = await ex.restartAgent(exec, t, actor("lead"), { why: "Listino aggiornato", boardOk: "Bianca, oggi alle 10", version: 2 }, LS);
  assert.equal(fromBefore.ok ? null : fromBefore.code, "conflitto", "la pagina di prima del secondo «ferma»");
  const restarted = await ex.restartAgent(exec, t, actor("lead"), { why: "Listino aggiornato", boardOk: "Bianca, oggi alle 10", version: 3 }, LS);
  assert.ok(restarted.ok);
  assert.deepEqual(await state(), { active: true, step: "0_ombra", version: 4, stopped_side: null, stopped_note: null, requested_step: null });
  assert.deepEqual(await bellTo("agente_acceso"), sorted("dev", "outside", "board", "client"), "mai il responsabile che ha riacceso");
  // «Ferma» non vuole la versione: vale anche da una pagina vecchia.
  assert.ok((await ex.stopAgent(exec, t, actor("outside"), { why: "Errori strani" }, LS)).ok, "anche chi costruisce da fuori ferma");
  assert.equal((await state()).stopped_side, "team");
  // «Ferma» e «riaccendi» insieme: vince «ferma», in qualunque ordine arrivino.
  for (let round = 0; round < 6; round++) {
    const version = Number((await state()).version);
    const [again, stop] = await Promise.all([
      ex.restartAgent(exec, t, actor("lead"), { why: "Sistemato", boardOk: null, version }, LS),
      ex.stopAgent(exec, t, actor("dev"), { why: "Ancora errori" }, LS),
    ]);
    assert.equal((await state()).active, false, `giro ${round}: vince «ferma»`);
    // O il riacceso è arrivato prima e «ferma» lo ha fermato, o «ferma» è arrivato prima e il riacceso non passa.
    assert.ok((again.ok && stop.ok) || (!again.ok && again.code === "conflitto" && !stop.ok && stop.code === "gia_fermo"), `giro ${round}: ${JSON.stringify([again, stop])}`);
  }
});

test("senza la 0045 pronta (il self-heal non è ancora passato) l'agente riceve 503 con Retry-After, poi tutto torna", opts, async () => {
  await clearKeys();
  await resetExercise();
  const key = await issue();
  await q(`DROP INDEX use_case_agent_runs_received_idx`);
  try {
    const stato = await call(routes.stato.GET, `agente/stato?caso=${CODE.uc1}`, { key });
    assert.deepEqual([stato.status, codeOf(stato), stato.headers.get("retry-after")], [503, "non_disponibile", "60"]);
    assert.equal((await call(routes.esecuzioni.POST, "agente/esecuzioni", { method: "POST", key, body: todayBody() })).status, 503);
    assert.equal(await ex.readExercise(exec, T1(), { roles: ["ls_lead"], readOnly: false }), null, "la pagina: «Non ancora disponibile»");
  } finally {
    await (await import("../../db/ensure-schema.ts")).runEsercizioDdl();
  }
  assert.equal((await call(routes.stato.GET, `agente/stato?caso=${CODE.uc1}`, { key })).status, 200);
  afterQueue().splice(0);
});

test("i gradini: uno chiesto alla volta; due «ok» insieme, ne vince uno; il primo ok in collaudo firma il G3 e porta «In rodaggio»", opts, async () => {
  await resetExercise();
  const t = T1();
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id) VALUES ($1, $2)`, [ids.uc1, ids.ws]);
  // Chiedere: il responsabile, un gradino alla volta.
  const skip = await ex.requestStep(exec, t, actor("lead"), { to: "2_approva_una_persona", why: "Le misure ci sono", version: 1 }, LS);
  assert.equal(skip.ok ? null : skip.code, "un_gradino_alla_volta");
  const byBoard = await ex.requestStep(exec, t, actor("board"), { to: "1_propone", why: "Le misure ci sono", version: 1 }, LS);
  assert.equal(byBoard.ok ? null : byBoard.code, "permesso_negato");
  // Due richieste insieme: una sola.
  const asks = await Promise.all([1, 2].map(() => ex.requestStep(exec, t, actor("lead"), { to: "1_propone", why: "In ombra uguale alle persone", version: 1 }, LS)));
  assert.deepEqual(asks.map((r) => r.ok).sort(), [false, true]);
  assert.equal((await state()).requested_step, "1_propone");
  assert.deepEqual(await bellTo("gradino_chiesto"), [ids.board], "all'AI Board");
  assert.deepEqual(await mailsTo("gradino_da_approvare"), [ids.board]);
  const [asked] = await q(`SELECT measures FROM use_case_agent_events WHERE use_case_id = $1 AND kind = 'chiesto'`, [ids.uc1]);
  assert.equal((asked.measures as Row).verso, "1_propone", "le misure fotografate per l'AI Board");
  // Con un allarme critico aperto non si sale.
  const [alarm] = await q(`INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, facts) VALUES ($1, $2, 'errori', 'critico', '{"valore": 0.08}') RETURNING id`, [ids.ws, ids.uc1]);
  const blocked = await ex.approveStep(exec, t, actor("board"), { to: "1_propone", note: null, version: 2 }, LS);
  assert.equal(blocked.ok ? null : blocked.code, "allarme_critico");
  await q(`DELETE FROM use_case_alerts WHERE id = $1`, [alarm.id]);
  // Il responsabile con l'AI Board nel team non approva; due «ok» dell'AI Board insieme: ne vince uno.
  const lead = await ex.approveStep(exec, t, actor("lead"), { to: "1_propone", note: "Bianca, al telefono", version: 2 }, LS);
  assert.equal(lead.ok ? null : lead.code, "permesso_negato");
  const oks = await Promise.all([1, 2].map(() => ex.approveStep(exec, t, actor("board"), { to: "1_propone", note: null, version: 2 }, LS)));
  assert.deepEqual(oks.map((r) => (r.ok ? "ok" : r.code)).sort(), ["conflitto", "ok"]);
  const won = oks.find((r) => r.ok);
  assert.ok(won?.ok && won.value.rodaggio === true);
  assert.deepEqual(await state(), { active: true, step: "1_propone", version: 3, stopped_side: null, stopped_note: null, requested_step: null });
  // G3: la riga decisa con la firma dell'AI Board, e il dossier «In rodaggio» (stabilizzazione).
  const gates = await q(`SELECT gate_key, decision, approvals, computed FROM uc_gate_reviews WHERE case_id = $1`, [ids.case1]);
  assert.equal(gates.length, 1);
  assert.deepEqual([gates[0].gate_key, gates[0].decision, (gates[0].approvals as Row[])[0].ruolo, (gates[0].computed as Row).fonte], ["G3", "approvato", "ai_board", "fabbrica"]);
  assert.equal((await q(`SELECT status FROM uc_cases WHERE id = $1`, [ids.case1]))[0].status, "stabilizzazione");
  assert.deepEqual(await bellTo("gradino_nuovo"), sorted("lead", "dev", "outside", "client"), "mai l'AI Board che ha approvato");
  // Una modifica chiesta: la richiesta si chiude, l'agente resta dov'è; al responsabile.
  assert.ok((await ex.requestStep(exec, t, actor("lead"), { to: "2_approva_una_persona", why: "Due settimane sopra il 90 %", version: 3 }, LS)).ok);
  const change = await ex.askStepChange(exec, t, actor("board"), { note: "Prima i casi con l'IVA", version: 4 }, LS);
  assert.ok(change.ok);
  assert.deepEqual([(await state()).step, (await state()).requested_step], ["1_propone", null]);
  assert.deepEqual(await bellTo("gradino_modifica"), [ids.lead]);
  // Scendere: subito, anche l'AI Board; un gradino più su no.
  assert.equal((await ex.stepDown(exec, t, actor("board"), { to: "1_propone", why: "Uguale" }, LS)).ok, false);
  assert.ok((await ex.stepDown(exec, t, actor("board"), { to: "0_ombra", why: "Prima più esempi" }, LS)).ok);
  assert.equal((await state()).step, "0_ombra");
  const history = await q(`SELECT kind, side, actor_user_id IS NOT NULL AS with_actor FROM use_case_agent_events WHERE use_case_id = $1 ORDER BY created_at, kind`, [ids.uc1]);
  assert.deepEqual(history.map((h) => `${h.kind}:${h.side}`), ["chiesto:team", "approvato:cliente", "chiesto:team", "modifica:cliente", "sceso:cliente"]);
});

test("gli allarmi: uno aperto per tipo; ai gradini 3-4 un critico riporta al 2; le e-mail a chi costruisce; il rientro li chiude", opts, async () => {
  await clearKeys();
  await resetExercise(ids.uc1, "stabilizzazione");
  const t = T1();
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id, step) VALUES ($1, $2, '3_da_solo_con_soglia')`, [ids.uc1, ids.ws]);
  const runs = (n: number, errors: number, minutesAgo: number) =>
    q(
      `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at)
       SELECT $1, $2, CASE WHEN g <= $4 THEN 'errore' ELSE 'fatto' END, 1000, now() - make_interval(mins => $5) - make_interval(secs => g) FROM generate_series(1, $3) g`,
      [ids.ws, ids.uc1, n, errors, minutesAgo],
    );
  await runs(50, 4, 30);
  const first = await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.deepEqual([first.ran, first.opened, first.fellBackTo], [true, 1, "2_approva_una_persona"]);
  const [alert] = await q(`SELECT kind, severity, status, occurrences FROM use_case_alerts WHERE use_case_id = $1`, [ids.uc1]);
  assert.deepEqual(alert, { kind: "errori", severity: "critico", status: "aperto", occurrences: 1 });
  assert.equal((await state()).step, "2_approva_una_persona", "riportato al gradino 2, mai fermato");
  assert.equal((await state()).active, true);
  const [fell] = await q(`SELECT kind, side, actor_user_id, from_step, to_step FROM use_case_agent_events WHERE use_case_id = $1`, [ids.uc1]);
  assert.deepEqual(fell, { kind: "sceso_da_solo", side: "unbundle", actor_user_id: null, from_step: "3_da_solo_con_soglia", to_step: "2_approva_una_persona" });
  // L'allarme critico: la campanella e l'e-mail a chi costruisce (il responsabile compreso), mai al cliente.
  const builders = sorted("lead", "dev", "outside");
  assert.deepEqual(await bellTo("allarme"), builders);
  assert.deepEqual(await mailsTo("allarme_esercizio"), builders);
  // Ricapita: lo stesso allarme, nessuna e-mail in più (una al giorno per caso e tipo).
  const second = await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.deepEqual([second.opened, second.emails], [0, 0]);
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_alerts WHERE use_case_id = $1 AND status = 'aperto'`, [ids.uc1]))[0].n, 1);
  // Il throttle: senza `force`, al più una volta al minuto.
  assert.equal((await check.runExerciseCheck(exec, t, { lsDomains: LS })).ran, false);
  // Rientra: 50 esecuzioni nuove senza errori chiudono l'allarme da sole.
  await runs(50, 0, 1);
  const third = await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.equal(third.closed, 1);
  const [closed] = await q(`SELECT status, closed_how FROM use_case_alerts WHERE use_case_id = $1`, [ids.uc1]);
  assert.deepEqual(closed, { status: "chiuso", closed_how: "rientrato" });
  // A mano: chi costruisce, con la nota; l'AI Board no.
  const [manual] = await q(`INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, judge, facts) VALUES ($1, $2, 'giudice_critico', 'critico', 'fonte_prezzo', '{"valore": 1}') RETURNING id`, [ids.ws, ids.uc1]);
  assert.equal((await ex.closeAlert(exec, t, actor("board"), { alertId: manual.id, why: "Visto" })).ok, false);
  assert.ok((await ex.closeAlert(exec, t, actor("outside"), { alertId: manual.id, why: "Rubrica sistemata" })).ok);
  assert.deepEqual((await q(`SELECT closed_how, close_note FROM use_case_alerts WHERE id = $1`, [manual.id]))[0], { closed_how: "a_mano", close_note: "Rubrica sistemata" });
  // Un caso sospeso ferma l'agente (da Unbundle) e lo stato risponde «fermo» con il motivo.
  await q(`UPDATE uc_cases SET status = 'sospeso', status_before_suspension = 'stabilizzazione' WHERE id = $1`, [ids.case1]);
  const suspended = await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.equal(suspended.stopped, true);
  assert.deepEqual([(await state()).active, (await state()).stopped_side], [false, "unbundle"]);
  const key = await issue();
  const stato = await call(routes.stato.GET, `agente/stato?caso=${CODE.uc1}`, { key });
  assert.deepEqual([stato.json.acceso, stato.json.motivo], [false, "caso_sospeso"]);
  afterQueue().splice(0);
});

test("le e-mail con il finto mailer: senza l'ok ai sub-responsabili nessuna, Lateral Space compreso; con l'ok, «caso d'uso» e nessun codice", opts, async () => {
  await resetExercise();
  const t = T1();
  const env = { UC_ENABLED: "true", RESEND_API_KEY: "re_prova", UC_EMAIL_FROM: "Unbundle <notifiche@example.test>", NEXT_PUBLIC_APP_URL: "https://app.example.test", UC_LS_EMAIL_DOMAINS: "ls.test" };
  const sent: { to: string; subject: string; text: string }[] = [];
  const mailer = { send: async (email: { to: string; subject: string; text: string; html: string }) => (sent.push(email), { ok: true as const }) };
  await q(`DELETE FROM uc_subprocessor_acks WHERE workspace_id = $1`, [ids.ws]);
  assert.ok((await ex.stopAgent(exec, t, actor("dev"), { why: "Prezzi vecchi" }, LS)).ok);
  await dispatch.dispatchDue({ caseId: ids.case1, executor: exec, env, mailer });
  assert.equal(sent.length, 0, "senza l'ok nessuna e-mail, neanche a Lateral Space");
  const cancelled = await q(`SELECT DISTINCT status, error FROM uc_notifications WHERE workspace_id = $1 AND template_key = 'agente_fermo'`, [ids.ws]);
  assert.deepEqual(cancelled, [{ status: "annullata", error: "sub_responsabili_mancanti" }]);
  const { SUBPROCESSORS_VERSION } = await import("../../uc/legal/subprocessors.ts");
  await q(`INSERT INTO uc_subprocessor_acks (workspace_id, list_version, statement_text, declared_by_user_id, declared_by_role) VALUES ($1::uuid, $2, 'Autorizzazione di prova', $3::uuid, 'function_lead')`, [
    ids.ws,
    SUBPROCESSORS_VERSION,
    ids.client,
  ]);
  const version = Number((await state()).version);
  assert.ok((await ex.restartAgent(exec, t, actor("lead"), { why: "Listino aggiornato", boardOk: null, version }, LS)).ok);
  await dispatch.dispatchDue({ caseId: ids.case1, executor: exec, env, mailer });
  assert.deepEqual(sent.map((m) => m.to).sort(), [EMAIL.dev, EMAIL.outside, EMAIL.board, EMAIL.client].sort(), "il team, l'AI Board e il responsabile del cliente; mai chi ha riacceso");
  for (const m of sent) {
    // L'oggetto del rilascio 10: «{Cliente}: {cosa} «{Titolo}»», al massimo 55 caratteri (il titolo è quello del dossier).
    assert.ok(m.subject.startsWith("Cliente di prov") && m.subject.includes(": l'agente è di nuovo acceso «") && m.subject.length <= 55, m.subject);
    assert.ok(!m.subject.includes(CODE.uc1) && !m.text.includes(CODE.uc1), "mai il codice");
    assert.ok(m.text.includes("caso d'uso") && !/use case/i.test(m.text));
    assert.ok(m.text.includes(`/use-cases/${ids.uc1}/progetto#esercizio`));
    for (const person of PEOPLE) assert.ok(!m.text.includes(NAME[person]), "mai un nome");
  }
  // Chi esce dal team dopo la coda non la riceve.
  sent.splice(0);
  assert.ok((await ex.stopAgent(exec, t, actor("lead"), { why: "Di nuovo prezzi vecchi" }, LS)).ok);
  await q(`DELETE FROM uc_case_members WHERE case_id = $1 AND user_id = $2`, [ids.case1, ids.dev]);
  await dispatch.dispatchDue({ caseId: ids.case1, executor: exec, env, mailer });
  assert.ok(!sent.some((m) => m.to === EMAIL.dev), "uscito dal team");
  assert.ok(sent.some((m) => m.to === EMAIL.board));
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_sviluppatore')`, [ids.case1, ids.dev]);
});

test("la card «Agente fermo»: solo mentre è fermo e il caso non è chiuso; la conservazione: 12 mesi le esecuzioni, 24 gli allarmi chiusi", opts, async () => {
  await resetExercise();
  const stopped = async () => (await exec.batch([ex.stoppedAgentsSql(ids.ws, [ids.uc1, ids.uc2])]))[0].map((r) => String(r.use_case_id));
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id) VALUES ($1, $2), ($3, $2)`, [ids.uc1, ids.ws, ids.uc2]);
  assert.deepEqual(await stopped(), []);
  await q(`UPDATE use_case_agent_state SET active = false, stopped_at = now(), stopped_side = 'team' WHERE use_case_id = $1`, [ids.uc1]);
  assert.deepEqual(await stopped(), [ids.uc1]);
  await q(`UPDATE uc_cases SET status = 'sospeso', status_before_suspension = 'collaudo' WHERE id = $1`, [ids.case1]);
  assert.deepEqual(await stopped(), [ids.uc1], "sospeso: fermo");
  await q(`UPDATE uc_cases SET status = 'chiuso' WHERE id = $1`, [ids.case1]);
  assert.deepEqual(await stopped(), [], "chiuso: niente");
  assert.deepEqual((await exec.batch([ex.stoppedAgentsSql(ids.wsB, [ids.uc1])]))[0], [], "mai da un altro workspace");
  await resetExercise();
  // La conservazione.
  await q(
    `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at, received_at) VALUES
     ($1, $2, 'fatto', 10, now() - interval '13 months', now() - interval '13 months'), ($1, $2, 'fatto', 10, now() - interval '11 months', now() - interval '11 months')`,
    [ids.ws, ids.uc1],
  );
  await q(
    `INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, status, opened_at, closed_at, closed_how) VALUES
     ($1, $2, 'costo', 'da_guardare', 'chiuso', now() - interval '26 months', now() - interval '25 months', 'rientrato'),
     ($1, $2, 'lentezza', 'da_guardare', 'chiuso', now() - interval '23 months', now() - interval '23 months', 'rientrato')`,
    [ids.ws, ids.uc1],
  );
  const summary = await check.runExerciseCron(exec, { lsDomains: LS, limit: 0 });
  assert.equal(summary.ready, true);
  assert.ok(summary.runsDeleted >= 1 && summary.alertsDeleted >= 1);
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_agent_runs WHERE use_case_id = $1`, [ids.uc1]))[0].n, 1);
  assert.deepEqual((await q(`SELECT kind FROM use_case_alerts WHERE use_case_id = $1`, [ids.uc1])).map((r) => r.kind), ["lentezza"]);
  await resetExercise();
});

// ─── Le correzioni della revisione ───────────────────────────────────

/** L'ok ai sub-responsabili del workspace, per le e-mail con il finto mailer (la tabella è in sola aggiunta: una volta). */
async function ackSubprocessors(): Promise<void> {
  const { SUBPROCESSORS_VERSION } = await import("../../uc/legal/subprocessors.ts");
  await q(
    `INSERT INTO uc_subprocessor_acks (workspace_id, list_version, statement_text, declared_by_user_id, declared_by_role)
     SELECT $1::uuid, $2, 'Autorizzazione di prova', $3::uuid, 'function_lead'
     WHERE NOT EXISTS (SELECT 1 FROM uc_subprocessor_acks WHERE workspace_id = $1::uuid AND list_version = $2)`,
    [ids.ws, SUBPROCESSORS_VERSION, ids.client],
  );
}
const MAIL_ENV = { UC_ENABLED: "true", RESEND_API_KEY: "re_prova", UC_EMAIL_FROM: "Unbundle <notifiche@example.test>", NEXT_PUBLIC_APP_URL: "https://app.example.test", UC_LS_EMAIL_DOMAINS: "ls.test" };
const UNREAD = "Registrato; l'agente non lo legge ancora.";

test("(revisione) l'agente che non ha mai letto lo stato (modello 1.6.0): «Ferma» e i gradini registrati, e lo dicono la pagina, lo storico, la campanella e l'e-mail; letto lo stato, no", opts, async () => {
  await clearKeys();
  await resetExercise();
  await ackSubprocessors();
  const t = T1();
  const sent: { to: string; subject: string; text: string }[] = [];
  const mailer = { send: async (email: { to: string; subject: string; text: string; html: string }) => (sent.push(email), { ok: true as const }) };
  const { listUseCaseBellRows } = await import("../../db/queries/use-case-notifications.ts");
  const bellRow = async (kind: string) => (await listUseCaseBellRows({ userId: ids.lead, workspaceId: ids.ws, limit: 20, days: 7, now: new Date() })).find((b) => b.kind === kind);
  const unreadOf = async (kind: string) =>
    (await q(`SELECT unread_by_agent FROM use_case_agent_events WHERE use_case_id = $1 AND kind = $2 ORDER BY created_at DESC LIMIT 1`, [ids.uc1, kind]))[0]?.unread_by_agent;

  // Mai letto: «Ferma» resta registrato; l'agente non lo vede.
  const stopped = await ex.stopAgent(exec, t, actor("dev"), { why: "Prezzi vecchi" }, LS);
  assert.ok(stopped.ok && stopped.value.agentReads === false, "registrato, l'agente non legge ancora");
  assert.equal(await unreadOf("fermato"), true);
  const read = await ex.readExercise(exec, t, { roles: ["ls_lead"], readOnly: false });
  assert.equal(read?.view.notReadYet, true, "la riga «non legge ancora» nella sezione");
  assert.equal(read?.view.history[0]?.unread, true, "lo storico: «registrato; l'agente non lo legge ancora»");
  assert.equal((await bellRow("agente_fermo"))?.agentUnaware, true);
  await dispatch.dispatchDue({ caseId: ids.case1, executor: exec, env: MAIL_ENV, mailer });
  assert.ok(sent.length > 0);
  for (const m of sent) assert.ok(m.text.includes(UNREAD) && !m.text.includes("non agisce più") && !/entro un minuto/.test(m.text), m.text);
  // Riaccendere: registrato anche lui.
  sent.splice(0);
  const restarted = await ex.restartAgent(exec, t, actor("lead"), { why: "Listino aggiornato", boardOk: null, version: Number((await state()).version) }, LS);
  assert.ok(restarted.ok && restarted.value.agentReads === false);
  assert.equal(await unreadOf("riacceso"), true);
  await dispatch.dispatchDue({ caseId: ids.case1, executor: exec, env: MAIL_ENV, mailer });
  assert.ok(sent.length > 0 && sent.every((m) => m.text.includes(UNREAD)));

  // L'agente legge lo stato: da qui «Ferma» vale, senza la riga «registrato».
  const key = await issue();
  assert.equal((await call(routes.stato.GET, `agente/stato?caso=${CODE.uc1}`, { key })).status, 200);
  afterQueue().splice(0);
  sent.splice(0);
  const again = await ex.stopAgent(exec, t, actor("dev"), { why: "Di nuovo prezzi vecchi" }, LS);
  assert.ok(again.ok && again.value.agentReads === true);
  assert.equal(await unreadOf("fermato"), false);
  const after = await ex.readExercise(exec, t, { roles: ["ls_lead"], readOnly: false });
  assert.equal(after?.view.notReadYet, false);
  assert.equal(after?.view.history[0]?.unread, false);
  assert.equal((await bellRow("agente_fermo"))?.agentUnaware, false);
  await dispatch.dispatchDue({ caseId: ids.case1, executor: exec, env: MAIL_ENV, mailer });
  assert.ok(sent.length > 0);
  for (const m of sent) assert.ok(m.text.includes("non agisce più") && !m.text.includes(UNREAD), m.text);
  afterQueue().splice(0);
});

test("(revisione) G2: solo le evals di main dalla CI verificate da main (il segno del token di GitHub), con i modelli veri; quelle dalla CLI, non verificate o con i modelli finti non aprono il gate", opts, async () => {
  const gates = await import("../../db/queries/use-case-esercizio-gates.ts");
  const t2 = { workspaceId: ids.ws, useCaseId: ids.uc2 };
  await q(`DELETE FROM use_case_eval_runs WHERE use_case_id = $1`, [ids.uc2]);
  /** `stamp`: il segno «da main» che scrive /api/ci/evals con il token verificato; `stampCommit` un altro commit nel segno. */
  const evalRun = async (source: "cli" | "ci", fake: boolean, minutesAgo: number, o: { stamp?: boolean; stampCommit?: string } = {}) => {
    const commit = randomBytes(20).toString("hex");
    const stamp = { commit: o.stampCommit ?? commit, repository: "Voltaen/esercizio", repositoryId: "123456789", ref: "refs/heads/main", run: "71234567890", attempt: "1", at: new Date().toISOString() };
    const models = { lettura: "anthropic/claude-haiku-5-5", ...(o.stamp ? { _da_main: stamp } : {}) };
    const [run] = await q(
      `INSERT INTO use_case_eval_runs (use_case_id, workspace_id, kind, level, branch, commit_sha, cases_total, source, fake_models, models, created_at)
       VALUES ($1, $2, 'evals', 'pull_request', 'main', $3, 28, $4, $5, $6::jsonb, now() - make_interval(mins => $7)) RETURNING id`,
      [ids.uc2, ids.ws, commit, source, fake, JSON.stringify(models), minutesAgo],
    );
    await q(
      `INSERT INTO use_case_eval_results (run_id, use_case_id, workspace_id, model, current, quality, passed, total, thresholds_met)
       VALUES ($1, $2, $3, 'anthropic/claude-haiku-5-5', true, 0.96, 27, 28, true)`,
      [run.id, ids.uc2, ids.ws],
    );
    return String(run.id);
  };
  const approve = () =>
    gates.approveG2(exec, { ...t2, caseId: ids.case2, dossierStatus: "in_sviluppo", roles: ["ls_lead"], readOnly: false, actorUserId: ids.lead });
  try {
    await evalRun("cli", false, 60);
    assert.equal(await gates.g2Evals(exec, t2), null, "dalla CLI di una persona: no");
    const refused = await approve();
    assert.equal(refused.ok ? null : refused.code, "evals");
    assert.equal(refused.ok ? null : refused.message, gates.G2_REFUSALS.evals);
    await evalRun("ci", true, 50, { stamp: true });
    assert.equal(await gates.g2Evals(exec, t2), null, "dalla CI di main con i modelli finti: no");
    await evalRun("ci", false, 40);
    assert.equal(await gates.g2Evals(exec, t2), null, "dalla CI senza il token di main (un ramo che legge il segreto, o il modello 1.8.0): no");
    await evalRun("cli", false, 35, { stamp: true });
    assert.equal(await gates.g2Evals(exec, t2), null, "il segno su una riga della CLI non conta");
    await evalRun("ci", false, 30, { stamp: true, stampCommit: "f".repeat(40) });
    assert.equal(await gates.g2Evals(exec, t2), null, "un segno che nomina un altro commit: no");
    assert.equal((await approve()).ok, false);
    const ci = await evalRun("ci", false, 20, { stamp: true });
    await evalRun("cli", false, 10);
    await evalRun("ci", false, 5);
    assert.equal((await gates.g2Evals(exec, t2))?.runId, ci, "l'ultima della CI verificata con i modelli veri, anche con una della CLI e una non verificata dopo");
    const approved = await approve();
    assert.ok(approved.ok, approved.ok ? "" : approved.code);
    assert.equal((await q(`SELECT status FROM uc_cases WHERE id = $1`, [ids.case2]))[0].status, "backtest");
    const [gate] = await q(`SELECT gate_key, decision, computed FROM uc_gate_reviews WHERE case_id = $1`, [ids.case2]);
    assert.deepEqual([gate.gate_key, gate.decision, (gate.computed as Row).evals], ["G2", "approvato", ci]);
  } finally {
    await q(`DELETE FROM uc_gate_reviews WHERE case_id = $1`, [ids.case2]);
    await q(`UPDATE uc_cases SET status = 'in_sviluppo' WHERE id = $1`, [ids.case2]);
    await q(`DELETE FROM use_case_eval_runs WHERE use_case_id = $1`, [ids.uc2]);
  }
});

test("(revisione) D5 a ogni controllo: ai gradini 3-4, con un allarme critico aperto (già aperto, o diventato critico), si torna al 2; senza, no", opts, async () => {
  const { alertTodoText } = await import("./view.ts");
  const t = T1();
  const runs = (n: number, errors: number, minutesAgo: number) =>
    q(
      `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at)
       SELECT $1, $2, CASE WHEN g <= $4 THEN 'errore' ELSE 'fatto' END, 1000, now() - make_interval(mins => $5) - make_interval(secs => g) FROM generate_series(1, $3) g`,
      [ids.ws, ids.uc1, n, errors, minutesAgo],
    );
  const events = async () => (await q(`SELECT kind, side, from_step, to_step, note, unread_by_agent FROM use_case_agent_events WHERE use_case_id = $1 ORDER BY created_at`, [ids.uc1]));

  // Un allarme critico già aperto (arrivato con un ok, o prima del gradino 3): il controllo lo vede e riporta al 2.
  await resetExercise(ids.uc1, "stabilizzazione");
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id, step) VALUES ($1, $2, '3_da_solo_con_soglia')`, [ids.uc1, ids.ws]);
  await q(`INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, judge, facts) VALUES ($1, $2, 'giudice_critico', 'critico', 'fonte_prezzo', '{"valore": 1}')`, [ids.ws, ids.uc1]);
  const first = await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.deepEqual([first.opened, first.fellBackTo], [0, "2_approva_una_persona"]);
  assert.deepEqual([(await state()).step, (await state()).active], ["2_approva_una_persona", true], "al gradino 2, mai fermo");
  assert.deepEqual(await events(), [
    {
      kind: "sceso_da_solo",
      side: "unbundle",
      from_step: "3_da_solo_con_soglia",
      to_step: "2_approva_una_persona",
      note: alertTodoText({ kind: "giudice_critico", facts: { valore: 1 }, judge: "fonte_prezzo" }),
      unread_by_agent: true,
    },
  ]);
  assert.deepEqual(await bellTo("gradino_nuovo"), sorted("lead", "dev", "outside", "board", "client"));
  const second = await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.equal(second.fellBackTo, null, "al gradino 2 niente da fare");
  assert.equal((await events()).length, 1);

  // Un allarme «da guardare» che diventa critico in questo controllo: al 2 anche lui.
  await resetExercise(ids.uc1, "stabilizzazione");
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id, step) VALUES ($1, $2, '4_da_solo')`, [ids.uc1, ids.ws]);
  await q(`INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, facts) VALUES ($1, $2, 'errori', 'da_guardare', '{"valore": 0.03}')`, [ids.ws, ids.uc1]);
  await runs(50, 4, 30);
  const escalated = await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.deepEqual([escalated.opened, escalated.fellBackTo], [0, "2_approva_una_persona"]);
  assert.deepEqual((await q(`SELECT severity, status FROM use_case_alerts WHERE use_case_id = $1`, [ids.uc1]))[0], { severity: "critico", status: "aperto" });
  assert.equal((await state()).step, "2_approva_una_persona");
  assert.deepEqual((await events()).map((e) => [e.kind, e.from_step]), [["sceso_da_solo", "4_da_solo"]]);

  // Solo un allarme da guardare: resta al gradino 3.
  await resetExercise(ids.uc1, "stabilizzazione");
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id, step) VALUES ($1, $2, '3_da_solo_con_soglia')`, [ids.uc1, ids.ws]);
  await q(`INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, facts) VALUES ($1, $2, 'costo', 'da_guardare', '{"valore": 40, "soglia": 30}')`, [ids.ws, ids.uc1]);
  const calm = await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.equal(calm.fellBackTo, null);
  assert.equal((await state()).step, "3_da_solo_con_soglia");
  assert.deepEqual(await events(), []);
  await resetExercise();
});

test("(revisione) per salire contano gli esiti del gradino di adesso; l'ultimo allarme critico conta da quando si è chiuso, uno aperto adesso", opts, async () => {
  await resetExercise(ids.uc1, "stabilizzazione");
  const t = T1();
  const now = new Date();
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id, step, step_since) VALUES ($1, $2, '1_propone', now() - interval '3 days')`, [ids.uc1, ids.ws]);
  const outcomes = (n: number, daysAgo: number) =>
    q(
      `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, human_outcome, human_outcome_at, occurred_at)
       SELECT $1, $2, 'fatto', 900, 'accettata', now() - make_interval(days => $4) - make_interval(mins => g) + interval '1 minute', now() - make_interval(days => $4) - make_interval(mins => g)
       FROM generate_series(1, $3) g`,
      [ids.ws, ids.uc1, n, daysAgo],
    );
  await outcomes(30, 5);
  await outcomes(12, 1);
  // Il gradino di partenza, mai cambiato: da sempre.
  assert.equal((await ex.loadExerciseFacts(exec, t, now)).weeks[0].outcomes, 42);
  // Dopo un ok (o una discesa): solo dal suo inizio.
  await q(`INSERT INTO use_case_agent_events (workspace_id, use_case_id, kind, from_step, to_step, side, actor_user_id) VALUES ($1, $2, 'approvato', '0_ombra', '1_propone', 'cliente', $3)`, [
    ids.ws,
    ids.uc1,
    ids.board,
  ]);
  const facts = await ex.loadExerciseFacts(exec, t, now);
  assert.deepEqual([facts.weeks.length, facts.weeks[0].outcomes, facts.weeks[0].clean], [8, 12, 12]);
  // Nessun allarme critico: null. Chiuso due giorni fa: da quando si è chiuso, non da quando si è aperto.
  assert.equal(facts.lastCriticalAt, null);
  await q(
    `INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, status, opened_at, closed_at, closed_how) VALUES ($1, $2, 'errori', 'critico', 'chiuso', now() - interval '30 days', now() - interval '2 days', 'rientrato')`,
    [ids.ws, ids.uc1],
  );
  const closed = (await ex.loadExerciseFacts(exec, t, now)).lastCriticalAt;
  assert.ok(closed && Math.abs(closed.getTime() - (Date.now() - 2 * 86_400_000)) < 120_000, String(closed));
  // Uno aperto da 40 giorni conta adesso: nessuna calma finché è aperto.
  await q(`INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, opened_at, facts) VALUES ($1, $2, 'silenzio', 'critico', now() - interval '40 days', '{"valore": 200}')`, [ids.ws, ids.uc1]);
  assert.equal((await ex.loadExerciseFacts(exec, t, now)).lastCriticalAt?.getTime(), now.getTime());
  await resetExercise();
});

test("(revisione) «Pronto per il gradino»: solo dal collaudo in poi e senza una richiesta aperta; una volta per gradino", opts, async () => {
  await resetExercise(ids.uc1, "in_sviluppo");
  const t = T1();
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id) VALUES ($1, $2)`, [ids.uc1, ids.ws]);
  // 120 esiti in ombra uguali alle persone: le misure per il gradino 1 ci sono.
  await q(
    `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, human_outcome, human_outcome_at, occurred_at)
     SELECT $1, $2, 'fatto', 900, 'uguale', now() - make_interval(mins => g) + interval '30 seconds', now() - make_interval(mins => g) FROM generate_series(1, 120) g`,
    [ids.ws, ids.uc1],
  );
  const notified = async () => (await q(`SELECT ready_notified_step FROM use_case_agent_state WHERE use_case_id = $1`, [ids.uc1]))[0].ready_notified_step;
  // In sviluppo: le misure ci sono, ma non si chiede ancora.
  await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.deepEqual([await bellTo("gradino_pronto"), await notified()], [[], null]);
  const early = await ex.readExercise(exec, t, { roles: ["ls_lead"], readOnly: false });
  assert.deepEqual([early?.view.readiness.ready, early?.view.readyToAsk], [true, false]);
  // In collaudo: al responsabile, una volta.
  await q(`UPDATE uc_cases SET status = 'collaudo' WHERE id = $1`, [ids.case1]);
  await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.deepEqual([await bellTo("gradino_pronto"), await notified()], [[ids.lead], "1_propone"]);
  // Con una richiesta aperta, niente «pronto» (anche rimettendo a zero il promemoria).
  assert.ok((await ex.requestStep(exec, t, actor("lead"), { to: "1_propone", why: "In ombra uguale alle persone", version: Number((await state()).version) }, LS)).ok);
  await q(`DELETE FROM use_case_notifications WHERE use_case_id = $1 AND kind = 'gradino_pronto'`, [ids.uc1]);
  await q(`UPDATE use_case_agent_state SET ready_notified_step = NULL WHERE use_case_id = $1`, [ids.uc1]);
  await check.runExerciseCheck(exec, t, { lsDomains: LS, force: true });
  assert.deepEqual([await bellTo("gradino_pronto"), await notified()], [[], null]);
  const asked = await ex.readExercise(exec, t, { roles: ["ls_lead"], readOnly: false });
  assert.equal(asked?.view.readyToAsk, false);
  await resetExercise();
});
