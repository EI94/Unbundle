import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

// (Aree predefinite, docs/ai-readiness/AREE-PREDEFINITE.md, Parte A) Le aree aziendali sul database del pacchetto
// (`ai-readiness-areas.ts`, accanto, con le regole di `src/lib/ai-readiness/areas.ts` come le usano le azioni): spente,
// tutto come oggi; accese, il link per tutti legge l'elenco a ogni apertura, la lettura per area segue l'elenco, le aree
// libere restano da abbinare finché non si decide, rinominare ed eliminare spostano le persone nella stessa istruzione,
// nessuna risposta si cancella, due cambi nello stesso istante non perdono niente.
// Con scripts/use-case-test/run-db-tests.mjs. Dati inventati, creati e cancellati qui. Nomi di aree generici.

const url = process.env.DATABASE_URL;
const enabled = process.env.HUB_TEST_ISOLATED === "true" && Boolean(url) && new URL(url!).hostname === "127.0.0.1";
const opts = { skip: !enabled };

type Row = Record<string, unknown>;
const suffix = randomBytes(3).toString("hex");
const ids = { org: randomUUID(), ws: randomUUID(), otherWs: randomUUID() };
const LINK = "a".repeat(64);
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let air: typeof import("./ai-readiness.ts");
let db: typeof import("./ai-readiness-areas.ts");
let rules: typeof import("../../ai-readiness/areas.ts");
let survey: typeof import("../../public/survey.ts");
let scored = "";
let A = "";
let B = "";
let C = "";

before(async () => {
  if (!enabled) return;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  air = await import("./ai-readiness.ts");
  db = await import("./ai-readiness-areas.ts");
  rules = await import("../../ai-readiness/areas.ts");
  survey = await import("../../public/survey.ts");
  const { scoreResponse } = await import("../../ai-readiness/scoring.ts");
  const { AI_READINESS_SYSTEM_TEMPLATE: t } = await import("../../ai-readiness/default-template.ts");
  scored = JSON.stringify(
    scoreResponse({
      template: t,
      answers: t.questions
        .filter((question) => question.answerType === "scale")
        .map((question) => ({ questionId: question.id, value: 3, answerType: question.answerType, pillarId: question.pillarId, sectionId: question.sectionId, answeredAt: "2026-11-29T10:00:00.000Z" })),
    }),
  );
  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova aree', $2)`, [ids.org, `org-air-aree-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Cliente di prova aree'), ($3, $2, 'Altro cliente di prova aree')`, [ids.ws, ids.org, ids.otherWs]);
  const template = await air.ensureAiReadinessSystemTemplate();
  const make = async (workspaceId: string, name: string, scoringConfig: Record<string, unknown>) =>
    (await air.createAiReadinessAssessment({ organizationId: ids.org, workspaceId, templateId: template.id, name, status: "open", aggregationThreshold: 5, scoringConfig })).id;
  A = await make(ids.ws, "Rilevazione di prova", { version: "ai-readiness-core-1", expectedRespondents: 24, openLinkTokenHash: LINK });
  const list = (names: string[]) => ({ enabled: true, allowOther: false, list: names.map((name, i) => ({ id: `copia${i}${suffix}`, name })), transversal: [] });
  B = await make(ids.ws, "Rilevazione precedente", { version: "ai-readiness-core-1", areas: list(["deal flow", "Legale", "Acquisti"]) });
  C = await make(ids.otherWs, "Rilevazione di un altro cliente", { version: "ai-readiness-core-1", areas: list(["Mai copiata"]) });
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [[ids.ws, ids.otherWs]]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
});

/** Una persona di una rilevazione (A se non detto), e la sua risposta inviata se `submitted`, o una bozza se `draft`. */
async function person(unit: string | null, o: { submitted?: boolean; draft?: boolean; email?: boolean; track?: string; status?: string; assessment?: string } = {}): Promise<string> {
  const assessment = o.assessment ?? A;
  const pseudo = randomBytes(12).toString("hex");
  const [row] = await q(
    `INSERT INTO ai_readiness_respondents (assessment_id, organization_id, workspace_id, email, organization_unit, invite_token_hash, invite_status, survey_track, pseudonymous_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [assessment, ids.org, ids.ws, o.email ? `persona-${randomBytes(4).toString("hex")}@esempio.test` : null, unit, randomBytes(32).toString("hex"), o.status ?? (o.submitted === false || o.draft ? "opened" : "completed"), o.track ?? "everyone", pseudo],
  );
  if (o.submitted !== false || o.draft) {
    await q(
      `INSERT INTO ai_readiness_responses (assessment_id, respondent_id, pseudonymous_id, status, answers, derived_scores, submitted_at)
       VALUES ($1, $2, $3, $4, '[]'::jsonb, $5::jsonb, CASE WHEN $6::boolean THEN now() AT TIME ZONE 'UTC' END)`,
      [assessment, row.id, pseudo, o.draft ? "draft" : "submitted", o.draft ? null : scored, !o.draft],
    );
  }
  return String(row.id);
}

/** Come fanno le azioni: legge, decide con la regola, scrive. */
async function apply(decide: (config: import("../../ai-readiness/areas.ts").ReadinessAreasConfig) => import("../../ai-readiness/areas.ts").AreaPlan) {
  const snapshot = (await db.readAreas(A))!;
  const plan = decide(snapshot.config);
  assert.ok(plan.ok, JSON.stringify(plan));
  if (!plan.ok) throw new Error("piano rifiutato");
  const written = await db.applyAreaPlan({ assessmentId: A, before: snapshot, plan });
  assert.ok(written.ok, "scritto");
  return written;
}

