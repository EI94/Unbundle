import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

// `use-case-admin esercizio-gradino` (rilascio 8.3a, per il modello 1.9.0: RILASCIO-8.3a-CONTRATTO.md §9, RUNBOOK §10.29),
// sul database del pacchetto, come lo lancia l'operatore: il gradino di partenza di un caso che lavora già al gradino 1 o 2
// di agent.yaml. Ogni punto di partenza: nessuna riga dello stato; una riga nata da una sintesi, da un battito, da una
// lettura dello stato, da «Ferma» (tutte al gradino 0, con la versione di adesso). Poi lo stato che legge l'agente dice il
// gradino scritto; rilanciato, «niente da cambiare»; un caso già salito o sceso si ferma con lo stato di adesso. Solo con il
// dossier prima del collaudo (da «In prova» il primo gradino firma il G3), ricontrollato dopo il lock; chi scrive è di
// Lateral Space.
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1). Dati sintetici,
//   creati e cancellati qui.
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
let agent: typeof import("../../db/queries/use-case-esercizio-agent.ts");
let ex: typeof import("../../db/queries/use-case-esercizio.ts");
let inputs: typeof import("../esercizio/inputs.ts");
let seed: typeof import("../../db/queries/use-case-esercizio-seed.ts");

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const parsedUrl = enabled ? new URL(url!) : null;
const port = parsedUrl?.port ?? "";
const packageDb = parsedUrl?.pathname.slice(1) ?? "";
const suffix = randomBytes(3).toString("hex");
const LS = ["ls.test"];
const LEAD_EMAIL = `responsabile-gradino-${suffix}@ls.test`;
const REASON = "Al gradino 2 in agent.yaml dal modello 1.6.0";
const ids = { org: randomUUID(), ws: randomUUID(), template: randomUUID(), lead: randomUUID(), client: randomUUID(), unverified: randomUUID(), noDossier: randomUUID() };
const CLIENT_EMAIL = `cliente-gradino-${suffix}@cliente.test`;
const UNVERIFIED_EMAIL = `non-verificato-gradino-${suffix}@ls.test`;
/** Un caso per punto di partenza: lo use case, il dossier «In prova», una chiave dell'agente (solo l'impronta). */
const CASES = {
  vuoto: { code: "XX-0071", uc: randomUUID(), dossier: randomUUID(), key: randomUUID() },
  sintesi: { code: "XX-0072", uc: randomUUID(), dossier: randomUUID(), key: randomUUID() },
  battito: { code: "XX-0073", uc: randomUUID(), dossier: randomUUID(), key: randomUUID() },
  lettura: { code: "XX-0074", uc: randomUUID(), dossier: randomUUID(), key: randomUUID() },
  fermo: { code: "XX-0075", uc: randomUUID(), dossier: randomUUID(), key: randomUUID() },
  salito: { code: "XX-0076", uc: randomUUID(), dossier: randomUUID(), key: randomUUID() },
  inProva: { code: "XX-0077", uc: randomUUID(), dossier: randomUUID(), key: randomUUID() },
  corsa: { code: "XX-0078", uc: randomUUID(), dossier: randomUUID(), key: randomUUID() },
} as const;
type CaseKey = keyof typeof CASES;

