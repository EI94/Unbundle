import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { AiReadinessCustomQuestion, AiReadinessTemplateOverrides } from "../../ai-readiness/template-scope.ts";

// (RB-1, RB-2, docs/ai-readiness/AREE-PREDEFINITE.md §8 Parte B) Le domande a scelta aggiunte e le domande per alcune
// aree sul database: il questionario di una persona secondo la sua area (quella di quando ha cominciato), i conteggi per
// opzione dalla soglia senza i testi di «Altro», e (P6) il controllo unico dei raggruppamenti che tiene conto dei
// conteggi delle domande a scelta, anche quando cambiano le aree di una domanda o si spengono le aree.
// Con scripts/use-case-test/run-db-tests.mjs. Dati inventati, creati e cancellati qui. Nomi di aree generici.

const url = process.env.DATABASE_URL;
const enabled = process.env.HUB_TEST_ISOLATED === "true" && Boolean(url) && new URL(url!).hostname === "127.0.0.1";
const opts = { skip: !enabled };

type Row = Record<string, unknown>;
const suffix = randomBytes(3).toString("hex");
const ids = { org: randomUUID(), ws: randomUUID() };
const V = `vendite${suffix}`;
const F = `finanza${suffix}`;
const L = `logistica${suffix}`;
const CRM = "custom-crm00001";
const TOOLS = "custom-tools001";
const SCALA = "custom-scala001";
const TESTO = "custom-testo001";
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let storage: typeof import("../../ai-readiness/template-scope.ts").templateOverridesStorage;
let air: typeof import("./ai-readiness.ts");
let db: typeof import("./ai-readiness-areas.ts");
let rules: typeof import("../../ai-readiness/areas.ts");
let choice: typeof import("../../ai-readiness/choice.ts");
let scored = "";
let A = "";

const added: AiReadinessCustomQuestion[] = [
  {
    id: CRM,
    sectionId: "adoption-usage",
    label: "Quale strumento usi per i clienti?",
    answerType: "single_choice",
    options: [
      { id: "optcrm000001", label: "Foglio di calcolo" },
      { id: "optcrm000002", label: "Gestionale" },
    ],
    allowOther: true,
    areaIds: [V, F],
  },
  {
    id: TOOLS,
    sectionId: "adoption-usage",
    label: "Quali strumenti AI hai provato?",
    answerType: "multi_choice",
    options: [
      { id: "opttool00001", label: "Assistente di scrittura" },
      { id: "opttool00002", label: "Traduttore" },
      { id: "opttool00003", label: "Riassunti" },
    ],
    maxChoices: 2,
  },
  // (Privacy) Una scala con un limite salvato (prima si poteva mettere): non vale, la vedono tutti.
  { id: SCALA, sectionId: "adoption-usage", label: "Quanto ti serve l'AI ogni settimana?", answerType: "scale", areaIds: [F] },
  { id: TESTO, sectionId: "adoption-usage", label: "Che cosa ti servirebbe per usarla di più?", answerType: "text", areaIds: [F] },
];

