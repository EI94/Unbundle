import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

// La pagina «Agent Factory» con la 8.3b sul database di prova dell'hub (B4; il contratto in RILASCIO-8.3b-CONTRATTO.md §2 e
// §B4), sui dati finti della 8.3b (`valore/fixtures.ts`, `valore/fixtures-sql.ts`):
// - «Da fare per te» chiede le voci `valore_*` ai loro produttori (B2, B3, B5) sui casi della pagina di chi guarda, con chi
//   guarda, i casi che costruisce e i domini di Lateral Space; tiene solo le voci di quei casi, con un tipo noto e una
//   frase; un produttore che lancia non fa cadere la pagina (produttori finti);
// - i produttori veri sono le tre cuciture del contratto e, sui dati finti, danno al responsabile le voci dei suoi casi
//   (il referente che manca, il costo sopra la stima) e a chi costruisce solo le sue;
// - il modello della pagina mette insieme le voci e il pannello «Ricette» di chi guarda: chi costruisce tre casi vede le
//   ricette di quei tre, il responsabile di tutti le vede tutte;
// - (B4↔B5) ogni persona che la campanella `miglioramento` raggiunge apre il pannello da `?apri=ricette`, con o senza ricette
//   (sviluppo di Lateral Space senza essere manager, chi costruisce da fuori); le proposte al modello solo a Lateral Space.
// Dati inventati.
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
type Contract = typeof import("../../use-cases/valore/contract.ts");
type ValueTodo = import("../../use-cases/valore/contract.ts").ValueTodo;
type ValueTodoInput = import("../../use-cases/valore/contract.ts").ValueTodoInput;
type Line = typeof import("./use-case-factory-line.ts");
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let exec: import("../uc-executor.ts").UcExecutor;
let line: Line;
let view: typeof import("../../../components/agent-factory/factory-view.ts");
let recipes: typeof import("./factory-recipes.ts");
let fx: typeof import("../../use-cases/valore/fixtures.ts");
let kinds: Contract["VALUE_TODO_KINDS"];
let fi: typeof import("./factory-improvements.ts");
let isLateralSpaceEmail: typeof import("../../uc/lateral-space.ts").isLateralSpaceEmail;
let canReviewWorkspacePortfolio: typeof import("../../workspace-permissions.ts").canReviewWorkspacePortfolio;

const suffix = randomBytes(3).toString("hex");
const SUFFIX = suffix.toUpperCase();
const MODEL_REPO = `Voltaen/agent-factory-modello-${suffix}`;
const LS = ["ls.test"];
const NOW = new Date("2027-04-10T10:00:00.000Z");
const ids = { org: randomUUID(), ws: randomUUID(), template: randomUUID(), lead: randomUUID(), builder: randomUUID(), external: randomUUID(), dev: randomUUID() };
/** Le persone della prova: l'e-mail (verificata) e il ruolo nel workspace, come li legge la pagina. */
const PEOPLE = {
  lead: { email: `responsabile-${suffix}@ls.test`, role: "analyst" },
  builder: { email: `sviluppo-${suffix}@ls.test`, role: "analyst" },
  // (B4↔B5) Chi costruisce XX-0049 da fuori (8.0c: revisore nel workspace, la concessione, la riga osservatore).
  external: { email: `da-fuori-${suffix}@esterni.test`, role: "analyst" },
  // (B4↔B5) Sviluppo di Lateral Space in XX-0012 (senza ricetta), Contributore: non è il manager della pagina.
  dev: { email: `sviluppo-due-${suffix}@ls.test`, role: "contributor" },
} as const;
/** (B4↔B5) Il repository di famiglia di XX-0012, solo di questa prova. */
const OTHER_FAMILY = `Prova/famiglia-${suffix}`;
const useCase = new Map<string, string>();
const dossier = new Map<string, string>();
/** Il dossier dei casi finti: i quattro in esercizio «In rodaggio», gli altri come la loro stazione. */
const STATUS: Record<string, string> = { "XX-0049": "stabilizzazione", "XX-0012": "stabilizzazione", "XX-0013": "stabilizzazione", "XX-0014": "stabilizzazione", "XX-0050": "in_sviluppo", "XX-0052": "pronto_sviluppo" };
/** Chi costruisce: sviluppatore di Lateral Space in tre casi; il responsabile in tutti. */
const BUILT = ["XX-0049", "XX-0014", "XX-0050"];