function runAdmin(args: string[]): { status: number; docs: Row[]; last: Row; stdout: string } {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/private/tmp",
    UC_TEST_DATABASE_URL: url!,
    UC_TEST_PG_PORT: port,
    UC_TEST_PG_DB: packageDb,
    USE_CASE_ADMIN_DATABASE_URL: url!,
    UC_LS_EMAIL_DOMAINS: "ls.test",
    // Lo script non legge mai DATABASE_URL: qui punta a un database che non c'è.
    DATABASE_URL: `postgresql://uc_test@127.0.0.1:${port}/hub_trappola_gradino`,
  };
  const result = spawnSync(process.execPath, ["--no-warnings", "--require", "./scripts/uc-test/local-neon.cjs", "scripts/use-case-admin.ts", "esercizio-gradino", ...args], {
    cwd: ROOT,
    env: env as unknown as NodeJS.ProcessEnv,
    encoding: "utf8",
    timeout: 120_000,
  });
  const docs = result.stdout
    .split(/^\}$/m)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => JSON.parse(`${chunk}\n}`) as Row);
  // Mai persone nell'uscita.
  for (const who of [LEAD_EMAIL, CLIENT_EMAIL, UNVERIFIED_EMAIL, ids.lead, ids.client, ids.unverified]) assert.ok(!result.stdout.includes(who), "mai chi");
  return { status: result.status ?? -1, docs, last: docs.at(-1) ?? {}, stdout: result.stdout };
}

const confirm = () => ["--apply", "--confirm-authorized", "--confirm-database", `127.0.0.1:${port}/${packageDb}`, "--environment", "local"];
const base = (key: CaseKey, to: "1" | "2") => ["--workspace", ids.ws, "--case", CASES[key].code, "--to", to, "--reason", REASON];
const apply = (key: CaseKey, to: "1" | "2") => runAdmin([...base(key, to), "--actor", ids.lead, ...confirm()]);
const principal = (key: CaseKey) => ({ keyId: CASES[key].key, workspaceId: ids.ws, useCaseId: CASES[key].uc, code: CASES[key].code });
const stateOf = async (key: CaseKey) =>
  (await q(`SELECT step, version, active, last_read_at IS NOT NULL AS read FROM use_case_agent_state WHERE use_case_id = $1`, [CASES[key].uc]))[0] ?? null;
const eventsOf = async (key: CaseKey) =>
  q(`SELECT kind, from_step, to_step, side, note, actor_user_id, unread_by_agent FROM use_case_agent_events WHERE use_case_id = $1 ORDER BY created_at, kind`, [CASES[key].uc]);

