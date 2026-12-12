import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";
import { pathToFileURL } from "node:url";
import { installAppModules } from "../../lib/ai/claude-test-kit.ts";
import { enableTsxImports } from "../use-cases/detail/referent/tsx-test-loader.ts";
import { filledButtons, folds, visibleText, wordCount } from "../../lib/learning/render-test-kit.ts";
import { mountClient } from "../../lib/learning/client-render-test-kit.ts";
import { serverPayload, trackAppComponents, trackedServerComponents } from "../../lib/learning/server-payload-test-kit.ts";
import { findHubForbiddenIn } from "../../lib/use-cases/copy-guard.ts";
import { AI_READINESS_SYSTEM_TEMPLATE } from "../../lib/ai-readiness/default-template.ts";
import { applyTemplateOverrides, type AiReadinessCustomQuestion } from "../../lib/ai-readiness/template-scope.ts";
import type { AiReadinessChoiceResult } from "../../lib/ai-readiness/types.ts";

// (Rilascio 10, ondata 7b, docs/ui-10/PROPOSTA-10.md §3.9; audit «Fuori» §5.1-5.4, §8.4) La dashboard AI Readiness e la
// pagina «Domande» rese in HTML, con i dati finti al posto del database: un solo pulsante pieno che segue lo stato,
// quattro schede al loro indirizzo, le parole contate con le pieghe chiuse (circa 120 a zero risposte, circa 350 con i
// dati, prima 900 e 1.900), niente inglese né codici, ogni controllo solo a chi lo può usare. Dati inventati.

type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: { parentURL?: string }, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

const WS = "00000000-0000-4000-8000-0000000000f7";
const AS = "00000000-0000-4000-8000-0000000000a7";
const OTHER = "00000000-0000-4000-8000-0000000000b7";

type Fake = Record<string, unknown>;
const fake: Fake = {};
(globalThis as { __readinessFake?: Fake }).__readinessFake = fake;

const read = (name: string) => `(...args) => globalThis.__readinessFake.${name}(...args)`;
await installAppModules({
  "@/lib/auth/require-workspace": `export async function requireWorkspacePage() { return globalThis.__readinessFake.access; }`,
  "@/lib/db/queries/ai-readiness": [
    "ensureAiReadinessSystemTemplate",
    "listAssessmentsByWorkspace",
    "getAssessmentBundleById",
    "getAiReadinessDashboard",
    "listRespondentsByAssessment",
    "listUseCaseSubmissionsByAssessment",
    "listAiReadinessExports",
    "listAiReadinessInsights",
    "listResponsesByAssessment",
    "templateDefinitionFromRow",
  ]
    .map((name) => `export const ${name} = ${read(name)};`)
    .join("\n"),
  "@/lib/actions/ai-readiness": [
    "createAiReadinessAssessmentAction",
    "updateAiReadinessAssessmentStatusAction",
    "deleteAiReadinessAssessmentAction",
    "updateAiReadinessThresholdAction",
    "customizeAssessmentQuestionAction",
    "generateAiReadinessOpenLinkAction",
    "copyAiReadinessOpenLinkAction",
    "createAiReadinessRespondentInviteAction",
    "recomputeAiReadinessScoresAction",
    "generateAiReadinessInsightsAction",
    "updateAiReadinessInsightStatusAction",
    "promoteAiReadinessUseCaseToPortfolioAction",
    // (RB-1) Il questionario di chi risponde, reso qui sotto.
    "saveAiReadinessSurveyDraftAction",
    "submitAiReadinessResponseAction",
  ]
    .map((name) => `export async function ${name}() { return { ok: true }; }`)
    .join("\n"),
  // (Aree predefinite) Le cifre del blocco «Aree aziendali» e le sue azioni.
  "@/lib/db/queries/ai-readiness-areas": ["listAreaPeople", "listAreaSources", "readMoveState"].map((name) => `export const ${name} = ${read(name)};`).join("\n"),
  "@/lib/actions/ai-readiness-areas": [
    "setReadinessAreasOptionsAction",
    "addReadinessAreasAction",
    "renameReadinessAreaAction",
    "moveReadinessAreaAction",
    "deleteReadinessAreaAction",
    "resolveUnmatchedAreaAction",
    "copyReadinessAreasAction",
    "changeRespondentAreaAction",
  ]
    .map((name) => `export async function ${name}() { return { ok: true }; }`)
    .join("\n"),
});
await enableTsxImports();
// Il router finto: `replace` e `push` li racconta a `fake.onNavigate`, per seguire le ancore di prima nel browser.
const routerStub = `data:text/javascript,${encodeURIComponent(
  "const go = (kind) => (href) => globalThis.__readinessFake.onNavigate?.(kind, href); const router = { push: go('push'), replace: go('replace'), refresh() {}, back() {}, prefetch() {} }; export function useRouter() { return router; } export function usePathname() { return '/'; }",
)}`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/navigation" && context.parentURL?.includes("/components/ai-readiness/")) return { url: routerStub, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

// Prima di importare la pagina: i componenti server si riconoscono, per leggere il payload come lo scrive Next.
trackAppComponents();

const ROOT = new URL("../../../", import.meta.url);
const app = (path: string) => pathToFileURL(new URL(path, ROOT).pathname).href;
const page = (await import(app("src/app/(dashboard)/dashboard/[workspaceId]/ai-readiness/page.tsx"))) as { default: (props: unknown) => Promise<unknown> };
const questionsPage = (await import(app("src/app/(dashboard)/dashboard/[workspaceId]/ai-readiness/questions/[assessmentId]/page.tsx"))) as { default: (props: unknown) => Promise<unknown> };
const { renderToStaticMarkup } = (await import("react-dom/server")) as unknown as { renderToStaticMarkup: (element: unknown) => string };

const template = AI_READINESS_SYSTEM_TEMPLATE;
const now = new Date("2026-11-23T10:00:00Z");

interface Scenario {
  role?: string;
  status?: string;
  responses?: number;
  expected?: number | null;
  link?: boolean;
  insights?: Array<{ status: string; type?: string; at?: Date }>;
  /** Le risposte contate all'ultima sintesi (`inputScope.responseCount`); di base, quelle di adesso. */
  synthesisAt?: number;
  people?: number;
  proposals?: number;
  exports?: number;
  /** (Aree predefinite) L'elenco della rilevazione: i nomi, nell'ordine. */
  areas?: { enabled: boolean; allowOther?: boolean; list: string[]; transversal?: string[] };
  /** (Aree predefinite) Quante altre rilevazioni del workspace hanno un elenco da copiare. */
  sources?: number;
  /** (RB-1) Le domande aggiunte della rilevazione (anche a scelta). */
  added?: AiReadinessCustomQuestion[];
  /** (RB-1) I risultati delle domande a scelta, come li prepara il calcolo. */
  choices?: AiReadinessChoiceResult[];
  /** (RB-1) Le risposte di ogni questionario inviato (le stesse per tutti). */
  submittedAnswers?: unknown[];
  /** (P6) Le domande a scelta del controllo, con le loro aree: chi ha risposto conta in tutte. */
  moveQuestions?: Array<{ id: string; areaIds: string[] }>;
}