const config = async () => (await db.readAreas(A))!.config;
const summary = async () => rules.summarizeAreas(await db.listAreaPeople(A), await config());
const dashboard = async () => (await air.getAiReadinessDashboard(A))!;
const units = async () => (await dashboard()).units.map((u) => [u.unit, u.respondentCount, u.aggregationThresholdMet, u.overallScore !== null]);
/** Il menu del link per tutti come lo costruisce `/s/<token>` adesso, dallo stesso link. */
async function openMenu() {
  const found = (await air.getAssessmentByOpenLinkTokenHash(LINK))!;
  const cfg = rules.areasConfigOf(found.assessment.scoringConfig);
  return survey.openStartMenu(cfg, rules.areasActive(cfg) ? [] : (await air.listRespondentsByAssessment(found.assessment.id)).map((r) => r.organizationUnit));
}
/** I nomi del menu, e «Un'altra area». */
const menu = async () => {
  const m = await openMenu();
  return { areas: m.options.map((o) => o.label), other: m.other };
};
/** L'avvio dal link con una voce del menu (`fromMenu`) o con il testo scritto, come fa l'azione, con l'elenco di adesso. */
const start = async (value: string, fromMenu: boolean) => db.resolveOpenStartArea((await air.getAssessmentByOpenLinkTokenHash(LINK))!.assessment, value, fromMenu);
const responsesInDb = async () => Number((await q(`SELECT count(*)::int AS n FROM ai_readiness_responses WHERE assessment_id = $1`, [A]))[0].n);

let referent = "";
let finance = "";

test("off: everything as today (CA-1); every existing assessment stays off", opts, async () => {
  referent = await person("Referenti interni", { email: true, track: "internal" });
  for (const unit of ["Sales", "sales", "SALES ", "Sales", "Sales", "sales"]) await person(unit);
  finance = await person("Corporate Finance", { email: true });
  await person("Corporate Finance");
  await person("Tecnica");
  await person("TECNICA", { submitted: false });
  assert.deepEqual(await config(), { enabled: false, allowOther: false, list: [], transversal: [] });
  assert.deepEqual(await menu(), { areas: ["Corporate Finance", "Referenti interni", "sales", "Sales", "SALES", "Tecnica", "TECNICA"], other: true }, "il menu di oggi");
  const d = await dashboard();
  assert.equal(d.areaSummary, null);
  assert.deepEqual(d.units.map((u) => u.unit), ["Corporate Finance", "Referenti interni", "SALES", "Sales", "TECNICA", "Tecnica", "sales"], "i team di oggi, dal testo scritto");
  // CA-2: accese senza aree non si salva; niente scritto.
  assert.deepEqual(rules.planOptions(await config(), { enabled: true, allowOther: false }), { ok: false, error: "Indica almeno un'area.", field: "areas" });
  assert.equal((await db.readAreas(A))!.raw, null);
});

test("on: the same link shows only the list, in its order, at once (CA-3, CA-4, CA-5, CA-12); the other keys stay", opts, async () => {
  await apply((c) => rules.planAdd(c, "Sales\nCorporate Finance\n\nOperations & Administration\nDeal Flow\n"));
  assert.deepEqual((await menu()).areas.length, 7, "spente l'elenco non conta ancora");
  // La pagina aperta prima dell'accensione: il menu di allora manda i nomi scritti.
  const before = await openMenu();
  assert.deepEqual(before.options.find((o) => o.label === "Referenti interni"), { value: "Referenti interni", label: "Referenti interni" });
  await apply((c) => rules.planOptions(c, { enabled: true, allowOther: false }));
  assert.deepEqual(await menu(), { areas: ["Sales", "Corporate Finance", "Operations & Administration", "Deal Flow"], other: false }, "CA-3, CA-4, CA-5");
  // La prima accensione con la pagina aperta (il collaudo su un link già mandato): una voce vecchia che è nell'elenco vale;
  // una che non c'è più rimanda il menu di adesso, mai un vicolo cieco e mai «Da abbinare».
  assert.deepEqual(await start("sales", true), { ok: true, unit: "Sales" });
  const stale = await start("Referenti interni", true);
  assert.ok(stale && !stale.ok);
  if (stale && !stale.ok) {
    assert.equal(stale.error, "stale");
    assert.deepEqual(stale.menu, await openMenu(), "il menu di adesso, con `area:<id>`");
    assert.ok(stale.menu.options.every((o) => /^area:[a-z0-9]{6,32}$/.test(o.value)));
  }
  const typed = await start("Referenti interni", false);
  assert.ok(typed && !typed.ok && typed.error === "pick" && typed.menu.options.length === 4, "scritto a mano, senza «Un'altra area»: dall'elenco");
  await apply((c) => rules.planAdd(c, "Legal"));
  assert.deepEqual((await menu()).areas.at(-1), "Legal", "CA-12: lo stesso link, l'area nuova subito");
  const stored = (await air.getAssessmentBundleById(A))!.assessment.scoringConfig as Record<string, unknown>;
  assert.equal(stored.expectedRespondents, 24);
  assert.equal(stored.openLinkTokenHash, LINK);
  // Il server del link: solo l'elenco; «Un'altra area» solo se consentita, e arriva da abbinare.
  assert.deepEqual(rules.openStartArea("Referenti interni", await config()), { ok: false, error: "pick" });
  await apply((c) => rules.planOptions(c, { enabled: true, allowOther: true }));
  assert.deepEqual(await menu(), { areas: ["Sales", "Corporate Finance", "Operations & Administration", "Deal Flow", "Legal"], other: true });
  assert.deepEqual(rules.openStartArea("Logistica", await config()), { ok: true, unit: "Logistica" });
  await apply((c) => rules.planOptions(c, { enabled: true, allowOther: false }));
});

