import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

// Il pannello «Ricette» sul database di prova dell'hub (rilascio 8.3b, B4; RILASCIO-8.3-SPEC.md §3.4.6, §4.3; il contratto
// in RILASCIO-8.3b-CONTRATTO.md §B4), sui dati finti della 8.3b (`valore/fixtures-sql.ts`: le ricette dei progetti e le
// sintesi delle esecuzioni) più le firme del G3, i passaggi del dossier, le modifiche unite e le sessioni:
// - la ricetta di ogni caso è quella dell'ultima versione del progetto; le misure sono quelle della specifica, sui soli
//   casi che chi guarda vede, con le esecuzioni degli ultimi 90 giorni;
// - mai una ricetta, un codice o una misura di un caso che chi guarda non vede: un caso dello stesso workspace fuori
//   dalla pagina, un caso d'altri passato per sbaglio, una coppia use case-caso che non torna;
// - «c'è la v2» solo rispetto ai casi visibili.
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
type Station = import("../../use-cases/factory/line.ts").Station;
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let exec: import("../uc-executor.ts").UcExecutor;
let recipes: typeof import("./factory-recipes.ts");
let fx: typeof import("../../use-cases/valore/fixtures.ts");

const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
const MODEL_REPO = `Voltaen/agent-factory-modello-${suffix}`;
const FAMILY = `Voltaen/esempio-famiglia-${suffix}`;
/** I dati finti con i mesi di `fixtures.ts` (marzo 2027 è il mese prima di oggi). */
const FIXTURE_NOW = new Date("2027-04-10T10:00:00.000Z");
/** La lettura del pannello: le sintesi finte (dal 1° gennaio al 26 marzo 2027) stanno tutte negli ultimi 90 giorni. */
const NOW = new Date("2027-03-31T00:00:00.000Z");
const DAY = 86_400_000;
/** L'approvazione dei progetti finti (`fixtures-sql.ts`). */
const APPROVED = Date.parse("2026-11-20T10:00:00.000Z");
const at = (days: number, from = APPROVED) => new Date(from + days * DAY).toISOString();

const ids = { org: randomUUID(), ws: randomUUID(), wsB: randomUUID(), template: randomUUID() };
/** Gli use case e i casi dei dati finti, nell'ordine di `FIXTURE_CASES`; poi uno fuori dalla pagina e uno d'altri. */
const useCase = new Map<string, string>();
const dossier = new Map<string, string>();
const HIDDEN = "XX-0099";
const ELSEWHERE = "XX-0098";

/** Un caso della pagina per `loadFactoryRecipes`. */
function pageCase(code: string, station: Station = "esercizio") {
  return { useCaseId: useCase.get(code)!, caseId: dossier.get(code)!, code, title: `Titolo di ${code}`, station };
}
const fixturePage = () => fx.FIXTURE_CASES.map((c) => pageCase(c.code, c.station as Station));

/** Le modifiche unite, di solito il giorno prima della lettura (`NOW`); `mergedAt` per una più vecchia. */
async function mergedPrs(code: string, prs: Array<{ number: number; cost: number | null; task?: string; mergedAt?: string }>, ws = ids.ws): Promise<void> {
  for (const pr of prs) {
    let taskId: string | null = null;
    if (pr.task) {
      const [task] = await q(`INSERT INTO use_case_tasks (use_case_id, workspace_id, ref, title, status, source) VALUES ($1, $2, $3, 'Compito di prova', 'fatto', 'progetto') RETURNING id`, [
        useCase.get(code),
        ws,
        pr.task,
      ]);
      taskId = String(task.id);
    }
    await q(
      `INSERT INTO use_case_pull_requests (use_case_id, workspace_id, task_id, repo, number, branch, state, opened_at, merged_at)
       VALUES ($1, $2, $3, $4, $5, 'ramo-di-prova', 'unita', $6::timestamptz - interval '2 days', $6::timestamptz)`,
      [useCase.get(code), ws, taskId, FAMILY, pr.number, pr.mergedAt ?? new Date(NOW.getTime() - DAY).toISOString()],
    );
    if (pr.cost === null) continue;
    // La sessione legata alla modifica: dall'indirizzo della PR, o (con il compito) dal compito.
    await session(code, pr.cost, pr.task ? { task: pr.task } : { pr: pr.number }, ws);
  }
}