before(async () => {
  if (!enabled) return;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  await (await import("../../db/ensure-schema.ts")).ensureDbSchema();
  exec = (await import("../../db/uc-executor.ts")).ucExecutorForUrl(url!);
  agent = await import("../../db/queries/use-case-esercizio-agent.ts");
  ex = await import("../../db/queries/use-case-esercizio.ts");
  inputs = await import("../esercizio/inputs.ts");
  seed = await import("../../db/queries/use-case-esercizio-seed.ts");
  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova gradino', $2)`, [ids.org, `org-gradino-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Cliente di prova gradino')`, [ids.ws, ids.org]);
  await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, 'Responsabile di prova', now()), ($3, $4, 'Cliente di prova', now()), ($5, $6, 'Non verificato di prova', NULL)`, [
    ids.lead,
    LEAD_EMAIL,
    ids.client,
    CLIENT_EMAIL,
    ids.unverified,
    UNVERIFIED_EMAIL,
  ]);
  await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, 'transformation_lead'::member_role)`, [ids.ws, ids.lead]);
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova gradino', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.gradino_${suffix}`, randomBytes(32).toString("hex")],
  );
  for (const c of Object.values(CASES)) {
    await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, 'Caso di prova gradino', $3)`, [c.uc, ids.ws, c.code]);
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova gradino', $7, now())`,
      // Prima del collaudo, dove il gradino di partenza si scrive; XX-0077 già «In prova».
      [c.dossier, ids.ws, ids.org, c.uc, ids.template, `XG-${suffix.toUpperCase()}-${c.code.slice(-2)}`, c.code === CASES.inProva.code ? "collaudo" : "in_sviluppo"],
    );
    await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [c.dossier, ids.lead]);
    // La chiave dell'agente: solo l'impronta di byte a caso e il prefisso, come fa l'app.
    await q(`INSERT INTO use_case_agent_keys (id, workspace_id, use_case_id, token_hash, token_prefix, expires_at) VALUES ($1, $2, $3, $4, 'ub_run_prov', now() + interval '180 days')`, [
      c.key,
      ids.ws,
      c.uc,
      createHash("sha256").update(randomBytes(32)).digest("hex"),
    ]);
  }
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, 'Caso senza dossier', 'XX-0079')`, [ids.noDossier, ids.ws]);
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ids.lead, ids.client, ids.unverified]]);
});

test("senza la riga dello stato: a secco il piano; con --apply il gradino, la versione e la riga dello storico; rilanciato, niente da cambiare", opts, async () => {
  const dry = runAdmin(base("vuoto", "2"));
  assert.equal(dry.status, 0, dry.stdout);
  assert.deepEqual([dry.last.status, dry.last.esito, (dry.last.adesso as Row).rigaDelloStato, (dry.last.adesso as Row).versione], ["DRY_RUN", "scrive", false, 0]);
  assert.equal(await stateOf("vuoto"), null, "a secco niente scritto");
  // Con --apply serve chi: compare nello storico.
  const noActor = runAdmin([...base("vuoto", "2"), ...confirm()]);
  assert.deepEqual([noActor.status, noActor.last.code], [1, "opzioni"]);
  const unknown = runAdmin([...base("vuoto", "2"), "--actor", randomUUID(), ...confirm()]);
  assert.deepEqual([unknown.status, unknown.last.code], [1, "opzioni"]);

  const done = apply("vuoto", "2");
  assert.equal(done.status, 0, done.stdout);
  assert.equal(done.docs[0].status, "PLAN", "prima il piano, con il database");
  assert.deepEqual([done.last.status, done.last.gradino, done.last.versione, done.last.registrato], ["APPLIED", "2_approva_una_persona", 1, true]);
  assert.deepEqual(await stateOf("vuoto"), { step: "2_approva_una_persona", version: 1, active: true, read: false });
  assert.deepEqual(await eventsOf("vuoto"), [{ kind: "approvato", from_step: "0_ombra", to_step: "2_approva_una_persona", side: "team", note: REASON, actor_user_id: ids.lead, unread_by_agent: true }]);
  // La 1.9.0 legge lo stato: il gradino scritto, non l'ombra.
  assert.equal((await agent.readAgentState(exec, principal("vuoto"))).gradino, "2_approva_una_persona");

  const again = apply("vuoto", "2");
  assert.deepEqual([again.status, again.last.status], [0, "NOTHING_TO_DO"], again.stdout);
  assert.match(String(again.last.message), /Niente da cambiare/);
  assert.equal((await eventsOf("vuoto")).length, 1, "una riga dello storico sola");
  assert.equal((await stateOf("vuoto"))?.version, 1);
});

test("una riga dello stato nata da una sintesi, da un battito, da una lettura dello stato: il gradino si scrive, la versione sale", opts, async () => {
  const summary = inputs.parseRunSummary(
    { caso: CASES.sintesi.code, versione: "1.0.0", esito: "fatto", durata_ms: 1800, costo_eur: null, modelli: { lettura: "anthropic/claude-haiku-5-5" }, token: { ingresso: 900, uscita: 200 }, traccia: "4bf92f3577b34da6a3ce929d0e0e4736", quando: new Date(Date.now() - 60_000).toISOString() },
    new Date(),
  );
  assert.ok(summary.ok, summary.ok ? "" : summary.message);
  await agent.recordRunSummary(exec, principal("sintesi"), summary.value);
  await agent.recordHeartbeat(exec, principal("battito"), "abcdef0");
  await agent.readAgentState(exec, principal("lettura"));
  for (const key of ["sintesi", "battito", "lettura"] as const) {
    const before0 = await stateOf(key);
    assert.deepEqual([before0?.step, before0?.version], ["0_ombra", 1], `${key}: la riga c'è già, al gradino 0`);
    const to = key === "sintesi" ? "1" : "2";
    const done = apply(key, to);
    assert.equal(done.status, 0, done.stdout);
    assert.deepEqual([done.last.status, done.last.versione], ["APPLIED", 2], key);
    assert.equal(done.last.registrato, key !== "lettura", `${key}: «registrato» finché l'agente non ha mai letto lo stato`);
    const after0 = await stateOf(key);
    assert.deepEqual([after0?.step, after0?.version], [to === "1" ? "1_propone" : "2_approva_una_persona", 2], key);
    const [event] = await eventsOf(key);
    assert.deepEqual([event.kind, event.from_step, event.unread_by_agent], ["approvato", "0_ombra", key !== "lettura"], key);
    const read = await agent.readAgentState(exec, principal(key));
    assert.deepEqual([read.gradino, read.versione], [after0?.step, 2], `${key}: l'agente legge il gradino scritto`);
  }
});

