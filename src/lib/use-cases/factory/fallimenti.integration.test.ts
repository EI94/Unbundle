import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import * as nodeModule from "node:module";
/** `module.registerHooks` di Node 24 (i tipi di @types/node del progetto non lo hanno ancora). */
type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: object, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

// B5: `GET /api/cli/esercizio?caso=&fallimenti=N` sul database del pacchetto (rilascio 8.3b; RILASCIO-8.3-SPEC.md §2.7; il
// contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5 e §6 scelta 16): i conteggi degli ultimi N giorni per la skill
// `/agent-factory:migliora`, solo a chi costruisce il caso (anche da fuori), solo conteggi e codici (mai la domanda di un
// giudice, mai una persona); i giudici critici dalle impostazioni di main; le evals di main per gruppo; il suggerimento,
// che tace con una proposta del caso aperta. Senza `fallimenti` la risposta della 8.3a, uguale byte per byte.
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1).
//   Dati sintetici, creati e cancellati qui. I token della CLI non si stampano mai.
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
let auth: typeof import("../../db/queries/use-case-cli-auth.ts");
let GET: Handler;

const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
const ORIGIN = "http://127.0.0.1:53151";
const REPO = `Prova/fallimenti-${suffix}`;
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const QUESTION = `Il prezzo ha la sua fonte ${suffix}?`;
const ids = { org: randomUUID(), ws: randomUUID(), template: randomUUID(), uc: randomUUID(), dossier: randomUUID(), lead: randomUUID(), ext: randomUUID(), client: randomUUID(), manager: randomUUID() };
const CODE = "QF-0049";
type Person = "lead" | "ext" | "client" | "manager";
const EMAIL: Record<Person, string> = {
  lead: `responsabile-${suffix}@ls.test`,
  ext: `da-fuori-${suffix}@esterni.test`,
  client: `cliente-${suffix}@cliente.test`,
  manager: `gestione-${suffix}@ls.test`,
};
const NAME: Record<Person, string> = { lead: "Luca Guida", ext: "Elio Esterno", client: "Carla Cliente", manager: "Marta Gestione" };
const tokens: Partial<Record<Person, string>> = {};

async function get(person: Person, query: string): Promise<{ status: number; json: Row; text: string }> {
  const response = await GET(new Request(`${ORIGIN}/api/cli/esercizio?${query}`, { headers: { authorization: `Bearer ${tokens[person]!}` } }));
  const text = await response.text();
  for (const p of Object.keys(NAME) as Person[]) assert.ok(!text.includes(NAME[p]) && !text.includes(EMAIL[p]), "nessuna persona nella risposta");
  return { status: response.status, json: text ? (JSON.parse(text) as Row) : {}, text };
}
const codeOf = (r: { json: Row }) => (r.json.errore as Row | undefined)?.codice;

async function tokenFor(person: Person): Promise<string> {
  const started = await auth.startCliLogin(exec, { clientLabel: `CLI di prova fallimenti ${suffix}` });
  const decided = await auth.decideCliLogin(exec, { userCode: started.userCode, userId: ids[person], workspaceId: ids.ws, confirm: true });
  assert.ok(decided.ok);
  const delivered = await auth.deliverCliLogin(exec, started.deviceCode);
  assert.equal(delivered.status, "consegnato");
  return (delivered as { token: string }).token;
}