before(async () => {
  if (!enabled) return;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  air = await import("./ai-readiness.ts");
  db = await import("./ai-readiness-areas.ts");
  rules = await import("../../ai-readiness/areas.ts");
  choice = await import("../../ai-readiness/choice.ts");
  storage = (await import("../../ai-readiness/template-scope.ts")).templateOverridesStorage;
  const { scoreResponse } = await import("../../ai-readiness/scoring.ts");
  const { AI_READINESS_SYSTEM_TEMPLATE: t } = await import("../../ai-readiness/default-template.ts");
  scored = JSON.stringify(
    scoreResponse({
      template: t,
      answers: t.questions
        .filter((question) => question.answerType === "scale")
        .map((question) => ({ questionId: question.id, value: 3, answerType: question.answerType, pillarId: question.pillarId, sectionId: question.sectionId, answeredAt: "2026-12-11T10:00:00.000Z" })),
    }),
  );
  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova scelte', $2)`, [ids.org, `org-air-scelte-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Cliente di prova scelte')`, [ids.ws, ids.org]);
  const template = await air.ensureAiReadinessSystemTemplate();
  const areas = { enabled: true, allowOther: false, list: [{ id: V, name: "Vendite" }, { id: F, name: "Finanza" }, { id: L, name: "Logistica" }], transversal: [] };
  A = (
    await air.createAiReadinessAssessment({
      organizationId: ids.org,
      workspaceId: ids.ws,
      templateId: template.id,
      name: "Rilevazione con domande a scelta",
      status: "open",
      aggregationThreshold: 5,
      // Come le salva l'editor: le scale e le libere in `templateOverrides`, le scelte a parte in `choiceQuestions`.
      scoringConfig: { version: "ai-readiness-core-1", expectedRespondents: 30, areas, ...storage(overridesWith([V, F])) },
    })
  ).id;
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
});

/** Una risposta salvata a una domanda aggiunta. */
const answer = (questionId: string, value: string | string[], other?: string) => ({
  questionId,
  value,
  ...(other ? { other } : {}),
  answerType: questionId === TOOLS ? "multi_choice" : questionId === CRM ? "single_choice" : questionId === TESTO ? "text" : "scale",
  sectionId: "adoption-usage",
  pillarId: "adoption",
  answeredAt: "2026-12-11T10:00:00.000Z",
});

/** Una persona della rilevazione (A se non detto); con `answers`, le sue risposte inviate. */
async function person(unit: string | null, o: { answers?: unknown[]; scope?: Record<string, unknown>; assessment?: string } = {}): Promise<{ id: string; hash: string }> {
  const hash = randomBytes(32).toString("hex");
  const pseudo = randomBytes(12).toString("hex");
  const submitted = Array.isArray(o.answers);
  const assessment = o.assessment ?? A;
  const [row] = await q(
    `INSERT INTO ai_readiness_respondents (assessment_id, organization_id, workspace_id, organization_unit, invite_token_hash, invite_status, survey_track, question_scope, pseudonymous_id)
     VALUES ($1, $2, $3, $4, $5, $6, 'everyone', $7::jsonb, $8) RETURNING id`,
    [assessment, ids.org, ids.ws, unit, hash, submitted ? "completed" : "opened", o.scope ? JSON.stringify(o.scope) : null, pseudo],
  );
  if (submitted) {
    await q(
      `INSERT INTO ai_readiness_responses (assessment_id, respondent_id, pseudonymous_id, status, answers, derived_scores, submitted_at)
       VALUES ($1, $2, $3, 'submitted', $4::jsonb, $5::jsonb, now() AT TIME ZONE 'UTC')`,
      [assessment, row.id, pseudo, JSON.stringify(o.answers), scored],
    );
  }
  return { id: String(row.id), hash };
}

/** Le domande aggiunte che vede una persona dal suo link. */
const sees = async (hash: string) => (await air.getRespondentByInviteTokenHash(hash))!.templateDefinition.questions.map((x) => x.id).filter((id) => id.startsWith("custom-"));
const scopeOf = async (id: string) => (await q(`SELECT question_scope FROM ai_readiness_respondents WHERE id = $1`, [id]))[0].question_scope as Record<string, unknown> | null;
const unitOf = async (id: string) => (await q(`SELECT organization_unit FROM ai_readiness_respondents WHERE id = $1`, [id]))[0].organization_unit;
const config = async () => (await db.readAreas(A))!.config;
/** Le domande come sono salvate adesso (in A se non detto): i due valori, per il controllo della scrittura. */
const saved = async (assessmentId = A) => {
  const stored = (await air.getAssessmentBundleById(assessmentId))!.assessment.scoringConfig as Record<string, unknown>;
  return { templateOverrides: stored.templateOverrides ?? null, choiceQuestions: stored.choiceQuestions ?? null };
};
const crmAreas = async () => ((await saved()).choiceQuestions as Array<{ id: string; areaIds?: string[] }>).find((x) => x.id === CRM)?.areaIds;
async function setAreas(enabled: boolean) {
  const snapshot = (await db.readAreas(A))!;
  const plan = rules.planOptions(snapshot.config, { enabled, allowOther: false });
  assert.ok(plan.ok);
  if (!plan.ok) throw new Error("piano rifiutato");
  return db.applyAreaPlan({ assessmentId: A, before: snapshot, plan });
}
/** Le domande con le aree di CRM cambiate, come le scrive l'azione: le scelte a parte. */
function overridesWith(crmAreaIds: string[], edited: AiReadinessTemplateOverrides["edited"] = {}): AiReadinessTemplateOverrides {
  const all = added.map((x) => (x.id === CRM ? { ...x, areaIds: crmAreaIds } : x));
  const choiceType = (x: AiReadinessCustomQuestion) => x.answerType === "single_choice" || x.answerType === "multi_choice";
  return { removed: [], edited, added: all.filter((x) => !choiceType(x)), choices: all.filter(choiceType) };
}

let vendita: { id: string; hash: string };

test("(RB-2, P5) a person's questionnaire: the questions of their area, never «Trasversale» or «Da abbinare»; areas off, everyone; the area at start stays", opts, async () => {
  vendita = await person("Vendite");
  const finanza = await person("finanza ");
  const trasversale = await person(null);
  const libera = await person("Ufficio");
  // (Privacy) La scala la vedono tutti, anche con un limite salvato: entra nel punteggio dell'azienda.
  assert.deepEqual(await sees(vendita.hash), [SCALA, CRM, TOOLS]);
  // Le scelte, salvate a parte, vengono dopo le altre domande aggiunte della sezione.
  assert.deepEqual(await sees(finanza.hash), [SCALA, TESTO, CRM, TOOLS], "anche una risposta libera per una sola area");
  assert.deepEqual(await sees(trasversale.hash), [SCALA, TOOLS], "«Trasversale» vede solo le domande per tutti");
  assert.deepEqual(await sees(libera.hash), [SCALA, TOOLS], "«Da abbinare» anche");

  // Alla prima risposta salvata l'area si ferma: chi poi cambia area tiene le sue domande; una volta sola.
  await air.snapshotRespondentStartArea(vendita.id, V);
  assert.deepEqual(await scopeOf(vendita.id), { areaAtStart: V });
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: A, respondentId: vendita.id, unit: "Logistica" }), { ok: true }, "prima della risposta lo spostamento va sempre");
  assert.equal(await unitOf(vendita.id), "Logistica");
  assert.deepEqual(await sees(vendita.hash), [SCALA, CRM, TOOLS], "le domande di Vendite, con cui ha cominciato");
  await air.snapshotRespondentStartArea(vendita.id, L);
  assert.deepEqual(await scopeOf(vendita.id), { areaAtStart: V }, "mai sopra");
  // Le altre chiavi dell'ambito restano (le sezioni del link); «nessuna area» è null.
  const ristretta = await person("Finanza", { scope: { sectionIds: ["adoption-usage"] } });
  await air.snapshotRespondentStartArea(ristretta.id, null);
  assert.deepEqual(await scopeOf(ristretta.id), { sectionIds: ["adoption-usage"], areaAtStart: null });
  assert.deepEqual(await sees(ristretta.hash), [SCALA, TOOLS], "ha cominciato senza area: niente domande per Finanza");
  const found = (await air.getRespondentByInviteTokenHash(ristretta.hash))!.templateDefinition;
  assert.ok(found.sections.every((s) => s.id === "adoption-usage"), "le sezioni del link restano quelle");

  // Spente: i limiti restano salvati ma non valgono, tutti vedono tutto; riaccese, valgono di nuovo.
  assert.ok((await setAreas(false)).ok);
  assert.deepEqual(await sees(libera.hash), [SCALA, TESTO, CRM, TOOLS]);
  assert.deepEqual(await crmAreas(), [V, F], "il limite resta salvato");
  assert.ok((await setAreas(true)).ok);
  assert.deepEqual(await sees(libera.hash), [SCALA, TOOLS]);
});

let venditeRisposte: Array<{ id: string; hash: string }> = [];
let logistica: { id: string; hash: string };
let trasversaleRisposta: { id: string; hash: string };

test("(RB-1, P3, P4) the results: counts per option only from the threshold; a limited question counts the people of its areas now; «Altro» never as text", opts, async () => {
  venditeRisposte = [];
  for (let i = 0; i < 4; i++) venditeRisposte.push(await person("Vendite", { answers: [answer(CRM, "optcrm000001"), answer(TOOLS, ["opttool00001"])] }));
  // Ha risposto alla domanda per Vendite e Finanza quando le aree erano spente: non è nelle sue aree, non conta.
  logistica = await person("Logistica", { answers: [answer(CRM, "optcrm000002")] });
  let d = (await air.getAiReadinessDashboard(A))!;
  const crm = () => d.choices!.find((x) => x.id === CRM)!;
  // Sotto la soglia quante persone hanno risposto, nessun conteggio (decisione del titolare, 12/12/2026).
  assert.deepEqual([crm().answered, crm().visible, crm().options, crm().other], [4, false, null, null], "sotto la soglia: solo quante");
  assert.deepEqual([crm().limited, crm().areas], [true, ["Vendite", "Finanza"]]);
  await person("Finanza", { answers: [answer(CRM, choice.CHOICE_OTHER, "Un programma riservato"), answer(TOOLS, ["opttool00001", "opttool00002"])] });
  trasversaleRisposta = await person(null, { answers: [answer(TOOLS, ["opttool00003"])] });
  d = (await air.getAiReadinessDashboard(A))!;
  assert.deepEqual([crm().answered, crm().visible], [5, true]);
  assert.deepEqual(crm().options!.map((o) => [o.label, o.count, o.percent]), [["Foglio di calcolo", 4, 80], ["Gestionale", 0, 0]], "la risposta di Logistica non conta");
  assert.deepEqual(crm().other, { count: 1, percent: 20 });
  const tools = d.choices!.find((x) => x.id === TOOLS)!;
  assert.deepEqual([tools.answered, tools.limited, tools.options!.map((o) => o.count)], [6, false, [5, 1, 1]], "per tutti: anche «Trasversale»");
  assert.ok(!JSON.stringify(d).includes("riservato"), "il testo di «Altro» non arriva mai ai risultati");
  assert.equal(d.responseCount, 7, "nei risultati generali ci sono tutte");
  // Le risposte già date restano com'erano, con il loro testo, dove stanno le risposte singole.
  const stored = (await q(`SELECT answers FROM ai_readiness_responses WHERE assessment_id = $1 AND answers::text LIKE '%riservato%'`, [A])).length;
  assert.equal(stored, 1);
});

test("(P6) «Cambia area» after the answer: refused when only the counts of a question limited to areas would change for one person", opts, async () => {
  // Una seconda persona di Finanza: la domanda per Vendite e Finanza ha 6 risposte nelle sue aree (soglia 5).
  await person("Finanza", { answers: [answer(CRM, "optcrm000002")] });
  const state = (await db.readMoveState(A))!;
  assert.deepEqual(state.questions, [{ id: CRM, areaIds: [V, F] }, { id: TOOLS, areaIds: [] }]);
  assert.deepEqual(state.people.find((p) => p.id === venditeRisposte[0].id)?.choices, [CRM, TOOLS]);
  assert.deepEqual(state.people.find((p) => p.id === trasversaleRisposta.id)?.choices, [TOOLS]);
  assert.equal(state.people.find((p) => p.id === vendita.id)?.choices, undefined, "chi non ha risposto non ha scelte");
  // Fuori dalle aree della domanda (6 → 5): rifiutato. Vendite (4) e Logistica (1) non si vedono: è la domanda.
  const before = await unitOf(venditeRisposte[0].id);
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: A, respondentId: venditeRisposte[0].id, unit: "Logistica" }), { ok: false, reason: "reveals", question: CRM });
  assert.equal(await unitOf(venditeRisposte[0].id), before, "niente cambia");
  // Dentro (6 → 7): rifiutato anche questo. Verso Finanza da Vendite: resta nelle aree della domanda, va.
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: A, respondentId: logistica.id, unit: "Finanza" }), { ok: false, reason: "reveals", question: CRM });
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: A, respondentId: venditeRisposte[3].id, unit: "Finanza" }), { ok: true });
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: A, respondentId: venditeRisposte[3].id, unit: "Vendite" }), { ok: true }, "e di nuovo indietro");
  // Chi non ha risposto alla domanda si sposta: la domanda per tutti non cambia mai con le aree.
  assert.deepEqual(await db.moveRespondentArea({ assessmentId: A, respondentId: trasversaleRisposta.id, unit: "Logistica" }), { ok: true });
  // Il menu di «Cambia area» lo sa già, e dice perché: i conteggi della domanda.
  const fresh = (await db.readMoveState(A))!;
  const blocked = rules.blockedMoves(fresh.people, fresh.config, fresh.threshold, fresh.questions);
  assert.deepEqual(blocked.get(venditeRisposte[0].id), { choices: [rules.AREA_TRANSVERSAL, rules.areaChoice(L)], why: "choice" });
  // Una lettura vecchia non scrive: le domande sono nell'impronta.
  await air.setAssessmentTemplateOverrides(A, overridesWith([V, F], { "ad-frequency": { label: "Quanto spesso usi l'AI per lavoro?" } }));
  assert.equal(await db.writeRespondentMove({ assessmentId: A, respondentId: vendita.id, unit: "Vendite", fingerprint: fresh.fingerprint }), false);
  await air.setAssessmentTemplateOverrides(A, overridesWith([V, F]));
});

test("(P6) a question's areas and the areas switch: the same check and the same write; a stale reading never writes", opts, async () => {
  const raw = await saved();
  // Aggiungere Logistica: chi ha risposto da Logistica entra (6 → 7). Rifiutato, niente scritto.
  assert.deepEqual(await db.writeQuestionOverrides({ assessmentId: A, before: raw, after: overridesWith([V, F, L]) }), { ok: false, reason: "reveals", people: 1, question: CRM });
  assert.deepEqual(await saved(), raw);
  // Solo Vendite: da 6 a 4, sotto la soglia dopo. Va; le altre chiavi restano.
  assert.ok((await db.writeQuestionOverrides({ assessmentId: A, before: raw, after: overridesWith([V]) })).ok);
  assert.deepEqual(await crmAreas(), [V]);
  const stored = (await air.getAssessmentBundleById(A))!.assessment.scoringConfig as Record<string, unknown>;
  assert.equal(stored.expectedRespondents, 30);
  assert.deepEqual((stored.templateOverrides as { added: Array<{ id: string }> }).added.map((x) => x.id), [SCALA, TESTO], "le scelte non stanno fra le aggiunte");
  assert.equal(rules.areasConfigOf(stored).list.length, 3, "le aree restano");
  // Le persone di Vendite sono 4, sotto la soglia: i conteggi non si vedono più, quante persone sì.
  const narrowed = (await air.getAiReadinessDashboard(A))!.choices!.find((x) => x.id === CRM)!;
  assert.deepEqual([narrowed.answered, narrowed.visible, narrowed.options], [4, false, null]);
  // Dalla lettura di prima: le domande sono cambiate, niente scritto.
  assert.deepEqual(await db.writeQuestionOverrides({ assessmentId: A, before: raw, after: overridesWith([V, F]) }), { ok: false, reason: "changed" });
  // Di nuovo Vendite e Finanza (4 → 6: prima non si vedeva), dalla lettura giusta.
  assert.ok((await db.writeQuestionOverrides({ assessmentId: A, before: await saved(), after: overridesWith([V, F]) })).ok);
  // Spegnere le aree: la domanda conterebbe anche chi ha risposto da Logistica (6 → 7). Rifiutato, restano accese.
  const off = await setAreas(false);
  assert.deepEqual(off, { ok: false, reason: "reveals", people: 1, question: CRM });
  assert.equal((await config()).enabled, true);
  // Il messaggio dice quale gruppo e per quante persone (decisione del titolare, 12/12/2026: i messaggi spiegano).
  assert.equal(rules.AREA_ERRORS.revealsChange("options", 1, false, true), "Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per questa persona e si capirebbe che cosa ha scelto. Le aree predefinite restano accese per questa rilevazione.");
  // Nessuna risposta si è persa.
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM ai_readiness_responses WHERE assessment_id = $1 AND status = 'submitted'`, [A]))[0].n), 8);
});

