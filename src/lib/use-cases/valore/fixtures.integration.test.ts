import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

// I dati finti della 8.3b nel database (B1, `fixtures-sql.ts`): passano i vincoli della 0046 e della 0045, si possono
// rilanciare senza doppioni, e le sintesi danno gli stessi numeri delle misure (il lavoro, «senza correzioni», il costo).
// (B6) I fatti dell'Agent Factory (`factoryFixtureStatements`): con loro il pannello «Ricette» letto davvero ha le quattro
// misure e la coda delle proposte dice «6, approvate 4» a Lateral Space che costruisce XX-0049.
// Sono quelli che `scripts/use-case-test/seed-valore.mjs` scrive su un database di prova per le pagine di B3 e B4.
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1).
//   Dati sintetici, creati e cancellati qui.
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
let exec: import("../../db/uc-executor.ts").UcExecutor;
let fx: typeof import("./fixtures.ts");
let fxSql: typeof import("./fixtures-sql.ts");
let rows: typeof import("./rows.ts");

const suffix = randomBytes(3).toString("hex");
const MODEL_REPO = `Voltaen/agent-factory-modello-${suffix}`;
const ids = { org: randomUUID(), ws: randomUUID(), user: randomUUID(), template: randomUUID() };
const useCaseIds: string[] = [];
/** I dossier dei casi finti, nell'ordine di `FIXTURE_CASES` (le firme del G3 vanno sui dossier). */
const caseIds: string[] = [];
/** Lo stato del dossier per stazione dei casi finti. */
const STATUS: Record<string, string> = { esercizio: "stabilizzazione", costruzione: "in_sviluppo", impostazione: "pronto_sviluppo" };
const NOW = new Date();