function setUp(s: Scenario = {}) {
  const responses = s.responses ?? 0;
  const assessment = {
    id: AS,
    workspaceId: WS,
    name: "AI Readiness Cliente Demo",
    status: s.status ?? "open",
    aggregationThreshold: 5,
    anonymousMode: true,
    privacyConfig: { controllerName: "Cliente Demo", supportEmail: "privacy@cliente.test" },
    scoringConfig: {
      ...(s.link === false ? {} : { openLinkTokenHash: "h".repeat(64), openLinkCopies: [{ h: "copia-hash-1", at: now.toISOString() }] }),
      ...(s.expected === null ? {} : { expectedRespondents: s.expected ?? 120 }),
      ...(s.areas
        ? { areas: { enabled: s.areas.enabled, allowOther: s.areas.allowOther ?? false, list: s.areas.list.map((name, i) => ({ id: `area0000${i}`, name })), transversal: s.areas.transversal ?? [] } }
        : {}),
    },
  };
  const people = Array.from({ length: s.people ?? 0 }, (_, i) => ({
    id: `p${i}`,
    name: i === 0 ? "Persona" : null,
    surname: i === 0 ? "Prova" : null,
    email: i === 1 ? "prova@cliente.test" : null,
    role: i === 0 ? "Capoturno magazzino" : null,
    organizationUnit: i % 2 ? "Amministrazione" : "Vendite",
    inviteTokenHash: `invito-hash-${i}`,
    surveyTrack: i === 0 ? "internal" : "everyone",
    inviteStatus: i < responses ? "completed" : "opened",
    completedAt: i < responses ? new Date(now.getTime() - 3_600_000) : null,
    questionScope: null,
    pseudonymousId: `pseudo-${i}-0123456789abcdef`,
  }));
  const pillarScores = Object.fromEntries(template.pillars.map((p, i) => [p.id, responses ? 2 + i * 0.4 : null]));
  const sectionScores = Object.fromEntries(template.sections.map((sec, i) => [sec.id, responses ? 1.5 + (i % 5) * 0.6 : null]));
  Object.assign(fake, {
    access: { session: { user: { id: "u1", email: "responsabile@cliente.test" } }, access: { role: s.role ?? "transformation_lead", workspace: { name: "Cliente Demo" } } },
    ensureAiReadinessSystemTemplate: async () => ({}),
    listAssessmentsByWorkspace: async () => [{ assessment }, { assessment: { ...assessment, id: OTHER, name: "Prima rilevazione", status: "closed" } }],
    getAssessmentBundleById: async () => ({ assessment, template: {}, templateDefinition: s.added ? applyTemplateOverrides(template, { added: s.added }) : template }),
    getAiReadinessDashboard: async () => ({
      responseCount: responses,
      invitedCount: people.length,
      startedCount: responses,
      completedCount: responses,
      overallScore: responses ? 3.12 : null,
      bottleneckPillar: responses ? "workflow" : null,
      confidence: 0.8,
      aggregationThresholdMet: responses >= 5,
      pillarScores,
      sectionScores,
      units: s.areas?.enabled
        ? // Accese: ogni area dell'elenco, nell'ordine, anche senza risposte (la prima sopra la soglia).
          s.areas.list.map((name, i) => ({ unit: name, respondentCount: i === 0 ? 6 : i === 1 ? 2 : 0, aggregationThresholdMet: i === 0, overallScore: i === 0 ? 3.4 : null, bottleneckPillar: i === 0 ? "context" : null, pillarScores: {} }))
        : responses
          ? [{ unit: "Vendite", respondentCount: 6, aggregationThresholdMet: true, overallScore: 3.4, bottleneckPillar: "context", pillarScores: {} }, { unit: "Amministrazione", respondentCount: 2, aggregationThresholdMet: false, overallScore: null, bottleneckPillar: null, pillarScores: {} }]
          : [],
      areaSummary: s.areas?.enabled ? { transversal: 1, unmatched: 2 } : null,
      ...(s.choices ? { choices: s.choices } : {}),
    }),
    listAreaPeople: async () => people.map((p, i) => ({ unit: p.organizationUnit, submitted: i < responses, invited: Boolean(p.email) })),
    readMoveState: async () => ({
      people: people.map((p, i) => ({ id: p.id, unit: p.organizationUnit, answered: i < responses, ...(i < responses && s.moveQuestions ? { choices: s.moveQuestions.map((q) => q.id) } : {}) })),
      questions: s.moveQuestions ?? [],
      threshold: assessment.aggregationThreshold,
      config: s.areas
        ? { enabled: s.areas.enabled, allowOther: s.areas.allowOther ?? false, list: s.areas.list.map((name, i) => ({ id: `area0000${i}`, name })), transversal: s.areas.transversal ?? [] }
        : { enabled: false, allowOther: false, list: [], transversal: [] },
      fingerprint: "impronta",
    }),
    listAreaSources: async () =>
      Array.from({ length: s.sources ?? 0 }, (_, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, name: `Rilevazione precedente ${i + 1}`, areas: [{ id: "areaprec1", name: "Logistica" }] })),
    listRespondentsByAssessment: async () => people,
    listUseCaseSubmissionsByAssessment: async () =>
      Array.from({ length: s.proposals ?? 0 }, (_, i) => ({ id: `u${i}`, title: `Idea di prova ${i + 1}`, riskLevel: "Alta", frequency: "Ogni settimana", linkedUseCaseId: i === 0 ? "00000000-0000-4000-8000-0000000000c1" : null })),
    listAiReadinessExports: async () => Array.from({ length: s.exports ?? 0 }, (_, i) => ({ id: `e${i}`, exportType: i ? "excel_aggregated" : "executive_pdf", createdAt: now, includedPersonalData: false })),
    listAiReadinessInsights: async () =>
      (s.insights ?? []).map((insight, i) => ({
        id: `i${i}`,
        insightType: insight.type ?? "executive_summary",
        title: `Punto di prova ${i + 1}`,
        body: "Una frase di prova della sintesi.",
        validationStatus: insight.status,
        generatedAt: insight.at ?? now,
        inputScope: { responseCount: s.synthesisAt ?? responses },
        evidence: insight.type === "roadmap" ? { waves: [{ id: "w1", horizon: "0-90 giorni", title: "Prima tappa", focus: "Mettere ordine." }] } : {},
      })),
    listResponsesByAssessment: async () => Array.from({ length: responses }, () => ({ status: "submitted", ...(s.submittedAnswers ? { answers: s.submittedAnswers } : {}) })),
    templateDefinitionFromRow: () => template,
  });
}

async function render(s: Scenario = {}, search: Record<string, string> = {}) {
  setUp(s);
  return renderToStaticMarkup(await page.default({ params: Promise.resolve({ workspaceId: WS }), searchParams: Promise.resolve({ assessment: AS, ...search }) }));
}

const englishOrCodes = /\b(?:Draft|Open|Closed|Archived|AI Readiness OS|Fase \d|Intelligence|Roadmap|waves?|Cluster|benchmark|heatmap|Privacy guardrails|Controller|Raw individual|Evidence|executive_summary|use_cases|invited|opened|respondent|survey|Portfolio|Percorso \d|Alimenta|Score|N\/D)\b/;

function checkScreen(html: string, label: string) {
  const text = visibleText(html);
  assert.doesNotMatch(text, englishOrCodes, `${label}: niente inglese né codici`);
  assert.deepEqual(findHubForbiddenIn([text], "area").map((m) => m.match), [], `${label}: le parole della dashboard`);
  assert.doesNotMatch(text, /pseudo-\d/, `${label}: mai l'id pseudonimo`);
  return text;
}