/** Gli id dei dati finti diventano quelli del database: workspace, use case e casi, anche dentro i link. */
function remap(text: string): string {
  let out = text.split(fx.FIXTURE_WORKSPACE_ID).join(ids.ws);
  for (const c of fx.FIXTURE_CASES) out = out.split(c.useCaseId).join(useCase.get(c.code)!).split(c.caseId).join(dossier.get(c.code)!);
  return out;
}
const fixtureTodo = (kind: string): ValueTodo => {
  const t = fx.FIXTURE_VALUE_TODOS.find((x) => x.kind === kind)!;
  return { ...t, useCaseId: remap(t.useCaseId), href: remap(t.href) };
};
const codeOf = (useCaseId: string) => [...useCase.entries()].find(([, id]) => id === useCaseId)?.[0] ?? useCaseId;
const valueItems = (todos: Awaited<ReturnType<Line["loadFactoryOverview"]>>["todos"]) =>
  todos.filter((t) => (kinds as readonly string[]).includes(t.kind)).map((t) => `${t.kind}:${t.code}:${t.button ?? "-"}:${t.path === remap(fixtureTodo(t.kind).href) ? "link del produttore" : t.path}`);

/** I produttori finti: la misura e il referente (B2), il costo che lancia (B3), «migliora» con voci da scartare (B5). */
function producers(seen: ValueTodoInput[]) {
  return [
    async (_executor: unknown, input: ValueTodoInput) => {
      seen.push(input);
      return [fixtureTodo("valore_misura"), fixtureTodo("valore_referente")];
    },
    async () => {
      throw new Error("guasto finto del produttore del costo");
    },
    async () => [
      fixtureTodo("valore_migliora"),
      { ...fixtureTodo("valore_migliora"), kind: "valore_altro" } as unknown as ValueTodo,
      { ...fixtureTodo("valore_migliora"), text: "   " },
      { ...fixtureTodo("valore_migliora"), useCaseId: randomUUID() },
    ],
  ] as unknown as Parameters<Line["loadFactoryOverview"]>[1]["valueTodoProducers"];
}

