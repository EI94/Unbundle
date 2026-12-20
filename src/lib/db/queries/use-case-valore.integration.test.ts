import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

// B3 «Valore misurato» sul database di prova dell'hub (RILASCIO-8.3-SPEC.md §2.6.6-7, §4.3, §5.2; il contratto §B3): il
// valore misurato dai mesi confermati, il costo delle esecuzioni per mese, il cambio scritto solo da Lateral Space, la voce
// `valore_costo` al responsabile del caso, le card e il «Programma» con le stesse cifre («di cui misurato», il mantenimento,
// il KPI, la fotografia del mese, «Da rivedere» con il misurato), «Costa più del previsto» con il cambio scritto, e la pagina
// che va come prima con la 0046 non pronta.
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1).
//   Dati sintetici (i dati finti della 8.3b, `fixtures-sql.ts`), creati e cancellati qui. Codici XX-0000, domini .test.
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
let ensure: typeof import("../ensure-schema.ts");
let valore: typeof import("./use-case-valore.ts");
let ready: typeof import("./use-case-valore-ready.ts");
let hub: typeof import("./use-case-hub.ts");
let program: typeof import("./use-case-program.ts");
let check: typeof import("./use-case-esercizio-check.ts");
let workspaces: typeof import("./workspaces.ts");
let fx: typeof import("../../use-cases/valore/fixtures.ts");
let fxSql: typeof import("../../use-cases/valore/fixtures-sql.ts");
let misurato: typeof import("../../use-cases/valore/misurato.ts");

const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
const LS_DOMAINS = ["ls.test"];
const MODEL_REPO = `Voltaen/agent-factory-modello-b3-${suffix}`;
const NOW = new Date();
const ids = {
  org: randomUUID(),
  ws: randomUUID(),
  wsB: randomUUID(),
  template: randomUUID(),
  // XX-0053: in uso, stimato 50.000 € all'anno dal team, misurato 1.200 €: da rivedere solo con il misurato.
  review: randomUUID(),
  // XX-0060: in uso con l'agente al lavoro questo mese, per «Costa più del previsto».
  costly: randomUUID(),
  case12: randomUUID(),
  caseCostly: randomUUID(),
  ls: randomUUID(),
  client: randomUUID(),
  lead: randomUUID(),
  contributor: randomUUID(),
};
type Person = "ls" | "client" | "lead" | "contributor";
const EMAIL: Record<Person, string> = {
  ls: `revisione-b3-${suffix}@ls.test`,
  client: `gestione-b3-${suffix}@cliente.test`,
  lead: `responsabile-b3-${suffix}@ls.test`,
  contributor: `propone-b3-${suffix}@cliente.test`,
};
const ROLE: Record<Person, string> = { ls: "transformation_lead", client: "transformation_lead", lead: "contributor", contributor: "contributor" };
/** Gli use case dei dati finti, nell'ordine di `FIXTURE_CASES`. */
const useCaseIds: string[] = [];
const byCode = new Map<string, string>();

let romeToday: typeof import("../../use-cases/quarter.ts").romeToday;
const today = () => romeToday(NOW);
const viewer = (p: Person) => hub.viewerFromSession({ id: ids[p], email: EMAIL[p], emailVerified: true }, ROLE[p]);
const programActor = (p: Person) => ({ workspaceId: ids.ws, userId: ids[p], role: ROLE[p], isLateralSpace: EMAIL[p].endsWith("@ls.test") });
const ucId = (code: string) => byCode.get(code)!.toLowerCase();

async function valoreReady(): Promise<boolean> {
  return ready.valoreStoreReady(exec);
}

