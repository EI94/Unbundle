import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

// I dati finti della 8.3b nel database (B1, `fixtures-sql.ts`): passano i vincoli della 0046 e della 0045, si possono
// rilanciare senza doppioni, e le sintesi danno gli stessi numeri delle misure (il lavoro, «senza correzioni», il costo).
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
let fx: typeof import("./fixtures.ts");
let fxSql: typeof import("./fixtures-sql.ts");
let rows: typeof import("./rows.ts");

const suffix = randomBytes(3).toString("hex");
const MODEL_REPO = `Voltaen/agent-factory-modello-${suffix}`;
const ids = { org: randomUUID(), ws: randomUUID(), user: randomUUID() };
const useCaseIds: string[] = [];
const NOW = new Date();

before(async () => {
  if (!enabled) return;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  const ensure = await import("../../db/ensure-schema.ts");
  await ensure.ensureDbSchema();
  fx = await import("./fixtures.ts");
  fxSql = await import("./fixtures-sql.ts");
  rows = await import("./rows.ts");
  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova 8.3b', $2)`, [ids.org, `org-83b-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Workspace di prova 8.3b')`, [ids.ws, ids.org]);
  for (const c of fx.FIXTURE_CASES) {
    const id = randomUUID();
    useCaseIds.push(id);
    await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, $3, $4)`, [id, ids.ws, c.title, c.code]);
  }
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM factory_improvements WHERE workspace_id IS NULL AND repo = $1`, [MODEL_REPO]);
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
});

test("i dati finti entrano nel database con i vincoli della 0046 e della 0045, due volte senza doppioni", opts, async () => {
  const statements = fxSql.valueFixtureStatements({ workspaceId: ids.ws, useCaseIds, now: NOW, modelRepo: MODEL_REPO });
  for (const s of statements) await q(s.text, [...s.params]);
  for (const s of fxSql.valueFixtureStatements({ workspaceId: ids.ws, useCaseIds, now: NOW, modelRepo: MODEL_REPO })) await q(s.text, [...s.params]);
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