test("the reading by area: the list in order, every area even empty; under the threshold no scores (CA-13); free areas to match (CA-6)", opts, async () => {
  assert.deepEqual(await units(), [
    ["Sales", 6, true, true],
    ["Corporate Finance", 2, false, false],
    ["Operations & Administration", 0, false, false],
    ["Deal Flow", 0, false, false],
    ["Legal", 0, false, false],
  ]);
  const d = await dashboard();
  assert.deepEqual(d.areaSummary, { transversal: 0, unmatched: 2 }, "«Referenti interni» e «Tecnica», solo contate");
  assert.equal(d.responseCount, 10, "nei risultati generali ci sono tutte");
  const s = await summary();
  assert.deepEqual(s.unmatched.map((g) => [g.label, g.responses, g.invites, g.people]), [
    ["Tecnica", 1, 0, 2],
    ["Referenti interni", 1, 1, 1],
  ]);
  assert.deepEqual(s.areas.map((a) => [a.name, a.responses, a.invites]), [["Sales", 6, 0], ["Corporate Finance", 2, 1], ["Operations & Administration", 0, 0], ["Deal Flow", 0, 0], ["Legal", 0, 0]]);
  // I punteggi salvati seguono le aree: un'area sotto la soglia non ha righe.
  await air.recomputeAiReadinessScores(A);
  assert.deepEqual((await q(`SELECT scope_key FROM ai_readiness_scores WHERE assessment_id = $1 AND scope_type = 'unit'`, [A])).map((r) => r.scope_key), ["Sales"]);
});

test("matching (RF-7): «Trasversale» stays in the general results without an area (CA-7); a new area from a free one", opts, async () => {
  const groups = await summary();
  await apply((c) => rules.planResolve(c, groups, "Referenti interni", "trasversale"));
  let d = await dashboard();
  assert.deepEqual(d.areaSummary, { transversal: 1, unmatched: 1 });
  assert.equal(d.responseCount, 10);
  assert.ok(!d.units.some((u) => u.unit === "Referenti interni"));
  assert.equal((await q(`SELECT organization_unit FROM ai_readiness_respondents WHERE id = $1`, [referent]))[0].organization_unit, "Referenti interni", "il dato resta com'è");
  const s = await summary();
  await apply((c) => rules.planResolve(c, s, "tecnica", "nuova"));
  d = await dashboard();
  assert.deepEqual(d.units.at(-1), { unit: "Tecnica", respondentCount: 1, aggregationThresholdMet: false, overallScore: null, bottleneckPillar: null, pillarScores: {} });
  assert.deepEqual(d.areaSummary, { transversal: 1, unmatched: 0 });
  assert.deepEqual((await summary()).areas.at(-1), { id: (await config()).list.at(-1)!.id, name: "Tecnica", responses: 1, invites: 0, people: 2 }, "«TECNICA» va con «Tecnica»");
});

test("invites: «Scheda per i referenti» without area is «Trasversale» (CA-8); changing the area of an answered invite updates the result (CA-9), also with the areas off (RF-5)", opts, async () => {
  const internal = rules.inviteArea("", "internal", await config());
  assert.deepEqual(internal, { ok: true, unit: null });
  await person(null, { email: true, track: "internal" });
  assert.deepEqual((await dashboard()).areaSummary, { transversal: 2, unmatched: 0 });

  const sales = (await config()).list.find((a) => a.name === "Sales")!;
  const ops = (await config()).list.find((a) => a.name === "Operations & Administration")!;
  // (Decisione del titolare) Verso Sales, che si vede prima e dopo (6 → 7): no, e niente cambia.
  const toSales = rules.planRespondentArea(await config(), rules.areaChoice(sales.id));
  assert.ok(toSales.ok);
  if (!toSales.ok) return;
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: A, respondentId: finance, unit: toSales.unit }), { ok: false, reason: "reveals" });
  const moved = rules.planRespondentArea(await config(), rules.areaChoice(ops.id));
  assert.ok(moved.ok);
  if (!moved.ok) return;
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: A, respondentId: finance, unit: moved.unit }), { ok: true }, "nessuna delle due si vede prima e dopo: va");
  assert.deepEqual((await units()).slice(0, 3), [["Sales", 6, true, true], ["Corporate Finance", 1, false, false], ["Operations & Administration", 1, false, false]], "CA-9");

  // Spente: il testo libero, dalla stessa riga.
  await apply((c) => rules.planOptions(c, { enabled: false, allowOther: false }));
  const free = rules.planRespondentArea(await config(), "Marketing");
  assert.deepEqual(free, { ok: true, unit: "Marketing" });
  if (!free.ok) return;
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: A, respondentId: finance, unit: free.unit }), { ok: true });
  assert.ok((await dashboard()).units.some((u) => u.unit === "Marketing"), "spente: i team di oggi");
  await apply((c) => rules.planOptions(c, { enabled: true, allowOther: false }));
  assert.deepEqual((await summary()).unmatched.map((g) => g.label), ["Marketing"], "riaccese: da abbinare");
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: B, respondentId: finance, unit: "Sales" }), { ok: false, reason: "missing" }, "mai una persona di un'altra rilevazione");
  const finance2 = (await config()).list.find((a) => a.name === "Corporate Finance")!;
  const back = rules.planRespondentArea(await config(), rules.areaChoice(finance2.id));
  if (back.ok) assert.deepEqual(await db.moveRespondentArea({ assessmentId: A, respondentId: finance, unit: back.unit }), { ok: true }, "da «Da abbinare» verso un'area sotto soglia: va");
});