test("(privacy) every question save is a compare-and-set on the stored questions: a stale reading writes nothing, the other keys stay", opts, async () => {
  const raw = await saved();
  const label = "Quanto spesso usi l'AI per lavoro, di solito?";
  // Due salvataggi letti insieme: il primo scrive, il secondo (con le domande di prima) non scrive niente.
  const first = await db.saveQuestionOverrides({ assessmentId: A, before: raw, after: overridesWith([V, F], { "ad-frequency": { label } }) });
  assert.deepEqual(first, { ok: true });
  const afterFirst = await saved();
  const second = await db.saveQuestionOverrides({ assessmentId: A, before: raw, after: { ...overridesWith([V, F]), removed: ["ad-frequency"] } });
  assert.deepEqual(second, { ok: false, reason: "changed" }, "le domande sono cambiate nel frattempo");
  assert.deepEqual(await saved(), afterFirst, "niente scritto: la modifica del primo resta");
  assert.equal(((afterFirst.templateOverrides as { edited: Record<string, { label?: string }> }).edited["ad-frequency"])?.label, label);
  // Le scelte restano nella loro chiave, le altre chiavi della rilevazione restano.
  const stored = (await air.getAssessmentBundleById(A))!.assessment.scoringConfig as Record<string, unknown>;
  assert.deepEqual((stored.choiceQuestions as Array<{ id: string }>).map((x) => x.id), [CRM, TOOLS]);
  assert.equal(stored.expectedRespondents, 30);
  assert.equal(rules.areasConfigOf(stored).list.length, 3);
  // La scrittura del controllo unico usa lo stesso confronto: dalla lettura vecchia, niente.
  assert.deepEqual(await db.writeQuestionOverrides({ assessmentId: A, before: raw, after: overridesWith([V]) }), { ok: false, reason: "changed" });
  // Dalla lettura giusta si scrive; e si torna come prima.
  assert.deepEqual(await db.saveQuestionOverrides({ assessmentId: A, before: afterFirst, after: overridesWith([V, F]) }), { ok: true });
  assert.deepEqual(((await saved()).templateOverrides as { edited: Record<string, unknown> }).edited, {});
  // Una rilevazione che non c'è: niente.
  assert.deepEqual(await db.saveQuestionOverrides({ assessmentId: randomUUID(), before: raw, after: overridesWith([V, F]) }), { ok: false, reason: "changed" });
});