async function session(code: string, cost: number, link: { pr?: number; task?: string }, ws = ids.ws): Promise<void> {
  await q(
    `INSERT INTO use_case_build_sessions (use_case_id, workspace_id, session_key, task_ref, harness, cost_usd, duration_seconds, outcome, pr_url, ended_at)
     VALUES ($1, $2, $3, $4, 'claude_code', $5, 600, 'pr', $6, now())`,
    [useCase.get(code), ws, randomBytes(32).toString("hex"), link.task ?? null, cost, link.pr ? `https://github.com/${FAMILY}/pull/${link.pr}` : null],
  );
}

async function runs(code: string, n: number, o: { at: string; outcome: string | null; cost: number }, ws = ids.ws): Promise<void> {
  await q(
    `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, run_ref, outcome, duration_ms, cost_usd, occurred_at, step, human_outcome, human_outcome_at)
     SELECT $1::uuid, $2::uuid, $3::text || lpad(g::text, 4, '0'), 'fatto', 900, $4::numeric, $5::timestamptz, '2_approva_una_persona', $6::text,
       CASE WHEN $6::text IS NULL THEN NULL ELSE $5::timestamptz END
     FROM generate_series(1, $7::int) AS g`,
    [ws, useCase.get(code), `b4-${code.toLowerCase()}-${randomBytes(2).toString("hex")}-`, o.cost, o.at, o.outcome, n],
  );
}

async function project(code: string, version: number, status: string, recipe: { key: string; version: number; name: string } | null, ws = ids.ws): Promise<void> {
  const steps = recipe ? JSON.stringify([{ titolo: "Legge la richiesta", fisso: false }, { titolo: "Approvazione o invio, secondo il gradino", fisso: true }]) : null;
  await q(
    `INSERT INTO use_case_projects (use_case_id, workspace_id, version, status, approved_at, recipe_key, recipe_version, recipe_name, recipe_steps)
     VALUES ($1::uuid, $2::uuid, $3::int, $4::text, CASE WHEN $4::text = 'approvato' THEN now() END, $5::text, $6::int, $7::text, $8::jsonb)`,
    [useCase.get(code), ws, version, status, recipe?.key ?? null, recipe?.version ?? null, recipe?.name ?? null, steps],
  );
}