test("renaming applies to every linked answer and invite, whatever the case (RF-7); an erased person never moves", opts, async () => {
  const erased = await person("Sales", { submitted: false, status: "privacy_deleted" });
  const sales = (await config()).list.find((a) => a.name === "Sales")!;
  // La pagina aperta prima della rinomina manda `area:<id>`: dopo, la stessa voce porta all'area con il nome nuovo.
  const opened = (await openMenu()).options.find((o) => o.label === "Sales")!;
  assert.equal(opened.value, `area:${sales.id}`);
  const written = await apply((c) => rules.planRename(c, sales.id, "Vendite"));
  assert.deepEqual(await start(opened.value, true), { ok: true, unit: "Vendite" }, "dopo una rinomina, mai bloccata né da abbinare");
  assert.equal(written.ok && written.moved, 6, "«Sales», «sales», «SALES »");
  assert.equal((await units())[0][0], "Vendite");
  assert.equal((await units())[0][1], 6);
  const left = await q(`SELECT organization_unit FROM ai_readiness_respondents WHERE assessment_id = $1 AND lower(btrim(organization_unit)) = 'sales'`, [A]);
  assert.deepEqual(left.map((r) => r.organization_unit), ["Sales"], "solo chi ha cancellato i suoi dati resta com'era");
  assert.equal((await q(`SELECT organization_unit FROM ai_readiness_respondents WHERE id = $1`, [erased]))[0].organization_unit, "Sales");
});

test("deleting (CA-10): with answers, first the destination; to «Da abbinare» they keep their name; to an area they move; no answer is ever deleted", opts, async () => {
  const before = await responsesInDb();
  const c0 = await config();
  const id = (name: string) => c0.list.find((a) => a.name === name)!.id;
  assert.deepEqual(rules.planDelete(c0, await summary(), id("Vendite"), null), { ok: false, error: rules.AREA_ERRORS.destination, field: "destination" }, "7 risposte: prima dove");

  // «Corporate Finance» (una risposta) va «Da abbinare»: la persona tiene il suo nome, l'area esce dalla lettura.
  let s = await summary();
  let written = await apply((c) => rules.planDelete(c, s, id("Corporate Finance"), rules.AREA_UNMATCHED));
  assert.equal(written.ok && written.moved, 0);
  assert.ok(!(await units()).some((u) => u[0] === "Corporate Finance"));
  assert.deepEqual((await summary()).unmatched.map((g) => [g.label, g.responses]), [["Corporate Finance", 2]]);

  // «Vendite» va in «Deal Flow»: le persone passano, il risultato si aggiorna da solo.
  s = await summary();
  written = await apply((c) => rules.planDelete(c, s, id("Vendite"), id("Deal Flow")));
  assert.equal(written.ok && written.moved, 6, "6 persone insieme: almeno la soglia, va");
  assert.deepEqual((await units()).find((u) => u[0] === "Deal Flow"), ["Deal Flow", 6, true, true]);

  // «Legal», senza persone: subito.
  s = await summary();
  await apply((c) => rules.planDelete(c, s, id("Legal"), null));
  assert.deepEqual((await config()).list.map((a) => a.name), ["Operations & Administration", "Deal Flow", "Tecnica"]);
  assert.equal(await responsesInDb(), before, "nessuna risposta si cancella");
});

test("two changes from the same reading: the second retries, never a lost list; the other keys written at the same time stay", opts, async () => {
  const snapshot = (await db.readAreas(A))!;
  const one = rules.planAdd(snapshot.config, "Acquisti");
  const two = rules.planAdd(snapshot.config, "Qualità");
  assert.ok(one.ok && two.ok);
  if (!one.ok || !two.ok) return;
  const [first, second] = await Promise.all([
    db.writeAreas({ assessmentId: A, before: snapshot, after: one.after, move: null }),
    db.writeAreas({ assessmentId: A, before: snapshot, after: two.after, move: null }),
    air.mergeAssessmentScoringConfig(A, { expectedRespondents: 30 }),
  ]);
  assert.deepEqual([first.ok, second.ok].sort(), [false, true], "uno scrive, l'altro riprova");
  const stored = (await air.getAssessmentBundleById(A))!.assessment.scoringConfig as Record<string, unknown>;
  assert.equal(stored.expectedRespondents, 30);
  assert.equal(rules.areasConfigOf(stored).list.length, 4);
  // Riprovando dalla lettura nuova, passa.
  await apply((c) => rules.planAdd(c, first.ok ? "Qualità" : "Acquisti"));
  assert.deepEqual((await config()).list.map((a) => a.name).slice(-2).sort(), ["Acquisti", "Qualità"]);
});

test("copying (D4): only from another assessment of the same workspace; missing areas at the end, existing ones skipped", opts, async () => {
  const sources = await db.listAreaSources(ids.ws, A);
  assert.deepEqual(sources.map((x) => [x.id, x.name, x.areas.map((a) => a.name)]), [[B, "Rilevazione precedente", ["deal flow", "Legale", "Acquisti"]]], "mai la stessa, mai un altro workspace");
  assert.ok(!sources.some((x) => x.id === C));
  await apply((c) => rules.planCopy(c, sources[0].areas));
  const names = (await config()).list.map((a) => a.name);
  assert.equal(names.at(-1), "Legale", "solo quella che mancava, in fondo");
  assert.deepEqual([...names].sort(), ["Acquisti", "Deal Flow", "Legale", "Operations & Administration", "Qualità", "Tecnica"], "«deal flow» e «Acquisti» c'erano già");
});

