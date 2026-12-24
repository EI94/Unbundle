import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import * as nodeModule from "node:module";
/** `module.registerHooks` di Node 24 (i tipi di @types/node del progetto non lo hanno ancora). */
type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: object, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

// B5 «Proposte di miglioramento» sul database del pacchetto (rilascio 8.3b; RILASCIO-8.3-SPEC.md §2.7, §4.3, §5.2; il contratto
// in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5), con la 0046:
// - il webhook vero: ogni `pull_request` firmato, anche quando la 8.1b lo ignora; la firma; le PR `migliora/…` di una
//   famiglia (in ogni workspace del repository) e di un caso, quelle del modello e le ricette nuove senza workspace; il fork,
//   il repository di nessuno; gli eventi ripetuti e quelli vecchi che non tornano indietro; la bozza; l'etichetta;
// - la campanella `miglioramento` una volta per persona, solo a chi costruisce i casi toccati (anche da fuori), mai al
//   cliente né per il modello; mai titolo, corpo o autore della PR nel database;
// - la coda per chi guarda e «Proposte degli ultimi 90 giorni»; l'avviso dei 5 giorni lavorativi una volta sola, anche dal
//   cron; la voce `valore_migliora` di «Da fare per te» solo a chi costruisce il caso (S5: una bozza non la nasconde).
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1).
//   Dati sintetici, creati e cancellati qui. Il segreto del webhook è uno di prova, generato qui.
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
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let exec: import("../../db/uc-executor.ts").UcExecutor;
let fi: typeof import("../../db/queries/factory-improvements.ts");
let POST: Handler;
let CRON: Handler;
let TEMPLATE: string;

const SECRET = `segreto-${randomBytes(8).toString("hex")}`;
const CRON_SECRET = `cron-${randomBytes(8).toString("hex")}`;
const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
const FAM = `Prova/famiglia-${suffix}`;
const OTHER = `Prova/altra-${suffix}`;
const LS = ["ls.test"];
/** I numeri delle PR del modello (senza workspace): a caso, per non incontrare le righe di altre prove. */
const T0 = randomInt(800_000, 900_000);
const TITLE = `Titolo della PR ${suffix} con dati che non si salvano`;
const BODY = `Corpo della PR ${suffix} che non si legge`;
const AUTHOR = `persona-${suffix}`;
const ids = {
  org: randomUUID(),
  ws: randomUUID(),
  ws2: randomUUID(),
  template: randomUUID(),
  a: randomUUID(),
  b: randomUUID(),
  c: randomUUID(),
  d: randomUUID(),
  caseA: randomUUID(),
  caseB: randomUUID(),
  caseC: randomUUID(),
  caseD: randomUUID(),
  lead: randomUUID(),
  dev: randomUUID(),
  ext: randomUUID(),
  client: randomUUID(),
  manager: randomUUID(),
  lead2: randomUUID(),
};
const CODE = { a: "QB-0049", b: "QB-0050", c: "QB-0051", d: "QB-0049" };
type Person = "lead" | "dev" | "ext" | "client" | "manager" | "lead2";
const EMAIL: Record<Person, string> = {
  lead: `responsabile-${suffix}@ls.test`,
  dev: `sviluppo-${suffix}@ls.test`,
  ext: `da-fuori-${suffix}@esterni.test`,
  client: `cliente-${suffix}@cliente.test`,
  manager: `gestione-${suffix}@ls.test`,
  lead2: `responsabile-due-${suffix}@ls.test`,
};

let clock = Date.now() - 6 * 3_600_000;
/** L'ora di GitHub di ogni evento: sempre avanti, salvo quando la prova la sceglie (eventi fuori ordine). */
const tick = () => new Date((clock += 1000)).toISOString();
const afterQueue = () => ((globalThis as { __b5After?: (() => Promise<void>)[] }).__b5After ??= []);

function prPayload(over: {
  number: number;
  branch: string;
  repo?: string;
  headRepo?: string;
  state?: "open" | "closed";
  draft?: boolean;
  merged?: boolean;
  action?: string;
  labels?: string[];
  updatedAt?: string;
  base?: string;
}) {
  const repo = over.repo ?? FAM;
  const closed = over.state === "closed";
  const at = new Date().toISOString();
  return {
    action: over.action ?? "opened",
    repository: { full_name: repo, default_branch: "main" },
    sender: { login: AUTHOR },
    pull_request: {
      number: over.number,
      title: TITLE,
      body: BODY,
      state: over.state ?? "open",
      draft: over.draft === true,
      merged_at: closed && over.merged ? at : null,
      closed_at: closed ? at : null,
      created_at: new Date(Date.now() - 7 * 3_600_000).toISOString(),
      updated_at: over.updatedAt ?? tick(),
      user: { login: AUTHOR },
      author_association: "MEMBER",
      labels: (over.labels ?? []).map((name) => ({ name })),
      head: { ref: over.branch, repo: { full_name: over.headRepo ?? repo } },
      base: { ref: over.base ?? "main" },
    },
  };
}

async function send(event: string, payload: unknown, o: { id?: string; secret?: string; signature?: string | null } = {}): Promise<{ status: number; json: Row }> {
  const body = JSON.stringify(payload);
  const signature = o.signature === undefined ? `sha256=${createHmac("sha256", o.secret ?? SECRET).update(body).digest("hex")}` : o.signature;
  const headers: Record<string, string> = { "content-type": "application/json", "x-github-event": event, "x-github-delivery": o.id ?? randomUUID() };
  if (signature !== null) headers["x-hub-signature-256"] = signature;
  const response = await POST(new Request("http://127.0.0.1:53110/api/github/webhook", { method: "POST", headers, body }));
  const json = (await response.json()) as Row;
  // Gli invii del 8.1b dopo la risposta (le e-mail delle PR dei compiti): qui si buttano.
  afterQueue().splice(0);
  return { status: response.status, json };
}

const rowsOf = (repo: string, number: number) =>
  q(
    `SELECT kind, scope, workspace_id, use_case_id, repo, state, draft, recipe_key, opened_at, merged_at, closed_at, gh_updated_at, reminded_at
     FROM factory_improvements WHERE lower(repo) = lower($1) AND number = $2 ORDER BY workspace_id NULLS FIRST`,
    [repo, number],
  );
const rowIn = async (ws: string | null, repo: string, number: number) => (await rowsOf(repo, number)).find((r) => (r.workspace_id ?? null) === ws);
const bells = (ws: string) =>
  q(`SELECT recipient_user_id, use_case_id, read_at FROM use_case_notifications WHERE workspace_id = $1 AND kind = 'miglioramento' ORDER BY recipient_user_id, use_case_id`, [ws]);