test("(P6) the check counts only the choice questions the results count: never one in a section outside the included pillars", opts, async () => {
  const template = await air.ensureAiReadinessSystemTemplate();
  const areas = { enabled: true, allowOther: false, list: [{ id: V, name: "Vendite" }, { id: F, name: "Finanza" }], transversal: [] };
  const make = async (includedPillars: string[]) =>
    (
      await air.createAiReadinessAssessment({
        organizationId: ids.org,
        workspaceId: ids.ws,
        templateId: template.id,
        name: "Rilevazione con pilastri scelti",
        status: "open",
        aggregationThreshold: 5,
        scoringConfig: { version: "ai-readiness-core-1", includedPillars, areas, ...storage(overridesWith([V, F])) },
      })
    ).id;
  // «adoption-usage» è del pilastro «adoption»: fuori dai pilastri inclusi, le sue domande non ci sono.
  const without = await make(["technology"]);
  const withIt = await make(["technology", "adoption"]);
  assert.deepEqual((await db.readMoveState(without))!.questions, [], "fuori dai pilastri inclusi: nessuna domanda a scelta");
  assert.equal((await air.getAiReadinessDashboard(without))!.choices, undefined, "e i risultati non le contano");
  assert.deepEqual((await db.readMoveState(withIt))!.questions, [{ id: CRM, areaIds: [V, F] }, { id: TOOLS, areaIds: [] }]);
  await q(`DELETE FROM ai_readiness_assessments WHERE id = ANY($1::uuid[])`, [[without, withIt]]);
});