before(async () => {
  if (!enabled) return;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  await (await import("../ensure-schema.ts")).ensureDbSchema();
  exec = (await import("../uc-executor.ts")).ucExecutorForUrl(url!);
  line = await import("./use-case-factory-line.ts");
  view = await import("../../../components/agent-factory/factory-view.ts");
  recipes = await import("./factory-recipes.ts");
  fx = await import("../../use-cases/valore/fixtures.ts");
  kinds = (await import("../../use-cases/valore/contract.ts")).VALUE_TODO_KINDS;
  fi = await import("./factory-improvements.ts");
  ({ isLateralSpaceEmail } = await import("../../uc/lateral-space.ts"));
  ({ canReviewWorkspacePortfolio } = await import("../../workspace-permissions.ts"));
  const fxSql = await import("../../use-cases/valore/fixtures-sql.ts");

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova 8.3b pagina', $2)`, [ids.org, `org-83b-pagina-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Cliente di prova 8.3b')`, [ids.ws, ids.org]);
  for (const person of Object.keys(PEOPLE) as Array<keyof typeof PEOPLE>) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [ids[person], PEOPLE[person].email, `Persona ${person}`]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, ids[person], PEOPLE[person].role]);
  }
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova 8.3b', 'prova', '{"confidential": false}'::jsonb, $3)`,
    [ids.template, `prova.pagina83b_${suffix}`, randomBytes(32).toString("hex")],
  );
  for (const c of fx.FIXTURE_CASES) {
    const uc = randomUUID();
    const caseId = randomUUID();
    useCase.set(c.code, uc);
    dossier.set(c.code, caseId);
    await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, $3, $4)`, [uc, ids.ws, c.title, c.code]);
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova 8.3b', $7, now())`,
      [caseId, ids.ws, ids.org, uc, ids.template, `PG-${SUFFIX}-${c.code.slice(3)}`, STATUS[c.code]],
    );
    await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [caseId, ids.lead]);
    if (BUILT.includes(c.code)) await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_sviluppatore')`, [caseId, ids.builder]);
  }
  // I dati finti, con i fatti dell'Agent Factory (XX-0049 sul repository di famiglia, le firme del G3, le modifiche unite).
  const target = { workspaceId: ids.ws, useCaseIds: fx.FIXTURE_CASES.map((c) => useCase.get(c.code)!), now: NOW, modelRepo: MODEL_REPO };
  for (const s of [...fxSql.valueFixtureStatements(target), ...fxSql.factoryFixtureStatements(target)]) {
    await q(s.text, [...s.params]);
  }
  // (B4↔B5) Chi costruisce XX-0049 da fuori; lo sviluppo di Lateral Space in XX-0012, registrato su un'altra famiglia.
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'osservatore')`, [dossier.get("XX-0049"), ids.external]);
  await q(`INSERT INTO use_case_external_builders (workspace_id, user_id, use_case_id, added_by_user_id) VALUES ($1, $2, $3, $4)`, [ids.ws, ids.external, useCase.get("XX-0049"), ids.lead]);
  await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_sviluppatore')`, [dossier.get("XX-0012"), ids.dev]);
  await q(`INSERT INTO use_case_repos (use_case_id, workspace_id, repo, folder) VALUES ($1, $2, $3, 'casi/xx-0012')`, [useCase.get("XX-0012"), ids.ws, OTHER_FAMILY]);
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM factory_improvements WHERE workspace_id IS NULL AND repo = $1`, [MODEL_REPO]);
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ids.lead, ids.builder, ids.external, ids.dev]]);
});

test("le voci `valore_*`: chieste sui casi della pagina; solo quelle dei suoi casi; un produttore che lancia non fa cadere la pagina", opts, async () => {
  const seen: ValueTodoInput[] = [];
  const mine = await line.loadFactoryOverview(exec, { workspaceId: ids.ws, userId: ids.builder, seeAll: false, canSeeNeeds: true, lsDomains: LS, now: NOW, valueTodoProducers: producers(seen) });
  assert.deepEqual(mine.cases.map((c) => c.code), ["XX-0014", "XX-0049", "XX-0050"]);
  // Il produttore riceve i casi della pagina, i casi che chi guarda costruisce, chi guarda, i domini e l'istante.
  assert.equal(seen.length, 1);
  assert.deepEqual(
    { ...seen[0], cases: seen[0].cases.map((c) => [c.code, c.useCaseId === useCase.get(c.code), c.caseId === dossier.get(c.code)]), builderOf: [...seen[0].builderOf].map(codeOf).sort() },
    { workspaceId: ids.ws, userId: ids.builder, cases: [["XX-0014", true, true], ["XX-0049", true, true], ["XX-0050", true, true]], builderOf: BUILT.slice().sort(), lsDomains: LS, now: NOW },
  );
  assert.deepEqual(mine.builderOf.map(codeOf).sort(), BUILT.slice().sort());
  // Il referente di XX-0013 non è dei suoi casi; il tipo sconosciuto, la frase vuota e il caso inventato restano fuori.
  assert.deepEqual(valueItems(mine.todos), [
    "valore_misura:XX-0014:Chiedi di nuovo la misura:link del produttore",
    "valore_migliora:XX-0014:Lancia «migliora»:link del produttore",
  ]);
  const migliora = mine.todos.find((t) => t.kind === "valore_migliora");
  assert.deepEqual([migliora?.text, migliora?.count, migliora?.caseId], [fixtureTodo("valore_migliora").text, 37, dossier.get("XX-0014")]);

  // Il responsabile di tutti i casi: anche il referente di XX-0013; il costo (che lancia) mai.
  const all = await line.loadFactoryOverview(exec, { workspaceId: ids.ws, userId: ids.lead, seeAll: false, canSeeNeeds: true, lsDomains: LS, now: NOW, valueTodoProducers: producers([]) });
  assert.equal(all.cases.length, fx.FIXTURE_CASES.length);
  assert.deepEqual(valueItems(all.todos), [
    "valore_misura:XX-0014:Chiedi di nuovo la misura:link del produttore",
    "valore_referente:XX-0013:Indica il referente:link del produttore",
    "valore_migliora:XX-0014:Lancia «migliora»:link del produttore",
  ]);

  // Senza produttori finti: le tre cuciture del contratto.
  assert.equal(line.VALUE_TODO_PRODUCERS.length, 3);
  assert.equal(line.VALUE_TODO_PRODUCERS[0], (await import("./use-case-misura.ts")).measureTodos);
  assert.equal(line.VALUE_TODO_PRODUCERS[1], (await import("./use-case-valore.ts")).costTodos);
  assert.equal(line.VALUE_TODO_PRODUCERS[2], (await import("./factory-improvements.ts")).improvementTodos);
  const real = (todos: Awaited<ReturnType<Line["loadFactoryOverview"]>>["todos"]) =>
    todos.filter((t) => (kinds as readonly string[]).includes(t.kind)).map((t) => ({ kind: t.kind, code: t.code, caseId: t.caseId, button: t.button ?? null, text: t.text, path: t.path ?? null, count: t.count ?? null }));
  const scheda = (code: string, chapter: string) => `/dashboard/${ids.ws}/use-cases/${useCase.get(code)}?capitolo=${chapter}`;
  // Il responsabile di tutti i casi, sui dati finti: B2 non trova un referente (le misure finte non hanno richieste) per gli
  // use case con l'ultimo mese senza una risposta che conta, XX-0013 (proposta) e XX-0014 (proposta, febbraio senza
  // risposta); XX-0049 e XX-0012 hanno marzo confermato. B3: XX-0012 costa 76,09 USD al mese (70 € al cambio 0,92) contro
  // la stima di 50 €, a febbraio e a marzo. B5: nessun giudizio, nessun «migliora». Nell'ordine dei produttori, poi dei casi.
  const plain = await line.loadFactoryOverview(exec, { workspaceId: ids.ws, userId: ids.lead, seeAll: false, canSeeNeeds: true, lsDomains: LS, now: NOW });
  // (B6b) Il referente della misura si sceglie in «Misura del mese», nel progetto dell'agente: la voce porta lì.
  const referente = { kind: "valore_referente", button: "Indica il referente", text: "Nessun referente per la misura: indicalo in «Misura del mese».", count: null };
  const misura = (code: string) => `/dashboard/${ids.ws}/casi-duso/${dossier.get(code)}/costruzione#misura`;
  assert.deepEqual(real(plain.todos), [
    { ...referente, code: "XX-0013", caseId: dossier.get("XX-0013"), path: misura("XX-0013") },
    { ...referente, code: "XX-0014", caseId: dossier.get("XX-0014"), path: misura("XX-0014") },
    {
      kind: "valore_costo",
      code: "XX-0012",
      caseId: dossier.get("XX-0012"),
      button: "Aggiorna la stima",
      text: fixtureTodo("valore_costo").text,
      path: scheda("XX-0012", "valutazione"),
      count: null,
    },
  ]);
  assert.equal(fixtureTodo("valore_costo").text, "Il costo vero è il 40 % sopra la stima da 2 mesi: aggiorna «Benefici e costi».");
  // Chi costruisce tre casi senza esserne responsabile: niente dai produttori veri, e mai le voci degli altri casi
  // (XX-0012 e XX-0013 non sono nella sua pagina).
  const builderPlain = await line.loadFactoryOverview(exec, { workspaceId: ids.ws, userId: ids.builder, seeAll: false, canSeeNeeds: true, lsDomains: LS, now: NOW });
  assert.deepEqual(builderPlain.cases.map((c) => c.code), ["XX-0014", "XX-0049", "XX-0050"]);
  assert.deepEqual(real(builderPlain.todos), []);
  // Sulla pagina ogni voce ha il suo caso: mai una voce di un caso che la pagina non mostra.
  for (const overview of [plain, builderPlain]) {
    const shown = new Set(overview.cases.map((c) => c.code));
    for (const t of real(overview.todos)) assert.ok(shown.has(t.code), t.code);
  }
});