const bellsCount = async () => Number((await q(`SELECT count(*)::int AS n FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]))[0].n);
const sorted = (...xs: string[]) => [...xs].sort();
const isoOf = (v: unknown) => (v instanceof Date ? v : new Date(String(v))).toISOString();

before(async () => {
  if (!enabled) return;
  const stub = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const stubs: Record<string, string> = {
    "next/server": stub("export function after(task) { (globalThis.__b5After ??= []).push(task); }"),
    "next/cache": stub("export function revalidatePath() {}\nexport function revalidateTag() {}\nexport function unstable_cache(fn) { return fn; }\nexport function unstable_noStore() {}"),
  };
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(stubs, specifier)) return { url: stubs[specifier], shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  process.env.UC_ENABLED = "true";
  process.env.UC_WORKSPACE_IDS = `${ids.ws},${ids.ws2}`;
  process.env.UC_LS_EMAIL_DOMAINS = "ls.test";
  process.env.GITHUB_WEBHOOK_SECRET = SECRET;
  process.env.CRON_SECRET = CRON_SECRET;
  delete process.env.VERCEL_ENV;

  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  await (await import("../../db/ensure-schema.ts")).ensureDbSchema();
  exec = (await import("../../db/uc-executor.ts")).ucExecutorForUrl(url!);
  fi = await import("../../db/queries/factory-improvements.ts");
  TEMPLATE = (await import("./line.ts")).AGENT_FACTORY_TEMPLATE_REPO;
  ({ POST } = (await import("../../../app/api/github/webhook/route.ts")) as { POST: Handler });
  ({ GET: CRON } = (await import("../../../app/api/cron/esercizio/route.ts")) as { GET: Handler });
  // Le PR del modello non hanno workspace: le righe rimaste da una prova finita male si tolgono, così la coda di Lateral
  // Space conta solo quelle di qui.
  await q(`DELETE FROM factory_improvements WHERE workspace_id IS NULL AND repo = $1`, [TEMPLATE]);

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova proposte', $2)`, [ids.org, `org-b5-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $3, 'Cliente di prova proposte'), ($2, $3, 'Secondo cliente di prova proposte')`, [ids.ws, ids.ws2, ids.org]);
  const people: [Person, string, string][] = [
    ["lead", ids.ws, "contributor"],
    ["dev", ids.ws, "contributor"],
    ["ext", ids.ws, "analyst"],
    ["client", ids.ws, "contributor"],
    ["manager", ids.ws, "transformation_lead"],
    ["lead2", ids.ws2, "contributor"],
  ];
  for (const [person, ws, role] of people) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [ids[person], EMAIL[person], `Prova ${person}`]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ws, ids[person], role]);
  }
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $4, 'Risposte ai preventivi', $5), ($2, $4, 'Ordini in arrivo', $6), ($3, $4, 'Fatture', $7)`, [
    ids.a,
    ids.b,
    ids.c,
    ids.ws,
    CODE.a,
    CODE.b,
    CODE.c,
  ]);
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, 'Preventivi del secondo cliente', $3)`, [ids.d, ids.ws2, CODE.d]);
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova proposte', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.proposte_${suffix}`, randomBytes(32).toString("hex")],
  );
  for (const [caseId, ws, uc, n] of [
    [ids.caseA, ids.ws, ids.a, 1],
    [ids.caseB, ids.ws, ids.b, 2],
    [ids.caseC, ids.ws, ids.c, 3],
    [ids.caseD, ids.ws2, ids.d, 4],
  ] as const) {
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova proposte', 'in_esercizio', now())`,
      [caseId, ws, ids.org, uc, ids.template, `MB-${SUFFIX}-${n}`],
    );
  }
  // A: il responsabile, chi costruisce da fuori (la riga osservatore e la concessione), il cliente. B: responsabile e
  // sviluppo. C: solo il responsabile, su un altro repository. D (il secondo cliente): il suo responsabile.
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead'), ($1, $3, 'osservatore'), ($1, $4, 'owner_cliente')`, [ids.caseA, ids.lead, ids.ext, ids.client]);
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead'), ($1, $3, 'ls_sviluppatore')`, [ids.caseB, ids.lead, ids.dev]);
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [ids.caseC, ids.lead]);
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [ids.caseD, ids.lead2]);
  await q(`INSERT INTO use_case_external_builders (workspace_id, user_id, use_case_id, added_by_user_id) VALUES ($1, $2, $3, $4)`, [ids.ws, ids.ext, ids.a, ids.manager]);
  await q(`INSERT INTO use_case_repos (use_case_id, workspace_id, repo, folder) VALUES ($1, $4, $5, 'casi/qb-0049'), ($2, $4, $5, 'casi/qb-0050'), ($3, $4, $6, 'casi/qb-0051')`, [
    ids.a,
    ids.b,
    ids.c,
    ids.ws,
    FAM,
    OTHER,
  ]);
  // Lo stesso repository di famiglia registrato anche nel secondo workspace (scritto in minuscolo).
  await q(`INSERT INTO use_case_repos (use_case_id, workspace_id, repo, folder) VALUES ($1, $2, $3, 'casi/qb-0049')`, [ids.d, ids.ws2, FAM.toLowerCase()]);
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM factory_improvements WHERE workspace_id IS NULL AND repo = $1 AND number BETWEEN $2 AND $3`, [TEMPLATE, T0, T0 + 50]);
  await q(`DELETE FROM use_case_github_deliveries WHERE repo = ANY($1::text[]) OR repo LIKE $2`, [[FAM, OTHER, TEMPLATE], `%${suffix}%`]);
  await q(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [[ids.ws, ids.ws2]]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ids.lead, ids.dev, ids.ext, ids.client, ids.manager, ids.lead2]]);
});

test("la firma: senza la firma giusta niente si legge e niente si scrive, nemmeno una proposta", opts, async () => {
  const payload = prPayload({ number: 11, branch: "migliora/famiglia/regole-prezzo" });
  assert.equal((await send("pull_request", payload, { secret: "altro-segreto" })).status, 401);
  assert.equal((await send("pull_request", payload, { signature: null })).status, 401);
  assert.equal((await send("pull_request", payload, { signature: `sha256=${"0".repeat(64)}` })).status, 401);
  assert.deepEqual(await rowsOf(FAM, 11), []);
  assert.equal(await bellsCount(), 0);
});

test("una PR `migliora/famiglia/…`: una riga per workspace del repository, senza persone; la campanella una volta a chi costruisce i casi della famiglia", opts, async () => {
  const id = randomUUID();
  const event = prPayload({ number: 11, branch: "migliora/famiglia/regole-prezzo", labels: ["miglioramento"] });
  const r = await send("pull_request", event, { id });
  assert.deepEqual([r.status, r.json.esito, r.json.motivo, r.json.miglioramento], [200, "ignorato", "ramo_senza_caso", "applicato"], "la 8.1b la ignora, B5 no");
  const rows = await rowsOf(FAM, 11);
  assert.deepEqual(
    rows.map((x) => [x.workspace_id, x.kind, x.scope, x.use_case_id, x.state, x.draft, x.recipe_key]),
    [
      [ids.ws, "miglioramento", "famiglia", null, "aperta", false, null],
      [ids.ws2, "miglioramento", "famiglia", null, "aperta", false, null],
    ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
  );
  const all = JSON.stringify(await q(`SELECT * FROM factory_improvements WHERE lower(repo) = lower($1)`, [FAM]));
  for (const secret of [TITLE, BODY, AUTHOR]) assert.ok(!all.includes(secret), "mai titolo, corpo, autore");
  // W: chi costruisce A o B (il responsabile una volta sola, sul primo caso; da fuori anche lui), mai il cliente né il
  // manager che non costruisce. Il secondo workspace: il suo responsabile.
  assert.deepEqual(
    (await bells(ids.ws)).map((b) => [b.recipient_user_id, b.use_case_id]),
    [
      [ids.lead, ids.a],
      [ids.dev, ids.b],
      [ids.ext, ids.a],
    ].sort((x, y) => x[0].localeCompare(y[0])),
  );
  assert.deepEqual((await bells(ids.ws2)).map((b) => b.recipient_user_id), [ids.lead2]);
  // La stessa consegna rimandata (la 8.1b dice «ripetuto», B5 la riapplica senza effetti), lo stesso corpo con un id nuovo,
  // poi un evento nuovo che non cambia lo stato: nessuna campanella in più, la riga com'era.
  await q(`UPDATE use_case_notifications SET read_at = now() WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
  const again = await send("pull_request", event, { id });
  assert.deepEqual([again.status, again.json.esito, again.json.miglioramento], [200, "ripetuto", "applicato"]);
  await send("pull_request", event);
  await send("pull_request", prPayload({ number: 11, branch: "migliora/famiglia/regole-prezzo", labels: ["miglioramento"], action: "synchronize" }));
  assert.equal(await bellsCount(), 4, "nessuna campanella in più");
  assert.ok((await bells(ids.ws)).every((b) => b.read_at !== null), "e nessuna torna da leggere");
  assert.deepEqual((await rowsOf(FAM, 11)).map((x) => [x.state, x.draft, x.scope]), [["aperta", false, "famiglia"], ["aperta", false, "famiglia"]]);
});