test("una riga nata da «Ferma»: il gradino si scrive e l'agente resta fermo; un caso già salito o sceso si ferma con lo stato di adesso", opts, async () => {
  const lead = { userId: ids.lead, roles: ["ls_lead"] as const, readOnly: false };
  const stopped = await ex.stopAgent(exec, { workspaceId: ids.ws, useCaseId: CASES.fermo.uc }, lead, { why: "Prezzi vecchi del listino" }, LS);
  assert.ok(stopped.ok, stopped.ok ? "" : stopped.code);
  assert.deepEqual(await stateOf("fermo"), { step: "0_ombra", version: 2, active: false, read: false });
  const done = apply("fermo", "1");
  assert.deepEqual([done.status, done.last.status, done.last.versione], [0, "APPLIED", 3], done.stdout);
  assert.deepEqual(await stateOf("fermo"), { step: "1_propone", version: 3, active: false, read: false }, "il fermo resta");
  assert.deepEqual((await eventsOf("fermo")).map((e) => e.kind).sort(), ["approvato", "fermato"]);

  // Già salito con il comando: verso un altro gradino si ferma, a secco e con --apply.
  assert.equal(apply("salito", "1").last.status, "APPLIED");
  const dry = runAdmin(base("salito", "2"));
  assert.deepEqual([dry.status, dry.last.esito, (dry.last.adesso as Row).gradino], [0, "fermo", "1_propone"], dry.stdout);
  const refused = apply("salito", "2");
  assert.deepEqual([refused.status, refused.last.code, (refused.last.adesso as Row).gradino], [1, "gia_cambiato", "1_propone"], refused.stdout);
  assert.equal((await stateOf("salito"))?.step, "1_propone", "niente scritto");
  // Salito e poi sceso di nuovo a 0: il gradino è già cambiato.
  await q(`UPDATE use_case_agent_state SET step = '0_ombra', version = version + 1 WHERE use_case_id = $1`, [CASES.salito.uc]);
  await q(`INSERT INTO use_case_agent_events (workspace_id, use_case_id, kind, from_step, to_step, side, note, actor_user_id) VALUES ($1, $2, 'sceso', '1_propone', '0_ombra', 'team', 'Prima più esempi', $3)`, [
    ids.ws,
    CASES.salito.uc,
    ids.lead,
  ]);
  const down = apply("salito", "2");
  assert.deepEqual([down.status, down.last.code, (down.last.adesso as Row).gradino, (down.last.adesso as Row).cambiDiGradino], [1, "gia_cambiato", "0_ombra", 2], down.stdout);
  assert.equal((await eventsOf("salito")).length, 2, "niente di nuovo nello storico");
});