before(async () => {
  if (!enabled) return;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  await (await import("../ensure-schema.ts")).ensureDbSchema();
  exec = (await import("../uc-executor.ts")).ucExecutorForUrl(url!);
  recipes = await import("./factory-recipes.ts");
  fx = await import("../../use-cases/valore/fixtures.ts");
  const fxSql = await import("../../use-cases/valore/fixtures-sql.ts");

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova 8.3b B4', $2)`, [ids.org, `org-83b-b4-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Workspace di prova B4'), ($3, $2, 'Altro workspace di prova B4')`, [ids.ws, ids.org, ids.wsB]);
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova B4', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.b4_${suffix}`, randomBytes(32).toString("hex")],
  );
  const all = [...fx.FIXTURE_CASES.map((c) => ({ code: c.code as string, ws: ids.ws })), { code: HIDDEN, ws: ids.ws }, { code: ELSEWHERE, ws: ids.wsB }];
  for (const c of all) {
    const uc = randomUUID();
    const caseId = randomUUID();
    useCase.set(c.code, uc);
    dossier.set(c.code, caseId);
    await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, $3, $4)`, [uc, c.ws, `Titolo di ${c.code}`, c.code]);
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova B4', 'pronto_sviluppo', now())`,
      [caseId, c.ws, ids.org, uc, ids.template, `B4-${SUFFIX}-${c.code.slice(3)}`],
    );
  }
  // I dati finti: le misure, le sintesi (gennaio-marzo 2027), le ricette dei progetti, le proposte, il cambio.
  for (const s of fxSql.valueFixtureStatements({ workspaceId: ids.ws, useCaseIds: fx.FIXTURE_CASES.map((c) => useCase.get(c.code)!), now: FIXTURE_NOW, modelRepo: MODEL_REPO })) {
    await q(s.text, [...s.params]);
  }

  // L'esercizio: XX-0049 con la firma del G3 dopo 30 giorni (e «In esercizio» più tardi, che non conta); XX-0014 dal
  // passaggio a «In rodaggio» dopo 38 giorni (prima, «In prova», che non conta); XX-0013 non c'è ancora arrivato.
  await q(
    `INSERT INTO uc_gate_reviews (id, case_id, gate_key, computed, catalog_revision, summary_text_hash, decision, approvals, proposed_at, decided_at, created_at)
     VALUES ($1, $2, 'G3', '{"fonte": "fabbrica"}'::jsonb, 1, $3, 'approvato', '[]'::jsonb, $4, $4, $4)`,
    [randomUUID(), dossier.get("XX-0049"), randomBytes(32).toString("hex"), at(30)],
  );
  const move = (code: string, from: string, to: string, when: string) =>
    q(
      `INSERT INTO uc_events (workspace_id, case_id, actor_type, event_type, target_type, from_state, to_state, created_at)
       VALUES ($1, $2, 'sistema', 'caso.stato_cambiato', 'caso', $3, $4, $5)`,
      [ids.ws, dossier.get(code), from, to, when],
    );
  await move("XX-0049", "stabilizzazione", "in_esercizio", at(60));
  await move("XX-0014", "in_sviluppo", "collaudo", at(20));
  await move("XX-0014", "collaudo", "stabilizzazione", at(38));
  // Un G3 ancora proposto non è una firma.
  await q(
    `INSERT INTO uc_gate_reviews (id, case_id, gate_key, computed, catalog_revision, summary_text_hash, decision, proposed_at, created_at)
     VALUES ($1, $2, 'G3', '{}'::jsonb, 1, $3, 'proposto', $4, $4)`,
    [randomUUID(), dossier.get("XX-0013"), randomBytes(32).toString("hex"), at(5)],
  );

  // Le modifiche unite e la spesa delle sessioni legate a loro: «Rispondi» 42 USD su 10 modifiche, «Leggi» 9,30 su 3.
  await mergedPrs("XX-0049", [101, 102, 103, 104, 105].map((number) => ({ number, cost: 4.2 })));
  await q(
    `INSERT INTO use_case_pull_requests (use_case_id, workspace_id, repo, number, branch, state, opened_at) VALUES ($1, $2, $3, 106, 'ramo-aperto', 'aperta', now())`,
    [useCase.get("XX-0049"), ids.ws, FAMILY],
  );
  await session("XX-0049", 50, { pr: 106 }); // la modifica è ancora aperta: non conta
  await session("XX-0049", 7, {}); // nessuna modifica: non conta
  await mergedPrs("XX-0014", [{ number: 201, cost: 4.2 }, { number: 202, cost: 4.2 }, { number: 203, cost: 4.2, task: "T-1" }]);
  await mergedPrs("XX-0050", [{ number: 301, cost: 4.2 }, { number: 302, cost: 4.2 }]);
  await mergedPrs("XX-0013", [401, 402, 403].map((number) => ({ number, cost: 3.1 })));
  // (B6b) Due modifiche unite 120 giorni prima della lettura, care: fuori dai 90 giorni, come le esecuzioni.
  await mergedPrs("XX-0013", [404, 405].map((number) => ({ number, cost: 50, mergedAt: new Date(NOW.getTime() - 120 * DAY).toISOString() })));

  // Le esecuzioni oltre i 90 giorni non contano: dieci rifiutate e care, di XX-0049, il 21 dicembre 2026.
  await runs("XX-0049", 10, { at: "2026-12-21T09:00:00.000Z", outcome: "rifiutata", cost: 9.99 });

  // Il caso fuori dalla pagina (stesso workspace): «Rispondi» v3, in esercizio, con modifiche e esecuzioni che
  // cambierebbero ogni misura. Il caso d'altri: «Rispondi» v4.
  await project(HIDDEN, 1, "approvato", { key: "rispondi", version: 3, name: "Rispondi, la versione che non vedi" });
  await q(
    `INSERT INTO uc_gate_reviews (id, case_id, gate_key, computed, catalog_revision, summary_text_hash, decision, approvals, proposed_at, decided_at, created_at)
     VALUES ($1, $2, 'G3', '{}'::jsonb, 1, $3, 'approvato', '[]'::jsonb, now(), now(), now())`,
    [randomUUID(), dossier.get(HIDDEN), randomBytes(32).toString("hex")],
  );
  await mergedPrs(HIDDEN, [501, 502, 503, 504].map((number) => ({ number, cost: 100 })));
  await runs(HIDDEN, 30, { at: "2027-03-20T09:00:00.000Z", outcome: "rifiutata", cost: 9.99 });
  await project(ELSEWHERE, 1, "approvato", { key: "rispondi", version: 4, name: "Rispondi d'altri" }, ids.wsB);
  await runs(ELSEWHERE, 30, { at: "2027-03-20T09:00:00.000Z", outcome: "rifiutata", cost: 9.99 }, ids.wsB);
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM factory_improvements WHERE workspace_id IS NULL AND repo = $1`, [MODEL_REPO]);
  await q(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [[ids.ws, ids.wsB]]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
});

test("le ricette dei casi della pagina, dai progetti: passi e use case della versione più nuova fra quelli visibili", opts, async () => {
  const view = await recipes.loadFactoryRecipes(exec, { workspaceId: ids.ws, cases: [...fixturePage(), pageCase(ELSEWHERE)], now: NOW });
  assert.ok(view);
  assert.deepEqual(view.recipes.map((r) => `${r.key}@${r.latestVersion}:${r.useCases.map((u) => `${u.code}@${u.version}:${u.station}`).join(",")}`), [
    "rispondi@2:XX-0049@2:esercizio,XX-0014@1:esercizio,XX-0050@1:costruzione,XX-0052@2:impostazione",
    "leggi-e-prepara@1:XX-0013@1:esercizio",
  ]);
  const [rispondi, leggi] = view.recipes;
  assert.equal(rispondi.name, fx.FIXTURE_RECIPES.rispondi.name);
  assert.deepEqual(rispondi.steps, fx.FIXTURE_RECIPES.rispondi.steps[2]);
  assert.deepEqual(rispondi.useCases[0], { ...pageCase("XX-0049"), version: 2 }, "il codice, il titolo e la stazione della pagina");
  assert.deepEqual(view.oldRecipeQueue, [
    {
      key: "ricetta:rispondi",
      text: "2 use case hanno «Rispondi alle richieste in arrivo» v1, c'è la v2: guarda che cosa cambia e decidi nel caso.",
      href: `/dashboard/${ids.ws}/agent-factory?apri=ricette`,
      external: false,
    },
  ]);
  // Le misure: XX-0049 in esercizio dopo 30 giorni (il G3) e XX-0014 dopo 38 (il passaggio a «In rodaggio»): di solito 34.
  // 42 USD per 10 modifiche unite. Le sintesi finte: 141 + 70 senza correzioni su 150 + 70 esiti; 228,27 + 3,50 USD su 220.
  assert.deepEqual(rispondi.measures, { daysToExercise: 34, costPerMergedPrUsd: 4.2, cleanRatio: 211 / 220, costPerRunUsd: 1.0535 });
  // XX-0013: nessun esercizio (un G3 solo proposto non firma), nessun esito; 9,30 USD per 3 modifiche, 20 esecuzioni da 0,05.
  // (B6b) Le due unite 120 giorni prima (100 USD) non contano: le modifiche unite degli ultimi 90 giorni.
  assert.deepEqual(leggi.measures, { daysToExercise: null, costPerMergedPrUsd: 3.1, cleanRatio: null, costPerRunUsd: 0.05 });
  // Il caso fuori dalla pagina e quello d'altri non ci sono in nessun modo: né la v3 o la v4, né il codice, né il nome.
  const text = JSON.stringify(view);
  for (const leak of [HIDDEN, ELSEWHERE, "la versione che non vedi", "Rispondi d'altri", useCase.get(HIDDEN)!, useCase.get(ELSEWHERE)!]) assert.ok(!text.includes(leak), leak);
});

test("chi vede meno casi vede meno: le ricette, «c'è la v2» e le misure solo dai suoi casi", opts, async () => {
  const view = await recipes.loadFactoryRecipes(exec, { workspaceId: ids.ws, cases: [pageCase("XX-0014"), pageCase("XX-0050", "costruzione")], now: NOW });
  assert.ok(view);
  assert.deepEqual(view.recipes.map((r) => [r.key, r.latestVersion, r.useCases.map((u) => u.code)]), [["rispondi", 1, ["XX-0014", "XX-0050"]]]);
  assert.deepEqual(view.oldRecipeQueue, [], "la v2 la usano solo casi che non vede");
  assert.deepEqual(view.recipes[0].measures, { daysToExercise: 38, costPerMergedPrUsd: 4.2, cleanRatio: 1, costPerRunUsd: 0.05 });
  assert.ok(!JSON.stringify(view).includes("XX-0049"));
  // Una coppia use case-caso che non torna non si legge; un caso di un altro workspace nemmeno.
  const mixed = { ...pageCase("XX-0049"), caseId: dossier.get("XX-0014")! };
  assert.deepEqual(await recipes.loadFactoryRecipes(exec, { workspaceId: ids.ws, cases: [mixed], now: NOW }), { recipes: [], oldRecipeQueue: [] });
  assert.deepEqual(await recipes.loadFactoryRecipes(exec, { workspaceId: ids.wsB, cases: [pageCase("XX-0049")], now: NOW }), { recipes: [], oldRecipeQueue: [] });
  // Il caso d'altri, nel suo workspace, si vede lì.
  const elsewhere = await recipes.loadFactoryRecipes(exec, { workspaceId: ids.wsB, cases: [pageCase(ELSEWHERE)], now: NOW });
  assert.deepEqual(elsewhere?.recipes.map((r) => [r.key, r.latestVersion]), [["rispondi", 4]]);
});

test("la ricetta è quella dell'ultima versione del progetto: una versione aperta la cambia, una superata no", opts, async () => {
  // XX-0050 apre la versione 2 del progetto con «Rispondi» v2; XX-0052 la apre senza ricetta (e allora esce dal pannello).
  await project("XX-0050", 2, "in_corso", { key: "rispondi", version: 2, name: "Rispondi alle richieste in arrivo" });
  await project("XX-0052", 2, "in_corso", null);
  // Una versione superata non conta, anche se dice un'altra ricetta.
  await project("XX-0013", 9, "superato", { key: "abbina", version: 1, name: "Abbina e riconcilia" });
  const view = await recipes.loadFactoryRecipes(exec, { workspaceId: ids.ws, cases: fixturePage(), now: NOW });
  assert.ok(view);
  assert.deepEqual(view.recipes.map((r) => `${r.key}@${r.latestVersion}:${r.useCases.map((u) => `${u.code}@${u.version}`).join(",")}`), [
    "rispondi@2:XX-0049@2,XX-0014@1,XX-0050@2",
    "leggi-e-prepara@1:XX-0013@1",
  ]);
  assert.equal(view.oldRecipeQueue[0].text, "1 use case ha «Rispondi alle richieste in arrivo» v1, c'è la v2: guarda che cosa cambia e decidi nel caso.");
  // La versione aperta ha la sua copia dei passi (due): la riga dice i passi del primo caso alla v2, nell'ordine della pagina.
  assert.equal(view.recipes[0].steps.length, fx.FIXTURE_RECIPES.rispondi.steps[2].length);
});