test("gli eventi vecchi non tornano indietro: chiusa resta chiusa, riaperta suona di nuovo, unita resta unita", opts, async () => {
  await q(`UPDATE use_case_notifications SET read_at = now() WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
  const t1 = tick();
  const t2 = tick();
  const t3 = tick();
  const t4 = tick();
  await send("pull_request", prPayload({ number: 11, branch: "migliora/famiglia/regole-prezzo", state: "closed", action: "closed", updatedAt: t2 }));
  assert.equal((await rowIn(ids.ws, FAM, 11))?.state, "chiusa");
  await send("pull_request", prPayload({ number: 11, branch: "migliora/famiglia/regole-prezzo", action: "synchronize", updatedAt: t1 }));
  assert.equal((await rowIn(ids.ws, FAM, 11))?.state, "chiusa", "un evento più vecchio non la riapre");
  assert.ok((await bells(ids.ws)).every((b) => b.read_at !== null), "e non suona");
  await send("pull_request", prPayload({ number: 11, branch: "migliora/famiglia/regole-prezzo", action: "reopened", updatedAt: t3 }));
  const reopened = await rowIn(ids.ws, FAM, 11);
  assert.deepEqual([reopened?.state, reopened?.closed_at], ["aperta", null]);
  assert.ok((await bells(ids.ws)).every((b) => b.read_at === null), "riaperta: di nuovo da leggere per chi costruisce");
  await send("pull_request", prPayload({ number: 11, branch: "migliora/famiglia/regole-prezzo", state: "closed", merged: true, action: "closed", updatedAt: t4 }));
  const merged = await rowIn(ids.ws, FAM, 11);
  assert.equal(merged?.state, "unita");
  assert.ok(merged?.merged_at && merged.closed_at);
  // Fuori ordine dopo l'unione: un «reopened» e un «closed» senza unire più vecchi non cambiano niente.
  await send("pull_request", prPayload({ number: 11, branch: "migliora/famiglia/regole-prezzo", action: "reopened", updatedAt: t3 }));
  await send("pull_request", prPayload({ number: 11, branch: "migliora/famiglia/regole-prezzo", state: "closed", action: "closed", updatedAt: t2 }));
  assert.deepEqual((await rowsOf(FAM, 11)).map((x) => x.state), ["unita", "unita"]);
});

test("(B6b) lo stesso repository scritto con altre maiuscole è la stessa PR: una riga per workspace, che segue l'evento", opts, async () => {
  try {
    await send("pull_request", prPayload({ number: 22, branch: "migliora/famiglia/maiuscole", draft: true }));
    assert.deepEqual((await rowsOf(FAM, 22)).map((x) => [x.repo, x.state]), [[FAM, "aperta"], [FAM, "aperta"]]);
    // GitHub dice il nome con altre maiuscole (il repository rinominato così): la riga è la stessa, non una nuova.
    const upper = await send("pull_request", prPayload({ number: 22, repo: FAM.toUpperCase(), headRepo: FAM.toUpperCase(), branch: "migliora/famiglia/maiuscole", state: "closed", action: "closed" }));
    assert.equal(upper.json.miglioramento, "applicato");
    assert.deepEqual((await rowsOf(FAM, 22)).map((x) => [x.workspace_id, x.state]), [
      [ids.ws, "chiusa"],
      [ids.ws2, "chiusa"],
    ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))));
  } finally {
    await q(`DELETE FROM factory_improvements WHERE lower(repo) = lower($1) AND number = 22`, [FAM]);
  }
});

test("una PR `migliora/<caso>/…`: l'ambito «caso» dove il caso è registrato; la campanella solo a chi costruisce quel caso", opts, async () => {
  await q(`DELETE FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
  const r = await send("pull_request", prPayload({ number: 12, branch: `migliora/${CODE.a.toLowerCase()}/istruzione-sconti`, labels: ["miglioramento"] }));
  assert.equal(r.json.miglioramento, "applicato");
  const inW = await rowIn(ids.ws, FAM, 12);
  const inW2 = await rowIn(ids.ws2, FAM, 12);
  assert.deepEqual([inW?.scope, inW?.use_case_id], ["caso", ids.a]);
  assert.deepEqual([inW2?.scope, inW2?.use_case_id], ["caso", ids.d], "nel secondo cliente il caso con lo stesso codice");
  assert.deepEqual((await bells(ids.ws)).map((b) => b.recipient_user_id), sorted(ids.lead, ids.ext), "non chi costruisce solo B, mai il cliente");
  assert.deepEqual((await bells(ids.ws2)).map((b) => b.recipient_user_id), [ids.lead2]);
});

test("una bozza non suona; quando è pronta sì", opts, async () => {
  await q(`DELETE FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
  await send("pull_request", prPayload({ number: 13, branch: "migliora/famiglia/rubrica", draft: true }));
  assert.deepEqual([(await rowIn(ids.ws, FAM, 13))?.draft, await bellsCount()], [true, 0]);
  await send("pull_request", prPayload({ number: 13, branch: "migliora/famiglia/rubrica", action: "ready_for_review" }));
  assert.equal((await rowIn(ids.ws, FAM, 13))?.draft, false);
  assert.deepEqual((await bells(ids.ws)).map((b) => b.recipient_user_id), sorted(ids.lead, ids.dev, ids.ext));
});

test("(B6b) «Solo questo use case» che costruisce il caso: nessuna riga `miglioramento`, né all'apertura né con l'avviso", opts, async () => {
  const solo = randomUUID();
  await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, 'Prova solo questo use case', now())`, [solo, `solo-${suffix}@esterni.test`]);
  await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, 'esterno_caso'::member_role)`, [ids.ws, solo]);
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'osservatore')`, [ids.caseA, solo]);
  await q(`INSERT INTO use_case_external_builders (workspace_id, user_id, use_case_id, added_by_user_id) VALUES ($1, $2, $3, $4)`, [ids.ws, solo, ids.a, ids.manager]);
  try {
    const builders = await import("../../db/queries/use-case-builders.ts");
    assert.equal(await builders.isExternalBuilderOfCase(exec, { caseId: ids.caseA, userId: solo, lsDomains: LS }), true, "costruisce il caso A adesso");
    await q(`DELETE FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
    await send("pull_request", prPayload({ number: 24, branch: `migliora/${CODE.a.toLowerCase()}/solo-questo`, labels: ["miglioramento"] }));
    assert.deepEqual((await bells(ids.ws)).map((b) => b.recipient_user_id), sorted(ids.lead, ids.ext), "chi costruisce A, anche da fuori; mai «Solo questo use case»");
    // L'avviso dei 5 giorni lavorativi: le stesse persone.
    await q(`UPDATE factory_improvements SET opened_at = now() - interval '14 days', gh_updated_at = now() - interval '14 days' WHERE workspace_id = $1 AND lower(repo) = lower($2) AND number = 24`, [ids.ws, FAM]);
    await q(`DELETE FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
    const rows = await import("../valore/rows.ts");
    const row = rows.improvementFromRow((await q(`SELECT ${rows.improvementColumns("f")} FROM factory_improvements f WHERE f.workspace_id = $1 AND lower(f.repo) = lower($2) AND f.number = 24`, [ids.ws, FAM]))[0])!;
    assert.equal(await fi.remindImprovement(exec, row, { lsDomains: LS, externalReady: true }, new Date()), 1);
    assert.deepEqual((await bells(ids.ws)).map((b) => b.recipient_user_id), sorted(ids.lead, ids.ext));
  } finally {
    await q(`DELETE FROM factory_improvements WHERE lower(repo) = lower($1) AND number = 24`, [FAM]);
    await q(`DELETE FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
    await q(`DELETE FROM use_case_external_builders WHERE user_id = $1`, [solo]);
    await q(`DELETE FROM uc_case_members WHERE user_id = $1`, [solo]);
    await q(`DELETE FROM workspace_memberships WHERE user_id = $1`, [solo]);
    await q(`DELETE FROM users WHERE id = $1`, [solo]);
  }
});

test("il modello: le proposte e le ricette nuove senza workspace, mai in campanella; una ricetta su una famiglia non c'è", opts, async () => {
  const before = await bellsCount();
  const model = await send("pull_request", prPayload({ number: T0, repo: TEMPLATE, branch: "migliora/modello/standard-giudici" }));
  assert.deepEqual([model.json.esito, model.json.miglioramento], ["ignorato", "applicato"]);
  const recipe = await send("pull_request", prPayload({ number: T0 + 1, repo: TEMPLATE, branch: "ricetta/cerca-e-scrivi", labels: ["ricetta"] }));
  assert.equal(recipe.json.miglioramento, "applicato");
  assert.deepEqual(
    (await rowsOf(TEMPLATE, T0)).map((x) => [x.workspace_id, x.kind, x.scope, x.use_case_id, x.recipe_key]),
    [[null, "miglioramento", "modello", null, null]],
  );
  assert.deepEqual((await rowsOf(TEMPLATE, T0 + 1)).map((x) => [x.workspace_id, x.kind, x.scope, x.recipe_key]), [[null, "ricetta", "modello", "cerca-e-scrivi"]]);
  assert.equal(await bellsCount(), before, "il modello solo nella coda");
  // Un'etichetta «ricetta» senza la chiave nel ramo non è una ricetta; `ricetta/…` su una famiglia nemmeno.
  assert.equal((await send("pull_request", prPayload({ number: T0 + 2, repo: TEMPLATE, branch: "nuova-ricetta", labels: ["ricetta"] }))).json.miglioramento, "ignorato");
  assert.equal((await send("pull_request", prPayload({ number: 21, branch: "ricetta/cerca-e-scrivi", labels: ["ricetta"] }))).json.miglioramento, "ignorato");
  assert.deepEqual([await rowsOf(TEMPLATE, T0 + 2), await rowsOf(FAM, 21)], [[], []]);
});

test("un fork, un repository di nessuno, un evento che non è una PR: niente", opts, async () => {
  const fork = await send("pull_request", prPayload({ number: 14, branch: "migliora/famiglia/da-fuori", headRepo: `Altri/famiglia-${suffix}` }));
  assert.deepEqual([fork.json.motivo, fork.json.miglioramento], ["fork", "ignorato"]);
  const stranger = await send("pull_request", prPayload({ number: 14, repo: `Prova/sconosciuto-${suffix}`, branch: "migliora/famiglia/x" }));
  assert.equal(stranger.json.miglioramento, "ignorato");
  const push = await send("push", { ref: "refs/heads/migliora/famiglia/x", repository: { full_name: FAM } });
  assert.equal(push.json.miglioramento, undefined, "solo le pull request");
  assert.deepEqual([await rowsOf(FAM, 14), await rowsOf(`Prova/sconosciuto-${suffix}`, 14)], [[], []]);
});

test("l'etichetta «miglioramento» su una PR di un compito: da lì è una proposta del caso; tolta, resta proposta e lo stato segue GitHub", opts, async () => {
  await q(`DELETE FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
  const branch = `${CODE.a.toLowerCase()}/t-1-ingresso`;
  const opened = await send("pull_request", prPayload({ number: 15, branch }));
  assert.equal(opened.json.miglioramento, "ignorato", "senza etichetta non è una proposta");
  assert.deepEqual(await rowsOf(FAM, 15), []);
  await send("pull_request", prPayload({ number: 15, branch, action: "labeled", labels: ["Miglioramento"] }));
  assert.deepEqual([(await rowIn(ids.ws, FAM, 15))?.scope, (await rowIn(ids.ws, FAM, 15))?.use_case_id], ["caso", ids.a]);
  assert.deepEqual((await bells(ids.ws)).map((b) => b.recipient_user_id), sorted(ids.lead, ids.ext));
  await send("pull_request", prPayload({ number: 15, branch, action: "unlabeled", labels: [] }));
  assert.equal((await rowIn(ids.ws, FAM, 15))?.state, "aperta", "l'etichetta tolta non la toglie");
  const closed = await send("pull_request", prPayload({ number: 15, branch, state: "closed", action: "closed", labels: [] }));
  assert.equal(closed.json.miglioramento, "applicato");
  assert.equal((await rowIn(ids.ws, FAM, 15))?.state, "chiusa", "gli eventi dopo aggiornano lo stato");
});

test("(B6b) un evento vecchio che arriva tardi non fa «aperta» una PR già chiusa: la riga nuova prende stato e date dalla PR della 8.1b, se è più nuova", opts, async () => {
  await q(`DELETE FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
  const branch = `${CODE.a.toLowerCase()}/t-3-in-ritardo`;
  const [t1, t2, t3] = [tick(), tick(), tick()];
  try {
    // Aperta senza etichetta (la 8.1b la scrive, B5 no); l'etichetta «miglioramento» a t2; chiusa a t3, l'etichetta già tolta.
    await send("pull_request", prPayload({ number: 23, branch, updatedAt: t1 }));
    await send("pull_request", prPayload({ number: 23, branch, state: "closed", action: "closed", updatedAt: t3 }));
    assert.deepEqual(await rowsOf(FAM, 23), [], "senza etichetta B5 non la scrive");
    const pr8 = await q(`SELECT state, gh_updated_at FROM use_case_pull_requests WHERE lower(repo) = lower($1) AND number = 23 ORDER BY workspace_id`, [FAM]);
    assert.deepEqual(pr8.map((r) => [r.state, isoOf(r.gh_updated_at)]), [["chiusa", t3], ["chiusa", t3]], "la 8.1b sa che è chiusa");
    // Poi arriva tardi la consegna di t2 (o la si rimanda da GitHub): con l'etichetta, ancora aperta.
    const late = await send("pull_request", prPayload({ number: 23, branch, action: "labeled", labels: ["miglioramento"], updatedAt: t2 }));
    assert.equal(late.json.miglioramento, "applicato");
    const rows = await rowsOf(FAM, 23);
    assert.deepEqual(
      rows.map((r) => [r.workspace_id, r.scope, r.use_case_id, r.state, r.closed_at !== null, isoOf(r.gh_updated_at)]),
      [
        [ids.ws, "caso", ids.a, "chiusa", true, t3],
        [ids.ws2, "caso", ids.d, "chiusa", true, t3],
      ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );
    assert.equal(await bellsCount(), 0, "nessuna campanella per una PR chiusa");
    // Una PR della 8.1b più vecchia dell'evento non conta: l'evento vale (riaperta a t4).
    const t4 = tick();
    await send("pull_request", prPayload({ number: 23, branch, action: "reopened", labels: ["miglioramento"], updatedAt: t4 }));
    assert.deepEqual((await rowsOf(FAM, 23)).map((r) => r.state), ["aperta", "aperta"]);
  } finally {
    await q(`DELETE FROM factory_improvements WHERE lower(repo) = lower($1) AND number = 23`, [FAM]);
    await q(`DELETE FROM use_case_pull_requests WHERE lower(repo) = lower($1) AND number = 23`, [FAM]);
    await q(`DELETE FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
  }
});

const casesOf = async (ws: string) =>
  (
    await q(
      `SELECT u.id AS use_case_id, c.id AS case_id, u.code, (SELECT r.repo FROM use_case_repos r WHERE r.use_case_id = u.id ORDER BY r.created_at LIMIT 1) AS repo
       FROM uc_cases c JOIN use_cases u ON u.id = c.portfolio_use_case_id WHERE c.workspace_id = $1 ORDER BY u.code`,
      [ws],
    )
  ).map((r) => ({ useCaseId: String(r.use_case_id), caseId: String(r.case_id), code: String(r.code), repo: r.repo ? String(r.repo) : null }));

test("la coda per chi guarda: il modello solo a Lateral Space; un caso a chi lo costruisce; la famiglia a chi costruisce un suo caso", opts, async () => {
  const now = new Date();
  const cases = await casesOf(ids.ws);
  const view = (isLateralSpace: boolean, builderOf: string[], userId: string) => fi.loadFactoryImprovements(exec, { workspaceId: ids.ws, userId, isLateralSpace, cases, builderOf: new Set(builderOf), now });
  const keys = async (v: ReturnType<typeof view>) => ((await v)?.items ?? []).map((i) => i.key);
  // Aperte e pronte in W: #12 (caso A), #13 (famiglia); #11 unita, #15 chiusa. Il modello: T0 e la ricetta T0+1. Prima la
  // ricetta, poi chi aspetta da più tempo (#12, #13 e T0 sono state aperte in quest'ordine).
  assert.deepEqual(await keys(view(true, [], ids.manager)), [`proposta:${TEMPLATE}#${T0 + 1}`, `proposta:${TEMPLATE}#${T0}`], "Lateral Space che non costruisce: il modello");
  assert.deepEqual(await keys(view(true, [ids.a, ids.b, ids.c], ids.lead)), [`proposta:${TEMPLATE}#${T0 + 1}`, `proposta:${FAM}#12`, `proposta:${FAM}#13`, `proposta:${TEMPLATE}#${T0}`]);
  assert.deepEqual(await keys(view(false, [ids.a], ids.ext)), [`proposta:${FAM}#12`, `proposta:${FAM}#13`], "da fuori: il suo caso e la famiglia, mai il modello");
  assert.deepEqual(await keys(view(true, [ids.b], ids.dev)), [`proposta:${TEMPLATE}#${T0 + 1}`, `proposta:${FAM}#13`, `proposta:${TEMPLATE}#${T0}`], "B: la famiglia, non il caso A");
  assert.equal(await view(false, [], ids.client), null, "il cliente: niente");
  assert.equal(await view(false, [ids.c], ids.lead), null, "C sta su un altro repository: niente da rivedere, niente vista (nemmeno i 90 giorni)");
  const full = (await view(true, [ids.a, ids.b], ids.lead))!;
  assert.deepEqual(full.items[0], { key: `proposta:${TEMPLATE}#${T0 + 1}`, text: `Ricetta nuova da approvare: «cerca-e-scrivi» (#${T0 + 1}).`, href: `https://github.com/${TEMPLATE}/pull/${T0 + 1}`, external: true });
  assert.equal(full.items[1].text, `Una proposta di miglioramento da rivedere: ${FAM} #12.`);
  // Un caso fuori da quelli della pagina non entra, anche se `builderOf` lo dice.
  assert.deepEqual(await keys(fi.loadFactoryImprovements(exec, { workspaceId: ids.ws, userId: ids.ext, isLateralSpace: false, cases: cases.filter((c) => c.useCaseId !== ids.a), builderOf: new Set([ids.a]), now })), []);
});

test("la percentuale: «Proposte degli ultimi 90 giorni: N, approvate M» sulle proposte che chi guarda vede (senza le ricette)", opts, async () => {
  const now = new Date();
  const cases = await casesOf(ids.ws);
  // Due proposte in più nel workspace: una unita 30 giorni fa (conta), una aperta 120 giorni fa e unita dopo (fuori).
  await q(
    `INSERT INTO factory_improvements (kind, scope, workspace_id, use_case_id, repo, number, state, opened_at, merged_at, closed_at, gh_updated_at)
     VALUES ('miglioramento', 'famiglia', $1, NULL, $2, 31, 'unita', now() - interval '30 days', now() - interval '28 days', now() - interval '28 days', now() - interval '28 days'),
            ('miglioramento', 'famiglia', $1, NULL, $2, 32, 'unita', now() - interval '120 days', now() - interval '100 days', now() - interval '100 days', now() - interval '100 days')`,
    [ids.ws, FAM],
  );
  const last = async (isLateralSpace: boolean, builderOf: string[]) => (await fi.loadFactoryImprovements(exec, { workspaceId: ids.ws, userId: ids.lead, isLateralSpace, cases, builderOf: new Set(builderOf), now }))?.last90;
  // W, visibili a chi costruisce A e B: #11 (unita), #12, #13, #15 (chiusa), #31 (unita) = 5, approvate 2. Il modello: T0.
  assert.deepEqual(await last(true, [ids.a, ids.b]), { proposed: 6, merged: 2 }, "con il modello (la ricetta no)");
  assert.deepEqual(await last(false, [ids.a]), { proposed: 5, merged: 2 }, "da fuori, il caso A e la famiglia");
  assert.deepEqual(await last(true, []), { proposed: 1, merged: 0 }, "Lateral Space che non costruisce: il modello");
  // Chi costruisce solo C: una proposta unita sul suo repository, niente di aperto. Niente da rivedere: nessuna vista, nemmeno
  // la riga dei 90 giorni (da sola, sotto «Da guardare» di B4, non direbbe niente da fare).
  await q(
    `INSERT INTO factory_improvements (kind, scope, workspace_id, use_case_id, repo, number, state, opened_at, merged_at, closed_at, gh_updated_at)
     VALUES ('miglioramento', 'famiglia', $1, NULL, $2, 33, 'unita', now() - interval '10 days', now() - interval '8 days', now() - interval '8 days', now() - interval '8 days')`,
    [ids.ws, OTHER],
  );
  assert.equal(await fi.loadFactoryImprovements(exec, { workspaceId: ids.ws, userId: ids.lead, isLateralSpace: false, cases, builderOf: new Set([ids.c]), now }), null);
});

test("(B6b) con tante proposte la più vecchia aperta resta in coda per prima, e i 90 giorni le contano tutte (un conto in SQL)", opts, async () => {
  const now = new Date();
  const cases = await casesOf(ids.ws);
  const view = async () => (await fi.loadFactoryImprovements(exec, { workspaceId: ids.ws, userId: ids.lead, isLateralSpace: false, cases, builderOf: new Set([ids.a, ids.b]), now }))!;
  const before = await view();
  try {
    // 520 proposte della famiglia unite in questi giorni, e una aperta da 80 giorni: più delle righe di una lettura sola.
    await q(
      `INSERT INTO factory_improvements (kind, scope, workspace_id, repo, number, state, opened_at, merged_at, closed_at, gh_updated_at)
       SELECT 'miglioramento', 'famiglia', $1, $2, 1000 + g, 'unita', now() - interval '2 days' + make_interval(secs => g), now() - interval '1 day', now() - interval '1 day', now() - interval '1 day'
       FROM generate_series(1, 520) g`,
      [ids.ws, FAM],
    );
    await q(
      `INSERT INTO factory_improvements (kind, scope, workspace_id, repo, number, state, opened_at, gh_updated_at)
       VALUES ('miglioramento', 'famiglia', $1, $2, 999, 'aperta', now() - interval '80 days', now() - interval '80 days')`,
      [ids.ws, FAM],
    );
    const after = await view();
    assert.equal(after.items[0]?.key, `proposta:${FAM}#999`, "chi aspetta da più tempo, per prima");
    assert.deepEqual(after.items.slice(1), before.items, "poi le altre, come prima");
    assert.deepEqual(after.last90, { proposed: before.last90!.proposed + 521, merged: before.last90!.merged + 520 });
  } finally {
    await q(`DELETE FROM factory_improvements WHERE workspace_id = $1 AND lower(repo) = lower($2) AND number BETWEEN 999 AND 1520`, [ids.ws, FAM]);
  }
});

test("l'avviso dei 5 giorni lavorativi: una volta sola, a chi costruisce i casi toccati; mai il modello, mai una bozza", opts, async () => {
  // Ferme da due settimane: #13 (famiglia, in W e nel secondo cliente) e il modello; #12 appena cambiata; una bozza ferma.
  await q(`UPDATE factory_improvements SET opened_at = now() - interval '14 days', gh_updated_at = now() - interval '14 days' WHERE lower(repo) = lower($1) AND number = 13`, [FAM]);
  await q(`UPDATE factory_improvements SET opened_at = now() - interval '14 days', gh_updated_at = now() WHERE lower(repo) = lower($1) AND number = 12`, [FAM]);
  await q(`UPDATE factory_improvements SET opened_at = now() - interval '14 days', gh_updated_at = now() - interval '14 days' WHERE workspace_id IS NULL AND repo = $1 AND number = $2`, [TEMPLATE, T0]);
  await send("pull_request", prPayload({ number: 16, branch: "migliora/famiglia/bozza-ferma", draft: true }));
  await q(`UPDATE factory_improvements SET opened_at = now() - interval '14 days', gh_updated_at = now() - interval '14 days' WHERE lower(repo) = lower($1) AND number = 16`, [FAM]);
  await q(`DELETE FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
  // Il giro guarda tutto il database: qui contano le righe di questa prova (altre, rimaste da una prova finita male, no).
  const reminded = async () =>
    (await q(`SELECT workspace_id, number FROM factory_improvements WHERE lower(repo) = ANY($1::text[]) AND reminded_at IS NOT NULL`, [[FAM.toLowerCase(), TEMPLATE.toLowerCase()]]))
      .map((r) => `${r.workspace_id === ids.ws ? "W" : r.workspace_id === ids.ws2 ? "W2" : "modello"}#${r.number}`)
      .sort();
  const first = await fi.runImprovementReminders(exec, new Date(), { lsDomains: LS });
  assert.ok(first.reminded >= 2 && first.errors === 0, JSON.stringify(first));
  assert.deepEqual(await reminded(), ["W#13", "W2#13"], "#13 in W e nel secondo cliente: non #12 (appena cambiata), non la bozza, non il modello");
  assert.deepEqual((await bells(ids.ws)).map((b) => b.recipient_user_id), sorted(ids.lead, ids.dev, ids.ext));
  assert.deepEqual((await bells(ids.ws2)).map((b) => b.recipient_user_id), [ids.lead2]);
  const count = await bellsCount();
  assert.deepEqual(await fi.runImprovementReminders(exec, new Date(), { lsDomains: LS }), { reminded: 0, errors: 0 }, "una volta sola");
  assert.equal(await bellsCount(), count);
  assert.deepEqual(await reminded(), ["W#13", "W2#13"]);
});

test("il cron di ogni giorno dell'esercizio manda gli avvisi e lo dice", opts, async () => {
  await send("pull_request", prPayload({ number: 17, branch: "migliora/famiglia/dal-cron" }));
  await q(`UPDATE factory_improvements SET opened_at = now() - interval '14 days', gh_updated_at = now() - interval '14 days' WHERE lower(repo) = lower($1) AND number = 17`, [FAM]);
  assert.equal((await CRON(new Request("http://127.0.0.1:53110/api/cron/esercizio"))).status, 401, "senza il segreto");
  const r = await CRON(new Request("http://127.0.0.1:53110/api/cron/esercizio", { headers: { authorization: `Bearer ${CRON_SECRET}` } }));
  const body = (await r.json()) as Row;
  assert.equal(r.status, 200);
  // Il giro guarda tutto il database: almeno le due righe di #17 (in W e nel secondo cliente), nessun errore.
  assert.ok(Number(body.improvementsReminded) >= 2 && body.improvementErrors === 0, JSON.stringify(body));
  assert.ok((await rowIn(ids.ws, FAM, 17))?.reminded_at);
  assert.ok((await rowIn(ids.ws2, FAM, 17))?.reminded_at);
});

test("(concorrenza) due giri del cron con la stessa lettura: l'avviso parte una volta; una proposta cambiata dopo la lettura non avvisa", opts, async () => {
  const rows = await import("../valore/rows.ts");
  const scope = { lsDomains: LS, externalReady: true };
  const read = async (number: number) => rows.improvementFromRow((await q(`SELECT ${rows.improvementColumns("f")} FROM factory_improvements f WHERE f.workspace_id = $1 AND lower(f.repo) = lower($2) AND f.number = $3`, [ids.ws, FAM, number]))[0])!;
  for (const number of [18, 19]) {
    await send("pull_request", prPayload({ number, branch: `migliora/famiglia/due-giri-${number}` }));
    await q(`UPDATE factory_improvements SET opened_at = now() - interval '14 days', gh_updated_at = now() - interval '14 days' WHERE lower(repo) = lower($1) AND number = $2`, [FAM, number]);
  }
  await q(`DELETE FROM use_case_notifications WHERE workspace_id = ANY($1::uuid[]) AND kind = 'miglioramento'`, [[ids.ws, ids.ws2]]);
  // Due giri leggono #18 prima che uno dei due la prenda: il primo avvisa, il secondo no.
  const seenByBoth = await read(18);
  assert.equal(seenByBoth.remindedAt, null);
  assert.equal(await fi.remindImprovement(exec, seenByBoth, scope, new Date()), 1);
  assert.equal(await fi.remindImprovement(exec, seenByBoth, scope, new Date()), 0, "già presa");
  assert.deepEqual((await bells(ids.ws)).map((b) => b.recipient_user_id), sorted(ids.lead, ids.dev, ids.ext));
  // #19 letta ferma, poi un evento nuovo da GitHub prima dell'avviso: non è più ferma.
  const seen = await read(19);
  await send("pull_request", prPayload({ number: 19, branch: "migliora/famiglia/due-giri-19", action: "synchronize" }));
  assert.equal(await fi.remindImprovement(exec, seen, scope, new Date()), 0, "cambiata dopo la lettura");
  assert.equal((await read(19)).remindedAt, null);
  await send("pull_request", prPayload({ number: 19, branch: "migliora/famiglia/due-giri-19", state: "closed", action: "closed" }));
  assert.equal(await fi.remindImprovement(exec, await read(19), scope, new Date()), 0, "chiusa");
});

test("«Da fare per te»: 37 fallimenti dello stesso giudice in 2 settimane a chi costruisce il caso; mai con una proposta del caso aperta", opts, async () => {
  const cases = (await casesOf(ids.ws)).map(({ useCaseId, caseId, code }) => ({ useCaseId, caseId, code }));
  const todos = (userId: string, builderOf: string[]) => fi.improvementTodos(exec, { workspaceId: ids.ws, userId, cases, builderOf: new Set(builderOf), lsDomains: LS, now: new Date() });
  const judge = (uc: string, n: number, name: string, passed: boolean, ago: string) =>
    q(
      `INSERT INTO use_case_judgments (workspace_id, use_case_id, run_ref, judge, passed, criterion, model, created_at)
       SELECT $1, $2, $3 || g, $4, $5, CASE WHEN $5 THEN NULL ELSE 'prezzo_listino' END, 'anthropic/claude-haiku-5-5', now() - $6::interval FROM generate_series(1, $7) g`,
      [ids.ws, uc, `run-${name}-${randomBytes(3).toString("hex")}-`, name, passed, ago, n],
    );
  await judge(ids.a, 37, "fonte_prezzo", false, "3 days");
  await judge(ids.a, 12, "lingua_cliente", false, "3 days");
  await judge(ids.a, 40, "fonte_prezzo", true, "3 days");
  await judge(ids.a, 30, "fonte_prezzo", false, "20 days");
  await judge(ids.b, 19, "fonte_prezzo", false, "2 days");
  // #12, la proposta del caso A, è ancora aperta: la skill è già stata lanciata.
  assert.deepEqual(await todos(ids.lead, [ids.a, ids.b]), [], "una proposta del caso aperta: niente");
  await send("pull_request", prPayload({ number: 12, branch: `migliora/${CODE.a.toLowerCase()}/istruzione-sconti`, state: "closed", merged: true, action: "closed" }));
  assert.deepEqual(await todos(ids.lead, [ids.a, ids.b]), [], "i fallimenti di prima dell'unione non contano più");
  // I fallimenti di dopo l'unione: 1 ms dopo l'unione di #12, non `now()`. La lettura li prende fino al `now` di chi chiama,
  // un istante di JavaScript al millisecondo: con `now()` (al microsecondo) una lettura nello stesso millisecondo li lasciava
  // fuori, e la prova falliva a caso.
  await q(
    `UPDATE use_case_judgments SET created_at = (SELECT max(coalesce(f.merged_at, f.closed_at)) FROM factory_improvements f WHERE f.workspace_id = $1 AND f.use_case_id = $2) + interval '1 millisecond'
     WHERE workspace_id = $1 AND use_case_id = $2 AND judge = 'fonte_prezzo' AND NOT passed AND created_at > now() - interval '14 days'`,
    [ids.ws, ids.a],
  );
  const caseA = cases.find((c) => c.useCaseId === ids.a)!;
  assert.deepEqual(await todos(ids.lead, [ids.a, ids.b]), [
    {
      kind: "valore_migliora",
      useCaseId: ids.a,
      text: "37 fallimenti dello stesso giudice in 2 settimane: lancia /agent-factory:migliora.",
      button: "Lancia «migliora»",
      href: `/dashboard/${ids.ws}/casi-duso/${caseA.caseId}/costruzione#esercizio`,
      count: 37,
    },
  ]);
  assert.deepEqual(await todos(ids.ext, [ids.a]), await todos(ids.lead, [ids.a]), "anche da fuori");
  assert.deepEqual(await todos(ids.dev, [ids.b]), [], "B: 19, sotto la soglia");
  assert.deepEqual(await todos(ids.client, []), [], "il cliente non costruisce");

  // (S5, dopo la 1.14.0) Una proposta del caso in bozza non conta, come per la campanella e la coda: aperta non nasconde la
  // voce (anche dimenticata), chiusa non azzera i fallimenti. Pronta sì: è una proposta.
  // Numeri che nessun'altra prova usa (il #31 è una proposta unita della percentuale).
  const [DRAFT_PR, READY_PR] = [7101, 7102];
  const shown = await todos(ids.lead, [ids.a]);
  assert.equal(shown.length, 1);
  const draftBranch = `migliora/${CODE.a.toLowerCase()}/bozza-dimenticata`;
  await send("pull_request", prPayload({ number: DRAFT_PR, branch: draftBranch, draft: true }));
  assert.deepEqual([(await rowIn(ids.ws, FAM, DRAFT_PR))?.draft, (await rowIn(ids.ws, FAM, DRAFT_PR))?.scope], [true, "caso"]);
  assert.deepEqual(await todos(ids.lead, [ids.a]), shown, "una bozza aperta: la voce resta");
  await send("pull_request", prPayload({ number: DRAFT_PR, branch: draftBranch, action: "ready_for_review" }));
  assert.deepEqual(await todos(ids.lead, [ids.a]), [], "pronta: è una proposta aperta, la voce sparisce");
  await send("pull_request", prPayload({ number: DRAFT_PR, branch: draftBranch, draft: true, action: "converted_to_draft" }));
  assert.deepEqual(await todos(ids.lead, [ids.a]), shown, "di nuovo in bozza: la voce torna");
  await send("pull_request", prPayload({ number: DRAFT_PR, branch: draftBranch, draft: true, state: "closed", action: "closed" }));
  assert.equal((await rowIn(ids.ws, FAM, DRAFT_PR))?.state, "chiusa");
  assert.deepEqual(await todos(ids.lead, [ids.a]), shown, "chiusa in bozza: i fallimenti di prima contano ancora");
  // Una proposta pronta sì, aperta e poi chiusa: da lì contano solo i fallimenti di dopo.
  const readyBranch = `migliora/${CODE.a.toLowerCase()}/pronta`;
  await send("pull_request", prPayload({ number: READY_PR, branch: readyBranch }));
  assert.deepEqual(await todos(ids.lead, [ids.a]), [], "pronta e aperta: la voce sparisce");
  await send("pull_request", prPayload({ number: READY_PR, branch: readyBranch, state: "closed", action: "closed" }));
  assert.deepEqual(await todos(ids.lead, [ids.a]), [], "chiusa pronta: i fallimenti di prima non contano più");
});

test("la 0046 non pronta: le PR che sembrano proposte dicono «riprova» (503), le altre passano come prima", opts, async () => {
  // Un esecutore che non risponde alla sonda: la 0046 per lui non c'è.
  const down: import("../../db/uc-executor.ts").UcExecutor = {
    batch: async () => {
      throw new Error("database giù");
    },
  };
  const shaped = await fi.applyImprovementEvent(down, { event: "pull_request", payload: prPayload({ number: 41, branch: "migliora/famiglia/x" }), lsDomains: LS });
  assert.deepEqual(shaped, { esito: "non_disponibile", useCaseIds: [] });
  const plain = await fi.applyImprovementEvent(down, { event: "pull_request", payload: prPayload({ number: 41, branch: `${CODE.a.toLowerCase()}/t-2` }), lsDomains: LS });
  assert.deepEqual(plain, { esito: "ignorato", useCaseIds: [] });
  assert.equal(await fi.loadFactoryImprovements(down, { workspaceId: ids.ws, userId: ids.lead, isLateralSpace: true, cases: [], builderOf: new Set(), now: new Date() }), null);
  assert.deepEqual(await fi.runImprovementReminders(down, new Date()), { reminded: 0, errors: 0 });
});