test("le difese: un caso che non c'è o senza dossier, --to e --reason, mai un link nel perché", opts, async () => {
  assert.equal(runAdmin(["--workspace", ids.ws, "--case", "XX-0099", "--to", "2", "--reason", REASON]).last.code, "caso");
  assert.equal(runAdmin(["--workspace", ids.ws, "--case", "XX-0079", "--to", "2", "--reason", REASON]).last.code, "senza_dossier");
  for (const args of [
    ["--workspace", ids.ws, "--case", CASES.vuoto.code, "--to", "3", "--reason", REASON],
    ["--workspace", ids.ws, "--case", CASES.vuoto.code, "--to", "2", "--reason", "breve"],
    ["--workspace", ids.ws, "--case", CASES.vuoto.code, "--to", "2", "--reason", "Come da accordi su www.esempio.it"],
    ["--all", "--case", CASES.vuoto.code, "--to", "2", "--reason", REASON],
  ]) {
    const r = runAdmin(args);
    assert.deepEqual([r.status, r.last.code], [1, "opzioni"], args.join(" "));
  }
  // Le conferme dello smistatore, come per `reschema`: senza --confirm-authorized niente; «production» mai su loopback.
  const unconfirmed = runAdmin([...base("vuoto", "2"), "--actor", ids.lead, "--apply", "--confirm-database", `127.0.0.1:${port}/${packageDb}`, "--environment", "local"]);
  assert.equal(unconfirmed.status, 1, unconfirmed.stdout);
  const production = runAdmin([...base("vuoto", "2"), "--actor", ids.lead, "--apply", "--confirm-authorized", "--confirm-database", `127.0.0.1:${port}/${packageDb}`, "--environment", "production", "--production-approved"]);
  assert.deepEqual([production.status, production.last.code], [1, "ambiente"], production.stdout);
  assert.equal((await stateOf("vuoto"))?.version, 1, "niente scritto");
  // Chi scrive è una persona di Lateral Space con l'e-mail verificata: mai una del cliente, mai una non verificata.
  for (const who of [ids.client, ids.unverified]) {
    const r = runAdmin([...base("battito", "1"), "--actor", who, ...confirm()]);
    assert.deepEqual([r.status, r.last.code], [1, "non_lateral_space"], r.stdout);
  }
});

test("il dossier «In prova» o oltre si ferma (il primo gradino firma il G3: si chiede come sempre); dopo il lock si ricontrolla il dossier", opts, async () => {
  for (const status of ["collaudo", "stabilizzazione", "in_esercizio"]) {
    await q(`UPDATE uc_cases SET status = $2 WHERE id = $1`, [CASES.inProva.dossier, status]);
    for (const run of [runAdmin(base("inProva", "1")), apply("inProva", "1")]) {
      assert.deepEqual([run.status, run.last.code], [1, "in_prova"], `${status}: ${run.stdout}`);
      assert.match(String(run.last.message), /AI Board.*G3.*Chiedi il gradino/);
    }
  }
  // Sospeso dal collaudo: vale lo stato di prima.
  await q(`UPDATE uc_cases SET status = 'sospeso', status_before_suspension = 'collaudo' WHERE id = $1`, [CASES.inProva.dossier]);
  assert.equal(runAdmin(base("inProva", "1")).last.code, "in_prova");
  assert.equal(await stateOf("inProva"), null, "niente scritto");

  // La scrittura stessa, dopo il lock: un dossier chiuso, «In prova» o che non c'è non si scrive, anche se il piano diceva sì.
  const write = (useCaseId: string) => seed.seedStartingStep(exec, { workspaceId: ids.ws, useCaseId, to: "1_propone", note: REASON, actorUserId: ids.lead });
  for (const status of ["chiuso", "collaudo"]) {
    await q(`UPDATE uc_cases SET status = $2 WHERE id = $1`, [CASES.corsa.dossier, status]);
    assert.deepEqual(await write(CASES.corsa.uc), { written: false, version: null, unreadByAgent: null }, status);
  }
  assert.deepEqual(await write(ids.noDossier), { written: false, version: null, unreadByAgent: null }, "senza dossier");
  assert.equal(await stateOf("corsa"), null);
  assert.equal((await eventsOf("corsa")).length, 0);
  await q(`UPDATE uc_cases SET status = 'in_sviluppo' WHERE id = $1`, [CASES.corsa.dossier]);
  assert.deepEqual(await write(CASES.corsa.uc), { written: true, version: 1, unreadByAgent: true }, "prima del collaudo sì");
});