before(async () => {
  if (!enabled) return;
  process.env.USE_CASE_HUB_WORKSPACES = ids.ws;
  process.env.UC_LS_EMAIL_DOMAINS = LS_DOMAINS.join(",");
  delete process.env.USE_CASE_HUB_EXCLUDE;
  delete process.env.VERCEL_ENV;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  ensure = await import("../ensure-schema.ts");
  await ensure.ensureDbSchema();
  exec = (await import("../uc-executor.ts")).ucExecutorForUrl(url!);
  valore = await import("./use-case-valore.ts");
  ready = await import("./use-case-valore-ready.ts");
  hub = await import("./use-case-hub.ts");
  program = await import("./use-case-program.ts");
  check = await import("./use-case-esercizio-check.ts");
  workspaces = await import("./workspaces.ts");
  fx = await import("../../use-cases/valore/fixtures.ts");
  fxSql = await import("../../use-cases/valore/fixtures-sql.ts");
  misurato = await import("../../use-cases/valore/misurato.ts");
  romeToday = (await import("../../use-cases/quarter.ts")).romeToday;
  assert.equal(await valoreReady(), true, "la 0046 c'è");

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova B3', $2)`, [ids.org, `org-b3-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $3, 'Cliente di prova B3'), ($2, $3, 'Altro cliente di prova B3')`, [ids.ws, ids.wsB, ids.org]);
  for (const p of Object.keys(EMAIL) as Person[]) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [ids[p], EMAIL[p], `Persona di prova B3 ${p}`]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, ids[p], ROLE[p]]);
  }
  // I casi dei dati finti: XX-0049, XX-0012, XX-0013 e XX-0014 in uso, XX-0050 in realizzazione, XX-0052 approvato.
  const status: Record<string, string> = { "XX-0049": "implemented", "XX-0012": "implemented", "XX-0013": "implemented", "XX-0014": "implemented", "XX-0050": "in_progress", "XX-0052": "accepted" };
  for (const c of fx.FIXTURE_CASES) {
    const id = randomUUID();
    useCaseIds.push(id);
    byCode.set(c.code, id);
    await q(`INSERT INTO use_cases (id, workspace_id, title, code, status, portfolio_review_status, target_quarter) VALUES ($1, $2, $3, $4, $5, 'scored', $6)`, [
      id,
      ids.ws,
      c.title,
      c.code,
      status[c.code],
      status[c.code] === "accepted" ? "2027-Q4" : null,
    ]);
  }
  byCode.set("XX-0053", ids.review);
  byCode.set("XX-0060", ids.costly);
  await q(
    `INSERT INTO use_cases (id, workspace_id, title, code, status, portfolio_review_status, value_eur_year) VALUES ($1, $3, 'Conti di cassa', 'XX-0053', 'implemented', 'scored', 50000), ($2, $3, 'Ordini dei clienti', 'XX-0060', 'implemented', 'scored', 30000)`,
    [ids.review, ids.costly, ids.ws],
  );
  for (const s of fxSql.valueFixtureStatements({ workspaceId: ids.ws, useCaseIds, now: NOW, modelRepo: MODEL_REPO })) await q(s.text, [...s.params]);
  // XX-0053: un mese confermato (il mese scorso) da 100 €, cioè 1.200 € all'anno; la stima del progetto 100 € al mese.
  const lastMonth = misurato.wholeMonthsBefore(today(), 1)[0];
  await q(
    `INSERT INTO use_case_value_measures (workspace_id, use_case_id, month, benefit_key, kind, status, work_alone, work_checked, minutes_before, minutes_now, hourly_cost_eur, value_eur, asked_at, answered_at)
     VALUES ($1, $2, $3, 'cassa', 'ore', 'confermata', 0, 20, 10, 1.43, 35, 100, now() - interval '2 days', now() - interval '1 day')`,
    [ids.ws, ids.review, lastMonth],
  );
  await q(`INSERT INTO use_case_projects (use_case_id, workspace_id, version, status, approved_at, monthly_cost_eur) VALUES ($1, $3, 1, 'approvato', now() - interval '90 days', 100), ($2, $3, 1, 'approvato', now() - interval '90 days', 100)`, [
    ids.review,
    ids.costly,
    ids.ws,
  ]);
  // I dossier: XX-0012 con il suo responsabile, XX-0060 in esercizio con l'agente al lavoro.
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash) VALUES ($1::uuid, $2, '1.0.0', 'Template di prova B3', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.valore_b3_${suffix}`, randomBytes(32).toString("hex")],
  );
  for (const [caseId, useCaseId] of [
    [ids.case12, ucId("XX-0012")],
    [ids.caseCostly, ids.costly],
  ] as const) {
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova B3', 'in_esercizio', now())`,
      [caseId, ids.ws, ids.org, useCaseId, ids.template, `XV-${SUFFIX}-${caseId.slice(0, 4).toUpperCase()}`],
    );
  }
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [ids.case12, ids.lead]);
  await q(`INSERT INTO use_case_agent_state (use_case_id, workspace_id, step) VALUES ($1, $2, '2_approva_una_persona')`, [ids.costly, ids.ws]);
  // Questo mese XX-0060 ha lavorato 10 volte a 12,50 USD: 125 USD, cioè 115 € al cambio predefinito e 125 € a 1.
  await q(
    `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, outcome, duration_ms, cost_usd, occurred_at)
     SELECT $1, $2, 'fatto', 1000, 12.5, now() - make_interval(secs => g) FROM generate_series(1, 10) g`,
    [ids.ws, ids.costly],
  );
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM factory_improvements WHERE workspace_id IS NULL AND repo = $1`, [MODEL_REPO]);
  await q(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [[ids.ws, ids.wsB]]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [Object.keys(EMAIL).map((p) => ids[p as Person])]);
});

/** Il valore misurato atteso di un caso dei dati finti, con i mesi spostati verso oggi. */
function expectedMeasured(code: string) {
  const shift = fxSql.fixtureMonthShift(NOW);
  const f = fx.FIXTURE_MEASURED.find((m) => m.useCaseId === fx.FIXTURE_CASES.find((c) => c.code === code)!.useCaseId)!;
  return { useCaseId: ucId(code), eurYear: f.eurYear, months: f.months.map((m) => fxSql.shiftMonth(m, shift)), confirmedOn: fxSql.shiftDay(f.confirmedOn, shift) };
}

// ─── Il valore misurato ──────────────────────────────────────────────

test("il valore misurato: dai mesi confermati degli ultimi 3, solo per gli use case dati e il loro workspace", opts, async () => {
  const measured = await valore.readMeasuredValues(exec, ids.ws, useCaseIds, today());
  assert.deepEqual([...measured.keys()].sort(), [ucId("XX-0049"), ucId("XX-0012")].sort());
  assert.deepEqual(measured.get(ucId("XX-0049")), expectedMeasured("XX-0049"));
  assert.deepEqual(measured.get(ucId("XX-0012")), expectedMeasured("XX-0012"));
  assert.equal(measured.get(ucId("XX-0049"))?.eurYear, 739_200);
  assert.deepEqual([...(await valore.readMeasuredValues(exec, ids.ws, [byCode.get("XX-0012")!.toUpperCase()], today())).keys()], [ucId("XX-0012")], "solo quelli chiesti");
  assert.equal((await valore.readMeasuredValues(exec, ids.wsB, useCaseIds, today())).size, 0, "mai gli use case di un altro workspace");
  assert.equal((await valore.readMeasuredValues(exec, ids.ws, [], today())).size, 0);
});

test("la card dei revisori prende il valore misurato (lista, scheda, export); a chi propone nessun euro", opts, async () => {
  const list = await hub.listHubItems(ids.ws, viewer("client"), { now: NOW });
  assert.ok(list && list.projection !== "contributore");
  const item = (code: string) => list.items.find((i) => i.code === code)!;
  assert.deepEqual(item("XX-0049").value.perYear, { amount: 739_200, source: "misurato" });
  assert.deepEqual(item("XX-0049").value.measured, { months: expectedMeasured("XX-0049").months, confirmedOn: expectedMeasured("XX-0049").confirmedOn, estimate: null });
  assert.deepEqual(item("XX-0053").value.perYear, { amount: 1_200, source: "misurato" }, "il misurato vince sul team");
  assert.deepEqual(item("XX-0053").value.measured?.estimate, { amount: 50_000, source: "team" }, "(B6b) la stima del team resta accanto");
  assert.equal(item("XX-0013").value.perYear, null, "senza misura confermata la card resta com'era");
  assert.equal(item("XX-0013").value.measured, undefined);
  const detail = await hub.getUseCaseDetail(ids.ws, byCode.get("XX-0049")!, viewer("client"), { now: NOW });
  assert.ok(detail && detail.projection !== "contributore");
  assert.deepEqual(detail.useCase.value.perYear, { amount: 739_200, source: "misurato" });
  const exported = await hub.exportUseCaseRows(ids.ws, viewer("client"), { now: NOW });
  assert.equal(exported?.rows.find((r) => r.Codice === "XX-0049")?.["Valore all'anno"], 739_200);
  // (B6b) Chi non usa le cifre (la board della mappatura, il pacchetto, `cardState` del MCP) le legge senza la misura.
  const plain = await hub.listHubItems(ids.ws, viewer("client"), { now: NOW, measured: false });
  assert.ok(plain && plain.projection !== "contributore");
  assert.equal(plain.items.find((i) => i.code === "XX-0049")?.value.perYear, null);
  assert.deepEqual(plain.items.find((i) => i.code === "XX-0053")?.value.perYear, { amount: 50_000, source: "team" });
  const plainDetail = await hub.getUseCaseDetail(ids.ws, byCode.get("XX-0053")!, viewer("client"), { now: NOW, measured: false });
  assert.ok(plainDetail && plainDetail.projection !== "contributore");
  assert.deepEqual(plainDetail.useCase.value.perYear, { amount: 50_000, source: "team" });
  // Chi propone: la sua proiezione non porta cifre, e la misura non entra nemmeno lì.
  const contributor = await hub.listHubItems(ids.ws, viewer("contributor"), { now: NOW });
  assert.equal(contributor?.projection, "contributore");
  assert.doesNotMatch(JSON.stringify(contributor), /739\.?200|misurato/);
});

// ─── Il costo delle esecuzioni ───────────────────────────────────────

test("il costo delle esecuzioni per mese: i 3 mesi interi prima di oggi, solo quelli con un costo; mai il mese di oggi", opts, async () => {
  const shift = fxSql.fixtureMonthShift(NOW);
  const months = (...list: string[]) => list.map((m) => fxSql.shiftMonth(m, shift));
  const exercise = (await valore.readProgramExercise(exec, ids.ws, [...useCaseIds, ids.costly], today()))!;
  const runs = exercise.runCostsUsd;
  const usd = (code: string) => (runs.get(ucId(code)) ?? []).map((r) => [r.month, Math.round(r.usd * 100) / 100]);
  assert.deepEqual(usd("XX-0049"), months("2027-01", "2027-02", "2027-03").map((m) => [m, 76.09]));
  assert.deepEqual(usd("XX-0012"), months("2027-02", "2027-03").map((m) => [m, 76.09]));
  assert.deepEqual(usd("XX-0014"), [[months("2027-02")[0], 1.5], [months("2027-03")[0], 2]]);
  assert.equal(runs.has(ids.costly), false, "le esecuzioni di questo mese non contano: il mese non è intero");
  // (B6b) Ma si sa che l'agente lavora questo mese: il pannello non dice «nessuna esecuzione».
  assert.deepEqual([...exercise.runningNow], [ids.costly.toLowerCase()]);
  assert.equal((await valore.readProgramExercise(exec, ids.wsB, useCaseIds, today()))!.runCostsUsd.size, 0, "mai le esecuzioni di un altro workspace");
});

// ─── Il cambio ───────────────────────────────────────────────────────

test("il cambio: lo scrive solo Lateral Space; da 0 a 10 escluso lo zero; null torna al predefinito; il «Programma» di prima lo ignora", opts, async () => {
  assert.equal(await valore.readUsdEurRate(exec, ids.ws), fx.FIXTURE_USD_EUR_RATE, "quello dei dati finti");
  const ls = { userId: ids.ls, isLateralSpace: true };
  assert.deepEqual(await valore.saveUsdEurRate(exec, { userId: ids.client, isLateralSpace: false }, ids.ws, 0.95), { ok: false, code: "permesso_mancante", message: valore.RATE_ERRORS.denied });
  for (const bad of [0, -1, 10.5, Number.NaN, 0.0000001]) {
    assert.deepEqual(await valore.saveUsdEurRate(exec, ls, ids.ws, bad), { ok: false, code: "dati_non_validi", message: valore.RATE_ERRORS.invalid }, String(bad));
  }
  assert.deepEqual(await valore.saveUsdEurRate(exec, ls, ids.ws, 0.9512346), { ok: true, value: true });
  assert.equal(await valore.readUsdEurRate(exec, ids.ws), 0.951235, "sei decimali");
  const [row] = await q(`SELECT updated_by_user_id FROM program_settings WHERE workspace_id = $1`, [ids.ws]);
  assert.equal(String(row.updated_by_user_id), ids.ls);
  assert.deepEqual(await valore.saveUsdEurRate(exec, ls, ids.ws, null), { ok: true, value: true });
  assert.equal(await valore.readUsdEurRate(exec, ids.ws), null);
  assert.deepEqual(misurato.effectiveUsdEurRate(await valore.readUsdEurRate(exec, ids.ws)), { rate: 0.92, fromSettings: false });
  assert.equal(await valore.readUsdEurRate(exec, ids.wsB), null, "un altro workspace non cambia");
  // Dalla pagina («Impostazioni del programma»): il ruolo riletto, solo Lateral Space che rivede il workspace.
  const denied = await program.saveProgramUsdEurRate(programActor("client"), 1.1);
  assert.equal(denied.ok, false);
  assert.equal(!denied.ok && denied.error, "permesso_mancante");
  const contributorLs = await program.saveProgramUsdEurRate({ ...programActor("lead"), role: "contributor" }, 1.1);
  assert.equal(contributorLs.ok, false, "Lateral Space senza un ruolo da revisore no");
  assert.deepEqual(await program.saveProgramUsdEurRate(programActor("ls"), 0.92), { ok: true, value: true });
  assert.equal(await valore.readUsdEurRate(exec, ids.ws), 0.92);
  // Il codice di prima legge e scrive le impostazioni senza conoscere la colonna (non sta in `schema.ts`).
  const settings = await program.readProgramSettings(ids.ws);
  assert.ok(!("usdEurRate" in settings) && !JSON.stringify(settings).includes("usd_eur_rate"));
  assert.deepEqual(await program.saveCompanyFacts(programActor("client"), { employees: 120 }), { ok: true, value: true });
  assert.equal(await valore.readUsdEurRate(exec, ids.ws), 0.92, "scrivere i dipendenti non tocca il cambio");
});

// ─── «Da fare per te» ────────────────────────────────────────────────

test("«Da fare per te» `valore_costo`: al responsabile del caso, con il testo della specifica; mai a un altro, mai fuori dai casi della pagina", opts, async () => {
  const cases = [...fx.FIXTURE_CASES.map((c) => ({ useCaseId: byCode.get(c.code)!, caseId: randomUUID(), code: c.code })), { useCaseId: ids.costly, caseId: ids.caseCostly, code: "XX-0060" }];
  // `builderOf` come lo dà la pagina: il responsabile del caso costruisce il caso.
  const input = (userId: string, list = cases) => ({ workspaceId: ids.ws, userId, cases: list, builderOf: new Set(list.map((c) => c.useCaseId)), lsDomains: LS_DOMAINS, now: NOW });
  const todos = await valore.costTodos(exec, input(ids.lead));
  // (B6b) Il link porta al progetto nella pagina «Costruzione» del dossier: la stima è il suo «Costo al mese».
  const expected = {
    kind: "valore_costo",
    useCaseId: byCode.get("XX-0012"),
    text: "Il costo vero è il 40 % sopra la stima da 2 mesi: rivedi il costo al mese nel progetto.",
    button: "Rivedi il progetto",
    href: `/dashboard/${ids.ws}/casi-duso/${cases.find((c) => c.code === "XX-0012")!.caseId}/costruzione#progetto-titolo`,
  };
  assert.deepEqual(todos, [expected]);
  assert.equal(todos[0].text, fx.FIXTURE_VALUE_TODOS.find((t) => t.kind === "valore_costo")!.text, "il testo dei dati finti");
  assert.ok(fx.FIXTURE_VALUE_TODOS.find((t) => t.kind === "valore_costo")!.href.endsWith("/costruzione#progetto-titolo"), "il link dei dati finti");
  // (B6b) «Sopra la stima» come «Costa più del previsto»: la stima al mese del progetto approvato (50 €), anche quando
  // «Benefici e costi» ha un costo all'anno (1.200 €, cioè 100 € al mese, con cui 70 € non passerebbero i 120 €).
  const withRunCost = { v: 1, primary: "costi", components: [{ key: "costi", lever: "costi", label: "Meno licenze", kind: "euro", eurYear: 9_000, confidence: "ipotesi" }], costs: { devDays: 0, internalHours: 0, runCostEurYear: 1_200 } };
  await q(`UPDATE use_cases SET value_model = $2::jsonb WHERE id = $1`, [ucId("XX-0012"), JSON.stringify(withRunCost)]);
  try {
    assert.deepEqual(await valore.costTodos(exec, input(ids.lead)), [expected]);
  } finally {
    await q(`UPDATE use_cases SET value_model = NULL WHERE id = $1`, [ucId("XX-0012")]);
  }
  assert.deepEqual(await valore.costTodos(exec, input(ids.client)), [], "chi non è responsabile del caso");
  assert.deepEqual(await valore.costTodos(exec, input(ids.lead, cases.filter((c) => c.code !== "XX-0012"))), [], "solo i casi della pagina");
  assert.deepEqual(await valore.costTodos(exec, { ...input(ids.lead), workspaceId: ids.wsB }), []);
  // (B6b) Chi non costruisce i casi della pagina non ne è responsabile: niente voce, senza nemmeno chiederlo al database.
  assert.deepEqual(await valore.costTodos(exec, { ...input(ids.lead), builderOf: new Set<string>() }), []);
});

