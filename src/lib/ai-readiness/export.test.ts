import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { AI_READINESS_SYSTEM_TEMPLATE } from "./default-template.ts";
import { READINESS_TEXT } from "./dashboard-text.ts";
import {
  buildAiReadinessExcelBuffer,
  buildAiReadinessPdfBuffer,
  canIncludeRawResponses,
  type AiReadinessExportPayload,
} from "./export.ts";

const payload: AiReadinessExportPayload = {
  assessment: {
    id: "assessment_1",
    name: "AI Readiness NATIVA",
    status: "open",
    aggregationThreshold: 3,
    anonymousMode: true,
    privacyConfig: {
      controllerName: "NATIVA",
      processorName: "Unbundle",
      legalBasis: "Legitimate interest",
      dataRetentionDays: 365,
      allowIndividualView: false,
    },
  },
  dashboard: {
    responseCount: 3,
    invitedCount: 5,
    startedCount: 3,
    completedCount: 3,
    overallScore: 3.42,
    bottleneckPillar: "context",
    confidence: 1,
    aggregationThresholdMet: true,
    pillarScores: {
      technology: 4,
      context: 2,
      workflow: 3,
      adoption: 4,
      use_cases: 3,
    },
    sectionScores: {},
    units: [
      {
        unit: "Ops",
        respondentCount: 2,
        aggregationThresholdMet: false,
        overallScore: null,
        bottleneckPillar: null,
        pillarScores: {},
      },
    ],
  },
  template: AI_READINESS_SYSTEM_TEMPLATE,
  respondents: [],
  responses: [],
  useCases: [],
  includeRawResponses: false,
  generatedAt: new Date("2026-07-05T10:00:00.000Z"),
};

test("excel export include i fogli core e non include raw se non richiesto", () => {
  const buffer = buildAiReadinessExcelBuffer(payload);
  const workbook = XLSX.read(buffer, { type: "buffer" });

  assert.ok(workbook.SheetNames.includes("Riepilogo"));
  assert.ok(workbook.SheetNames.includes("Punteggi per area"));
  assert.ok(workbook.SheetNames.includes("Risposte per team"));
  assert.equal(workbook.SheetNames.includes("Risposte singole"), false);
  assert.ok(workbook.SheetNames.includes("Privacy del file"));
});

test("pdf export produce un PDF valido di base", () => {
  const buffer = buildAiReadinessPdfBuffer(payload);

  assert.equal(buffer.subarray(0, 8).toString("latin1"), "%PDF-1.4");
  assert.ok(buffer.toString("latin1").includes("AI Readiness · Report della rilevazione"));
});

test("raw responses richiedono flag privacy esplicito", () => {
  assert.equal(canIncludeRawResponses(payload.assessment), false);
  assert.equal(
    canIncludeRawResponses({
      ...payload.assessment,
      privacyConfig: { allowIndividualView: true },
    }),
    true
  );
});

// (24/11) I due file della dashboard in italiano: fogli, colonne, voci e righe del PDF con le parole della dashboard
// (`READINESS_TEXT.files`), i dati come prima: punteggi, stati, identificativi, date ISO. Dati inventati.
const question = AI_READINESS_SYSTEM_TEMPLATE.questions[0];
const full: AiReadinessExportPayload = {
  ...payload,
  assessment: {
    ...payload.assessment,
    name: "Rilevazione di prova",
    anonymousMode: false,
    privacyConfig: { controllerName: "Azienda di prova", processorName: "Unbundle", legalBasis: "Consenso", dataRetentionDays: 365, allowIndividualView: true },
  },
  dashboard: {
    ...payload.dashboard,
    units: [
      ...payload.dashboard.units,
      { unit: "Vendite", respondentCount: 4, aggregationThresholdMet: true, overallScore: 2.876, bottleneckPillar: "workflow", pillarScores: {} },
    ],
  },
  respondents: [{ id: "r1", pseudonymousId: "p-1", organizationUnit: "Vendite", role: "Analista", inviteStatus: "completed", completedAt: null, email: "persona@example.test", name: null, surname: null }],
  responses: [{ respondentId: "r1", pseudonymousId: "p-1", status: "submitted", answers: [{ questionId: question.id, value: 4, answerType: "scale", sectionId: question.sectionId, pillarId: question.pillarId, answeredAt: "2026-07-01T09:00:00.000Z" }], derivedScores: {}, submittedAt: new Date("2026-07-01T09:30:00.000Z") }],
  useCases: [{ title: "Fatture più veloci", currentProcess: "A mano", painPoint: "Lento", desiredOutcome: "In un'ora", frequency: "Ogni giorno", estimatedBeneficiaries: 12, dataNeeded: "Le fatture", humanInLoop: "Sempre", riskLevel: "Alta", impactEstimate: "Ore risparmiate", createdAt: new Date("2026-07-02T09:00:00.000Z") }],
  insights: [{ insightType: "roadmap", title: "Le tappe", body: "Prima i dati.", validationStatus: "draft", humanValidated: false, evidence: { waves: [{ title: "Dati in ordine", horizon: "0-3 mesi", focus: "Le fonti", successMetric: "Un archivio solo" }] }, generatedAt: new Date("2026-07-03T09:00:00.000Z") }],
  includeRawResponses: true,
};
const X = READINESS_TEXT.files.excel;