test("accented capitals move with their area: the database moves the spellings the app matched, never its own lower() (C collation)", opts, async () => {
  // Nel cluster dei test la collazione è C: lower('QUALITÀ') = 'qualitÀ'. Il confronto si fa in JavaScript.
  const qualita = (await config()).list.find((a) => a.name === "Qualità")!;
  const typed = [await person("QUALITÀ"), await person("qualità"), await person("QUALITÀ  ", { submitted: false })];
  assert.deepEqual((await summary()).areas.find((a) => a.id === qualita.id)?.people, 3, "la lettura le mette insieme");
  let written = await apply((c) => rules.planRename(c, qualita.id, "Controllo qualità"));
  assert.equal(written.ok && written.moved, 3, "rinomina: tutte e tre");
  const units = async (ids: string[]) =>
    (await q(`SELECT organization_unit FROM ai_readiness_respondents WHERE id = ANY($1::uuid[]) ORDER BY organization_unit`, [ids])).map((r) => r.organization_unit);
  assert.deepEqual(await units(typed), ["Controllo qualità", "Controllo qualità", "Controllo qualità"]);
  // Eliminare verso un'area: «CONTROLLO QUALITÀ» scritto a mano va con le altre.
  typed.push(await person("CONTROLLO QUALITÀ"));
  const s = await summary();
  const acquisti = (await config()).list.find((a) => a.name === "Acquisti")!;
  written = await apply((c) => rules.planDelete(c, s, qualita.id, acquisti.id));
  assert.equal(written.ok && written.moved, 4, "eliminata verso «Acquisti»: tutte e quattro");
  assert.deepEqual(await units(typed), ["Acquisti", "Acquisti", "Acquisti", "Acquisti"]);
  // Abbinare un'area libera: «ÈLITE» ed «èlite» sono un gruppo solo, e passano insieme.
  const free = [await person("ÈLITE"), await person("èlite")];
  const groups = await summary();
  assert.deepEqual(groups.unmatched.find((g) => g.key === "èlite")?.people, 2);
  written = await apply((c) => rules.planResolve(c, groups, "èlite", rules.areaChoice(acquisti.id)));
  assert.equal(written.ok && written.moved, 2, "abbinata: tutte e due");
  assert.deepEqual(await units(free), ["Acquisti", "Acquisti"]);
  assert.equal((await summary()).unmatched.find((g) => g.key === "èlite"), undefined);
});