before(async () => {
  if (!enabled) return;
  const stub = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const stubs: Record<string, string> = {
    "next/cache": stub("export function revalidatePath() {}\nexport function revalidateTag() {}\nexport function unstable_cache(fn) { return fn; }\nexport function unstable_noStore() {}"),
    "next/server": stub("export function after(task) { (globalThis.__b5CliAfter ??= []).push(task); }"),
  };
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(stubs, specifier)) return { url: stubs[specifier], shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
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
  auth = await import("../../db/queries/use-case-cli-auth.ts");
  ({ GET } = (await import("../../../app/api/cli/esercizio/route.ts")) as unknown as { GET: Handler });

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova fallimenti', $2)`, [ids.org, `org-fallimenti-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Cliente di prova fallimenti')`, [ids.ws, ids.org]);
  for (const [person, role] of [["lead", "contributor"], ["ext", "analyst"], ["client", "contributor"], ["manager", "transformation_lead"]] as const) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [ids[person], EMAIL[person], NAME[person]]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, ids[person], role]);
  }
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, 'Risposte ai preventivi', $3)`, [ids.uc, ids.ws, CODE]);
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova fallimenti', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.fallimenti_${suffix}`, randomBytes(32).toString("hex")],
  );
  await q(
    `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Risposte ai preventivi', 'in_esercizio', now())`,
    [ids.dossier, ids.ws, ids.org, ids.uc, ids.template, `MF-${SUFFIX}`],
  );
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead'), ($1, $3, 'osservatore'), ($1, $4, 'owner_cliente')`, [ids.dossier, ids.lead, ids.ext, ids.client]);
  await q(`INSERT INTO use_case_external_builders (workspace_id, user_id, use_case_id, added_by_user_id) VALUES ($1, $2, $3, $4)`, [ids.ws, ids.ext, ids.uc, ids.manager]);
  await q(`INSERT INTO use_case_repos (use_case_id, workspace_id, repo, folder) VALUES ($1, $2, $3, 'casi/qf-0049')`, [ids.uc, ids.ws, REPO]);
  const { SUBPROCESSORS_VERSION } = await import("../../uc/legal/subprocessors.ts");
  await q(`INSERT INTO uc_subprocessor_acks (workspace_id, list_version, statement_text, declared_by_user_id, declared_by_role) VALUES ($1::uuid, $2, 'Autorizzazione di prova', $3::uuid, 'function_lead')`, [
    ids.ws,
    SUBPROCESSORS_VERSION,
    ids.client,
  ]);

  // Le esecuzioni: negli ultimi 30 giorni 40 (30 fatte, 5 in errore, 5 a una persona), con gli esiti di 29 e le regole
  // scattate in 3; più vecchie 10, che non contano. Di queste, negli ultimi 7 giorni 8.
  const runs = (n: number, outcome: string, ago: string, human: string | null, rules: number | null) =>
    q(
      `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, occurred_at, human_outcome, human_outcome_at, rules_fired)
       SELECT $1, $2, $3, 900, now() - $4::interval - make_interval(mins => g), $5::text, CASE WHEN $5::text IS NULL THEN NULL ELSE now() END, $6 FROM generate_series(1, $7) g`,
      [ids.ws, ids.uc, outcome, ago, human, rules, n],
    );
  await runs(20, "fatto", "10 days", "accettata", null);
  await runs(6, "fatto", "10 days", "corretta", null);
  await runs(2, "fatto", "10 days", "rifiutata", 2);
  await runs(1, "fatto", "10 days", "diversa", 1);
  await runs(1, "fatto", "2 days", null, 3);
  await runs(5, "errore", "2 days", null, null);
  await runs(5, "passato_a_una_persona", "2 days", null, null);
  await runs(10, "errore", "40 days", null, null);
  // I giudizi: fonte_prezzo 25 bocciati (20 prezzo_listino, 5 valuta) e 10 passati, lingua_cliente 2 bocciati e 8 passati;
  // un bocciato di 40 giorni fa non conta.
  const judge = (n: number, name: string, passed: boolean, criterion: string | null, ago: string) =>
    q(
      `INSERT INTO use_case_judgments (workspace_id, use_case_id, run_ref, judge, passed, criterion, model, created_at)
       SELECT $1, $2, $3 || g, $4, $5, $6, 'anthropic/claude-haiku-5-5', now() - $7::interval FROM generate_series(1, $8) g`,
      [ids.ws, ids.uc, `run-${name}-${randomBytes(3).toString("hex")}-`, name, passed, criterion, ago, n],
    );
  await judge(20, "fonte_prezzo", false, "prezzo_listino", "3 days");
  await judge(5, "fonte_prezzo", false, "valuta", "3 days");
  await judge(10, "fonte_prezzo", true, null, "3 days");
  await judge(2, "lingua_cliente", false, null, "3 days");
  await judge(8, "lingua_cliente", true, null, "3 days");
  await judge(1, "fonte_prezzo", false, "valuta", "40 days");
  // Le impostazioni di main (con il segno «da main»): fonte_prezzo è critico. La domanda non esce mai.
  await q(
    `INSERT INTO use_case_agent_settings (use_case_id, workspace_id, commit_sha, source, step_thresholds, judges)
     VALUES ($1, $2, $3, 'ci', $4::jsonb, $5::jsonb)`,
    [
      ids.uc,
      ids.ws,
      SHA,
      JSON.stringify({ _da_main: { commit: SHA, repository: REPO, repositoryId: "1", ref: "refs/heads/main", run: null, attempt: null, keyId: randomUUID(), at: new Date().toISOString() } }),
      JSON.stringify([
        { key: "fonte_prezzo", question: QUESTION, threshold: 0.95, critical: true, wholeOutput: false },
        { key: "lingua_cliente", question: "La lingua è quella del cliente?", threshold: 0.9, critical: false, wholeOutput: false },
      ]),
    ],
  );
  // Gli allarmi: «Errori in aumento» aperto (3 volte), «Un giudice trova più errori» chiuso 5 giorni fa, uno di 60 giorni fa.
  await q(
    `INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, judge, status, opened_at, last_seen_at, closed_at, closed_how, occurrences)
     VALUES ($1, $2, 'errori', 'critico', NULL, 'aperto', now() - interval '3 days', now() - interval '1 day', NULL, NULL, 3),
            ($1, $2, 'giudice', 'da_guardare', 'fonte_prezzo', 'chiuso', now() - interval '8 days', now() - interval '5 days', now() - interval '5 days', 'rientrato', 1),
            ($1, $2, 'lentezza', 'da_guardare', NULL, 'chiuso', now() - interval '70 days', now() - interval '60 days', now() - interval '60 days', 'rientrato', 2)`,
    [ids.ws, ids.uc],
  );
  // Le evals di main: «avversari» sotto la soglia.
  const run = randomUUID();
  await q(
    `INSERT INTO use_case_eval_runs (id, use_case_id, workspace_id, kind, level, branch, commit_sha, models, cases_total, created_at)
     VALUES ($1, $2, $3, 'evals', 'pull_request', 'main', $4, '{"lettura": "anthropic/claude-haiku-5-5"}'::jsonb, 20, now() - interval '1 day')`,
    [run, ids.uc, ids.ws, SHA],
  );
  await q(
    `INSERT INTO use_case_eval_results (run_id, use_case_id, workspace_id, model, current, quality, passed, total, thresholds_met, groups)
     VALUES ($1, $2, $3, 'anthropic/claude-haiku-5-5', true, 0.9, 18, 20, false, $4::jsonb)`,
    [run, ids.uc, ids.ws, JSON.stringify({ regole: { passati: 10, totali: 10, soglia: 1, ok: true }, avversari: { passati: 8, totali: 10, soglia: 1, ok: false } })],
  );
  for (const person of ["lead", "ext", "client"] as const) tokens[person] = await tokenFor(person);
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM use_case_cli_logins WHERE client_label LIKE $1`, [`%${suffix}%`]);
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ids.lead, ids.ext, ids.client, ids.manager]]);
});

test("`fallimenti=30` a chi costruisce il caso: solo conteggi e codici degli ultimi 30 giorni, i critici da main, le evals per gruppo, il suggerimento", opts, async () => {
  const r = await get("lead", `caso=${CODE}&fallimenti=30`);
  assert.equal(r.status, 200, r.text);
  const { testo, dal, al, ...rest } = r.json;
  assert.match(String(dal), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(String(al), /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(rest, {
    caso: CODE,
    giorni: 30,
    esecuzioni: { totale: 40, errori: 5, aUnaPersona: 5 },
    esiti: { totale: 29, corrette: 6, rifiutate: 2, diverse: 1 },
    giudici: [
      {
        giudice: "fonte_prezzo",
        giudizi: 35,
        bocciati: 25,
        critico: true,
        criteri: [
          { criterio: "prezzo_listino", bocciati: 20 },
          { criterio: "valuta", bocciati: 5 },
        ],
      },
      { giudice: "lingua_cliente", giudizi: 10, bocciati: 2, critico: false, criteri: [] },
    ],
    regole: { esecuzioni: 4, scattate: 8 },
    allarmi: [
      { tipo: "errori", gravita: "critico", giudice: null, aperto: true, volte: 3 },
      { tipo: "giudice", gravita: "da_guardare", giudice: "fonte_prezzo", aperto: false, volte: 1 },
    ],
    evals: {
      commit: SHA,
      gruppi: [
        { gruppo: "avversari", qualita: 0.8, soglia: 1, sotto: true },
        { gruppo: "regole", qualita: 1, soglia: 1, sotto: false },
      ],
    },
    suggerimento: { giudice: "fonte_prezzo", bocciati: 25, giorni: 14, testo: "25 fallimenti dello stesso giudice in 2 settimane: lancia /agent-factory:migliora." },
  });
  assert.ok(String(testo).startsWith(`${CODE} · i fallimenti degli ultimi 30 giorni`), String(testo));
  assert.ok(String(testo).includes("Giudice fonte_prezzo (critico): 25 bocciati su 35 · prezzo_listino 20 · valuta 5"), String(testo));
  assert.ok(!r.text.includes(QUESTION) && !r.text.includes("La lingua è quella del cliente?"), "mai la domanda di un giudice");
  // Chi costruisce da fuori legge gli stessi numeri.
  const ext = await get("ext", `caso=${CODE}&fallimenti=30`);
  assert.deepEqual([ext.status, ext.json.esecuzioni, ext.json.giudici], [200, r.json.esecuzioni, r.json.giudici]);
});

test("i giorni: senza numero 30, `fallimenti=7` conta solo l'ultima settimana; solo 7, 30 o 90, il resto è un errore", opts, async () => {
  assert.equal((await get("lead", `caso=${CODE}&fallimenti=`)).json.giorni, 30);
  assert.equal((await get("lead", `caso=${CODE}&fallimenti`)).json.giorni, 30);
  const week = await get("lead", `caso=${CODE}&fallimenti=7`);
  assert.deepEqual([week.json.giorni, week.json.esecuzioni, (week.json.regole as Row).scattate], [7, { totale: 11, errori: 5, aUnaPersona: 5 }, 3]);
  // (B6b) Nell'ultima settimana nessun esito delle persone: sotto i 20 `esiti` è null, e il testo dice perché (come la 8.3a).
  assert.equal(week.json.esiti, null);
  assert.ok(String(week.json.testo).includes("\nEsiti delle persone: si dicono da 20 in su (misura l'agente, non chi lo usa).\n"), String(week.json.testo));
  assert.equal((await get("lead", `caso=${CODE}&fallimenti=90`)).json.giorni, 90);
  for (const bad of ["0", "1", "14", "60", "91", "abc", "-3", "7.5"]) {
    const r = await get("lead", `caso=${CODE}&fallimenti=${bad}`);
    assert.deepEqual([r.status, codeOf(r)], [400, "fallimenti"], bad);
  }
});

test("solo a chi costruisce il caso: al cliente 403, anche se legge «Esercizio»", opts, async () => {
  const client = await get("client", `caso=${CODE}&fallimenti=30`);
  assert.deepEqual([client.status, codeOf(client)], [403, "permesso_negato"]);
  assert.equal((await get("client", `caso=${CODE}`)).status, 200, "«Esercizio» lo legge come nella 8.3a");
  assert.equal((await get("client", `caso=QF-9999&fallimenti=30`)).status, 404, "un caso che non c'è");
});

test("con una proposta del caso aperta il suggerimento tace (la skill è già stata lanciata)", opts, async () => {
  await q(`INSERT INTO factory_improvements (kind, scope, workspace_id, use_case_id, repo, number, state, opened_at, gh_updated_at) VALUES ('miglioramento', 'caso', $1, $2, $3, 7, 'aperta', now(), now())`, [
    ids.ws,
    ids.uc,
    REPO,
  ]);
  try {
    const r = await get("lead", `caso=${CODE}&fallimenti=30`);
    assert.equal(r.json.suggerimento, null);
    assert.equal((r.json.giudici as Row[])[0].bocciati, 25, "i conteggi restano");
  } finally {
    await q(`DELETE FROM factory_improvements WHERE workspace_id = $1`, [ids.ws]);
  }
});

test("le impostazioni senza il segno «da main» non si leggono: nessun giudice è critico (come «Esercizio»)", opts, async () => {
  const [saved] = await q(`SELECT step_thresholds FROM use_case_agent_settings WHERE use_case_id = $1`, [ids.uc]);
  await q(`UPDATE use_case_agent_settings SET step_thresholds = '{}'::jsonb WHERE use_case_id = $1`, [ids.uc]);
  try {
    const r = await get("lead", `caso=${CODE}&fallimenti=30`);
    assert.deepEqual((r.json.giudici as Row[]).map((j) => [j.giudice, j.critico]), [["fonte_prezzo", false], ["lingua_cliente", false]]);
  } finally {
    await q(`UPDATE use_case_agent_settings SET step_thresholds = $2::jsonb WHERE use_case_id = $1`, [ids.uc, JSON.stringify(saved.step_thresholds)]);
  }
});

test("senza `fallimenti` la risposta della 8.3a, uguale byte per byte", opts, async () => {
  const ex = await import("../../db/queries/use-case-esercizio.ts");
  const keys = await import("../../db/queries/use-case-agent-keys.ts");
  const { exerciseCliPayload } = await import("../esercizio/cli.ts");
  const target = { workspaceId: ids.ws, useCaseId: ids.uc };
  const r = await get("lead", `caso=${CODE}`);
  assert.equal(r.status, 200);
  const read = await ex.readExercise(exec, target, { roles: ["ls_lead"], readOnly: false });
  assert.ok(read);
  assert.equal(r.text, JSON.stringify(exerciseCliPayload(CODE, read, await keys.loadAgentKeyRows(exec, target), new Date())));
  assert.equal(r.json.giorni, undefined);
});