test("la pagina sui dati finti: «Da fare per te» con le voci della 8.3b e il pannello «Ricette» sui casi di chi guarda", opts, async () => {
  const model = async (userId: string) => {
    const overview = await line.loadFactoryOverview(exec, { workspaceId: ids.ws, userId, seeAll: false, canSeeNeeds: true, lsDomains: LS, now: NOW, valueTodoProducers: producers([]) });
    const read = await recipes.loadFactoryRecipes(exec, { workspaceId: ids.ws, cases: overview.cases.map((c) => ({ useCaseId: c.useCaseId, caseId: c.caseId, code: c.code, title: c.title, station: c.station })), now: NOW });
    return view.factoryScreenModel({ workspaceId: ids.ws, manager: false, overview, ciTodos: [], palette: null, station: null, clientName: "Cliente di prova", now: NOW, recipes: read, improvements: null });
  };
  const lead = await model(ids.lead);
  const valore = lead.todos.filter((t) => t.kind.startsWith("valore_"));
  assert.deepEqual(valore.map((t) => [t.row, t.code, t.why]), [
    ["Chiedi di nuovo la misura", "XX-0014", fixtureTodo("valore_misura").text],
    ["Indica il referente", "XX-0013", fixtureTodo("valore_referente").text],
    ["Lancia «migliora»", "XX-0014", fixtureTodo("valore_migliora").text],
  ]);
  for (const t of valore) assert.ok(t.href.startsWith(`/dashboard/${ids.ws}/`) && !t.external, t.href);
  assert.ok(lead.recipes);
  assert.deepEqual(lead.recipes.recipes.map((r) => r.row), ["Rispondi alle richieste in arrivo · v2 · 4 use case", "Leggi i documenti e prepara la bozza · v1 · 1 use case"]);
  // La stazione come nella riga della pagina: XX-0049 è «In rodaggio».
  assert.deepEqual(lead.recipes.recipes[0].useCases.map((u) => `${u.code} ${u.fact}`), ["XX-0014 In rodaggio · v1", "XX-0049 In rodaggio · v2", "XX-0050 Da costruire · v1", "XX-0052 Da costruire · v2"]);
  assert.deepEqual(lead.recipes.oldRecipes.map((o) => o.text), ["2 use case hanno «Rispondi alle richieste in arrivo» v1, c'è la v2: guarda che cosa cambia e decidi nel caso."]);
  assert.ok(view.factoryPanelKeys(lead).includes("ricette"));

  // Chi costruisce tre casi: solo le loro ricette e le loro misure; XX-0013 e la sua ricetta non ci sono.
  const builder = await model(ids.builder);
  assert.deepEqual(builder.recipes?.recipes.map((r) => r.row), ["Rispondi alle richieste in arrivo · v2 · 3 use case"]);
  assert.ok(!JSON.stringify(builder.recipes).includes("XX-0013") && !JSON.stringify(builder.recipes).includes("Leggi i documenti"));
  assert.deepEqual(builder.todos.filter((t) => t.kind.startsWith("valore_")).map((t) => t.code), ["XX-0014", "XX-0014"]);
});