test("(owner's rule: block when it reveals) «Cambia area» after the answer, and groups moved together", opts, async () => {
  // Una rilevazione a parte, soglia 5, aree accese: Vendite 6 risposte (P, R e altre 4; Q non ha risposto), Finanza 5,
  // Logistica 3, Acquisti 3 e una bozza, Grande 10, Mini 1; da abbinare: Ufficio 3, Piccolo 2, Folla 5.
  const template = await air.ensureAiReadinessSystemTemplate();
  const names = ["Vendite", "Finanza", "Logistica", "Acquisti", "Grande", "Mini"];
  const config = { enabled: true, allowOther: false, list: names.map((name, i) => ({ id: `regola${i}${suffix}`, name })), transversal: [] };
  const D = (await air.createAiReadinessAssessment({ organizationId: ids.org, workspaceId: ids.ws, templateId: template.id, name: "Rilevazione della regola", status: "open", aggregationThreshold: 5, scoringConfig: { areas: config } })).id;
  const at = (unit: string | null, o: { submitted?: boolean; draft?: boolean } = {}) => person(unit, { ...o, assessment: D });
  const some = async (unit: string, n: number) => Promise.all(Array.from({ length: n }, () => at(unit)));
  const P = await at("Vendite");
  await at("vendite");
  await some("Vendite", 4);
  const Q = await at("Vendite", { submitted: false });
  const F = await some("Finanza", 5);
  await some("Logistica", 3);
  await some("Acquisti", 3);
  const draft = await at("Acquisti", { draft: true });
  const G = await some("Grande", 10);
  await at("Mini");
  const U = await some("Ufficio", 3);
  await some("Piccolo", 2);
  await some("Folla", 5);
  const unitOf = async (id: string) => (await q(`SELECT organization_unit FROM ai_readiness_respondents WHERE id = $1`, [id]))[0].organization_unit;
  const allUnits = async () => (await q(`SELECT id, organization_unit FROM ai_readiness_respondents WHERE assessment_id = $1 ORDER BY id`, [D])).map((r) => `${r.id}:${r.organization_unit}`).join(",");
  const move = (respondentId: string, unit: string | null) => db.moveRespondentArea({ assessmentId: D, respondentId, unit });

  // Il caso della revisione: Vendite 6 → 5 e Finanza 5 → 6 si vedono prima e dopo. Rifiutato, niente cambia.
  const before = await allUnits();
  assert.deepEqual(await move(P, "Finanza"), { ok: false, reason: "reveals" });
  assert.equal(await allUnits(), before, "niente cambia");
  // Grande 10 → 9 verso «Trasversale»: la differenza è il punteggio di chi esce. Rifiutato.
  assert.deepEqual(await move(G[0], null), { ok: false, reason: "reveals" });
  assert.deepEqual(await move(P, "Logistica"), { ok: false, reason: "reveals" }, "Vendite resta sopra la soglia anche dopo");
  // «Da abbinare» verso un'area che ha già la soglia: no; sotto la soglia: sì, anche quando la raggiunge (3 → 4 → 5).
  assert.deepEqual(await move(U[0], "Finanza"), { ok: false, reason: "reveals" });
  assert.deepEqual(await move(U[0], "Logistica"), { ok: true });
  assert.deepEqual(await move(U[1], "Logistica"), { ok: true }, "Logistica 4 → 5");
  // La partenza che scende sotto la soglia (Finanza 5 → 4) verso un'area sotto soglia (Acquisti 3 → 4): sì.
  assert.deepEqual(await move(F[0], "Acquisti"), { ok: true });
  // Prima della risposta: sempre.
  assert.deepEqual(await move(Q, "Grande"), { ok: true });
  assert.equal(rules.AREA_ERRORS.reveals, "Ora non si può: il punteggio di un'area cambierebbe solo per questa persona e si capirebbe il suo. Si può spostare chi non ha ancora risposto.");

  // Una risposta che arriva mentre si decide non passa: Acquisti ha 4 risposte e una bozza.
  const state = (await db.readMoveState(D))!;
  assert.deepEqual(rules.respondentMoveCheck({ people: state.people, respondentId: U[2], toUnit: "Acquisti", config: state.config, threshold: state.threshold }), { ok: true }, "Acquisti 4: sotto la soglia prima, andrebbe");
  await q(`UPDATE ai_readiness_responses SET status = 'submitted', derived_scores = $2::jsonb, submitted_at = now() AT TIME ZONE 'UTC' WHERE respondent_id = $1`, [draft, scored]);
  assert.equal(await db.writeRespondentMove({ assessmentId: D, respondentId: U[2], unit: "Acquisti", fingerprint: state.fingerprint }), false, "la scrittura ricontrolla: è cambiato");
  assert.equal(await unitOf(U[2]), "Ufficio", "niente scritto");
  assert.deepEqual(await move(U[2], "Acquisti"), { ok: false, reason: "reveals" }, "con le risposte di adesso Acquisti ha già 5");
  const again = (await db.readMoveState(D))!;
  await q(`UPDATE ai_readiness_respondents SET organization_unit = 'Logistica' WHERE id = $1`, [U[2]]);
  assert.equal(await db.writeRespondentMove({ assessmentId: D, respondentId: Q, unit: "Mini", fingerprint: again.fingerprint }), false, "un'altra persona spostata dopo la lettura: niente scritto");

  // I gruppi spostati insieme: la stessa regola, con il numero di chi ha risposto.
  const applyD = async (decide: (c: import("../../ai-readiness/areas.ts").ReadinessAreasConfig, s: import("../../ai-readiness/areas.ts").AreasSummary) => import("../../ai-readiness/areas.ts").AreaPlan) => {
    const snapshot = (await db.readAreas(D))!;
    const plan = decide(snapshot.config, rules.summarizeAreas(await db.listAreaPeople(D), snapshot.config));
    assert.ok(plan.ok, JSON.stringify(plan));
    if (!plan.ok) throw new Error("piano rifiutato");
    return db.applyAreaPlan({ assessmentId: D, before: snapshot, plan });
  };
  const area = async (name: string) => (await db.readAreas(D))!.config.list.find((a) => a.name === name)!;
  const vendite = await area("Vendite");
  const stored = JSON.stringify((await db.readAreas(D))!.raw);
  const units = await allUnits();
  assert.deepEqual(await applyD((c, s) => rules.planResolve(c, s, "piccolo", rules.areaChoice(vendite.id))), { ok: false, reason: "reveals", people: 2 }, "abbinare 2 persone a Vendite (6): no");
  assert.equal(JSON.stringify((await db.readAreas(D))!.raw), stored, "l'elenco non cambia");
  assert.equal(await allUnits(), units, "le persone non cambiano");
  // Il rifiuto dice quante persone (decisione del titolare, 12/12/2026: i messaggi spiegano).
  assert.equal(rules.AREA_ERRORS.revealsChange("match", 2), "Ora non si può: il punteggio di un'area cambierebbe solo per queste 2 persone e si capirebbe il loro. Si può farne una nuova area o segnarla «Trasversale».");
  const crowd = await applyD((c, s) => rules.planResolve(c, s, "folla", rules.areaChoice(vendite.id)));
  assert.ok(crowd.ok && crowd.moved === 5, "5 persone insieme: almeno la soglia, va");
  const mini = await area("Mini");
  const grande = await area("Grande");
  assert.deepEqual(await applyD((c, s) => rules.planDelete(c, s, mini.id, grande.id)), { ok: false, reason: "reveals", people: 1 }, "eliminare Mini (1) verso Grande (10): no");
  assert.ok((await applyD((c, s) => rules.planDelete(c, s, mini.id, rules.AREA_UNMATCHED))).ok, "verso «Da abbinare»: sì");
  await q(`DELETE FROM ai_readiness_assessments WHERE id = $1`, [D]);
});