test("the filled button follows the state (§3.9): one per screen, and it is the next step", async () => {
  const cases: Array<[Scenario, string]> = [
    [{ status: "draft", link: false }, "Apri la raccolta"],
    [{ link: false }, "Crea il link per tutti"],
    [{}, "Copia il link per tutti"],
    [{ responses: 46, people: 50 }, "Genera la sintesi"],
    [{ responses: 46, people: 50, insights: [{ status: "draft" }, { status: "draft" }, { status: "approved" }] }, "Rivedi 2 insight"],
    // (Revisione 7b) Dopo la sintesi, ogni risposta nuova non la rimette in testa: si torna a copiare il link…
    [{ responses: 46, people: 50, insights: [{ status: "approved" }], synthesisAt: 30 }, "Copia il link per tutti"],
    // …fino a 20 risposte in più.
    [{ responses: 50, people: 50, insights: [{ status: "approved" }], synthesisAt: 30 }, "Genera la sintesi"],
    [{ status: "closed", responses: 46, people: 50 }, "Scarica il report"],
  ];
  for (const [scenario, label] of cases) {
    const html = await render(scenario);
    const filled = filledButtons(html);
    assert.equal(filled.length, 1, `${label}: un solo pulsante pieno (${filled.join(" | ")})`);
    assert.ok(visibleText(html).includes(label), label);
    checkScreen(html, label);
  }
  // «Rivedi N insight» porta alla scheda Insight; «Scarica il report» è un link vero con `download`.
  const step = (html: string) => /<a\b[^>]*data-action="next-step"[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(step(await render({ responses: 46, people: 50, insights: [{ status: "draft" }] })).includes(`href="/dashboard/${WS}/ai-readiness?assessment=${AS}&amp;scheda=insight"`));
  const report = step(await render({ status: "closed", responses: 6, people: 6 }));
  assert.ok(report.includes(`href="/api/ai-readiness/assessments/${AS}/export?type=pdf"`) && report.includes('download=""'), report);
});

test("whoever cannot take the step sees the state without a filled button", async () => {
  const contributor = await render({ role: "contributor", status: "draft", link: false });
  assert.deepEqual(filledButtons(contributor), []);
  assert.ok(visibleText(contributor).includes("Raccolta in bozza") && visibleText(contributor).includes("Tocca a chi gestisce la rilevazione"));
  const analyst = await render({ role: "analyst", responses: 46, people: 50 });
  assert.equal(filledButtons(analyst).length, 1, "chi valuta genera la sintesi");
  const analystOpen = await render({ role: "analyst" });
  assert.deepEqual(filledButtons(analystOpen), [], "il link per tutti è di chi gestisce");
  // Chi non gestisce non ha «Raccolta» senza use case proposti; chi non valuta non ha «Insight» senza insight.
  assert.doesNotMatch(contributor, /scheda=raccolta|scheda=insight/);
  assert.match(analystOpen, /scheda=insight/);
});

test("zero answers: about 120 words, the line under the title, one sentence in Risultati", async (t) => {
  const html = await render({});
  const text = checkScreen(html, "zero");
  assert.ok(text.includes("Ancora nessuna risposta · bastano 5 per i risultati"));
  assert.ok(text.includes("Aperta"), "lo stato in italiano");
  assert.ok(text.includes("Ancora nessuna risposta: i risultati compaiono con la prima."));
  const words = wordCount(text);
  t.diagnostic(`parole a zero risposte: ${words}`);
  assert.ok(words <= 120, `${words} parole a zero risposte (prima circa 900)`);
  assert.match(html, /<nav aria-label="Sezioni della rilevazione"/);
  for (const tab of ["Risultati", "Raccolta", "Insight", "Impostazioni"]) assert.ok(text.includes(tab), tab);
});

test("with data: about 350 words on Risultati, the index as the big number, areas and teams folded", async (t) => {
  const html = await render({ responses: 46, people: 50, expected: 120 });
  const text = checkScreen(html, "con i dati");
  assert.ok(text.includes("46 risposte su 120 attese · bastano 5 per i risultati"));
  assert.ok(text.includes("3,1 su 5") && text.includes("Indice di prontezza") && text.includes("Strutturata · più debole: Processi"));
  for (const area of ["Tecnologia", "Contesto", "Processi", "Adozione", "Use case"]) assert.ok(html.includes(`>${area}<`), area);
  const words = wordCount(text);
  t.diagnostic(`parole con i dati: ${words}`);
  assert.ok(words <= 350, `${words} parole con i dati (prima circa 1.900)`);
  assert.deepEqual(folds(html), [{ id: "per-area", open: false }, { id: "per-team", open: false }]);
});

test("Raccolta: the link for everyone, «Invita una persona» in a panel, people and proposed use cases with «Mostra tutti»", async () => {
  const html = await render({ responses: 2, people: 9, proposals: 10 }, { scheda: "raccolta" });
  const text = checkScreen(html, "raccolta");
  for (const piece of ["Link per tutti", "Attivo", "Copia il link", "Invita una persona", "Persone (9)", "Use case proposti (10)", "Mostra tutti (9)", "Mostra tutti (10)", "Dal link per tutti", "Ha risposto"]) {
    assert.ok(text.includes(piece) || html.includes(piece), piece);
  }
  assert.equal(filledButtons(html).length, 1, "il pieno resta il prossimo passo");
  // Tutte le righe ci sono: nessuna tagliata.
  assert.equal(html.match(/data-row="use-case-proposto"/g)?.length, 10);
  assert.equal(html.match(/data-row="persona"/g)?.length, 9);
  assert.match(html, /aria-haspopup="dialog"[^>]*data-testid="invite-respondents-cta"/);
  // Chi non gestisce vede solo gli use case proposti, senza azioni.
  const contributor = await render({ role: "contributor", proposals: 2 }, { scheda: "raccolta" });
  assert.ok(visibleText(contributor).includes("Use case proposti (2)"));
  assert.doesNotMatch(visibleText(contributor), /Link per tutti|Invita una persona|Persone \(|Aggiungi agli use case/);
});

test("Insight: to review first, with «Approva», «Segna come visto», «Scarta» never filled; steps folded", async () => {
  const html = await render({ responses: 6, people: 6, insights: [{ status: "approved" }, { status: "draft", type: "roadmap" }, { status: "draft" }] }, { scheda: "insight" });
  const text = checkScreen(html, "insight");
  assert.ok(text.includes("2 da rivedere"));
  assert.ok(text.includes("Approva") && text.includes("Scarta") && text.includes("Segna come visto"));
  assert.equal(filledButtons(html).length, 1);
  assert.deepEqual(folds(html), [{ id: "tappe", open: false }]);
  assert.ok(html.indexOf('data-insight-status="draft"') < html.indexOf('data-insight-status="approved"'), "prima quelli da rivedere");
});

test("Impostazioni: two labelled fields, the privacy said once in Italian, the files folded", async () => {
  const html = await render({ responses: 6, people: 6, exports: 2 }, { scheda: "impostazioni" });
  const text = checkScreen(html, "impostazioni");
  assert.ok(text.includes("Risposte per vedere i risultati") && text.includes("Risposte attese"));
  assert.ok(text.includes("Le risposte si leggono solo insieme"));
  assert.ok(text.includes("Titolare del trattamento: Cliente Demo"));
  assert.deepEqual(folds(html), [{ id: "file-scaricati", open: false }]);
  // (Revisione 7b) I tipi che la rotta scrive davvero: il PDF si chiama PDF, l'Excel Excel.
  assert.ok(html.includes(">Report in PDF<") && html.includes(">Dati in Excel<"));
  assert.doesNotMatch(html, /executive_pdf|excel_aggregated/);
  const analyst = await render({ role: "analyst", responses: 6, people: 6 }, { scheda: "impostazioni" });
  assert.doesNotMatch(analyst, /data-testid="threshold-form"/, "la soglia la cambia chi gestisce");
  assert.ok(visibleText(analyst).includes("Risultati da 5 risposte"));
});

test("the old addresses keep working: ?new=1, ?deleted=1, an unknown tab, the old anchors", async () => {
  const created = await render({}, { new: "1" });
  assert.ok(visibleText(created).includes("Nuova rilevazione"));
  assert.equal(filledButtons(created).length, 1, "«Crea la rilevazione»");
  assert.ok(visibleText(created).includes("Crea la rilevazione"));
  // (Revisione 7b) L'email per le domande è il contatto del cliente che chi risponde vede: in vista sopra la piega, vuota
  // e obbligatoria, mai quella di chi crea. La piega «Privacy e soglie (già compilate)» resta chiusa (audit AD-2).
  assert.doesNotMatch(created, /responsabile@cliente\.test/, "mai l'email di chi crea");
  const contact = /<input[^>]*id="supportEmail"[^>]*>/.exec(created)?.[0] ?? "";
  assert.ok(contact && !/\svalue="[^"]+"/.test(contact), `campo vuoto: ${contact}`);
  assert.match(contact, /\srequired=""/);
  assert.match(contact, /aria-required="true"/);
  assert.match(created, /<label[^>]*for="supportEmail"[^>]*>Email per le domande di chi risponde<\/label>/);
  assert.match(created, /aria-expanded="false"[^>]*>Privacy e soglie \(già compilate\)/);
  const text = visibleText(created);
  assert.ok(text.includes("Email per le domande di chi risponde") && text.includes("scrivi il contatto dell'azienda"));
  assert.doesNotMatch(text, /Base giuridica|Titolare del trattamento|Responsabile del trattamento|Conservazione dei dati/, "i campi legali stanno nella piega chiusa");
  assert.ok(created.indexOf('id="supportEmail"') < created.indexOf("Privacy e soglie (già compilate)"), "sopra la piega");
  assert.match(created, /<form[^>]*novalidate=""[^>]*data-slot="readiness-create"/i, "le verifiche le fa la pagina, con le sue parole");
  // La piega si apre da sola solo per un errore in uno dei suoi campi; l'email non è uno di questi.
  const form = (await import(app("src/components/ai-readiness/assessment-create-form.tsx"))) as typeof import("./assessment-create-form.tsx");
  assert.equal(form.foldedErrorIn({ ok: true }), false);
  assert.equal(form.foldedErrorIn({ ok: false, fieldErrors: { supportEmail: "Scrivi un'email valida." } }), false);
  assert.equal(form.foldedErrorIn({ ok: false, fieldErrors: { legalBasis: "Indica la base giuridica." } }), true);
  assert.equal(form.foldedErrorIn({ ok: false, fieldErrors: { aggregationThreshold: "Da 3 a 50." } }), true);
  assert.ok(!form.FOLDED_FIELDS.includes("supportEmail"));
  assert.ok(visibleText(await render({}, { deleted: "1" })).includes("Rilevazione eliminata"));
  // (0044, revisione) Il link di un'email per una rilevazione che non c'è più arriva qui, con una riga e la pagina di sempre.
  const gone = await render({}, { assente: "1" });
  assert.match(gone, /<p class="text-sm text-muted-foreground" role="status">Questa rilevazione non c&#x27;è più\.<\/p>/);
  assert.equal(filledButtons(gone).length, 1, "il resto della pagina come sempre");
  assert.doesNotMatch(visibleText(await render({})), /non c'è più/, "senza il parametro, niente avviso");
  assert.match(await render({}, { scheda: "respondents" }), /data-readiness-tab="risultati"/);
  // `#respondents` e `#intelligence` le porta alla loro scheda `ReadinessAnchor` (provato in dashboard-view.test.ts e, nel
  // browser, nel test qui sotto).
  const source = readFileSync(new URL("src/app/(dashboard)/dashboard/[workspaceId]/ai-readiness/page.tsx", ROOT), "utf8");
  assert.match(source, /<ReadinessAnchor workspaceId=\{workspaceId\} assessmentId=\{assessment\.id\} current=\{tab\} visible=\{tabs\} \/>/);
});

// (Harness 7b) Da `#respondents` e `#intelligence` la testata compariva due volte: la pagina dava la stessa chiave alla
// testata e alla scheda, e React, ridisegnando nel browser dopo `router.replace`, lasciava la testata vecchia accanto
// alla nuova (e ne aggiungeva una a ogni aggiornamento). Qui la pagina si monta nel browser come la apre l'ancora, si
// ridisegna all'indirizzo nuovo, poi si aggiorna come fa la raccolta aperta ogni 30 secondi.
test("the old anchors in the browser: one header, one filled button, the right tab and section, also after a refresh", async () => {
  const cases: Array<{ hash: string; scenario: Scenario; target: string; tab: string; section: string }> = [
    { hash: "#respondents", scenario: { responses: 3, people: 6, proposals: 1 }, target: `?assessment=${AS}&scheda=raccolta#persone`, tab: "raccolta", section: "persone" },
    { hash: "#intelligence", scenario: { responses: 46, people: 50, insights: [{ status: "draft" }] }, target: `?assessment=${AS}&scheda=insight#da-rivedere`, tab: "insight", section: "da-rivedere" },
  ];
  for (const c of cases) {
    setUp(c.scenario);
    const moves: string[] = [];
    fake.onNavigate = (kind: string, href: string) => moves.push(`${kind} ${href}`);
    const base = `/dashboard/${WS}/ai-readiness`;
    const client = await mountClient(`https://app.test${base}${c.hash}`);
    const at = async (search: Record<string, string>) => page.default({ params: Promise.resolve({ workspaceId: WS }), searchParams: Promise.resolve(search) });
    try {
      client.render(await at({}));
      assert.deepEqual(moves, [`replace ${base}${c.target}`], `${c.hash}: l'ancora porta alla sua scheda, al posto dell'indirizzo`);
      const target = new URL(moves[0].slice("replace ".length), "https://app.test");
      client.navigate(target.href);
      const search = Object.fromEntries(target.searchParams);
      for (const moment of ["dopo l'ancora", "dopo l'aggiornamento"]) {
        client.render(await at(search));
        const html = client.html();
        assert.equal(html.split('data-slot="readiness-header"').length - 1, 1, `${c.hash}, ${moment}: una sola testata`);
        assert.equal(filledButtons(html).length, 1, `${c.hash}, ${moment}: un solo pulsante pieno (${filledButtons(html).join(" | ")})`);
        assert.match(html, new RegExp(`data-readiness-tab="${c.tab}"`), `${c.hash}, ${moment}: la scheda`);
        assert.match(html, new RegExp(`<section id="${c.section}"`), `${c.hash}, ${moment}: la sezione dell'ancora`);
      }
      assert.equal(moves.length, 1, `${c.hash}: all'indirizzo nuovo l'ancora non porta altrove`);
      assert.deepEqual(client.errors, [], `${c.hash}: React non segnala niente (prima: «Encountered two children with the same key»)`);
    } finally {
      client.unmount();
      delete fake.onNavigate;
    }
  }
});

// (Revisione 7b, sicurezza) Next scrive nella pagina ogni prop di un componente client, anche quelle che il componente
// non mostra: «Raccolta» si apre a chi non gestisce se ci sono use case proposti, e la lista delle persone partiva
// comunque. Qui si legge il payload come lo scrive Next (i componenti server eseguiti, quelli client con tutte le loro
// props), in ogni scheda, per chi non gestisce: niente nomi, email, ruoli, stati degli inviti; a nessuno i token, i loro
// hash o l'email per le domande.
test("the page payload: people, invites and the link only to whoever manages; tokens and contacts to nobody", async () => {
  assert.ok(trackedServerComponents() > 5, "i componenti server sono riconosciuti");
  const scenario: Scenario = { responses: 6, people: 6, proposals: 2, insights: [{ status: "draft" }], exports: 2 };
  const payload = async (role: string, scheda: string) => {
    setUp({ ...scenario, role });
    return serverPayload(await page.default({ params: Promise.resolve({ workspaceId: WS }), searchParams: Promise.resolve({ assessment: AS, scheda }) }));
  };
  const toNobody = ["invito-hash-", "h".repeat(64), "copia-hash-", "privacy@cliente.test"];
  const people = ["Persona Prova", "prova@cliente.test", "Capoturno magazzino", "pseudo-0-", '"Ha risposto"', '"Link aperto"', '"In corso"', '"Link creato"'];
  for (const role of ["contributor", "analyst", "function_lead"]) {
    for (const scheda of ["risultati", "raccolta", "insight", "impostazioni"]) {
      const json = await payload(role, scheda);
      for (const secret of [...people, ...toNobody]) assert.ok(!json.includes(secret), `${role}, ${scheda}: ${secret} nella pagina`);
    }
    // La scheda si apre davvero, con gli use case proposti, ma senza il link per tutti e senza gli inviti.
    const collection = await payload(role, "raccolta");
    assert.ok(collection.includes('"manager":null') && collection.includes("Idea di prova 1"), `${role}: solo gli use case proposti`);
  }
  // Il controllo legge davvero le props: a chi gestisce le persone arrivano, i token e l'email per le domande no.
  for (const scheda of ["risultati", "raccolta", "insight", "impostazioni"]) {
    const json = await payload("transformation_lead", scheda);
    if (scheda === "raccolta") assert.ok(people.slice(0, 3).every((piece) => json.includes(piece)), "chi gestisce vede le persone");
    for (const secret of toNobody) assert.ok(!json.includes(secret), `chi gestisce, ${scheda}: ${secret} nella pagina`);
  }
});

// ── (Aree predefinite, docs/ai-readiness/AREE-PREDEFINITE.md) ────────────────────────────────────────────────────
// Nomi di aree generici, come nella specifica; nessun nome di cliente.

const NINE = ["Vendite", "Finanza", "Operazioni", "Sviluppo", "Acquisti", "Marketing", "Qualità", "Logistica", "Legale"];

test("(aree predefinite) Impostazioni: «Aree aziendali» to whoever manages, with counts per area, the warning, «Da abbinare» and the copy folded", async () => {
  const scenario: Scenario = { responses: 3, people: 6, expected: 24, areas: { enabled: true, list: NINE }, sources: 1 };
  const html = await render(scenario, { scheda: "impostazioni" });
  const text = checkScreen(html, "aree");
  for (const piece of ["Aree aziendali", "Usa aree predefinite", "Consenti «Un'altra area»", "Le aree, nell'ordine del menu", "Aggiungi aree", "Copia da un'altra rilevazione"]) assert.ok(text.includes(piece), piece);
  // RF-2: accanto a ogni area le risposte e gli inviti collegati; Vendite ha le persone 0, 2, 4 (risposte 0 e 2).
  assert.ok(text.includes("Vendite 2 risposte · 0 inviti"), "Vendite con le sue cifre");
  assert.ok(text.includes("Finanza 0 risposte · 0 inviti"), "un'area senza persone ha le sue cifre");
  // RF-6: l'avviso, con le parole della specifica.
  assert.ok(text.includes("Con 24 risposte attese e 9 aree, è probabile che alcune aree restino sotto soglia."));
  // RF-7, CA-6: l'area libera «Amministrazione» (persone 1, 3, 5: un invito, una risposta) è da abbinare, nella piega chiusa.
  assert.deepEqual(folds(html), [{ id: "aree-da-abbinare", open: false }, { id: "aree-copia", open: false }]);
  assert.match(html, /Amministrazione<\/span><span class="text-muted-foreground">1 risposta · 1 invito</);
  // Il pieno resta uno: il blocco non ne aggiunge.
  const without = await render({ ...scenario, areas: undefined, sources: 0 }, { scheda: "impostazioni" });
  assert.equal(filledButtons(html).length, filledButtons(without).length);
  assert.ok(visibleText(without).includes("Aree aziendali") && visibleText(without).includes("Spento: chi risponde sceglie"), "spento: il blocco c'è, l'interruttore spento");
  // Chi non gestisce: niente blocco, niente cifre.
  for (const role of ["analyst", "contributor"]) {
    const other = await render({ ...scenario, role }, { scheda: "impostazioni" });
    assert.doesNotMatch(visibleText(other), /Aree aziendali|Usa aree predefinite|da abbinare/i, role);
  }
});

test("(aree predefinite) Risultati: every area of the list in its order, also without answers; «sotto soglia» without scores (CA-3, CA-13)", async () => {
  const list = ["Sales", "Corporate Finance", "Operations & Administration", "Deal Flow"];
  const html = await render({ responses: 9, people: 9, areas: { enabled: true, list } });
  const text = checkScreen(html, "risultati per area");
  // Le righe stanno nella piega chiusa: si leggono nel HTML.
  const row = (name: string, fact: string) => `>${name.replace(/&/g, "&amp;")}</span><span class="text-muted-foreground">${fact}<`;
  const at = list.map((name) => html.indexOf(`>${name.replace(/&/g, "&amp;")}</span>`));
  assert.ok(at.every((i) => i >= 0) && at.every((i, k) => k === 0 || i > at[k - 1]), `le aree nell'ordine dell'elenco: ${at.join(", ")}`);
  assert.ok(html.includes(row("Sales", "6 risposte · 3,4 · più debole: Contesto")), "sopra la soglia: il punteggio");
  assert.ok(html.includes(row("Corporate Finance", "2 risposte · sotto soglia: servono 5 risposte")), "CA-13: sotto soglia, senza punteggio");
  assert.ok(html.includes(row("Deal Flow", "0 risposte · sotto soglia: servono 5 risposte")), "un'area senza risposte compare");
  assert.ok(html.includes('data-testid="readiness-outside-areas">Fuori dalle aree: 1 trasversale, 2 da abbinare. Restano nei risultati generali.<'));
  assert.deepEqual(folds(html), [{ id: "per-area", open: false }, { id: "per-team", open: false }]);
  assert.ok(text.includes("Per sezione") && text.includes("Per area 4 aree"), "D5: sezioni del questionario, aree aziendali");
  // Spente: i team di prima, solo quelli con risposte, senza «sotto soglia».
  const off = await render({ responses: 9, people: 9 });
  assert.ok(off.includes(row("Amministrazione", "2 risposte · servono 5 risposte")) && !off.includes("Fuori dalle aree"));
});

test("(aree predefinite) Raccolta: a person opens «Cambia area», also with the areas off; on, the area of the list, «Trasversale» or «da abbinare»", async () => {
  const off = await render({ responses: 2, people: 3 }, { scheda: "raccolta" });
  assert.equal(off.match(/<button[^>]*aria-haspopup="dialog"[^>]*data-row="persona"/g)?.length, 3, "RF-5: sempre, dalla riga");
  const on = await render({ responses: 2, people: 3, areas: { enabled: true, list: ["Vendite", "Finanza"] } }, { scheda: "raccolta" });
  const text = visibleText(on);
  assert.ok(text.includes("Scheda per i referenti · Vendite · Capoturno magazzino"));
  assert.ok(text.includes("Questionario per tutti · da abbinare: Amministrazione"), "RF-7: un'area libera resta da abbinare");
  const marked = visibleText(await render({ responses: 2, people: 3, areas: { enabled: true, list: ["Vendite"], transversal: ["amministrazione"] } }, { scheda: "raccolta" }));
  assert.ok(marked.includes("Questionario per tutti · Trasversale"), "CA-7: segnata «Trasversale»");
});

test("(aree predefinite) the page payload: counts, groups to match and the copy sources only to whoever manages", async () => {
  const scenario: Scenario = { responses: 6, people: 6, areas: { enabled: true, list: NINE }, sources: 1 };
  const payload = async (role: string, scheda: string) => {
    setUp({ ...scenario, role });
    return serverPayload(await page.default({ params: Promise.resolve({ workspaceId: WS }), searchParams: Promise.resolve({ assessment: AS, scheda }) }));
  };
  const managerOnly = ["Rilevazione precedente", '"unmatched"', '"invites"', "da abbinare: Amministrazione", '"choice"', "area00000"];
  for (const role of ["contributor", "analyst", "function_lead"]) {
    for (const scheda of ["risultati", "raccolta", "insight", "impostazioni"]) {
      const json = await payload(role, scheda);
      for (const secret of managerOnly) assert.ok(!json.includes(secret), `${role}, ${scheda}: ${secret} nella pagina`);
    }
  }
  const settings = await payload("transformation_lead", "impostazioni");
  for (const piece of ["Rilevazione precedente", '"unmatched"', '"invites"']) assert.ok(settings.includes(piece), `chi gestisce: ${piece}`);
  assert.ok((await payload("transformation_lead", "raccolta")).includes('"choice"'), "chi gestisce: la scelta di «Cambia area»");
});

test("(aree predefinite) «Applica» on a free area: matching it to an area asks first in the app dialog, with the number of people", async () => {
  const { areaMatchConfirmation } = (await import(app("src/lib/ai-readiness/dashboard-view.ts"))) as typeof import("../../lib/ai-readiness/dashboard-view.ts");
  const list = [{ id: "area00000", name: "Vendite" }, { id: "area00001", name: "Finanza" }];
  const ask = areaMatchConfirmation({ label: "Amministrazione", people: 3 }, "area:area00000", list);
  assert.deepEqual(ask, {
    title: "Abbinare «Amministrazione» a «Vendite»?",
    description: "3 persone passano a «Vendite»: il nome scritto a mano («Amministrazione») non resta. Nessuna risposta si cancella.",
    confirmLabel: "Abbina",
  });
  assert.equal(areaMatchConfirmation({ label: "Amministrazione", people: 1 }, "area:area00001", list)?.description.startsWith("Una persona passa a «Finanza»"), true);
  // Un'area nuova o «Trasversale» non riscrivono niente: nessuna domanda.
  assert.equal(areaMatchConfirmation({ label: "Amministrazione", people: 3 }, "nuova", list), null);
  assert.equal(areaMatchConfirmation({ label: "Amministrazione", people: 3 }, "trasversale", list), null);
  // La finestra: la domanda, la frase con le persone, «Annulla» e il verbo rosso, come per eliminare un'area.
  const { Dialog } = (await import(app("src/components/ui/dialog.tsx"))) as { Dialog: unknown };
  const { ConfirmDialogBody } = (await import(app("src/components/ui/confirm-dialog.tsx"))) as { ConfirmDialogBody: unknown };
  const react = (await import("react")) as unknown as { createElement: (type: unknown, props: unknown, ...children: unknown[]) => unknown };
  const dialog = renderToStaticMarkup(react.createElement(Dialog, { open: true }, react.createElement(ConfirmDialogBody, { ...ask, destructive: true, onConfirm: () => undefined })));
  const text = visibleText(dialog);
  assert.ok(text.includes("Abbinare «Amministrazione» a «Vendite»?") && text.includes("3 persone passano a «Vendite»") && text.includes("Annulla"), text);
  assert.match(dialog, /<button type="submit"[^>]*text-destructive[^>]*>Abbina<\/button>/);
  // Il pannello: «Applica» con un'area dell'elenco apre la finestra, mai l'azione subito; la finestra è rossa.
  const panel = readFileSync(new URL("./areas-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /const ask = areaMatchConfirmation\(group, value, view\.list\);\s*if \(ask\) setMatching\(\{ key: group\.key, value, ask, error: null \}\);\s*else run\(/);
  assert.match(panel, /title=\{matching\.ask\.title\}\s*description=\{matching\.ask\.description\}\s*confirmLabel=\{matching\.ask\.confirmLabel\}\s*destructive/);
  // Chi gestisce riceve il numero di persone di ogni gruppo da abbinare.
  setUp({ responses: 3, people: 6, areas: { enabled: true, list: NINE }, role: "transformation_lead" });
  const json = await serverPayload(await page.default({ params: Promise.resolve({ workspaceId: WS }), searchParams: Promise.resolve({ assessment: AS, scheda: "impostazioni" }) }));
  assert.match(json, /"key":"amministrazione","label":"Amministrazione","responses":1,"invites":1,"people":3/);
});

test("(owner's rule) «Cambia area»: choices that would reveal the score of someone who answered are off in the menu, «Trasversale» too, with the reason; only for whoever manages", async () => {
  // 12 persone che hanno risposto: 6 in Vendite, 6 in Amministrazione (soglia 5): da 6 a 5 la propria area si vede prima e
  // dopo, quindi nessuno spostamento, nemmeno verso «Trasversale».
  const scenario: Scenario = { responses: 12, people: 12, areas: { enabled: true, list: ["Vendite", "Amministrazione"] } };
  const payload = async (role: string) => {
    setUp({ ...scenario, role });
    return serverPayload(await page.default({ params: Promise.resolve({ workspaceId: WS }), searchParams: Promise.resolve({ assessment: AS, scheda: "raccolta" }) }));
  };
  const manager = await payload("transformation_lead");
  assert.match(manager, /"choice":"area:area00000","blocked":\["trasversale","area:area00001"\]/, "da Vendite: spente Amministrazione e «Trasversale»");
  assert.match(manager, /"choice":"area:area00001","blocked":\["trasversale","area:area00000"\]/);
  for (const role of ["contributor", "analyst"]) assert.ok(!(await payload(role)).includes('"blocked"'), role);
  // Nessuna risposta: niente di spento.
  setUp({ ...scenario, responses: 0 });
  assert.ok(!(await serverPayload(await page.default({ params: Promise.resolve({ workspaceId: WS }), searchParams: Promise.resolve({ assessment: AS, scheda: "raccolta" }) }))).includes('"blocked"'));
  // Il campo: l'area spenta resta nel menu, con «(non ora)», e sotto il motivo.
  const { ChangeAreaField } = (await import(app("src/components/ai-readiness/change-area-dialog.tsx"))) as { ChangeAreaField: unknown };
  const react = (await import("react")) as unknown as { createElement: (type: unknown, props: unknown) => unknown };
  const areas = [{ id: "area00000", name: "Vendite" }, { id: "area00001", name: "Amministrazione" }];
  const field = renderToStaticMarkup(react.createElement(ChangeAreaField, { fieldId: "campo", areas, blocked: ["trasversale", "area:area00001"], value: "area:area00000", error: null, onChange: () => undefined }));
  assert.match(field, /<option value="area:area00001" disabled="">Amministrazione \(non ora\)<\/option>/);
  assert.match(field, /<option value="trasversale" disabled="">Trasversale \(nessuna area\) \(non ora\)<\/option>/);
  assert.match(field, /<option value="area:area00000" selected="">Vendite<\/option>/);
  assert.ok(visibleText(field).includes("Ora non si può: il punteggio di un'area cambierebbe solo per questa persona e si capirebbe il suo. Si può spostare chi non ha ancora risposto."));
  assert.match(field, /aria-describedby="campo-motivo"/);
  const free = renderToStaticMarkup(react.createElement(ChangeAreaField, { fieldId: "campo", areas, blocked: [], value: "area:area00000", error: null, onChange: () => undefined }));
  assert.ok(!/<option[^>]*disabled/.test(free) && !free.includes("change-area-reason"), "niente di spento, nessun motivo");
});

test("(aree predefinite, RF-8) creating: «Aree aziendali (facoltative)» folded, off unless ticked", async () => {
  const html = await render({}, { new: "1" });
  assert.ok(visibleText(html).includes("Aree aziendali (facoltative)"));
  assert.match(html, /<div id="[^"]+" hidden="" class="grid gap-3 pt-3" data-testid="create-company-areas">/, "chiusa");
  assert.match(html, /<input type="checkbox" class="mt-0.5 size-4" name="companyAreas" value="1"\/>/, "spenta finché non si spunta");
  assert.equal(filledButtons(html).length, 1, "il pieno resta «Crea la rilevazione»");
});

test("«Domande»: closed rows, «Per tutti (N) | Referenti (N)», «Scarica»; only for whoever manages", async () => {
  setUp({});
  const html = renderToStaticMarkup(await questionsPage.default({ params: Promise.resolve({ workspaceId: WS, assessmentId: AS }), searchParams: Promise.resolve({}) }));
  const text = visibleText(html);
  const everyone = template.questions.filter((q) => template.sections.find((s) => s.id === q.sectionId)?.audience !== "internal").length;
  const internal = template.questions.length - everyone;
  assert.ok(text.includes(`Per tutti (${everyone})`) && text.includes(`Referenti (${internal})`));
  assert.ok(text.includes("Scarica"));
  assert.equal(html.match(/data-testid="question-row"/g)?.length, everyone, "solo le domande per tutti");
  assert.equal(html.match(/aria-expanded="false"/g)?.length && true, true, "righe chiuse");
  assert.doesNotMatch(text, /Scala 0–5|lascia vuoto|esattamente ciò che riceveranno|OPIT/);
  assert.deepEqual(filledButtons(html), []);
  const referenti = renderToStaticMarkup(await questionsPage.default({ params: Promise.resolve({ workspaceId: WS, assessmentId: AS }), searchParams: Promise.resolve({ per: "referenti" }) }));
  assert.equal(referenti.match(/data-testid="question-row"/g)?.length, internal);
  fake.access = { session: { user: { id: "u2" } }, access: { role: "analyst", workspace: { name: "Cliente Demo" } } };
  await assert.rejects(questionsPage.default({ params: Promise.resolve({ workspaceId: WS, assessmentId: AS }), searchParams: Promise.resolve({}) }), /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
});

// ── (RB-1, RB-2, docs/ai-readiness/AREE-PREDEFINITE.md §8 Parte B) ───────────────────────────────────────────────────

const CHOICES: AiReadinessChoiceResult[] = [
  {
    id: "custom-crm00001",
    label: "Quale strumento usi per i clienti?",
    multiple: false,
    limited: true,
    areas: ["Vendite"],
    answered: 6,
    visible: true,
    options: [
      { id: "optcrm000001", label: "Foglio di calcolo", count: 4, percent: 67 },
      { id: "optcrm000002", label: "Gestionale", count: 1, percent: 17 },
    ],
    other: { count: 1, percent: 17 },
  },
  // Sotto la soglia: quante risposte, nessun conteggio (decisione del titolare, 12/12/2026).
  { id: "custom-tools001", label: "Quali strumenti AI hai provato?", multiple: true, limited: false, areas: [], answered: 3, visible: false, options: null, other: null },
];

test("(RB-1, P3) Risultati: «Domande a scelta» folded, counts and % from the threshold, below «sotto soglia» with how many answered and no counts, «Altro» only as a count", async () => {
  const html = await render({ responses: 9, people: 9, choices: CHOICES });
  checkScreen(html, "domande a scelta");
  assert.deepEqual(folds(html), [{ id: "per-area", open: false }, { id: "per-team", open: false }, { id: "domande-a-scelta", open: false }]);
  assert.ok(visibleText(html).includes("Domande a scelta 2 domande"));
  assert.equal(html.match(/data-testid="readiness-choice"/g)?.length, 2);
  assert.ok(html.includes(">Scelta singola · solo per Vendite · 6 risposte<"), "il tipo, le aree, quante persone");
  assert.ok(html.includes(">Foglio di calcolo</span><span class=\"shrink-0 tabular-nums text-muted-foreground\">4 · 67 %<"));
  assert.ok(html.includes(">Altro</span><span class=\"shrink-0 tabular-nums text-muted-foreground\">1 · 17 %<"));
  assert.ok(html.includes(">Scelta multipla, più risposte per persona · 3 risposte · sotto soglia: servono 5 risposte<"), "sotto la soglia quante risposte, nessun conteggio");
  assert.equal(html.match(/tabular-nums text-muted-foreground">\d+ · \d+ %</g)?.length, 3, "le righe con i conteggi sono solo quelle della domanda sopra la soglia");
  // Una domanda limitata sotto la soglia, con una risposta sola: come le aree, quante risposte e la soglia.
  const one = await render({ responses: 9, people: 9, choices: [{ ...CHOICES[0], areas: ["Direzione"], answered: 1, visible: false, options: null, other: null }] });
  assert.ok(one.includes(">Scelta singola · solo per Direzione · 1 risposta · sotto soglia: servono 5 risposte<"), one);
  // Senza domande a scelta, la pagina di prima.
  assert.ok(!(await render({ responses: 9, people: 9 })).includes("Domande a scelta"));
});

test("(RB-1, RB-2) «Domande»: an added choice question says its type, that it is outside the score and its areas", async () => {
  const added: AiReadinessCustomQuestion[] = [
    { id: "custom-tools001", sectionId: "adoption-usage", label: "Quali strumenti AI hai provato?", answerType: "multi_choice", options: [{ id: "opttool00001", label: "Assistente di scrittura" }, { id: "opttool00002", label: "Traduttore" }], allowOther: true, maxChoices: 2, areaIds: ["area00000"] },
  ];
  setUp({ added, areas: { enabled: true, list: ["Vendite", "Finanza"] } });
  const html = renderToStaticMarkup(await questionsPage.default({ params: Promise.resolve({ workspaceId: WS, assessmentId: AS }), searchParams: Promise.resolve({}) }));
  assert.ok(html.includes(">Scelta multipla · aggiunta · non entra nel punteggio · solo per Vendite<"), "la riga della domanda");
  assert.ok(html.includes("<li>Altro (specificare)</li>") && html.includes("al massimo 2 scelte"));
  // Spente: il limite resta e lo si dice.
  setUp({ added, areas: { enabled: false, list: ["Vendite", "Finanza"] } });
  const off = renderToStaticMarkup(await questionsPage.default({ params: Promise.resolve({ workspaceId: WS, assessmentId: AS }), searchParams: Promise.resolve({}) }));
  assert.ok(off.includes("Le aree predefinite sono spente: la vedono tutti. Il limite (Vendite) resta salvato e torna a valere se le riaccendi."));
  assert.ok(!off.includes("solo per Vendite"));
});

test("(P6, owner's decision 12/12/2026) «Cambia area»: when the counts of a choice question would reveal, the reason says so", async () => {
  const { ChangeAreaField } = (await import(app("src/components/ai-readiness/change-area-dialog.tsx"))) as { ChangeAreaField: unknown };
  const react = (await import("react")) as unknown as { createElement: (type: unknown, props: unknown) => unknown };
  const areas = [{ id: "area00000", name: "Vendite" }, { id: "area00001", name: "Amministrazione" }];
  const field = (why?: "choice" | "both") => visibleText(renderToStaticMarkup(react.createElement(ChangeAreaField, { fieldId: "campo", areas, blocked: ["trasversale"], why, value: "area:area00000", error: null, onChange: () => undefined })));
  assert.ok(field("choice").includes("Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per questa persona e si capirebbe che cosa ha scelto. Si può spostare chi non ha ancora risposto."));
  assert.ok(field("both").includes("Ora non si può: il punteggio di un'area o i conteggi di una domanda a scelta cambierebbero solo per questa persona, e si capirebbe la sua risposta."));
  assert.ok(field().includes("Ora non si può: il punteggio di un'area cambierebbe solo per questa persona e si capirebbe il suo."));
  // Il payload della pagina: le scelte spente e, quando a rivelare sono solo i punteggi delle aree, nessun perché.
  setUp({ responses: 12, people: 12, areas: { enabled: true, list: ["Vendite", "Amministrazione"] } });
  const json = await serverPayload(await page.default({ params: Promise.resolve({ workspaceId: WS }), searchParams: Promise.resolve({ assessment: AS, scheda: "raccolta" }) }));
  assert.match(json, /"blocked":\[/);
  assert.doesNotMatch(json, /"area":\{[^}]*"why"/, "solo il punteggio delle aree: il motivo di sempre");
  // Vendite 3 e Amministrazione 3 (nessuna si vede, soglia 5), una domanda per tutte e due con 6 risposte e una per
  // tutti: uscire dalle aree della prima (6 → 5) si rifiuta, per la domanda; passare all'altra delle sue aree va.
  const both = { id: "custom-crm00001", areaIds: ["area00000", "area00001"] };
  setUp({ responses: 6, people: 6, areas: { enabled: true, list: ["Vendite", "Amministrazione", "Logistica"] }, moveQuestions: [both, { id: "custom-tools001", areaIds: [] }] });
  const choiceJson = await serverPayload(await page.default({ params: Promise.resolve({ workspaceId: WS }), searchParams: Promise.resolve({ assessment: AS, scheda: "raccolta" }) }));
  assert.match(choiceJson, /"choice":"area:area00000","blocked":\["trasversale","area:area00002"\],"why":"choice"/, choiceJson);
});

test("(RB-1) the respondent form: radios for a single choice, checkboxes for a multiple one with its maximum, «Altro» with a labelled field", async () => {
  const added: AiReadinessCustomQuestion[] = [
    { id: "custom-crm00001", sectionId: "adoption-usage", label: "Quale strumento usi per i clienti?", answerType: "single_choice", options: [{ id: "optcrm000001", label: "Foglio di calcolo" }, { id: "optcrm000002", label: "Gestionale" }], allowOther: true },
    { id: "custom-tools001", sectionId: "adoption-usage", label: "Quali strumenti AI hai provato?", answerType: "multi_choice", required: true, options: [{ id: "opttool00001", label: "Assistente di scrittura" }, { id: "opttool00002", label: "Traduttore" }, { id: "opttool00003", label: "Riassunti" }], maxChoices: 2 },
  ];
  const definition = applyTemplateOverrides(template, { added });
  const only = { ...definition, sections: definition.sections.filter((s) => s.id === "adoption-usage"), questions: definition.questions.filter((q) => q.id.startsWith("custom-")) };
  const { RespondentSurveyForm } = (await import(app("src/components/ai-readiness/respondent-survey-form.tsx"))) as { RespondentSurveyForm: unknown };
  const react = (await import("react")) as unknown as { createElement: (type: unknown, props: unknown) => unknown };
  const html = renderToStaticMarkup(
    react.createElement(RespondentSurveyForm, {
      token: "token-di-prova",
      template: only,
      brandConfig: null,
      privacyConfig: null,
      noticeHref: "/privacy/ai-readiness/token-di-prova",
      initialDraft: { answers: { "custom-tools001": ["opttool00002"], "custom-crm00001": "__altro__" }, other: { "custom-crm00001": "Un programma nostro" }, consents: { privacyAccepted: false, benchmarkConsent: false, marketingConsent: false }, useCase: {} },
    }),
  );
  // Ogni campo, letto attributo per attributo (React li scrive nel suo ordine).
  const input = (name: string, value?: string) =>
    [...html.matchAll(/<input\b[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes(`name="${name}"`) && (value === undefined || tag.includes(`value="${value}"`))) ?? "";
  assert.match(input("question__custom-crm00001", "optcrm000001"), /type="radio"/);
  assert.doesNotMatch(input("question__custom-crm00001", "optcrm000001"), /checked/);
  assert.match(input("question__custom-crm00001", "__altro__"), /type="radio"[^>]*checked=""/, "la bozza: «Altro» scelto");
  const other = input("question__custom-crm00001__altro");
  assert.match(other, /aria-label="La tua risposta in «Altro»"/);
  assert.match(other, /value="Un programma nostro"/);
  assert.match(other, /maxLength="500"/);
  assert.match(input("question__custom-tools001", "opttool00002"), /type="checkbox"[^>]*checked=""/);
  assert.match(input("question__custom-tools001", "opttool00001"), /type="checkbox"/);
  assert.doesNotMatch(input("question__custom-tools001", "opttool00001"), /checked/);
  assert.match(html, /<p id="domanda-custom-tools001-aiuto" class="text-sm text-muted-foreground">Puoi sceglierne al massimo 2\.<\/p>/);
  assert.match(html, /<fieldset class="min-w-0 space-y-3" aria-describedby="domanda-custom-tools001-aiuto">/, "il massimo si legge con la domanda");
  assert.match(html, /<fieldset class="min-w-0 space-y-3">/, "la singola, senza aiuto");
  assert.ok(visibleText(html).includes("Altro (specificare)"));
  assert.ok(!html.includes("custom-crm00001-aiuto"));
});

// ── (Privacy, revisione della Parte B) Il modulo di una domanda a scelta con risposte, le aree eliminate, le scale ────

const CHOICE_Q: AiReadinessCustomQuestion = {
  id: "custom-crm00001",
  sectionId: "adoption-usage",
  label: "Quale strumento usi per i clienti?",
  answerType: "multi_choice",
  options: [
    { id: "optcrm000001", label: "Foglio di calcolo" },
    { id: "optcrm000002", label: "Gestionale" },
    { id: "optcrm000003", label: "Nessuno" },
  ],
  allowOther: true,
  maxChoices: 2,
  areaIds: ["area00000"],
};

async function questionForm(props: Record<string, unknown>) {
  const { QuestionForm } = (await import(app("src/components/ai-readiness/question-editor.tsx"))) as { QuestionForm: unknown };
  const react = (await import("react")) as unknown as { createElement: (type: unknown, props: unknown) => unknown };
  return renderToStaticMarkup(react.createElement(QuestionForm, { formAction: () => undefined, pending: false, onCancel: () => undefined, ...props }));
}
const tagsOf = (html: string, tag: string) => [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>`, "g"))].map((m) => m[0]);

test("(privacy) «Domande»: the page tells the editor only that a choice question has answers, never which options were chosen", async () => {
  const answered = [{ questionId: CHOICE_Q.id, value: ["optcrm000002"], answerType: "multi_choice", sectionId: "adoption-usage", pillarId: "adoption", answeredAt: now.toISOString() }];
  setUp({ added: [CHOICE_Q], areas: { enabled: true, list: ["Vendite", "Finanza"] }, responses: 3, people: 3, submittedAnswers: answered });
  const json = await serverPayload(await questionsPage.default({ params: Promise.resolve({ workspaceId: WS, assessmentId: AS }), searchParams: Promise.resolve({}) }));
  assert.match(json, /"answeredChoices":\["custom-crm00001"\]/);
  assert.doesNotMatch(json, /"locks"|"locked"|"below"|"typeLocked"/, "nessun blocco per opzione");
  // Senza risposte, niente.
  setUp({ added: [CHOICE_Q], areas: { enabled: true, list: ["Vendite", "Finanza"] } });
  assert.match(await serverPayload(await questionsPage.default({ params: Promise.resolve({ workspaceId: WS, assessmentId: AS }), searchParams: Promise.resolve({}) })), /"answeredChoices":\[\]/);
});

test("(owner's decision 12/12/2026: «più lasco») the edit form of a choice question with answers: every option can go, «Altro», the maximum and the areas change, a note says what happens to the answers; a multiple choice does not go back to single", async () => {
  const question = applyTemplateOverrides(template, { choices: [CHOICE_Q] }).questions.find((q) => q.id === CHOICE_Q.id)!;
  const areas = { active: true, list: [{ id: "area00000", name: "Vendite" }, { id: "area00001", name: "Finanza" }] };
  const html = await questionForm({ op: "edit", question, areas, answered: true });
  // Ogni opzione salvata ha il suo «Togli», acceso.
  const removers = tagsOf(html, "button").filter((tag) => tag.includes('aria-label="Togli l'));
  assert.equal(removers.length, 3);
  assert.ok(removers.every((tag) => !/\sdisabled=/.test(tag)), removers.join("\n"));
  assert.ok(!tagsOf(html, "button").some((tag) => /aria-label="L(?:'|&#x27;)opzione/.test(tag)), "nessuna opzione «resta»");
  // La nota, letta con il tipo.
  const note = "Ci sono già risposte e restano salvate: la scelta di un'opzione tolta, o di «Altro» mentre è spento, smette di contare; chi l'ha fatta resta fra chi ha risposto.";
  assert.ok(visibleText(html).includes(`${note} «Al massimo» vale per le risposte nuove; una scelta multipla non torna singola.`));
  assert.match(html, /<p id="([^"]+)-risposte" class="text-xs text-muted-foreground" data-testid="question-answered-note">/);
  const select = tagsOf(html, "select").find((tag) => tag.includes('name="answerType"'))!;
  assert.match(select, /aria-describedby="[^"]+-risposte"/);
  assert.ok(!select.includes("disabled"), "il menu del tipo è acceso");
  // Una multipla con risposte: «Scelta singola» spenta; multipla resta scelta.
  assert.match(html, /<option value="single_choice" disabled="">Scelta singola \(non entra nel punteggio\)<\/option>/);
  assert.match(html, /<option value="multi_choice" selected="">/);
  // «Altro», il massimo e le aree si cambiano: niente di nascosto o di sola lettura.
  const inputs = tagsOf(html, "input");
  assert.ok(inputs.some((tag) => tag.includes('type="checkbox"') && tag.includes('name="allowOther"') && !tag.includes("disabled")));
  assert.ok(!inputs.some((tag) => tag.includes('type="hidden"') && (tag.includes('name="allowOther"') || tag.includes('name="answerType"'))));
  const max = inputs.find((tag) => tag.includes('name="maxChoices"'))!;
  assert.match(max, /min="1"/);
  assert.doesNotMatch(max, /readOnly/);
  assert.ok(html.includes('name="areasShown"') && !html.includes("question-areas-locked"));
  for (const gone of ["resta: la domanda ha già delle risposte", "il tipo, le opzioni e le aree restano", "le sue aree non cambiano più", "non abbassare"]) assert.ok(!visibleText(html).includes(gone), gone);
  // Una singola con risposte: diventa multipla; nessuna voce spenta.
  const single = applyTemplateOverrides(template, { choices: [{ ...CHOICE_Q, answerType: "single_choice", maxChoices: undefined }] }).questions.find((q) => q.id === CHOICE_Q.id)!;
  const singleHtml = await questionForm({ op: "edit", question: single, areas, answered: true });
  assert.ok(!tagsOf(singleHtml, "option").some((tag) => tag.includes("disabled")));
  assert.ok(visibleText(singleHtml).includes(`${note} Se diventa multipla, non torna singola.`), "una singola: senza «Al massimo»");
  assert.ok(!visibleText(singleHtml).includes("Al massimo"));
  // Senza risposte: nessuna nota, nessuna voce spenta.
  const free = await questionForm({ op: "edit", question, areas, answered: false });
  assert.ok(!free.includes("question-answered-note") && !tagsOf(free, "option").some((tag) => tag.includes("disabled")));
  assert.ok(free.includes('name="areasShown"'));
});

test("(RB-2) the areas of a question: a saved area no longer in the list stays (hidden) until «Togli il limite»; scale questions have no areas", async () => {
  const areas = { active: true, list: [{ id: "area00000", name: "Vendite" }, { id: "area00001", name: "Finanza" }] };
  const withGone = (areaIds: string[]) => applyTemplateOverrides(template, { choices: [{ ...CHOICE_Q, areaIds }] }).questions.find((q) => q.id === CHOICE_Q.id)!;
  // [eliminata, Vendite]: l'eliminata viaggia nascosta, Vendite è spuntata, e c'è «Togli il limite».
  const partly = await questionForm({ op: "edit", question: withGone(["areaelim001", "area00000"]), areas });
  const inputs = tagsOf(partly, "input");
  assert.ok(inputs.some((tag) => tag.includes('type="hidden"') && tag.includes('name="areaIds"') && tag.includes('value="areaelim001"')), "l'area eliminata resta");
  assert.ok(inputs.some((tag) => tag.includes('type="checkbox"') && tag.includes('value="area00000"') && tag.includes('checked=""')));
  assert.ok(visibleText(partly).includes("Alcune aree di questa domanda non sono più nell'elenco: restano salvate finché non togli il limite."));
  assert.ok(visibleText(partly).includes("Togli il limite"));
  assert.ok(!partly.includes('name="areasClear"'), "«Togli il limite» non ancora toccato: nessun segno");
  // Solo aree eliminate: per ora non la vede chi comincia adesso; mai «tutti» di nascosto.
  const gone = await questionForm({ op: "edit", question: withGone(["areaelim001"]), areas });
  assert.ok(visibleText(gone).includes("Le aree di questa domanda non sono più nell'elenco: per ora non la vede chi comincia adesso."));
  assert.ok(tagsOf(gone, "input").some((tag) => tag.includes('type="hidden"') && tag.includes('value="areaelim001"')));
  // Senza aree eliminate, niente «Togli il limite» (basta togliere le spunte).
  assert.ok(!visibleText(await questionForm({ op: "edit", question: withGone(["area00000"]), areas })).includes("Togli il limite"));
  // (Privacy) Una scala aggiunta: nessun campo delle aree, nemmeno con un limite salvato; all'aggiunta la scala è il tipo di
  // partenza, e il campo non c'è.
  const scale = applyTemplateOverrides(template, { added: [{ id: "custom-scala001", sectionId: "adoption-usage", label: "Quanto ti serve?", answerType: "scale", areaIds: ["area00000"] }] }).questions.find((q) => q.id === "custom-scala001")!;
  const scaleForm = await questionForm({ op: "edit", question: scale, areas });
  assert.ok(!scaleForm.includes('name="areasShown"') && !visibleText(scaleForm).includes("Solo per alcune aree"));
  const addForm = await questionForm({ op: "add", sectionId: "adoption-usage", areas });
  assert.ok(!addForm.includes('name="areasShown"'), "all'aggiunta, con la scala scelta, niente aree");
  // Una risposta libera aggiunta sì.
  const text = applyTemplateOverrides(template, { added: [{ id: "custom-testo001", sectionId: "adoption-usage", label: "Che cosa ti servirebbe?", answerType: "text", areaIds: ["area00001"] }] }).questions.find((q) => q.id === "custom-testo001")!;
  assert.ok((await questionForm({ op: "edit", question: text, areas })).includes('name="areasShown"'));
  // (Igiene dei dati) Il testo e l'aiuto hanno la loro misura anche nel modulo.
  assert.match(tagsOf(addForm, "textarea").find((tag) => tag.includes('name="label"'))!, /maxLength="300"/);
  assert.match(tagsOf(addForm, "input").find((tag) => tag.includes('name="description"'))!, /maxLength="500"/);
});

test("(privacy review 12/12/2026) the areas of a choice question with answers only widen: the saved areas stay ticked and off (sent hidden), «Togli il limite» makes it for everyone, for everyone nothing can be ticked; free text is not limited this way", async () => {
  const areas = { active: true, list: [{ id: "area00000", name: "Vendite" }, { id: "area00001", name: "Finanza" }, { id: "area00002", name: "Logistica" }] };
  const withAreas = (areaIds?: string[]) => applyTemplateOverrides(template, { choices: [{ ...CHOICE_Q, areaIds }] }).questions.find((q) => q.id === CHOICE_Q.id)!;
  const boxesOf = (html: string) => tagsOf(html, "input").filter((tag) => tag.includes('type="checkbox"') && /value="area0000\d"/.test(tag));
  const html = await questionForm({ op: "edit", question: withAreas(["area00000"]), areas, answered: true });
  const boxes = boxesOf(html);
  const vendite = boxes.find((tag) => tag.includes('value="area00000"'))!;
  assert.match(vendite, /checked=""/);
  assert.match(vendite, /disabled=""/);
  assert.doesNotMatch(vendite, /name="areaIds"/, "una casella spenta non si manda");
  assert.ok(tagsOf(html, "input").some((tag) => tag.includes('type="hidden"') && tag.includes('name="areaIds"') && tag.includes('value="area00000"')), "Vendite viaggia nascosta");
  for (const id of ["area00001", "area00002"]) {
    const tag = boxes.find((t) => t.includes(`value="${id}"`))!;
    assert.doesNotMatch(tag, /disabled|checked/, id);
    assert.match(tag, /name="areaIds"/, "le altre si aggiungono");
  }
  const text = visibleText(html);
  assert.ok(text.includes("Ci sono già risposte: le aree si possono solo aggiungere."));
  assert.ok(text.includes("Togli il limite"), "la vedono tutti: il cambio più largo");
  assert.ok(!text.includes("Senza spunte la vedono tutti"), "togliere le spunte non è più la strada");
  // Per tutti: nessuna area si spunta, e niente «Togli il limite».
  const everyone = await questionForm({ op: "edit", question: withAreas(), areas, answered: true });
  const off = boxesOf(everyone);
  assert.equal(off.length, 3);
  assert.ok(off.every((tag) => tag.includes('disabled=""') && !tag.includes("checked")), off.join("\n"));
  assert.ok(visibleText(everyone).includes("Ci sono già risposte: la vedono tutti, e resta così."));
  assert.ok(!visibleText(everyone).includes("Togli il limite"));
  // Senza risposte: come prima.
  const free = await questionForm({ op: "edit", question: withAreas(["area00000"]), areas, answered: false });
  assert.ok(!boxesOf(free).some((tag) => tag.includes("disabled")));
  assert.ok(visibleText(free).includes("Senza spunte la vedono tutti."));
  // Una risposta libera con risposte: niente di questo (non ha conteggi).
  const freeText = applyTemplateOverrides(template, { added: [{ id: "custom-testo001", sectionId: "adoption-usage", label: "Che cosa ti servirebbe?", answerType: "text", areaIds: ["area00000"] }] }).questions.find((q) => q.id === "custom-testo001")!;
  assert.ok(!boxesOf(await questionForm({ op: "edit", question: freeText, areas, answered: true })).some((tag) => tag.includes("disabled")));
});

test("(RB-1, accessibility) the respondent form: the «max reached» line is always in the accessibility tree and is announced again; the whole «Altro» row is a 44 px target; the page says which questions it shows", async () => {
  const added: AiReadinessCustomQuestion[] = [
    { id: "custom-crm00001", sectionId: "adoption-usage", label: "Quale strumento usi per i clienti?", answerType: "single_choice", options: [{ id: "optcrm000001", label: "Foglio di calcolo" }, { id: "optcrm000002", label: "Gestionale" }], allowOther: true },
    { id: "custom-tools001", sectionId: "adoption-usage", label: "Quali strumenti AI hai provato?", answerType: "multi_choice", options: [{ id: "opttool00001", label: "Assistente di scrittura" }, { id: "opttool00002", label: "Traduttore" }, { id: "opttool00003", label: "Riassunti" }], maxChoices: 2 },
  ];
  const definition = applyTemplateOverrides(template, { added });
  const only = { ...definition, sections: definition.sections.filter((s) => s.id === "adoption-usage"), questions: definition.questions.filter((q) => q.id.startsWith("custom-")) };
  const mod = (await import(app("src/components/ai-readiness/respondent-survey-form.tsx"))) as {
    RespondentSurveyForm: unknown;
    nextChoiceNotice: (previous: { text: string; n: number } | null, text: string | null) => { text: string; n: number } | null;
  };
  const react = (await import("react")) as unknown as { createElement: (type: unknown, props: unknown) => unknown };
  const html = renderToStaticMarkup(react.createElement(mod.RespondentSurveyForm, { token: "token-di-prova", template: only, brandConfig: null, privacyConfig: null, noticeHref: "/privacy/ai-readiness/token-di-prova" }));
  // La riga del massimo: c'è sempre, nell'albero dell'accessibilità (vuota è `sr-only`, mai `display: none` come
  // `empty:hidden`), una per domanda a scelta.
  const notices = tagsOf(html, "p").filter((tag) => tag.includes("data-choice-notice"));
  assert.equal(notices.length, 2);
  for (const tag of notices) {
    assert.match(tag, /role="status"/);
    assert.match(tag, /aria-live="polite"/);
    assert.match(tag, /sr-only/);
    assert.doesNotMatch(tag, /empty:hidden|hidden=""/);
  }
  // La stessa frase detta di nuovo è un nodo nuovo (la chiave è il contatore): il lettore di schermo la legge di nuovo.
  const first = mod.nextChoiceNotice(null, "Hai già scelto 2 risposte: togline una per sceglierne un'altra.");
  const again = mod.nextChoiceNotice(first, "Hai già scelto 2 risposte: togline una per sceglierne un'altra.");
  assert.deepEqual([first?.n, again?.n, again?.text === first?.text], [1, 2, true]);
  assert.equal(mod.nextChoiceNotice(again, null), null);
  const form = readFileSync(new URL("./respondent-survey-form.tsx", import.meta.url), "utf8");
  assert.match(form, /\{notice \? <span key=\{notice\.n\}>\{notice\.text\}<\/span> : null\}/);
  // «Altro»: la scelta è tutta la riga, alta almeno 44 px come le altre (prima solo l'etichetta, 24 px); il campo sotto.
  const otherLabel = /<div class="[^"]*" data-choice-other="">\s*<label class="([^"]*)">/.exec(html)?.[1] ?? "";
  assert.match(otherLabel, /\bmin-h-11\b/);
  assert.match(otherLabel, /\bp-3\b/);
  assert.doesNotMatch(otherLabel, /\bmin-h-6\b/);
  // Le domande che la pagina mostra, per l'invio.
  assert.ok(tagsOf(html, "input").some((tag) => tag.includes('type="hidden"') && tag.includes('name="shownQuestions"') && tag.includes('value="custom-crm00001,custom-tools001"')));
});

test("«Domande»: a successful save closes only the form that saved; an edit, a removal or a restore keep the «Aggiungi una domanda» form and what is typed", async () => {
  const { formsAfterSave } = (await import(app("src/components/ai-readiness/question-editor.tsx"))) as {
    formsAfterSave: (open: { editingId: string | null; addingSection: string | null }, sent: { op: string; questionId: string; sectionId: string }, ok: boolean) => { editingId: string | null; addingSection: string | null };
  };
  const open = { editingId: "custom-crm00001", addingSection: "adoption-usage" };
  assert.deepEqual(formsAfterSave(open, { op: "edit", questionId: "custom-crm00001", sectionId: "" }, true), { editingId: null, addingSection: "adoption-usage" });
  assert.deepEqual(formsAfterSave(open, { op: "remove", questionId: "tech-support", sectionId: "" }, true), open);
  assert.deepEqual(formsAfterSave(open, { op: "restore", questionId: "tech-support", sectionId: "" }, true), open);
  assert.deepEqual(formsAfterSave(open, { op: "add", questionId: "", sectionId: "adoption-usage" }, true), { editingId: "custom-crm00001", addingSection: null });
  assert.deepEqual(formsAfterSave(open, { op: "add", questionId: "", sectionId: "technology-rules" }, true), open, "un'altra sezione: il modulo aperto resta");
  assert.deepEqual(formsAfterSave(open, { op: "edit", questionId: "custom-crm00001", sectionId: "" }, false), open, "un errore non chiude niente");
});
