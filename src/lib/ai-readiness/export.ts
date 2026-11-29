import { appendSheet, jsonToSheet, newWorkbook, writeXlsx } from "../spreadsheet/write.ts";
import { esc } from "../documents/pdf.ts";
import { READINESS_TEXT } from "./dashboard-text.ts";
import { areaLabel, areasActive, placeArea, type ReadinessAreasConfig } from "./areas.ts";
import type {
  AiReadinessAnswer,
  AiReadinessDashboard,
  AiReadinessTemplateDefinition,
} from "./types";

type ExportAssessment = {
  id: string;
  name: string;
  status: string;
  aggregationThreshold: number;
  anonymousMode: boolean;
  privacyConfig: Record<string, unknown> | null;
};

type ExportRespondent = {
  id: string;
  pseudonymousId: string;
  organizationUnit: string | null;
  role: string | null;
  inviteStatus: string;
  completedAt: Date | null;
  email: string | null;
  name: string | null;
  surname: string | null;
};

type ExportResponse = {
  respondentId: string;
  pseudonymousId: string;
  answers: unknown[];
  derivedScores: unknown;
  submittedAt: Date | null;
};

type ExportUseCase = {
  title: string;
  currentProcess: string | null;
  painPoint: string | null;
  desiredOutcome: string | null;
  frequency: string | null;
  estimatedBeneficiaries: number | null;
  dataNeeded: string | null;
  humanInLoop: string | null;
  riskLevel: string | null;
  impactEstimate: string | null;
  createdAt: Date;
};

type ExportInsight = {
  insightType: string;
  title: string;
  body: string;
  validationStatus: string;
  humanValidated: boolean;
  evidence: Record<string, unknown> | null;
  generatedAt: Date;
};

export type AiReadinessExportPayload = {
  assessment: ExportAssessment;
  dashboard: AiReadinessDashboard;
  template: AiReadinessTemplateDefinition;
  respondents: ExportRespondent[];
  responses: ExportResponse[];
  useCases: ExportUseCase[];
  insights?: ExportInsight[];
  includeRawResponses: boolean;
  generatedAt: Date;
  /**
   * (Aree predefinite, RF-6) L'elenco della rilevazione: acceso, l'area di ogni risposta è quella predefinita, e le
   * risposte «Trasversale» e «Da abbinare» si contano a parte, mai come un'area. Spento o assente: come prima.
   */
  areas?: ReadinessAreasConfig | null;
};

const F = READINESS_TEXT.files;

/** Le righe a parte della lettura per area: «Trasversale» e «Da abbinare», solo il numero di risposte. */
function outsideAreaCounts(payload: AiReadinessExportPayload): Array<{ label: string; answers: number }> {
  if (!areasActive(payload.areas) || !payload.dashboard.areaSummary) return [];
  const { transversal, unmatched } = payload.dashboard.areaSummary;
  return [
    { label: F.outside.transversal, answers: transversal },
    { label: F.outside.unmatched, answers: unmatched },
  ];
}

/** L'area di una persona nei dati: con le aree accese quella predefinita, «Trasversale» o «Da abbinare: testo». */
function exportUnit(unit: string | null | undefined, areas: ReadinessAreasConfig | null | undefined) {
  const placed = placeArea(unit, areas);
  return placed ? areaLabel(placed) : (unit ?? "");
}

function displayScore(score: number | null | undefined) {
  return typeof score === "number" && Number.isFinite(score)
    ? Math.round(score * 100) / 100
    : F.insufficient;
}

function yesNo(value: boolean) {
  return value ? F.yes : F.no;
}

/** Il punteggio di un team: sotto la soglia non si dice. */
function unitScore(unit: AiReadinessDashboard["units"][number]) {
  return unit.aggregationThresholdMet ? displayScore(unit.overallScore) : F.insufficient;
}

function answerValue(answer: AiReadinessAnswer) {
  return Array.isArray(answer.value) ? answer.value.join(", ") : answer.value ?? "";
}