test("(owner's rule) one check in the one write: the switch, renames with the areas off and on; exact spellings, no variants and the §7 go-live go", opts, async () => {
  const template = await air.ensureAiReadinessSystemTemplate();
  // Una rilevazione per caso, soglia 5, con «Sales» nell'elenco: `enabled` dice se le aree sono accese.
  const make = async (enabled: boolean, units: Array<[string, number]>) => {
    const areas = { enabled, allowOther: false, list: [{ id: `vendite${randomBytes(3).toString("hex")}`, name: "Sales" }], transversal: [] };
    const id = (await air.createAiReadinessAssessment({ organizationId: ids.org, workspaceId: ids.ws, templateId: template.id, name: "Rilevazione del controllo", status: "open", aggregationThreshold: 5, scoringConfig: { areas } })).id;
    for (const [unit, n] of units) for (let i = 0; i < n; i++) await person(unit, { assessment: id });
    return id;
  };
  const write = async (assessmentId: string, decide: (c: import("../../ai-readiness/areas.ts").ReadinessAreasConfig) => import("../../ai-readiness/areas.ts").AreaPlan) => {
    const snapshot = (await db.readAreas(assessmentId))!;
    const plan = decide(snapshot.config);
    assert.ok(plan.ok, JSON.stringify(plan));
    if (!plan.ok) throw new Error("piano rifiutato");
    return db.applyAreaPlan({ assessmentId, before: snapshot, plan });
  };
  const unitsOf = async (assessmentId: string) => (await q(`SELECT organization_unit FROM ai_readiness_respondents WHERE assessment_id = $1 ORDER BY organization_unit`, [assessmentId])).map((r) => r.organization_unit);
  const rawOf = async (assessmentId: string) => JSON.stringify((await db.readAreas(assessmentId))!.raw);
  const made: string[] = [];

  // C. Accendere con «Sales» (10, la grafia esatta) e «SALES» (1): rifiutato, l'interruttore resta spento.
  const c = await make(false, [["Sales", 10], ["SALES", 1]]);
  made.push(c);
  assert.deepEqual(await write(c, (cfg) => rules.planOptions(cfg, { enabled: true, allowOther: false })), { ok: false, reason: "reveals", people: 1 });
  assert.equal((await db.readAreas(c))!.config.enabled, false);
  // Con le grafie esatte (la persona di «SALES» scrive «Sales», o lo si fa prima che risponda): va.
  await q(`UPDATE ai_readiness_respondents SET organization_unit = 'Sales' WHERE assessment_id = $1 AND organization_unit = 'SALES'`, [c]);
  assert.ok((await write(c, (cfg) => rules.planOptions(cfg, { enabled: true, allowOther: false }))).ok, "le grafie esatte: lo stesso gruppo");

  // A. Rinominare con le aree spente: «Sales» (10) e «SALES» (1) diventano «Vendite» (11). Rifiutato, niente cambia.
  const a = await make(false, [["Sales", 10], ["SALES", 1]]);
  made.push(a);
  const beforeA = [await rawOf(a), JSON.stringify(await unitsOf(a))];
  const salesA = (await db.readAreas(a))!.config.list[0];
  assert.deepEqual(await write(a, (cfg) => rules.planRename(cfg, salesA.id, "Vendite")), { ok: false, reason: "reveals", people: 1 });
  assert.deepEqual([await rawOf(a), JSON.stringify(await unitsOf(a))], beforeA, "né l'elenco né le persone");
  // Senza grafie diverse: va.
  const a2 = await make(false, [["Sales", 10]]);
  made.push(a2);
  const sales2 = (await db.readAreas(a2))!.config.list[0];
  const renamed = await write(a2, (cfg) => rules.planRename(cfg, sales2.id, "Vendite"));
  assert.ok(renamed.ok && renamed.moved === 10, "rinominata: le 10 persone passano a «Vendite»");

  // B. Rinominare con le aree accese con il nome che una persona ha scritto: l'area resta, ma lei entra (10 → 11).
  const b = await make(true, [["Sales", 10], ["Vendite", 1]]);
  made.push(b);
  const salesB = (await db.readAreas(b))!.config.list[0];
  assert.deepEqual(await write(b, (cfg) => rules.planRename(cfg, salesB.id, "Vendite")), { ok: false, reason: "reveals", people: 1 });
  assert.equal((await db.readAreas(b))!.config.list[0].name, "Sales");
  assert.ok((await write(b, (cfg) => rules.planRename(cfg, salesB.id, "Commerciale"))).ok, "un altro nome: va");

  // Il §7: accendere quando i gruppi sono sotto la soglia va.
  const live = await make(false, [["Sales", 3], ["SALES", 1], ["Referenti interni", 1]]);
  made.push(live);
  assert.ok((await write(live, (cfg) => rules.planOptions(cfg, { enabled: true, allowOther: false }))).ok);
  assert.equal(rules.AREA_ERRORS.revealsChange("options", 1), "Ora non si può: il punteggio di un'area cambierebbe solo per questa persona e si capirebbe il suo. Questa rilevazione tiene la lettura di adesso; le aree predefinite si possono usare dalla prossima, anche copiando questo elenco con «Copia da un'altra rilevazione».");
  await q(`DELETE FROM ai_readiness_assessments WHERE id = ANY($1::uuid[])`, [made]);
});