test("(privacy, races) a save that relied on «no submitted answers» writes only if the question still has none: a first answer arriving meanwhile makes it retry", opts, async () => {
  const template = await air.ensureAiReadinessSystemTemplate();
  const NUOVA = "custom-nuova001";
  const MULTI = "custom-multi001";
  const nuova = (o: Partial<AiReadinessCustomQuestion> = {}): AiReadinessCustomQuestion => ({
    id: NUOVA,
    sectionId: "adoption-usage",
    label: "Quale canale preferisci?",
    answerType: "single_choice",
    options: [{ id: "optnuova0001", label: "Posta" }, { id: "optnuova0002", label: "Chat" }],
    ...o,
  });
  const multi = (o: Partial<AiReadinessCustomQuestion> = {}): AiReadinessCustomQuestion => ({
    id: MULTI,
    sectionId: "adoption-usage",
    label: "Che riunioni fai?",
    answerType: "multi_choice",
    options: [{ id: "optmulti0001", label: "In presenza" }, { id: "optmulti0002", label: "A distanza" }],
    ...o,
  });
  const questions = (...choices: AiReadinessCustomQuestion[]): AiReadinessTemplateOverrides => ({ removed: [], edited: {}, added: [], choices });
  const areas = { enabled: true, allowOther: false, list: [{ id: V, name: "Vendite" }, { id: F, name: "Finanza" }], transversal: [] };
  const G = (
    await air.createAiReadinessAssessment({
      organizationId: ids.org,
      workspaceId: ids.ws,
      templateId: template.id,
      name: "Rilevazione delle gare",
      status: "open",
      aggregationThreshold: 5,
      scoringConfig: { version: "ai-readiness-core-1", areas, ...storage(questions(nuova(), multi())) },
    })
  ).id;
  const sent = (questionId: string, value: unknown) => ({ questionId, value, answerType: "single_choice", sectionId: "adoption-usage", pillarId: "adoption", answeredAt: "2026-12-12T10:00:00.000Z" });
  // Una scelta vuota, un elenco vuoto e la risposta a un'altra domanda non contano (la regola di `choiceAnswered`).
  await person("Vendite", { assessment: G, answers: [sent(NUOVA, ""), sent(MULTI, []), sent(CRM, "optcrm000001")] });
  let raw = await saved(G);
  const replaced = [{ id: "optnuova0003", label: "Telefono" }, { id: "optnuova0004", label: "Di persona" }];
  assert.deepEqual(await db.saveQuestionOverrides({ assessmentId: G, before: raw, after: questions(nuova({ options: replaced }), multi()), unanswered: [NUOVA] }), { ok: true }, "nessuna risposta: le opzioni si sostituiscono");
  // Chi gestisce legge «nessuna risposta» e cambia il tipo; nel frattempo arriva la prima risposta: niente scritto.
  raw = await saved(G);
  await person("Finanza", { assessment: G, answers: [sent(NUOVA, "optnuova0003")] });
  assert.deepEqual(await db.saveQuestionOverrides({ assessmentId: G, before: raw, after: questions(nuova({ options: replaced, answerType: "multi_choice" }), multi()), unanswered: [NUOVA] }), { ok: false, reason: "changed" });
  assert.deepEqual(await saved(G), raw, "niente scritto");
  // Lo stesso per una multipla: una scelta in un elenco conta («Al massimo» nuovo).
  await person("Finanza", { assessment: G, answers: [sent(MULTI, ["", "optmulti0002"])] });
  assert.deepEqual(await db.saveQuestionOverrides({ assessmentId: G, before: raw, after: questions(nuova({ options: replaced }), multi({ maxChoices: 1 })), unanswered: [MULTI] }), { ok: false, reason: "changed" });
  // Un salvataggio che non conta su «nessuna risposta» (rinominare un'opzione) scrive.
  const renamed = [{ ...replaced[0], label: "Al telefono" }, replaced[1]];
  assert.deepEqual(await db.saveQuestionOverrides({ assessmentId: G, before: raw, after: questions(nuova({ options: renamed }), multi()) }), { ok: true });
  // Le aree di una domanda passano dal controllo unico e dalla scrittura unica, con lo stesso ricontrollo.
  raw = await saved(G);
  assert.deepEqual(await db.writeQuestionOverrides({ assessmentId: G, before: raw, after: questions(nuova({ options: renamed, areaIds: [V] }), multi()), unanswered: [NUOVA] }), { ok: false, reason: "changed" });
  assert.deepEqual(await saved(G), raw, "niente scritto");
  // L'azione, riprovando, legge le risposte con la stessa regola: la domanda ha risposte, e il modulo dice che cosa resta.
  const responses = (await air.listResponsesByAssessment(G)).filter((r) => r.status === "submitted");
  assert.equal(choice.choiceAnswered(NUOVA, responses), true);
  assert.equal(choice.choiceAnswered(MULTI, responses), true);
  await q(`DELETE FROM ai_readiness_assessments WHERE id = $1`, [G]);
});