function privacyValue(config: Record<string, unknown> | null, key: string) {
  const value = config?.[key];
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? String(value)
    : "";
}

function evidenceArray(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          item !== null && typeof item === "object" && !Array.isArray(item)
      )
    : [];
}

/**
 * «Scarica i dati (Excel)». (24/11) Fogli, colonne e voci in italiano (`READINESS_TEXT.files.excel`); i fogli, le righe
 * e i valori sono quelli di prima.
 */
export function buildAiReadinessExcelBuffer(payload: AiReadinessExportPayload) {
  const { sheets: S, columns: C, summary: M, privacy: P } = F.excel;
  const workbook = newWorkbook();
  const pillarRows = payload.template.pillars.map((pillar) => ({
    [C.area]: pillar.title,
    [C.score]: displayScore(payload.dashboard.pillarScores[pillar.id]),
    [C.weight]: pillar.weight,
    [C.description]: pillar.description,
  }));
  const sectionRows = payload.template.sections.map((section) => ({
    [C.area]: payload.template.pillars.find((pillar) => pillar.id === section.pillarId)?.title ?? section.pillarId,
    [C.section]: section.title,
    [C.score]: displayScore(payload.dashboard.sectionScores[section.id]),
  }));
  const unitRows = payload.dashboard.units.map((unit) => ({
    [C.team]: unit.unit,
    [C.answers]: unit.respondentCount,
    [C.thresholdMet]: yesNo(unit.aggregationThresholdMet),
    [C.score]: unitScore(unit),
    [C.weakest]: unit.aggregationThresholdMet ? unit.bottleneckPillar ?? "" : "",
  }));
  const aggregatedRows: Array<Record<string, string | number>> = [
    ...unitRows,
    ...outsideAreaCounts(payload).map((row) => ({
      [C.team]: row.label,
      [C.answers]: row.answers,
      [C.thresholdMet]: F.outside.thresholdMet,
      [C.score]: F.outside.notAnArea,
      [C.weakest]: "",
    })),
  ];
  const rawRows = payload.responses.flatMap((response) => {
    const respondent = payload.respondents.find((item) => item.id === response.respondentId);
    return (response.answers as AiReadinessAnswer[]).map((answer) => {
      const question = payload.template.questions.find((item) => item.id === answer.questionId);
      return {
        [C.person]: payload.includeRawResponses
          ? respondent?.email ?? response.pseudonymousId
          : response.pseudonymousId,
        [C.team]: exportUnit(respondent?.organizationUnit, payload.areas),
        [C.role]: respondent?.role ?? "",
        [C.area]: question?.pillarId ?? answer.pillarId,
        [C.section]: question?.sectionId ?? answer.sectionId,
        [C.question]: question?.label ?? answer.questionId,
        [C.answer]: answerValue(answer),
        [C.submittedAt]: response.submittedAt?.toISOString() ?? "",
      };
    });
  });
  const useCaseRows = payload.useCases.map((useCase) => ({
    [C.title]: useCase.title,
    [C.currentProcess]: useCase.currentProcess ?? "",
    [C.painPoint]: useCase.painPoint ?? "",
    [C.desiredOutcome]: useCase.desiredOutcome ?? "",
    [C.frequency]: useCase.frequency ?? "",
    [C.beneficiaries]: useCase.estimatedBeneficiaries ?? "",
    [C.dataNeeded]: useCase.dataNeeded ?? "",
    [C.humanInLoop]: useCase.humanInLoop ?? "",
    [C.priority]: useCase.riskLevel ?? "",
    [C.benefit]: useCase.impactEstimate ?? "",
    [C.createdAt]: useCase.createdAt.toISOString(),
  }));
  const insightRows = (payload.insights ?? []).map((insight) => ({
    [C.type]: insight.insightType,
    [C.title]: insight.title,
    [C.body]: insight.body,
    [C.status]: insight.validationStatus,
    [C.humanValidated]: yesNo(insight.humanValidated),
    [C.generatedAt]: insight.generatedAt.toISOString(),
  }));
  const roadmapRows = (payload.insights ?? [])
    .filter((insight) => insight.insightType === "roadmap")
    .flatMap((insight) =>
      evidenceArray(insight.evidence?.waves).map((wave) => ({
        [C.title]: typeof wave.title === "string" ? wave.title : "",
        [C.horizon]: typeof wave.horizon === "string" ? wave.horizon : "",
        [C.focus]: typeof wave.focus === "string" ? wave.focus : "",
        [C.metric]:
          typeof wave.successMetric === "string" ? wave.successMetric : "",
        [C.status]: insight.validationStatus,
      }))
    );
  const summaryRows: Array<Record<string, string | number>> = [
    { [C.item]: M.assessment, [C.value]: payload.assessment.name },
    { [C.item]: M.status, [C.value]: payload.assessment.status },
    { [C.item]: M.invited, [C.value]: payload.dashboard.invitedCount },
    { [C.item]: M.submitted, [C.value]: payload.dashboard.responseCount },
    { [C.item]: M.threshold, [C.value]: payload.assessment.aggregationThreshold },
    { [C.item]: M.index, [C.value]: displayScore(payload.dashboard.overallScore) },
    { [C.item]: M.weakest, [C.value]: payload.dashboard.bottleneckPillar ?? "" },
    { [C.item]: M.confidence, [C.value]: payload.dashboard.confidence },
    { [C.item]: M.anonymous, [C.value]: yesNo(payload.assessment.anonymousMode) },
    { [C.item]: M.generatedAt, [C.value]: payload.generatedAt.toISOString() },
  ];
  const dictionaryRows = payload.template.questions.map((question) => ({
    [C.questionId]: question.id,
    [C.area]: question.pillarId,
    [C.section]: question.sectionId,
    [C.answerType]: question.answerType,
    [C.required]: yesNo(!!question.required),
    [C.weight]: question.weight ?? "",
    [C.label]: question.label,
  }));
  const auditRows = [
    { [C.item]: P.controller, [C.value]: privacyValue(payload.assessment.privacyConfig, "controllerName") },
    { [C.item]: P.processor, [C.value]: privacyValue(payload.assessment.privacyConfig, "processorName") },
    { [C.item]: P.legalBasis, [C.value]: privacyValue(payload.assessment.privacyConfig, "legalBasis") },
    { [C.item]: P.retention, [C.value]: privacyValue(payload.assessment.privacyConfig, "dataRetentionDays") },
    { [C.item]: P.personal, [C.value]: yesNo(payload.includeRawResponses) },
    { [C.item]: P.rawSheet, [C.value]: payload.includeRawResponses ? P.rawIncluded : P.rawPseudonymized },
  ];

  appendSheet(workbook, jsonToSheet(summaryRows), S.summary);
  appendSheet(workbook, jsonToSheet(pillarRows), S.areas);
  appendSheet(workbook, jsonToSheet(sectionRows), S.sections);
  appendSheet(workbook, jsonToSheet(aggregatedRows), S.teams);
  if (payload.includeRawResponses) {
    appendSheet(workbook, jsonToSheet(rawRows), S.raw);
  }
  appendSheet(workbook, jsonToSheet(useCaseRows), S.useCases);
  appendSheet(workbook, jsonToSheet(useCaseRows), S.useCaseScoring);
  appendSheet(workbook, jsonToSheet(insightRows), S.insights);
  appendSheet(workbook, jsonToSheet(roadmapRows), S.roadmap);
  appendSheet(workbook, jsonToSheet(summaryRows.concat(payload.dashboard.units.map((unit) => ({ [C.item]: M.team(unit.unit), [C.value]: unitScore(unit) })))), S.dashboard);
  appendSheet(workbook, jsonToSheet(dictionaryRows), S.dictionary);
  appendSheet(workbook, jsonToSheet(auditRows), S.privacy);

  return writeXlsx(workbook);
}