test("(owner's rule) moving the threshold does not get round «block when it reveals»: the check keeps the lowest threshold in effect since the first submitted questionnaire", opts, async () => {
  const template = await air.ensureAiReadinessSystemTemplate();
  const list = [{ id: `sogliav${suffix}`, name: "Vendite" }, { id: `sogliaf${suffix}`, name: "Finanza" }];
  const make = async () =>
    (await air.createAiReadinessAssessment({ organizationId: ids.org, workspaceId: ids.ws, templateId: template.id, name: "Rilevazione della soglia", status: "open", aggregationThreshold: 3, scoringConfig: { expectedRespondents: 12, areas: { enabled: true, allowOther: false, list, transversal: [] } } })).id;
  const stored = async (id: string) => {
    const [row] = await q(`SELECT aggregation_threshold AS k, scoring_config -> 'thresholdFloor' AS floor, scoring_config -> 'expectedRespondents' AS expected, scoring_config -> 'areas' -> 'list' AS list FROM ai_readiness_assessments WHERE id = $1`, [id]);
    return { k: Number(row.k), floor: row.floor ?? null, expected: row.expected, areas: (row.list as unknown[]).length };
  };
  const E = await make();
  // Prima della prima risposta inviata la soglia si sposta libera: niente salvato (una bozza non conta).
  await person("Vendite", { assessment: E, draft: true });
  assert.deepEqual(await db.writeAggregationThreshold({ assessmentId: E, threshold: 10 }), { ok: true, floor: null });
  assert.deepEqual(await stored(E), { k: 10, floor: null, expected: 12, areas: 2 });
  assert.deepEqual(await db.writeAggregationThreshold({ assessmentId: E, threshold: 3 }), { ok: true, floor: null });

  // Vendite 4 risposte (P fra loro), Finanza 3, e una persona che non ha ancora risposto.
  const P = await person("Vendite", { assessment: E });
  for (let n = 0; n < 3; n++) await person("Vendite", { assessment: E });
  for (let n = 0; n < 3; n++) await person("Finanza", { assessment: E });
  const waiting = await person("Finanza", { assessment: E, submitted: false });
  const vendite = async () => {
    const unit = (await air.getAiReadinessDashboard(E))!.units.find((u) => u.unit === "Vendite")!;
    return [unit.respondentCount, unit.aggregationThresholdMet];
  };
  assert.deepEqual(await vendite(), [4, true], "con k = 3 Vendite si vede con 4");

  // Il caso della revisione: k a 50 (a 50 nessun gruppo si vede), P spostata, k di nuovo a 3: Vendite direbbe 3 e la
  // differenza sarebbe P. La soglia più bassa resta 3 e il controllo la usa: lo spostamento si rifiuta.
  assert.deepEqual(await db.writeAggregationThreshold({ assessmentId: E, threshold: 50 }), { ok: true, floor: 3 });
  assert.deepEqual(await stored(E), { k: 50, floor: 3, expected: 12, areas: 2 }, "le altre chiavi restano");
  assert.deepEqual(await vendite(), [4, false], "i risultati seguono la soglia di adesso");
  const state = (await db.readMoveState(E))!;
  assert.equal(state.threshold, 3, "il controllo usa la più bassa");
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: E, respondentId: P, unit: "Finanza" }), { ok: false, reason: "reveals" });
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: E, respondentId: P, unit: null }), { ok: false, reason: "reveals" }, "anche verso «Trasversale»");
  assert.deepEqual(rules.blockedMoveChoices(state.people, state.config, state.threshold, state.questions).get(P), [rules.AREA_TRANSVERSAL, rules.areaChoice(list[1].id)], "il menu lo sa già");
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: E, respondentId: waiting, unit: "Vendite" }), { ok: true }, "chi non ha risposto si sposta sempre");
  // Riabbassarla resta permesso (chi l'ha messa troppo alta la riabbassa per vedere i risultati): P non si è mai spostata.
  assert.deepEqual(await db.writeAggregationThreshold({ assessmentId: E, threshold: 3 }), { ok: true, floor: 3 });
  assert.deepEqual(await vendite(), [4, true]);
  // Più bassa che mai (la soglia minima la decide l'azione): la più bassa scende, e rialzando resta.
  assert.deepEqual(await db.writeAggregationThreshold({ assessmentId: E, threshold: 2 }), { ok: true, floor: 2 });
  assert.deepEqual(await db.writeAggregationThreshold({ assessmentId: E, threshold: 20 }), { ok: true, floor: 2 });
  assert.equal((await db.readMoveState(E))!.threshold, 2);

  // Un cambio di soglia arrivato dopo la lettura: lo spostamento deciso prima non scrive (la soglia è nell'impronta)…
  const before = (await db.readMoveState(E))!;
  assert.ok((await db.writeAggregationThreshold({ assessmentId: E, threshold: 25 })).ok);
  assert.equal(await db.writeRespondentMove({ assessmentId: E, respondentId: waiting, unit: "Finanza", fingerprint: before.fingerprint }), false);
  // … e nemmeno quando cambia solo la più bassa (qui scritta a mano: l'app la scrive solo con la soglia).
  const again = (await db.readMoveState(E))!;
  await q(`UPDATE ai_readiness_assessments SET scoring_config = jsonb_set(scoring_config, '{thresholdFloor}', '1'::jsonb) WHERE id = $1`, [E]);
  assert.equal(await db.writeRespondentMove({ assessmentId: E, respondentId: waiting, unit: "Finanza", fingerprint: again.fingerprint }), false);
  assert.equal((await db.readMoveState(E))!.threshold, 1);

  // Il primo questionario inviato fra la lettura e la scrittura del cambio di soglia: il tentativo non scrive, il cambio
  // rilegge e salva la più bassa.
  const F = await make();
  const read = (await db.readThresholdState(F))!;
  assert.deepEqual(read, { threshold: 3, floorRaw: null, submitted: false });
  await person("Vendite", { assessment: F });
  assert.deepEqual(await db.tryWriteAggregationThreshold({ assessmentId: F, before: read, threshold: 50 }), { written: false, floor: null });
  assert.deepEqual(await stored(F), { k: 3, floor: null, expected: 12, areas: 2 }, "niente scritto");
  assert.deepEqual(await db.writeAggregationThreshold({ assessmentId: F, threshold: 50 }), { ok: true, floor: 3 });
  // Un altro cambio di soglia fra la lettura e la scrittura: nemmeno.
  const stale = (await db.readThresholdState(F))!;
  assert.ok((await db.writeAggregationThreshold({ assessmentId: F, threshold: 40 })).ok);
  assert.equal((await db.tryWriteAggregationThreshold({ assessmentId: F, before: stale, threshold: 60 })).written, false);
  assert.deepEqual(await db.writeAggregationThreshold({ assessmentId: randomUUID(), threshold: 5 }), { ok: false, reason: "missing" });
  await q(`DELETE FROM ai_readiness_assessments WHERE id = ANY($1::uuid[])`, [[E, F]]);
});