function sheets(data: AiReadinessExportPayload) {
  const workbook = XLSX.read(buildAiReadinessExcelBuffer(data), { type: "buffer" });
  const rows = (name: string) => XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1 }) as unknown[][];
  return { names: workbook.SheetNames, rows };
}

test("the Excel data in Italian: the sheets in the old order, every column named with the dashboard's words", () => {
  const all = ["Riepilogo", "Punteggi per area", "Punteggi per sezione", "Risposte per team", "Risposte singole", "Use case", "Valutazione degli use case", "Insight", "Tappe", "Dati della dashboard", "Dizionario dei dati", "Privacy del file"];
  assert.deepEqual(sheets(payload).names, all.filter((name) => name !== "Risposte singole"), "le risposte singole solo con il permesso");
  const { names, rows } = sheets(full);
  assert.deepEqual(names, all);
  assert.ok(names.every((name) => name.length <= 31), "i nomi dei fogli stanno nei 31 caratteri di Excel");
  const headers = Object.fromEntries(names.map((name) => [name, rows(name)[0]]));
  assert.deepEqual(headers, {
    Riepilogo: ["Voce", "Valore"],
    "Punteggi per area": ["Area", "Punteggio", "Peso", "Descrizione"],
    "Punteggi per sezione": ["Area", "Sezione", "Punteggio"],
    "Risposte per team": ["Team", "Risposte", "Soglia raggiunta", "Punteggio", "Area più debole"],
    "Risposte singole": ["Persona", "Team", "Ruolo", "Area", "Sezione", "Domanda", "Risposta", "Inviata il"],
    "Use case": ["Titolo", "Come si fa oggi", "Problema", "Risultato desiderato", "Frequenza", "Persone che ne beneficiano", "Dati necessari", "Controllo umano", "Priorità", "Beneficio atteso", "Creato il"],
    "Valutazione degli use case": ["Titolo", "Come si fa oggi", "Problema", "Risultato desiderato", "Frequenza", "Persone che ne beneficiano", "Dati necessari", "Controllo umano", "Priorità", "Beneficio atteso", "Creato il"],
    Insight: ["Tipo", "Titolo", "Testo", "Stato", "Rivisto da una persona", "Generato il"],
    Tappe: ["Titolo", "Quando", "Su cosa si concentra", "Come si misura", "Stato"],
    "Dati della dashboard": ["Voce", "Valore"],
    "Dizionario dei dati": ["Identificativo", "Area", "Sezione", "Tipo di risposta", "Obbligatoria", "Peso", "Testo della domanda"],
    "Privacy del file": ["Voce", "Valore"],
  });
  // «Insight» resta: è la parola della dashboard (la scheda «Insight»).
  const english = /\b(?:summary|pillar|scores?|responses?|raw|intelligence|roadmap|waves?|dictionary|audit|export|unit|respondents?|threshold|bottleneck|metric|value|field|title|body|status|type|label|required|weight|yes|insufficient|included|pseudonymized)\b/i;
  assert.deepEqual([...names, ...Object.values(headers).flat()].filter((text) => english.test(String(text))), []);
});