test("(owner's decision 12/12/2026, privacy review B1 B2) with answers: «Altro» off and options removed leave only their row; how many answered, the move state, the «Cambia area» menu and the check stay; the answers stay saved", opts, async () => {
  const template = await air.ensureAiReadinessSystemTemplate();
  const CANALE = "custom-canale01";
  const [posta, chat, telefono, fax] = [
    { id: "optcanale001", label: "Posta" },
    { id: "optcanale002", label: "Chat" },
    { id: "optcanale003", label: "Telefono" },
    { id: "optcanale004", label: "Fax" },
  ];
  const canale = (o: Partial<AiReadinessCustomQuestion> = {}): AiReadinessCustomQuestion => ({
    id: CANALE,
    sectionId: "adoption-usage",
    label: "Quale canale usi di più con i clienti?",
    answerType: "single_choice",
    options: [posta, chat, telefono],
    allowOther: true,
    areaIds: [V, F],
    ...o,
  });
  const questions = (...choices: AiReadinessCustomQuestion[]): AiReadinessTemplateOverrides => ({ removed: [], edited: {}, added: [], choices });
  const areas = { enabled: true, allowOther: false, list: [{ id: V, name: "Vendite" }, { id: F, name: "Finanza" }, { id: L, name: "Logistica" }], transversal: [] };
  const H = (
    await air.createAiReadinessAssessment({
      organizationId: ids.org,
      workspaceId: ids.ws,
      templateId: template.id,
      name: "Rilevazione dei canali",
      status: "open",
      aggregationThreshold: 5,
      scoringConfig: { version: "ai-readiness-core-1", areas, ...storage(questions(canale())) },
    })
  ).id;
  const sent = (value: string, other?: string) => ({ questionId: CANALE, value, ...(other ? { other } : {}), answerType: "single_choice", sectionId: "adoption-usage", pillarId: "adoption", answeredAt: "2026-12-12T10:00:00.000Z" });
  // La domanda è per Vendite e Finanza: 6 risposte, si vede; le aree (3 e 3) no. P, in Vendite, ha scelto solo «Altro»;
  // in Logistica, fuori dalla domanda, una persona ha scelto «Chat».
  const P = await person("Vendite", { assessment: H, answers: [sent(choice.CHOICE_OTHER, "Un piccione viaggiatore")] });
  for (let n = 0; n < 2; n++) await person("Vendite", { assessment: H, answers: [sent(posta.id)] });
  for (let n = 0; n < 3; n++) await person("Finanza", { assessment: H, answers: [sent(posta.id)] });
  await person("Logistica", { assessment: H, answers: [sent(chat.id)] });
  const counts = async () => {
    const c = (await air.getAiReadinessDashboard(H))!.choices!.find((x) => x.id === CANALE)!;
    return [c.answered, c.visible, c.options?.map((o) => [o.label, o.count, o.percent]) ?? null, c.other ? [c.other.count, c.other.percent] : null];
  };
  const moves = async () => {
    const state = (await db.readMoveState(H))!;
    return { people: state.people.map((p) => [p.id, p.choices ?? []]), menu: [...rules.blockedMoves(state.people, state.config, state.threshold, state.questions)] };
  };
  assert.deepEqual(await counts(), [6, true, [["Posta", 5, 83], ["Chat", 0, 0], ["Telefono", 0, 0]], [1, 17]]);
  const before = await moves();
  assert.deepEqual(new Map(before.menu).get(P.id), { choices: [rules.AREA_TRANSVERSAL, rules.areaChoice(L)], why: "choice" }, "P esce dalla domanda: 6 → 5");
  // (B1, B2) «Altro» spento: sparisce solo la sua riga. Il numero, la soglia, le persone del controllo e il menu di P
  // restano: prima sarebbero cambiati, e avrebbero detto che P aveva scelto «Altro».
  assert.deepEqual(await db.saveQuestionOverrides({ assessmentId: H, before: await saved(H), after: questions(canale({ allowOther: false })) }), { ok: true });
  assert.deepEqual(await counts(), [6, true, [["Posta", 5, 83], ["Chat", 0, 0], ["Telefono", 0, 0]], null]);
  assert.deepEqual(await moves(), before);
  assert.equal((await q(`SELECT count(*)::int AS n FROM ai_readiness_responses WHERE assessment_id = $1 AND answers::text LIKE '%piccione%'`, [H]))[0].n, 1, "il testo di «Altro» resta salvato");
  // «Altro» riacceso, «Posta» (la scelta di 5 persone) tolta e «Fax» aggiunta: le persone restano 6, le percentuali sulle 6
  // ora sommano meno di 100; il controllo e il menu non cambiano.
  assert.deepEqual(await db.saveQuestionOverrides({ assessmentId: H, before: await saved(H), after: questions(canale({ options: [chat, telefono, fax] })) }), { ok: true });
  assert.deepEqual(await counts(), [6, true, [["Chat", 0, 0], ["Telefono", 0, 0], ["Fax", 0, 0]], [1, 17]]);
  assert.deepEqual(await moves(), before);
  // (B2) Le aree e le opzioni nello stesso salvataggio: con Logistica entra chi ha risposto lì (6 → 7), qualunque cosa abbia
  // scelto. Lo stesso rifiuto, per 1 persona, con o senza «Chat» (la sua scelta): mai un conteggio per opzione.
  const raw = await saved(H);
  for (const options of [[chat, telefono, fax], [telefono, fax]]) {
    assert.deepEqual(await db.writeQuestionOverrides({ assessmentId: H, before: raw, after: questions(canale({ areaIds: [V, F, L], options })) }), { ok: false, reason: "reveals", people: 1, question: CANALE });
  }
  assert.deepEqual(await saved(H), raw, "niente scritto");
  // Nessuna risposta si è persa: le scelte di «Posta» e di «Altro» restano com'erano.
  assert.equal((await q(`SELECT count(*)::int AS n FROM ai_readiness_responses WHERE assessment_id = $1 AND status = 'submitted'`, [H]))[0].n, 7);
  assert.equal((await q(`SELECT count(*)::int AS n FROM ai_readiness_responses WHERE assessment_id = $1 AND answers::text LIKE '%optcanale001%'`, [H]))[0].n, 5);
  await q(`DELETE FROM ai_readiness_assessments WHERE id = $1`, [H]);
});