test("(B4↔B5) la campanella `miglioramento` porta al pannello di chi raggiunge; le proposte al modello solo a Lateral Space", opts, async () => {
  // Due proposte aperte, come dal webhook di GitHub: una del caso XX-0049 sul repository di famiglia, una del caso XX-0012
  // sull'altro. Aperte 100 e 99 giorni fa (fuori dai 90 giorni), ferme da ieri.
  const DAY = 86_400_000;
  const pr = (repo: string, number: number, branch: string, openedDaysAgo: number) => ({
    action: "opened",
    repository: { full_name: repo, default_branch: "main" },
    pull_request: {
      number,
      state: "open",
      draft: false,
      merged_at: null,
      closed_at: null,
      created_at: new Date(NOW.getTime() - openedDaysAgo * DAY).toISOString(),
      updated_at: new Date(NOW.getTime() - DAY + number * 1000).toISOString(),
      labels: [],
      head: { ref: branch, repo: { full_name: repo } },
      base: { ref: "main" },
    },
  });
  for (const payload of [pr(fx.FIXTURE_FAMILY_REPO, 77, "migliora/xx-0049/regole-prezzo", 100), pr(OTHER_FAMILY, 5, "migliora/xx-0012/campi", 99)]) {
    assert.equal((await fi.applyImprovementEvent(exec, { event: "pull_request", payload, lsDomains: LS })).esito, "applicato");
  }
  const bells = await q(`SELECT recipient_user_id, use_case_id FROM use_case_notifications WHERE workspace_id = $1 AND kind = 'miglioramento'`, [ids.ws]);
  const who = (userId: unknown) => (Object.keys(PEOPLE) as Array<keyof typeof PEOPLE>).find((p) => ids[p] === String(userId)) ?? String(userId);
  assert.deepEqual(bells.map((b) => `${who(b.recipient_user_id)}:${codeOf(String(b.use_case_id))}`).sort(), ["builder:XX-0049", "dev:XX-0012", "external:XX-0049", "lead:XX-0012", "lead:XX-0049"]);

  // La pagina di ognuno, come la fa la pagina: Lateral Space è l'e-mail verificata; il manager è Lateral Space con un ruolo
  // da revisore; `builderOf` viene dalla lettura della pagina.
  const MODEL = (n: number) => `proposta:${MODEL_REPO}#${n}`;
  const FAM77 = `proposta:${fx.FIXTURE_FAMILY_REPO}#77`;
  const OTHER5 = `proposta:${OTHER_FAMILY}#5`;
  const expected: Record<keyof typeof PEOPLE, { cases: number; recipes: number; items: string[]; last90: { proposed: number; merged: number } }> = {
    // Il modello, il caso XX-0049 (#7) e la famiglia (#9): «6, approvate 4»; le due nuove sono fuori dai 90 giorni.
    lead: { cases: 6, recipes: 2, items: [MODEL(43), FAM77, OTHER5, MODEL(41)], last90: { proposed: 6, merged: 4 } },
    builder: { cases: 6, recipes: 2, items: [MODEL(43), FAM77, MODEL(41)], last90: { proposed: 6, merged: 4 } },
    // Da fuori: il suo caso e la sua famiglia, mai il modello.
    external: { cases: 1, recipes: 1, items: [FAM77], last90: { proposed: 2, merged: 2 } },
    // Lateral Space senza essere il manager: il modello sì; XX-0012 non ha una ricetta.
    dev: { cases: 1, recipes: 0, items: [MODEL(43), OTHER5, MODEL(41)], last90: { proposed: 4, merged: 2 } },
  };
  for (const person of [...new Set(bells.map((b) => who(b.recipient_user_id)))] as Array<keyof typeof PEOPLE>) {
    const isLateralSpace = isLateralSpaceEmail({ email: PEOPLE[person].email, emailVerified: true }, LS);
    const lsManager = isLateralSpace && canReviewWorkspacePortfolio(PEOPLE[person].role);
    const overview = await line.loadFactoryOverview(exec, { workspaceId: ids.ws, userId: ids[person], seeAll: lsManager, canSeeNeeds: true, lsDomains: LS, now: NOW });
    const read = await recipes.loadFactoryRecipes(exec, { workspaceId: ids.ws, cases: overview.cases.map((c) => ({ useCaseId: c.useCaseId, caseId: c.caseId, code: c.code, title: c.title, station: c.station })), now: NOW });
    const improvements = await fi.loadFactoryImprovements(exec, {
      workspaceId: ids.ws,
      userId: ids[person],
      isLateralSpace,
      cases: overview.cases.map((c) => ({ useCaseId: c.useCaseId, caseId: c.caseId, code: c.code, repo: c.repo })),
      builderOf: new Set(overview.builderOf),
      now: NOW,
    });
    const model = view.factoryScreenModel({ workspaceId: ids.ws, manager: lsManager, overview, ciTodos: [], palette: null, station: null, clientName: "Cliente di prova", now: NOW, recipes: read, improvements });
    // `?apri=ricette`, il link della campanella, apre il pannello; con qualcosa da guardare anche dal «⋯».
    assert.equal(view.factoryPanelOf(view.factoryPanelKeys(model), "ricette"), "ricette", person);
    assert.ok(model.recipes?.hasQueue && model.recipes.hasContent, person);
    assert.deepEqual(
      { cases: overview.cases.length, recipes: model.recipes.recipes.length, items: model.recipes.improvements?.items.map((i) => i.key), last90: model.recipes.improvements?.last90 },
      expected[person],
      person,
    );
    if (!isLateralSpace) assert.ok(!JSON.stringify(model.recipes).includes(MODEL_REPO), `${person}: niente del modello`);
  }
});