before(async () => {
  if (!enabled) return;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  const ensure = await import("../../db/ensure-schema.ts");
  await ensure.ensureDbSchema();
  exec = (await import("../../db/uc-executor.ts")).ucExecutorForUrl(url!);
  fx = await import("./fixtures.ts");
  fxSql = await import("./fixtures-sql.ts");
  rows = await import("./rows.ts");
  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova 8.3b', $2)`, [ids.org, `org-83b-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Workspace di prova 8.3b')`, [ids.ws, ids.org]);
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova 8.3b', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.fixtures83b_${suffix}`, randomBytes(32).toString("hex")],
  );
  for (const c of fx.FIXTURE_CASES) {
    const id = randomUUID();
    const caseId = randomUUID();
    useCaseIds.push(id);
    caseIds.push(caseId);
    await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, $3, $4)`, [id, ids.ws, c.title, c.code]);
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova 8.3b', $7, now())`,
      [caseId, ids.ws, ids.org, id, ids.template, `FX-${suffix.toUpperCase()}-${c.code.slice(3)}`, STATUS[c.station]],
    );
  }
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM factory_improvements WHERE workspace_id IS NULL AND repo = $1`, [MODEL_REPO]);
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
});

test("i dati finti entrano nel database con i vincoli della 0046 e della 0045, due volte senza doppioni", opts, async () => {
  const target = { workspaceId: ids.ws, useCaseIds, now: NOW, modelRepo: MODEL_REPO };
  for (let i = 0; i < 2; i++) {
    for (const s of [...fxSql.valueFixtureStatements(target), ...fxSql.factoryFixtureStatements(target)]) await q(s.text, [...s.params]);
  }
  const shift = fxSql.fixtureMonthShift(NOW);
  const byCode = new Map(fx.FIXTURE_CASES.map((c, i) => [c.code, useCaseIds[i]]));
  const fixtureCode = new Map(fx.FIXTURE_CASES.map((c) => [c.useCaseId, c.code]));

  // Le misure: le stesse dei dati finti, con i mesi spostati e senza richiesta.
  const read = (await q(fxSql.fixtureMeasuresReadSql(ids.ws).text, [...fxSql.fixtureMeasuresReadSql(ids.ws).params])).map((r) => rows.valueMeasureFromRow(r)!);
  assert.equal(read.length, fx.FIXTURE_MEASURES.length);
  for (const m of fx.FIXTURE_MEASURES) {
    const useCaseId = byCode.get(fixtureCode.get(m.useCaseId)!)!.toLowerCase();
    const got = read.find((r) => r.useCaseId === useCaseId && r.month === fxSql.shiftMonth(m.month, shift) && r.benefitKey === m.benefitKey);
    assert.ok(got, `${m.month} ${m.benefitKey}`);
    assert.deepEqual(
      { status: got.status, kind: got.kind, value: got.valueEur, checked: got.workChecked, now: got.minutesNow, answerWork: got.answerWork, answerEur: got.answerEur, request: got.requestId },
      { status: m.status, kind: m.kind, value: m.valueEur, checked: m.workChecked, now: m.minutesNow, answerWork: m.answerWork, answerEur: m.answerEur, request: null },
    );
    assert.equal(got.minutesBeforeOn, m.minutesBeforeOn ? fxSql.shiftDay(m.minutesBeforeOn, shift) : null);
  }

  // Le sintesi danno i numeri delle misure: il lavoro controllato di marzo, «senza correzioni» 94 %, 76,09 USD al mese.
  const march = fxSql.shiftMonth("2027-03", shift);
  const xx0049 = byCode.get("XX-0049")!;
  const [work] = await q(
    `SELECT sum(units)::int AS checked, count(*) FILTER (WHERE human_outcome = 'accettata')::int AS clean, count(*) FILTER (WHERE human_outcome IS NOT NULL)::int AS outcomes,
       round(sum(cost_usd), 2)::float8 AS usd
     FROM use_case_agent_runs WHERE use_case_id = $1 AND to_char(occurred_at AT TIME ZONE 'Europe/Rome', 'YYYY-MM') = $2`,
    [xx0049, march],
  );
  assert.deepEqual(work, { checked: 3100, clean: 47, outcomes: 50, usd: 76.09 });
  const counts = await q(`SELECT u.code, count(r.id)::int AS n FROM use_cases u LEFT JOIN use_case_agent_runs r ON r.use_case_id = u.id WHERE u.workspace_id = $1 GROUP BY u.code ORDER BY u.code`, [ids.ws]);
  assert.deepEqual(Object.fromEntries(counts.map((r) => [r.code, r.n])), { "XX-0012": 40, "XX-0013": 20, "XX-0014": 70, "XX-0049": 150, "XX-0050": 0, "XX-0052": 0 });

  // I progetti: la ricetta e la stima al mese.
  const projects = await q(
    `SELECT u.code, p.recipe_key, p.recipe_version, p.recipe_name, jsonb_array_length(p.recipe_steps) AS steps, p.monthly_cost_eur::float8 AS cost, p.status
     FROM use_case_projects p JOIN use_cases u ON u.id = p.use_case_id WHERE p.workspace_id = $1 ORDER BY u.code`,
    [ids.ws],
  );
  assert.deepEqual(
    projects.map((p) => `${p.code}:${p.recipe_key ?? "-"}@${p.recipe_version ?? "-"}:${p.steps ?? 0}:${p.cost ?? "-"}:${p.status}`),
    ["XX-0012:-@-:0:50:approvato", "XX-0013:leggi-e-prepara@1:5:-:approvato", "XX-0014:rispondi@1:5:-:approvato", "XX-0049:rispondi@2:6:100:approvato", "XX-0050:rispondi@1:5:-:approvato", "XX-0052:rispondi@2:6:-:approvato"],
  );

  // Le PR: due della famiglia nel workspace, cinque del modello senza workspace; sei proposte in 90 giorni, quattro unite.
  const prs = await q(
    `SELECT kind, scope, state, number, use_case_id FROM factory_improvements WHERE workspace_id = $1 OR (workspace_id IS NULL AND repo = $2) ORDER BY number`,
    [ids.ws, MODEL_REPO],
  );
  assert.deepEqual(prs.map((p) => `${p.scope}#${p.number}:${p.kind}:${p.state}`), [
    "caso#7:miglioramento:unita",
    "famiglia#9:miglioramento:unita",
    "modello#38:miglioramento:unita",
    "modello#39:miglioramento:unita",
    "modello#40:miglioramento:chiusa",
    "modello#41:miglioramento:aperta",
    "modello#43:ricetta:aperta",
  ]);
  assert.equal(String(prs.find((p) => p.number === 7)?.use_case_id).toLowerCase(), xx0049.toLowerCase());
  const proposals = prs.filter((p) => p.kind === "miglioramento");
  assert.deepEqual({ proposed: proposals.length, merged: proposals.filter((p) => p.state === "unita").length }, fx.FIXTURE_IMPROVEMENTS_VIEW.last90);

  // Il cambio del «Programma».
  const [rate] = await q(`SELECT usd_eur_rate::float8 AS r FROM program_settings WHERE workspace_id = $1`, [ids.ws]);
  assert.equal(rate.r, fx.FIXTURE_USD_EUR_RATE);
});