test("(privacy review 12/12/2026) with answers a choice question's areas only widen: the differencing steps stop at the narrowing, widening still goes through the check, deleted areas can be cleared, a narrowing decided before the first answer does not write after it", opts, async () => {
  const template = await air.ensureAiReadinessSystemTemplate();
  const [VE, MA, DI, AC, GONE] = ["vend", "mark", "dire", "acqu", "gone"].map((x) => `${x}${suffix}00`);
  const areas = { enabled: true, allowOther: false, list: [{ id: VE, name: "Vendite" }, { id: MA, name: "Marketing" }, { id: DI, name: "Direzione" }, { id: AC, name: "Acquisti" }], transversal: [] };
  const listed = areas.list.map((area) => area.id);
  const question = (id: string, areaIds?: string[]): AiReadinessCustomQuestion => ({
    id,
    sectionId: "adoption-usage",
    label: `Quale strumento preferisci? (${id})`,
    answerType: "single_choice",
    options: [{ id: "optstrum0001", label: "Posta" }, { id: "optstrum0002", label: "Chat" }],
    ...(areaIds ? { areaIds } : {}),
  });
  const TUTTI = "custom-tutti001";
  const VEND = "custom-vend0001";
  const ELIM = "custom-elim0001";
  const NUOVA = "custom-nuova002";
  const H = (
    await air.createAiReadinessAssessment({
      organizationId: ids.org,
      workspaceId: ids.ws,
      templateId: template.id,
      name: "Rilevazione delle aree che si allargano",
      status: "open",
      aggregationThreshold: 5,
      scoringConfig: { version: "ai-readiness-core-1", areas, ...storage({ removed: [], edited: {}, added: [], choices: [question(TUTTI), question(VEND, [VE]), question(ELIM, [GONE, VE]), question(NUOVA, [VE])] }) },
    })
  ).id;
  const sent = (questionId: string) => ({ questionId, value: "optstrum0001", answerType: "single_choice", sectionId: "adoption-usage", pillarId: "adoption", answeredAt: "2026-12-12T10:00:00.000Z" });
  // Vendite 6, Marketing 5 e l'amministratore delegato, da solo in Direzione: tutti hanno risposto a TUTTI, VEND ed ELIM;
  // a NUOVA ancora nessuno.
  const answers = [sent(TUTTI), sent(VEND), sent(ELIM)];
  for (let n = 0; n < 6; n++) await person("Vendite", { assessment: H, answers });
  for (let n = 0; n < 5; n++) await person("Marketing", { assessment: H, answers });
  await person("Direzione", { assessment: H, answers });
  const current = async () => (await saved(H)).choiceQuestions as AiReadinessCustomQuestion[];
  // La decisione dell'azione, sulle risposte salvate: il piano e se conta su «nessuna risposta inviata».
  const decide = async (id: string, next: string[]) => {
    const found = (await current()).find((x) => x.id === id)!;
    const options = choice.storedChoiceOptions(found.options);
    const responses = (await air.listResponsesByAssessment(H)).filter((r) => r.status === "submitted");
    const decision = {
      existing: { type: found.answerType as "single_choice" | "multi_choice", options },
      input: { type: "single_choice" as const, rows: options.map((o) => ({ id: o.id, label: o.label })), allowOther: false, maxChoices: "" },
      answered: choice.choiceAnswered(id, responses),
      areas: { saved: choice.storedAreaIds(found.areaIds), next, listed },
    };
    return { plan: choice.planChoice(decision), unanswered: choice.choiceNeedsNoAnswers(decision) ? [id] : [] };
  };
  const narrowing = (decided: { plan: ReturnType<typeof choice.planChoice> }) => !decided.plan.ok && decided.plan.field === "areaIds";
  const write = async (id: string, next: string[], unanswered: string[] = [], before?: Awaited<ReturnType<typeof saved>>) =>
    db.writeQuestionOverrides({ assessmentId: H, before: before ?? (await saved(H)), after: { removed: [], edited: {}, added: [], choices: (await current()).map((x) => (x.id === id ? { ...x, areaIds: next } : x)) }, unanswered });
  // Il caso della revisione, tre salvataggi: (1) da tutti a {Vendite}, (2) ad Acquisti (vuota), (3) a {Vendite,
  // Direzione}. Si ferma al primo: con risposte restringere si rifiuta.
  assert.ok(narrowing(await decide(TUTTI, [VE])), "(1) da tutti a un limite");
  // La catena attraverso letture che si vedono: {Vendite} → {Vendite, Marketing} → {Marketing, Direzione}.
  const wider = await decide(VEND, [VE, MA]);
  assert.deepEqual([wider.plan.ok, wider.unanswered], [true, []]);
  assert.ok((await write(VEND, [VE, MA])).ok, "6 → 11: allargare passa dal controllo, e va");
  assert.ok(narrowing(await decide(VEND, [MA, DI])), "togliere Vendite: rifiutato");
  assert.ok(narrowing(await decide(VEND, [AC])), "verso un'area vuota: rifiutato");
  // Allargare resta bloccato dal controllo, come prima, quando cambierebbe per poche persone: con Direzione 11 → 12, e
  // lo stesso togliendo il limite.
  for (const next of [[VE, MA, DI], []]) {
    assert.equal((await decide(VEND, next)).plan.ok, true);
    assert.deepEqual(await write(VEND, next), { ok: false, reason: "reveals", people: 1, question: VEND });
  }
  // Un'area tolta dall'elenco non comprende nessuno: «Togli il limite» la toglie anche con risposte.
  const cleared = await decide(ELIM, [VE]);
  assert.deepEqual([cleared.plan.ok, cleared.unanswered], [true, []]);
  assert.ok((await write(ELIM, [VE])).ok);
  assert.deepEqual((await current()).find((x) => x.id === ELIM)?.areaIds, [VE]);
  // Le gare: restringere NUOVA deciso su «nessuna risposta inviata»; nel frattempo arriva la prima risposta: niente
  // scritto, e riprovando il piano lo rifiuta.
  const early = await decide(NUOVA, [MA]);
  assert.deepEqual([early.plan.ok, early.unanswered], [true, [NUOVA]]);
  const before = await saved(H);
  await person("Vendite", { assessment: H, answers: [sent(NUOVA)] });
  assert.deepEqual(await write(NUOVA, [MA], early.unanswered, before), { ok: false, reason: "changed" });
  assert.deepEqual(await saved(H), before, "niente scritto");
  assert.ok(narrowing(await decide(NUOVA, [MA])));
  await q(`DELETE FROM ai_readiness_assessments WHERE id = $1`, [H]);
});