function escapePdfText(text: string) {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function splitPdfLines(text: string, max = 88) {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if ((current + " " + word).trim().length > max) {
      if (current) lines.push(current);
      current = word;
    } else {
      current = `${current} ${word}`.trim();
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * «Scarica il report (PDF)». (24/11) Le righe in italiano (`READINESS_TEXT.files.pdf`), con gli stessi dati di prima. Il
 * font dichiara WinAnsiEncoding e il file si scrive in Latin-1 (`esc`, come i documenti delle domande): le lettere
 * accentate, delle etichette e dei nomi, si leggono giuste.
 */
export function buildAiReadinessPdfBuffer(payload: AiReadinessExportPayload) {
  const T = F.pdf;
  const lines = [
    T.title,
    T.assessment(payload.assessment.name),
    T.generated(payload.generatedAt.toISOString()),
    T.answers(payload.dashboard.responseCount, payload.dashboard.invitedCount),
    T.privacy(payload.assessment.aggregationThreshold, payload.includeRawResponses),
    T.index(displayScore(payload.dashboard.overallScore)),
    T.weakest(payload.dashboard.bottleneckPillar ?? T.none),
    "",
    T.areas,
    ...payload.template.pillars.map(
      (pillar) => `${pillar.title}: ${displayScore(payload.dashboard.pillarScores[pillar.id])}`
    ),
    "",
    T.teams,
    ...payload.dashboard.units.map((unit) =>
      `${unit.unit}: ${
        unit.aggregationThresholdMet
          ? displayScore(unit.overallScore)
          : T.teamBelow(unit.respondentCount, payload.assessment.aggregationThreshold)
      }`
    ),
    ...outsideAreaCounts(payload).map((row) => T.outside(row.label, row.answers)),
    "",
    T.useCases,
    ...(payload.useCases.length
      ? payload.useCases.slice(0, 12).map((useCase) => `- ${useCase.title}`)
      : [T.noUseCases]),
    "",
    T.insights,
    ...((payload.insights ?? []).length
      ? (payload.insights ?? [])
          .slice(0, 8)
          .map((insight) => `- ${insight.title} (${insight.validationStatus})`)
      : [T.noInsights]),
  ].flatMap((line) => splitPdfLines(line));

  const content = [
    "BT",
    "/F1 11 Tf",
    "50 790 Td",
    "14 TL",
    ...lines.slice(0, 52).flatMap((line, index) => [
      index === 0 ? "/F1 16 Tf" : index === 1 ? "/F1 11 Tf" : "",
      `(${esc(line)}) Tj`,
      "T*",
    ]),
    "ET",
  ]
    .filter(Boolean)
    .join("\n");

  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
}

export function canIncludeRawResponses(assessment: ExportAssessment) {
  return assessment.privacyConfig?.allowIndividualView === true;
}

// ────────────────────────────────────────────────────────────────────────────
// Survey preview PDF — multi-pagina, con gerarchia tipografica (bold/size),
// pensato per l'incontro di setup con il referente del cliente.
// ────────────────────────────────────────────────────────────────────────────

export type SurveyPreviewPdfPayload = {
  assessmentName: string;
  displayName: string;
  anonymous: boolean;
  aggregationThreshold: number;
  expectedRespondents: number | null;
  invitedCount: number;
  completedCount: number;
  estimatedMinutes: number;
  pillars: Array<{ title: string; description: string; questionCount: number }>;
  sections: Array<{
    pillarTitle: string;
    title: string;
    description?: string;
    audience?: "everyone" | "internal";
    questions: Array<{
      label: string;
      description?: string;
      answerType: string;
      required?: boolean;
      scaleAnchors?: { min: string; max: string };
      levels?: Array<{ value: number; label: string }>;
      allowUnsure?: boolean;
    }>;
  }>;
  generatedAt: Date;
};