// ─── Il «Programma» ──────────────────────────────────────────────────

test("il «Programma»: le cifre delle card, «di cui misurato», il mantenimento con il cambio, «Da rivedere» e il KPI", opts, async () => {
  const workspace = (await workspaces.getWorkspaceById(ids.ws))!;
  const page = await program.loadProgramPage({ workspace, user: { id: ids.client, email: EMAIL.client, emailVerified: true }, role: "transformation_lead", now: NOW });
  assert.equal(page.status, "ok");
  if (page.status !== "ok") return;
  const view = page.view;
  const card = (code: string) => view.initiatives.flatMap((r) => r.cards).find((c) => c.code === code)!;
  assert.equal(card("XX-0049").value, 739_200);
  assert.equal(view.results.measuredInUse, 739_200 + 14_400 + 1_200);
  assert.equal(view.metrics.valore_misurato_esercizio, 739_200 + 14_400 + 1_200);
  // «Mantenimento: il più alto tra la stima (1.200 € all'anno) e il costo misurato delle esecuzioni (840 € all'anno).»
  const rate = { rate: 0.92, fromSettings: true };
  assert.deepEqual(card("XX-0049").maintenance, { estimateEurYear: 1_200, measuredEurYear: 840, eurYear: 1_200, source: "stima", rate });
  assert.deepEqual(card("XX-0012").maintenance, { estimateEurYear: 600, measuredEurYear: 840, eurYear: 840, source: "misurato", rate });
  assert.deepEqual(card("XX-0053").maintenance, { estimateEurYear: 1_200, measuredEurYear: null, eurYear: 1_200, source: "stima", rate });
  assert.equal(card("XX-0050").maintenance, null, "in realizzazione: il costo all'anno della card");
  assert.deepEqual(view.exercise, { rate });
  assert.deepEqual(card("XX-0049").measured, { months: expectedMeasured("XX-0049").months, confirmedOn: expectedMeasured("XX-0049").confirmedOn });
  // «Da rivedere»: XX-0053 rende 1.200 € (misurato) per 1.200 € di mantenimento; con la stima del team (50.000 €) no. XX-0013 e
  // XX-0014 non hanno un valore, e le loro esecuzioni costano: da rivedere anche loro (prima il loro mantenimento era zero).
  assert.deepEqual(
    view.review.map((r) => [r.code, r.value, r.run, r.measured]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    [
      ["XX-0013", 0, 11, false],
      ["XX-0014", 0, 19, false],
      ["XX-0053", 1_200, 1_200, true],
    ],
  );
  assert.equal(view.ls, null, "il cambio nelle impostazioni solo a Lateral Space");
  assert.doesNotMatch(JSON.stringify(view), /\bquota\b|\bfee\b/i);
  // Le stesse cifre della Panoramica (`listHubItems`).
  const { overviewNumber } = await import("../../use-cases/panoramica.ts");
  assert.equal(overviewNumber(page.items)?.amountEur, view.results.estimated);
  const lsPage = await program.loadProgramPage({ workspace, user: { id: ids.ls, email: EMAIL.ls, emailVerified: true }, role: "transformation_lead", now: NOW });
  assert.ok(lsPage.status === "ok" && lsPage.view.ls);
  assert.deepEqual(lsPage.status === "ok" && lsPage.view.ls?.usdEurRate, rate);
});

test("il cron del «Programma»: la fotografia del mese con la metrica nuova; «Da rivedere» a Lateral Space con il valore misurato", opts, async () => {
  const counts = await program.runProgramCron({ env: { USE_CASE_HUB_WORKSPACES: ids.ws, UC_LS_EMAIL_DOMAINS: LS_DOMAINS.join(",") }, now: NOW });
  assert.equal(counts.errors, 0);
  const [snap] = await q(`SELECT metrics FROM program_snapshots WHERE workspace_id = $1 AND kind = 'mese' AND period = $2`, [ids.ws, today().slice(0, 7)]);
  const metrics = snap.metrics as Record<string, unknown>;
  assert.equal(metrics.valore_misurato_esercizio, 739_200 + 14_400 + 1_200);
  assert.doesNotMatch(JSON.stringify(metrics), /@|Persona di prova/);
  const bell = await q(`SELECT use_case_id, recipient_user_id FROM use_case_notifications WHERE workspace_id = $1 AND kind = 'da_rivedere'`, [ids.ws]);
  assert.deepEqual(
    bell.map((b) => `${String(b.use_case_id)}:${String(b.recipient_user_id)}`).sort(),
    [ids.review, byCode.get("XX-0013")!, byCode.get("XX-0014")!].map((id) => `${id}:${ids.ls}`).sort(),
    "una riga per use case a Lateral Space, mai a chi gestisce dal cliente",
  );
});

// ─── «Costa più del previsto» ────────────────────────────────────────

test("«Costa più del previsto» porta i dollari in euro con il cambio scritto da Lateral Space", opts, async () => {
  const target = { workspaceId: ids.ws, useCaseId: ids.costly };
  const ls = { userId: ids.ls, isLateralSpace: true };
  const open = async () => (await q(`SELECT facts FROM use_case_alerts WHERE use_case_id = $1 AND kind = 'costo' AND status = 'aperto'`, [ids.costly])).map((r) => r.facts as Row);
  // Al cambio predefinito (0,92): 125 USD sono 115 €, sotto il 120 % della stima (100 € al mese).
  assert.deepEqual(await valore.saveUsdEurRate(exec, ls, ids.ws, null), { ok: true, value: true });
  assert.equal((await check.runExerciseCheck(exec, target, { lsDomains: LS_DOMAINS, force: true, now: new Date() })).ran, true);
  assert.deepEqual(await open(), []);
  // Al cambio 1 scritto da Lateral Space: 125 €, oltre i 120 €.
  assert.deepEqual(await valore.saveUsdEurRate(exec, ls, ids.ws, 1), { ok: true, value: true });
  const second = await check.runExerciseCheck(exec, target, { lsDomains: LS_DOMAINS, force: true, now: new Date() });
  assert.equal(second.opened, 1);
  assert.deepEqual(await open(), [{ valore: 125, soglia: 120 }]);
  assert.deepEqual(await valore.saveUsdEurRate(exec, ls, ids.ws, 0.92), { ok: true, value: true });
});

// ─── Con la 0046 non pronta ──────────────────────────────────────────

test("con la 0046 non pronta la pagina va come prima: card alle stime, «Programma» senza mantenimento nuovo, cambio predefinito", opts, async () => {
  // Come un deploy che arriva prima del self-heal: la tabella delle misure e la colonna del cambio non ci sono.
  await q(`ALTER TABLE use_case_value_measures RENAME TO use_case_value_measures_b3_spenta`);
  await q(`ALTER TABLE program_settings DROP COLUMN usd_eur_rate`);
  // (B6b) La sonda vera si ricorda per tutto il processo: un deploy prima del self-heal è un processo nuovo.
  ready.forgetValoreStoreReadyForTests();
  try {
    assert.equal(await valoreReady(), false);
    assert.equal((await valore.readMeasuredValues(exec, ids.ws, useCaseIds, today())).size, 0);
    assert.equal(await valore.readUsdEurRate(exec, ids.ws), null);
    assert.deepEqual(await valore.saveUsdEurRate(exec, { userId: ids.ls, isLateralSpace: true }, ids.ws, 0.95), { ok: false, code: "non_disponibile", message: valore.RATE_ERRORS.unavailable });
    const cases = fx.FIXTURE_CASES.map((c) => ({ useCaseId: byCode.get(c.code)!, caseId: randomUUID(), code: c.code }));
    assert.deepEqual(await valore.costTodos(exec, { workspaceId: ids.ws, userId: ids.lead, cases, builderOf: new Set(cases.map((c) => c.useCaseId)), lsDomains: LS_DOMAINS, now: NOW }), []);
    // La card torna alla stima.
    const list = await hub.listHubItems(ids.ws, viewer("client"), { now: NOW });
    assert.ok(list && list.projection !== "contributore");
    assert.equal(list.items.find((i) => i.code === "XX-0049")?.value.perYear, null);
    assert.deepEqual(list.items.find((i) => i.code === "XX-0053")?.value.perYear, { amount: 50_000, source: "team" });
    // Il «Programma» si apre, con il mantenimento e «Da rivedere» di prima.
    const workspace = (await workspaces.getWorkspaceById(ids.ws))!;
    const page = await program.loadProgramPage({ workspace, user: { id: ids.ls, email: EMAIL.ls, emailVerified: true }, role: "transformation_lead", now: NOW });
    assert.equal(page.status, "ok");
    if (page.status !== "ok") return;
    assert.equal(page.view.exercise, null);
    assert.ok(page.view.initiatives.flatMap((r) => r.cards).every((c) => c.maintenance === null && c.measured === null));
    assert.equal(page.view.results.measuredInUse, 0);
    assert.deepEqual(page.view.review, []);
    assert.equal(page.view.ls?.usdEurRate, null);
    assert.equal((await program.readProgramSettings(ids.ws)).employees, 120, "le impostazioni si leggono");
    // «Costa più del previsto» torna al cambio predefinito: 115 € non passano i 120, l'allarme rientra.
    await check.runExerciseCheck(exec, { workspaceId: ids.ws, useCaseId: ids.costly }, { lsDomains: LS_DOMAINS, force: true, now: new Date() });
    assert.deepEqual((await q(`SELECT status, closed_how FROM use_case_alerts WHERE use_case_id = $1 AND kind = 'costo'`, [ids.costly]))[0], { status: "chiuso", closed_how: "rientrato" });
  } finally {
    await q(`ALTER TABLE use_case_value_measures_b3_spenta RENAME TO use_case_value_measures`);
    await ensure.runValoreDdl();
  }
  assert.equal(await valoreReady(), true, "il self-heal rimette la colonna: tutto come prima");
  assert.equal((await valore.readMeasuredValues(exec, ids.ws, useCaseIds, today())).get(ucId("XX-0049"))?.eurYear, 739_200);
});