test("(B6) i fatti dell'Agent Factory finti: il repository di XX-0049, le firme del G3, le modifiche unite con le sessioni", opts, async () => {
  const code = new Map(useCaseIds.map((id, i) => [id.toLowerCase(), fx.FIXTURE_CASES[i].code as string]));
  const codeOf = (id: unknown) => code.get(String(id).toLowerCase()) ?? String(id);
  const repos = await q(`SELECT use_case_id, repo, folder FROM use_case_repos WHERE workspace_id = $1`, [ids.ws]);
  assert.deepEqual(repos.map((r) => `${codeOf(r.use_case_id)}:${r.repo}:${r.folder}`), [`XX-0049:${fx.FIXTURE_FAMILY_REPO}:casi/xx-0049`]);
  // Le firme: già decise, una per caso anche rilanciando, tanti giorni dopo l'approvazione del progetto; nessuna persona.
  const signed = await q(
    `SELECT c.portfolio_use_case_id AS use_case_id, g.decision, g.approvals, g.computed, g.proposed_by_user_id,
       extract(epoch FROM g.decided_at - p.approved_at) / 86400 AS days
     FROM uc_gate_reviews g JOIN uc_cases c ON c.id = g.case_id
     JOIN use_case_projects p ON p.use_case_id = c.portfolio_use_case_id AND p.version = 1
     WHERE c.workspace_id = $1 AND g.gate_key = 'G3' ORDER BY days`,
    [ids.ws],
  );
  assert.deepEqual(
    signed.map((g) => [codeOf(g.use_case_id), g.decision, Number(g.days), g.approvals, g.proposed_by_user_id]),
    [
      ["XX-0049", "approvato", 30, [], null],
      ["XX-0014", "approvato", 38, [], null],
    ],
  );
  assert.deepEqual(signed[0].computed, { fonte: "fabbrica", gate: "G3", datiFinti: true });
  // Le modifiche unite, ognuna con la sua sessione legata dall'indirizzo della PR.
  const merged = await q(
    `SELECT p.use_case_id, count(*)::int AS prs, sum(s.cost_usd)::float8 AS usd FROM use_case_pull_requests p
     JOIN use_case_build_sessions s ON s.use_case_id = p.use_case_id AND s.pr_url = 'https://github.com/' || p.repo || '/pull/' || p.number
     WHERE p.workspace_id = $1 AND p.state = 'unita' AND p.repo = $2 GROUP BY p.use_case_id`,
    [ids.ws, fx.FIXTURE_FAMILY_REPO],
  );
  assert.deepEqual(Object.fromEntries(merged.map((m) => [codeOf(m.use_case_id), [m.prs, Math.round(Number(m.usd) * 100) / 100]])), {
    "XX-0013": [3, 9.3],
    "XX-0014": [3, 12.6],
    "XX-0049": [5, 21],
    "XX-0050": [2, 8.4],
  });
  const [sessions] = await q(`SELECT count(*)::int AS n FROM use_case_build_sessions WHERE workspace_id = $1`, [ids.ws]);
  assert.equal(sessions.n, 13, "una sessione per modifica unita, anche rilanciando");

  // Il pannello «Ricette» letto davvero: le quattro misure di «Rispondi» (le sintesi danno «senza correzioni» e il costo per
  // esecuzione), «di solito 34 giorni» e 4,20 USD come nella specifica; «Leggi» 3,10 USD per modifica.
  const pageCases = fx.FIXTURE_CASES.map((c, i) => ({ useCaseId: useCaseIds[i], caseId: caseIds[i], code: c.code as string, title: c.title as string, station: c.station }));
  const view = await (await import("../../db/queries/factory-recipes.ts")).loadFactoryRecipes(exec, { workspaceId: ids.ws, cases: pageCases, now: NOW });
  assert.ok(view);
  const [rispondi, leggi] = view.recipes;
  assert.deepEqual([rispondi.key, rispondi.measures.daysToExercise, rispondi.measures.costPerMergedPrUsd], ["rispondi", 34, 4.2]);
  assert.ok(rispondi.measures.cleanRatio !== null && rispondi.measures.cleanRatio > 0.9 && rispondi.measures.cleanRatio <= 1, String(rispondi.measures.cleanRatio));
  assert.ok(rispondi.measures.costPerRunUsd !== null && rispondi.measures.costPerRunUsd > 0, String(rispondi.measures.costPerRunUsd));
  assert.deepEqual([leggi.key, leggi.measures.daysToExercise, leggi.measures.costPerMergedPrUsd], ["leggi-e-prepara", null, 3.1]);

  // La coda delle proposte letta davvero: Lateral Space che costruisce XX-0049 legge «6, approvate 4»; chi costruisce solo
  // XX-0014, fuori dalla famiglia registrata, conta solo il modello.
  const fi = await import("../../db/queries/factory-improvements.ts");
  const proposalCases = pageCases.map((c) => ({ ...c, repo: c.code === "XX-0049" ? fx.FIXTURE_FAMILY_REPO : null }));
  const queue = async (builds: string) =>
    fi.loadFactoryImprovements(exec, { workspaceId: ids.ws, userId: ids.user, isLateralSpace: true, cases: proposalCases, builderOf: new Set([useCaseIds[fx.FIXTURE_CASES.findIndex((c) => c.code === builds)]]), now: NOW });
  const lead = await queue("XX-0049");
  assert.deepEqual(lead?.last90, fx.FIXTURE_IMPROVEMENTS_VIEW.last90);
  assert.deepEqual(lead?.items.map((i) => i.key), [`proposta:${MODEL_REPO}#43`, `proposta:${MODEL_REPO}#41`]);
  assert.deepEqual((await queue("XX-0014"))?.last90, { proposed: 4, merged: 2 });
});