test("the Excel values are the old ones: only the words around them are Italian", () => {
  const { rows } = sheets(full);
  assert.deepEqual(rows("Riepilogo"), [
    ["Voce", "Valore"],
    ["Rilevazione", "Rilevazione di prova"],
    ["Stato", "open"],
    ["Persone invitate", 5],
    ["Risposte inviate", 3],
    ["Risposte per vedere i risultati", 3],
    ["Indice di prontezza", 3.42],
    ["Area più debole", "context"],
    ["Affidabilità", 1],
    ["Rilevazione anonima", "no"],
    ["Generato il", "2026-07-05T10:00:00.000Z"],
  ]);
  assert.deepEqual(rows("Risposte per team").slice(1), [["Ops", 2, "no", "Dati insufficienti", ""], ["Vendite", 4, "sì", 2.88, "workflow"]]);
  assert.deepEqual(rows("Dati della dashboard").slice(-2), [["Team Ops", "Dati insufficienti"], ["Team Vendite", 2.88]]);
  assert.deepEqual(rows("Risposte singole")[1], ["persona@example.test", "Vendite", "Analista", question.pillarId, question.sectionId, question.label, 4, "2026-07-01T09:30:00.000Z"]);
  assert.deepEqual(rows("Use case")[1], ["Fatture più veloci", "A mano", "Lento", "In un'ora", "Ogni giorno", 12, "Le fatture", "Sempre", "Alta", "Ore risparmiate", "2026-07-02T09:00:00.000Z"]);
  assert.deepEqual(rows("Insight")[1], ["roadmap", "Le tappe", "Prima i dati.", "draft", "no", "2026-07-03T09:00:00.000Z"]);
  assert.deepEqual(rows("Tappe")[1], ["Dati in ordine", "0-3 mesi", "Le fonti", "Un archivio solo", "draft"]);
  assert.deepEqual(rows("Dizionario dei dati")[1], [question.id, question.pillarId, question.sectionId, question.answerType, "sì", question.weight, question.label]);
  assert.equal(rows("Punteggi per area").length, AI_READINESS_SYSTEM_TEMPLATE.pillars.length + 1);
  assert.deepEqual(rows("Privacy del file"), [
    ["Voce", "Valore"],
    ["Titolare del trattamento", "Azienda di prova"],
    ["Responsabile del trattamento", "Unbundle"],
    ["Base giuridica", "Consenso"],
    ["Conservazione dei dati, in giorni", "365"],
    ["Dati personali inclusi", "sì"],
    ["Foglio delle risposte singole", "incluso"],
  ]);
  assert.deepEqual(sheets(payload).rows("Privacy del file").slice(-2), [["Dati personali inclusi", "no"], ["Foglio delle risposte singole", "solo dati pseudonimizzati"]]);
  assert.equal(X.sheets.summary, "Riepilogo", "le parole stanno nel modulo dei testi");
});

/** Le righe scritte nel PDF, in Latin-1 come le legge il font (WinAnsiEncoding). */
function pdfLines(data: AiReadinessExportPayload) {
  const pdf = buildAiReadinessPdfBuffer(data).toString("latin1");
  assert.match(pdf, /\/BaseFont \/Helvetica \/Encoding \/WinAnsiEncoding/);
  return [...pdf.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1].replace(/\\([()\\])/g, "$1"));
}

test("the PDF report in Italian, with the same data; the accents are written for the font (Latin-1)", () => {
  assert.deepEqual(pdfLines(full), [
    "AI Readiness · Report della rilevazione",
    "Rilevazione: Rilevazione di prova",
    "Generato il 2026-07-05T10:00:00.000Z",
    "Risposte su persone invitate: 3/5",
    "Privacy: risultati aggregati, soglia 3 risposte, dati personali inclusi con permesso.",
    "Indice di prontezza: 3.42",
    "Area più debole: context",
    "Punteggi per area:",
    ...AI_READINESS_SYSTEM_TEMPLATE.pillars.map((pillar) => `${pillar.title}: ${(payload.dashboard.pillarScores as Record<string, number>)[pillar.id]}`),
    "Punteggi per team:",
    "Ops: dati insufficienti (2/3)",
    "Vendite: 2.88",
    "Use case proposti:",
    "- Fatture più veloci",
    "Insight della sintesi:",
    "- Le tappe (draft)",
  ]);
  const empty = pdfLines({ ...payload, dashboard: { ...payload.dashboard, bottleneckPillar: null, overallScore: null } });
  for (const line of ["Privacy: risultati aggregati, soglia 3 risposte, dati personali esclusi.", "Indice di prontezza: Dati insufficienti", "Area più debole: non disponibile", "Ancora nessuno use case proposto.", "La sintesi non c'è ancora."]) {
    assert.ok(empty.includes(line), line);
  }
  // «più» con la «ù» in un byte solo (0xF9 in WinAnsi), non i due byte di UTF-8.
  const bytes = buildAiReadinessPdfBuffer(full);
  assert.ok(bytes.includes(Buffer.from("Area pi\xf9 debole", "latin1")));
  assert.equal(bytes.includes(Buffer.from("più", "utf8")), false);
});
