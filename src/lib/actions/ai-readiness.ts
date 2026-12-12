"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/auth/redirect-to-login";
import { getCollaboratorAccess } from "@/lib/workspace-access";
import { AI_READINESS_DEFAULT_COPY } from "@/lib/ai-readiness/copy";
import {
  canManageWorkspaceSettings,
  canReviewWorkspacePortfolio,
} from "@/lib/workspace-permissions";
import {
  completeAiReadinessRespondent,
  createAiReadinessAssessment,
  createAiReadinessAuditEvent,
  createAiReadinessInsights,
  createAiReadinessRespondent,
  createAiReadinessUseCaseSubmission,
  deleteDraftAiReadinessInsights,
  ensureAiReadinessSystemTemplate,
  getAssessmentBundleById,
  getRespondentByInviteTokenHash,
  getUseCaseSubmissionById,
  getAssessmentByOpenLinkTokenHash,
  markRespondentStarted,
  saveAiReadinessDraftResponse,
  snapshotRespondentStartArea,
  setAssessmentOpenLinkTokenHash,
  addAssessmentOpenLinkTokenHash,
  touchAssessmentOpenLinkCopy,
  mergeAssessmentScoringConfig,
  deleteAiReadinessAssessment,
  listResponsesByAssessment,
  updateAiReadinessRespondentIdentity,
  listRespondentsByAssessment,
  listUseCaseSubmissionsByAssessment,
  listUseCaseSubmissionsByRespondent,
  recomputeAiReadinessScores,
  updateAiReadinessInsightValidation,
  updateAiReadinessUseCaseSubmission,
  updateAiReadinessAssessment,
  upsertAiReadinessResponse,
} from "@/lib/db/queries/ai-readiness";
import { deleteReadinessBell, notifyReadinessResponse } from "@/lib/db/queries/ai-readiness-notify";
import { expectedRespondentsOf, trackLabel } from "@/lib/ai-readiness/dashboard-view";
import { READINESS_TEXT } from "@/lib/ai-readiness/dashboard-text";
import {
  AREAS_CONFIG_KEY,
  areasActive,
  areasConfigOf,
  areasConfigValue,
  checkNewAreaNames,
  inviteArea,
  newAreaId,
  parseAreaLines,
} from "@/lib/ai-readiness/areas";
import {
  ADDED_QUESTIONS_MAX,
  AREAS_CLEAR_FIELD,
  CHOICE_OTHER_SUFFIX,
  QUESTION_HELP_MAX,
  QUESTION_LABEL_MAX,
  canLimitByArea,
  choiceAnswered,
  choiceNeedsNoAnswers,
  cleanQuestionText,
  currentAreaId,
  isAddedChoice,
  isChoiceType,
  levelLabelsFrom,
  optionRowsFrom,
  planChoice,
  planQuestionAreas,
  readChoiceAnswer,
  sameAreaIds,
  startAreaOf,
  storedAreaIds,
  storedChoiceOptions,
  type ChoiceType,
} from "@/lib/ai-readiness/choice";
import { SHOWN_QUESTIONS_FIELD, choiceAnswerMessage, choiceChangedSince, questionsChangedSince, shownQuestionsFrom } from "@/lib/ai-readiness/form-validation";
import { SURVEY_TEXT, type OpenStartMenu } from "@/lib/public/survey";
import { resolveOpenStartArea, saveQuestionOverrides, writeAggregationThreshold, writeQuestionOverrides } from "@/lib/db/queries/ai-readiness-areas";
import { logSafeError } from "@/lib/log/safe-error";
import { createUseCase } from "@/lib/db/queries/use-cases";
import { generateAiReadinessIntelligence } from "@/lib/ai-readiness/intelligence";
import { createInviteToken, createPseudonymousId, hashInviteToken } from "@/lib/ai-readiness/token";
import { scoreResponse } from "@/lib/ai-readiness/scoring";
import {
  normalizeDraftPayload,
  type AiReadinessDraftPayload,
} from "@/lib/ai-readiness/draft";
import {
  CHOICE_QUESTIONS_KEY,
  templateOverridesFromScoringConfig,
  type AiReadinessTemplateOverrides,
  filterTemplateForTrack,
  questionScopeFromUnknown,
  type AiReadinessQuestionScope,
} from "@/lib/ai-readiness/template-scope";
import {
  collectUseCaseValues,
  mapUseCaseColumns,
  USE_CASE_FORM_BLOCKS,
  getUseCaseFieldIdsForBlocks,
  validateUseCaseValues,
} from "@/lib/ai-readiness/use-case-form";
import { type AiReadinessSurveyTrack } from "@/lib/ai-readiness/survey-track";
import { randomUUID } from "node:crypto";
import type { AiReadinessAnswer } from "@/lib/ai-readiness/types";

export type AiReadinessActionState<Data = unknown> = {
  ok: boolean;
  message?: string | null;
  fieldErrors?: Record<string, string>;
  data?: Data;
};

/** L'avvio dal link per tutti: il link personale; rifiutata l'area, il menu di adesso (aree predefinite). */
export type OpenStartData = { personalUrl?: string; menu?: OpenStartMenu };

export type CreateRespondentInviteData = {
  respondentId: string;
  inviteUrl: string;
  email: string | null;
  surveyTrack: AiReadinessSurveyTrack;
  expiresWithAssessment: boolean;
};

const createAssessmentSchema = z.object({
  name: z.string().trim().min(3, "Dai un nome alla rilevazione."),
  description: z.string().trim().optional(),
  displayName: z.string().trim().optional(),
  introCopy: z.string().trim().optional(),
  completionCopy: z.string().trim().optional(),
  controllerName: z.string().trim().min(2, "Indica il titolare del trattamento."),
  processorName: z.string().trim().min(2, "Indica il responsabile del trattamento."),
  legalBasis: z.string().trim().min(2, "Indica la base giuridica."),
  privacyNoticeUrl: z.string().trim().optional(),
  supportEmail: z.string().trim().email("Scrivi un'email valida per le domande di chi risponde."),
  dpoEmail: z.string().trim().optional(),
  dataRetentionDays: z.coerce.number().int().min(30).max(3650),
  aggregationThreshold: z.coerce.number().int().min(3).max(50),
  surveyMode: z.enum(["anonymous", "named"]).default("anonymous"),
});

const inviteRespondentSchema = z.object({
  email: z
    .string()
    .trim()
    .transform((value) => value.toLowerCase())
    .pipe(z.string().email("Scrivi un'email valida.")),
  name: z.string().trim().optional(),
  surname: z.string().trim().optional(),
  role: z.string().trim().optional(),
  seniority: z.string().trim().optional(),
  organizationUnit: z.string().trim().min(2, "Scrivi l'area o il team."),
  country: z.string().trim().optional(),
  locale: z.string().trim().optional(),
  surveyTrack: z.enum(["everyone", "internal", "use_case_expert"]).default("internal"),
});

function formString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function numberOrNull(value: string) {
  if (!value) return null;
  const n = Number(value.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function normalizeBaseUrl(raw: string | undefined | null) {
  const value = raw?.trim();
  if (!value) return null;
  return value.startsWith("http://") || value.startsWith("https://")
    ? value.replace(/\/+$/, "")
    : `https://${value.replace(/\/+$/, "")}`;
}

async function getBaseUrl() {
  const configured =
    normalizeBaseUrl(process.env.NEXT_PUBLIC_APP_URL) ??
    normalizeBaseUrl(process.env.APP_URL) ??
    normalizeBaseUrl(process.env.VERCEL_PROJECT_PRODUCTION_URL) ??
    normalizeBaseUrl(process.env.VERCEL_URL);
  if (configured) return configured;
  const headerStore = await headers();
  const host = headerStore.get("host") ?? "localhost:3000";
  const proto = headerStore.get("x-forwarded-proto") ?? "http";
  return `${proto}://${host}`;
}

function errorState<Data = never>(
  message: string,
  fieldErrors: Record<string, string> = {}
): AiReadinessActionState<Data> {
  return { ok: false, message, fieldErrors };
}

function selectedStrings(formData: FormData, name: string) {
  return [
    ...new Set(
      formData
        .getAll(name)
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean)
    ),
  ];
}

function buildQuestionScopeFromForm(params: {
  formData: FormData;
  template: NonNullable<Awaited<ReturnType<typeof getAssessmentBundleById>>>["templateDefinition"];
  track: "everyone" | "internal" | "use_case_expert";
}):
  | { ok: true; scope: AiReadinessQuestionScope | null }
  | { ok: false; state: AiReadinessActionState<never> } {
  if (!params.formData.has("scopeConfigured")) {
    return { ok: true, scope: null };
  }
  if (params.track === "use_case_expert") {
    const allowedBlocks = new Set(USE_CASE_FORM_BLOCKS.map((block) => block.id));
    const blockIds = selectedStrings(params.formData, "useCaseBlockIds").filter((id) =>
      allowedBlocks.has(id)
    );
    const useCaseFieldIds = getUseCaseFieldIdsForBlocks(blockIds);
    if (!useCaseFieldIds?.length) {
      return {
        ok: false,
        state: errorState("Scegli almeno una parte del modulo degli use case.", {
          useCaseBlockIds: "Seleziona almeno un'area.",
        }),
      };
    }
    return { ok: true, scope: { useCaseFieldIds } };
  }

  const trackTemplate = filterTemplateForTrack(params.template, params.track);
  const allowedSections = new Set(trackTemplate.sections.map((section) => section.id));
  const sectionIds = selectedStrings(params.formData, "sectionIds").filter((id) =>
    allowedSections.has(id)
  );
  if (sectionIds.length === 0) {
    return {
      ok: false,
      state: errorState("Scegli almeno una sezione da includere nel link.", {
        sectionIds: "Seleziona almeno una sezione.",
      }),
    };
  }
  return { ok: true, scope: { sectionIds } };
}

/**
 * (RB-2, P5) L'area con cui una persona comincia, con le aree accese: alla prima risposta salvata (o all'invio), una volta
 * sola. Da lì le domande per alcune aree seguono quell'area, anche se poi cambia; le risposte già date restano.
 */
async function snapshotStartArea(found: { respondent: { id: string; organizationUnit: string | null; questionScope: unknown }; assessment: { scoringConfig: unknown } }) {
  const areas = areasConfigOf(found.assessment.scoringConfig);
  if (!areasActive(areas) || startAreaOf(found.respondent.questionScope) !== undefined) return;
  await snapshotRespondentStartArea(found.respondent.id, currentAreaId(found.respondent.organizationUnit, areas));
}

async function assertAssessmentManager(workspaceId: string) {
  const session = await requireSession();
  const access = await getCollaboratorAccess(session.user.id, workspaceId);
  if (!access) {
    return {
      ok: false as const,
      state: errorState("Workspace non trovato o non accessibile."),
    };
  }
  if (!canManageWorkspaceSettings(access.role)) {
    return {
      ok: false as const,
      state: errorState("Non hai i permessi per gestire la rilevazione."),
    };
  }
  return { ok: true as const, session, access };
}

async function assertAssessmentReviewer(workspaceId: string) {
  const session = await requireSession();
  const access = await getCollaboratorAccess(session.user.id, workspaceId);
  if (!access) {
    return {
      ok: false as const,
      state: errorState("Workspace non trovato o non accessibile."),
    };
  }
  if (!canReviewWorkspacePortfolio(access.role)) {
    return {
      ok: false as const,
      state: errorState("Non hai i permessi per vedere questa dashboard."),
    };
  }
  return { ok: true as const, session, access };
}

export async function createAiReadinessAssessmentAction(
  workspaceId: string,
  _prev: AiReadinessActionState,
  formData: FormData
): Promise<AiReadinessActionState<{ assessmentId: string }>> {
  const manager = await assertAssessmentManager(workspaceId);
  if (!manager.ok) return manager.state;

  const parsed = createAssessmentSchema.safeParse({
    name: formString(formData, "name"),
    description: formString(formData, "description"),
    displayName: formString(formData, "displayName"),
    introCopy: formString(formData, "introCopy"),
    completionCopy: formString(formData, "completionCopy"),
    controllerName: formString(formData, "controllerName"),
    processorName: formString(formData, "processorName"),
    legalBasis: formString(formData, "legalBasis"),
    privacyNoticeUrl: formString(formData, "privacyNoticeUrl"),
    supportEmail: formString(formData, "supportEmail"),
    dpoEmail: formString(formData, "dpoEmail"),
    dataRetentionDays: formString(formData, "dataRetentionDays"),
    aggregationThreshold: formString(formData, "aggregationThreshold"),
    surveyMode: formString(formData, "surveyMode") || "anonymous",
  });
  // (Aree predefinite, RF-8) Facoltative: chi non le accende crea la rilevazione con le aree spente, come prima.
  const companyAreas =
    formString(formData, "companyAreas") === "1" ? checkNewAreaNames([], parseAreaLines(String(formData.get("companyAreasList") ?? ""))) : null;
  if (!parsed.success || (companyAreas && !companyAreas.ok)) {
    const fieldErrors: Record<string, string> = {};
    if (!parsed.success) for (const issue of parsed.error.issues) fieldErrors[issue.path.join(".")] = issue.message;
    if (companyAreas && !companyAreas.ok) fieldErrors.companyAreasList = companyAreas.error;
    return errorState("Controlla i campi evidenziati.", fieldErrors);
  }

  const template = await ensureAiReadinessSystemTemplate();

  // Pilastri selezionati: permette assessment mirati (es. solo Adoption per
  // tutta l'org, solo Technology per l'IT). Vuoto/tutti = template completo.
  const templatePillarIds = (
    template.pillars as Array<{ id: string }>
  ).map((pillar) => pillar.id);
  const requestedPillars = formData
    .getAll("pillars")
    .filter((value): value is string => typeof value === "string")
    .filter((value) => templatePillarIds.includes(value));
  if (formData.has("pillars") && requestedPillars.length === 0) {
    return errorState("Scegli almeno una sezione da misurare.", {
      pillars: "Seleziona almeno una sezione.",
    });
  }
  const includedPillars =
    requestedPillars.length > 0 &&
    requestedPillars.length < templatePillarIds.length
      ? requestedPillars
      : null;

  const assessment = await createAiReadinessAssessment({
    organizationId: manager.access.workspace.organizationId,
    workspaceId,
    templateId: template.id,
    name: parsed.data.name,
    description: parsed.data.description || null,
    status: "draft",
    language: "it",
    brandConfig: {
      displayName: parsed.data.displayName || manager.access.workspace.name,
      introCopy: parsed.data.introCopy || AI_READINESS_DEFAULT_COPY.intro,
      completionCopy: parsed.data.completionCopy || AI_READINESS_DEFAULT_COPY.completion,
    },
    terminologyConfig: {
      organizationUnitLabel: "Area / team",
      roleLabel: "Ruolo",
    },
    privacyConfig: {
      controllerName: parsed.data.controllerName,
      processorName: parsed.data.processorName,
      legalBasis: parsed.data.legalBasis,
      privacyNoticeUrl: parsed.data.privacyNoticeUrl || null,
      dataRetentionDays: parsed.data.dataRetentionDays,
      allowIndividualView: false,
      allowFreeTextToManagers: false,
      allowBenchmarking: false,
      benchmarkConsentRequired: false,
      marketingConsentEnabled: false,
      dpoEmail: parsed.data.dpoEmail || null,
      supportEmail: parsed.data.supportEmail,
    },
    scoringConfig: {
      version: "ai-readiness-core-1",
      ...(includedPillars ? { includedPillars } : {}),
      ...(companyAreas?.ok
        ? {
            [AREAS_CONFIG_KEY]: areasConfigValue({
              enabled: true,
              allowOther: formString(formData, "companyAreasOther") === "1",
              list: companyAreas.names.map((name) => ({ id: newAreaId(), name })),
              transversal: [],
            }),
          }
        : {}),
    },
    modulesEnabled: {
      executiveAssessment: true,
      organizationalAssessment: true,
      adoptionAssessment: true,
      useCaseIntake: true,
      uploadEvidence: false,
      aiInsights: true,
      pdfExport: true,
      excelExport: true,
    },
    anonymousMode: parsed.data.surveyMode !== "named",
    aggregationThreshold: parsed.data.aggregationThreshold,
    createdByUserId: manager.session.user.id,
  });

  await createAiReadinessAuditEvent({
    organizationId: manager.access.workspace.organizationId,
    workspaceId,
    assessmentId: assessment.id,
    actorUserId: manager.session.user.id,
    eventType: "assessment_created",
    eventPayload: {
      status: assessment.status,
      aggregationThreshold: assessment.aggregationThreshold,
    },
  });

  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  return {
    ok: true,
    message: "Rilevazione creata: ora puoi aprire la raccolta.",
    data: { assessmentId: assessment.id },
    fieldErrors: {},
  };
}

export async function updateAiReadinessAssessmentStatusAction(
  workspaceId: string,
  assessmentId: string,
  status: "open" | "closed" | "archived",
  _prev: AiReadinessActionState,
  _formData: FormData
): Promise<AiReadinessActionState> {
  void _prev;
  void _formData;
  const manager = await assertAssessmentManager(workspaceId);
  if (!manager.ok) return manager.state;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }
  const previous = bundle.assessment.status;
  const updated = await updateAiReadinessAssessment(assessmentId, {
    status,
    opensAt: status === "open" ? new Date() : bundle.assessment.opensAt,
    closesAt: status === "closed" ? new Date() : bundle.assessment.closesAt,
  });
  await createAiReadinessAuditEvent({
    organizationId: manager.access.workspace.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: manager.session.user.id,
    eventType: status === "open" ? "assessment_opened" : "settings_changed",
    eventPayload: { status: updated?.status ?? status },
  });
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  // (Rilascio 10, ondata 7b) L'esito in italiano, mai lo stato salvato («Assessment open.»).
  const message =
    status === "open" ? (previous === "draft" ? "Raccolta aperta." : "Raccolta riaperta.") : status === "closed" ? "Raccolta chiusa." : "Rilevazione archiviata.";
  return { ok: true, message, fieldErrors: {} };
}

export async function deleteAiReadinessAssessmentAction(
  workspaceId: string,
  assessmentId: string,
  _prev: AiReadinessActionState,
  formData: FormData
): Promise<AiReadinessActionState> {
  void _prev;
  const manager = await assertAssessmentManager(workspaceId);
  if (!manager.ok) return manager.state;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }
  if (formString(formData, "confirmation").toUpperCase() !== "ELIMINA") {
    return errorState("Conferma non valida: scrivi ELIMINA per procedere.");
  }

  const [respondents, responses] = await Promise.all([
    listRespondentsByAssessment(assessmentId),
    listResponsesByAssessment(assessmentId),
  ]);

  // L'audit sopravvive alla cascata: assessmentId a null, dettagli nel payload.
  await createAiReadinessAuditEvent({
    organizationId: manager.access.workspace.organizationId,
    workspaceId,
    assessmentId: null,
    actorUserId: manager.session.user.id,
    eventType: "assessment_deleted",
    eventPayload: {
      deletedAssessmentId: assessmentId,
      name: bundle.assessment.name,
      respondents: respondents.length,
      submittedResponses: responses.filter((r) => r.status === "submitted").length,
    },
  });

  const deleted = await deleteAiReadinessAssessment(assessmentId, workspaceId);
  if (!deleted) return errorState("Eliminazione non riuscita: riprova.");
  // (Ondata 7b) Le sue righe in campanella vanno via con lei.
  try {
    await deleteReadinessBell({ workspaceId, assessmentId });
  } catch (error) {
    logSafeError("ai-readiness", "bell_delete_failed", error, { assessmentId });
  }

  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  redirect(`/dashboard/${workspaceId}/ai-readiness?deleted=1`);
}

export async function updateAiReadinessThresholdAction(
  workspaceId: string,
  assessmentId: string,
  _prev: AiReadinessActionState,
  formData: FormData
): Promise<AiReadinessActionState> {
  void _prev;
  const manager = await assertAssessmentManager(workspaceId);
  if (!manager.ok) return manager.state;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }
  // Privacy by design: in modalita anonima la soglia minima resta 3;
  // in modalita nominativa si puo scendere fino a 1 (pilot piccoli).
  const min = bundle.assessment.anonymousMode !== false ? 3 : 1;
  const raw = Number(formString(formData, "aggregationThreshold"));
  if (!Number.isInteger(raw) || raw < min || raw > 50) {
    return errorState(
      `Scrivi un numero da ${min} a 50.`,
      { aggregationThreshold: `Da ${min} a 50.` }
    );
  }
  const expectedRaw = formString(formData, "expectedRespondents");
  const expected = expectedRaw ? Number(expectedRaw) : null;
  if (expected != null && (!Number.isInteger(expected) || expected < 1 || expected > 100000)) {
    return errorState("Le risposte attese sono un numero intero, da 1 in su.", {
      expectedRespondents: "Un numero intero, da 1 in su.",
    });
  }
  // (Decisione del titolare: si blocca quando rivela) Con la soglia, dalla prima risposta inviata, anche la più bassa in
  // vigore da allora: il controllo dei raggruppamenti la usa, così alzare la soglia, spostare una persona e riabbassarla
  // non rivela niente. Abbassare e alzare restano permessi; i risultati si vedono con la soglia di adesso.
  const written = await writeAggregationThreshold({ assessmentId, threshold: raw });
  if (!written.ok) return errorState(written.reason === "missing" ? "Rilevazione non trovata." : READINESS_TEXT.settings.thresholdChanged);
  // (Ondata 7b) Solo la chiave delle risposte attese: le altre di `scoringConfig` (le copie del link) restano.
  if (expected != null) await mergeAssessmentScoringConfig(assessmentId, { expectedRespondents: expected });
  await recomputeAiReadinessScores(assessmentId);
  await createAiReadinessAuditEvent({
    organizationId: manager.access.workspace.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: manager.session.user.id,
    eventType: "settings_changed",
    eventPayload: { aggregationThreshold: raw, thresholdFloor: written.floor },
  });
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  return {
    ok: true,
    message: `Salvato: risultati da ${raw} risposte. Punteggi ricalcolati.`,
    fieldErrors: {},
  };
}

/** Customizzazione per-assessment delle singole domande: rimuovi, modifica,
 *  ripristina o aggiungi (scala 0-5 o testo libero, per non rompere lo score). */
function parseLevels(formData: FormData) {
  // (Igiene dei dati) Come il testo della domanda: senza i caratteri che non si vedono. Parziali: null, un errore.
  return levelLabelsFrom([1, 2, 3, 4, 5].map((v) => formData.get(`level${v}`)));
}

export async function customizeAssessmentQuestionAction(
  workspaceId: string,
  assessmentId: string,
  _prev: AiReadinessActionState,
  formData: FormData
): Promise<AiReadinessActionState> {
  void _prev;
  const manager = await assertAssessmentManager(workspaceId);
  if (!manager.ok) return manager.state;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }

  const op = formString(formData, "op");
  const Q = READINESS_TEXT.questions;
  const CH = Q.choices;
  // Le domande come sono salvate adesso, copiate prima di ogni modifica: ogni salvataggio scrive solo se sono ancora
  // queste (due salvataggi insieme: il secondo riprova, mai una modifica persa); quello che passa dal controllo unico,
  // con lo stesso confronto.
  const stored = (bundle.assessment.scoringConfig ?? {}) as Record<string, unknown>;
  const savedOverrides = JSON.parse(JSON.stringify({ templateOverrides: stored.templateOverrides ?? null, choiceQuestions: stored[CHOICE_QUESTIONS_KEY] ?? null })) as {
    templateOverrides: unknown;
    choiceQuestions: unknown;
  };
  const overrides = templateOverridesFromScoringConfig(
    bundle.assessment.scoringConfig
  );
  const removed = new Set(overrides.removed ?? []);
  const edited = { ...(overrides.edited ?? {}) };
  // (RB-1) Le domande aggiunte, scale, libere e a scelta insieme: si dividono di nuovo quando si salvano.
  let added = [...(overrides.added ?? []), ...(overrides.choices ?? [])].map((question) => ({ ...question }));
  // (RB-2) Le aree di una domanda aggiunta: il campo c'è solo con le aree accese; senza, restano quelle salvate, qualunque
  // cosa mandi il modulo (con le aree spente il controllo vede tutti in ogni domanda: un limite cambiato lì e poi le aree
  // riaccese salterebbero il controllo). Le aree salvate tolte dall'elenco restano finché il modulo non manda «Togli il
  // limite» (`planQuestionAreas`).
  const areas = areasConfigOf(bundle.assessment.scoringConfig);
  const areaIdsInput = areasActive(areas) && formData.has("areasShown") ? selectedStrings(formData, "areaIds") : null;
  const areasClear = formData.get(AREAS_CLEAR_FIELD) === "1";
  let limitsChanged = false;
  // (RB-1) Le risposte inviate: con una risposta a una domanda a scelta, una multipla non torna singola (`planChoice`).
  const submittedResponses = (await listResponsesByAssessment(assessmentId)).filter((r) => r.status === "submitted");
  // (Gare) Le domande a scelta il cui cambio conta su «nessuna risposta inviata» (`choiceNeedsNoAnswers`: da multipla a
  // singola, aree che si restringono): la scrittura lo ricontrolla nella stessa istruzione, perché le risposte sono lette
  // una volta sola, qui.
  const unanswered: string[] = [];
  const choiceInput = (type: ChoiceType) => ({
    type,
    rows: optionRowsFrom(formData.getAll("optionId"), formData.getAll("optionLabel")),
    allowOther: formData.get("allowOther") === "on",
    maxChoices: formString(formData, "maxChoices"),
  });
  // (Igiene dei dati) Il testo e l'aiuto di una domanda: senza caratteri che non si vedono, entro le loro misure.
  const textOf = (name: "label" | "description") => {
    const value = formData.get(name);
    return typeof value === "string" ? cleanQuestionText(value) : "";
  };
  const tooLong = (label: string, description: string) =>
    label.length > QUESTION_LABEL_MAX
      ? errorState(Q.labelTooLong(QUESTION_LABEL_MAX), { label: Q.labelTooLong(QUESTION_LABEL_MAX) })
      : description.length > QUESTION_HELP_MAX
        ? errorState(Q.helpTooLong(QUESTION_HELP_MAX), { description: Q.helpTooLong(QUESTION_HELP_MAX) })
        : null;
  // (Privacy) Le aree valgono solo per le domande aggiunte a scelta o a risposta libera: una scala entra nel punteggio.
  const areasRefused = errorState(CH.areas.notHere, { areaIds: CH.areas.notHere });

  if (op === "remove") {
    const questionId = formString(formData, "questionId");
    if (!questionId) return errorState("Domanda non valida.");
    if (added.some((q) => q.id === questionId)) {
      added = added.filter((q) => q.id !== questionId);
    } else {
      removed.add(questionId);
    }
    delete edited[questionId];
  } else if (op === "restore") {
    const questionId = formString(formData, "questionId");
    removed.delete(questionId);
    delete edited[questionId];
  } else if (op === "edit") {
    const questionId = formString(formData, "questionId");
    const label = textOf("label");
    if (!questionId || label.length < 5) {
      return errorState("La domanda è troppo corta: almeno 5 caratteri.", {
        label: "Almeno 5 caratteri.",
      });
    }
    const description = textOf("description");
    const lengthError = tooLong(label, description);
    if (lengthError) return lengthError;
    const required = formData.get("required") === "on";
    const levels = parseLevels(formData);
    if (levels === null) {
      return errorState(
        "Scrivi tutti e cinque i livelli, oppure lasciali tutti vuoti.",
        { level1: "Tutti i livelli o nessuno." }
      );
    }
    const custom = added.find((q) => q.id === questionId);
    if (custom) {
      const savedAreas = storedAreaIds(custom.areaIds);
      // (RB-2) Le aree della domanda: quelle tolte dall'elenco restano (se non si toglie il limite), le altre seguono le
      // spunte. Cambiate, passano dal controllo unico dei raggruppamenti (qui sotto, `writeQuestionOverrides`), anche con
      // risposte inviate.
      let nextAreas = planQuestionAreas(savedAreas, areaIdsInput, areas, areasClear);
      // (RB-1, P1) Una domanda a scelta: le opzioni (con il loro id: rinominare tiene le risposte), il tipo, «Altro» e il
      // massimo. (Decisione del titolare, 12/12/2026: «più lasco») Anche con risposte inviate si cambia tutto, tranne da
      // multipla a singola e le aree che si restringono (si possono solo allargare: revisione della privacy); le risposte
      // restano salvate e una scelta che la domanda non ha più smette di contare nella riga della sua opzione.
      if (isChoiceType(custom.answerType)) {
        const asked = formString(formData, "answerType");
        const decision = {
          existing: { type: custom.answerType, options: storedChoiceOptions(custom.options) },
          input: choiceInput(isChoiceType(asked) ? asked : custom.answerType),
          answered: choiceAnswered(custom.id, submittedResponses),
          areas: { saved: savedAreas, next: nextAreas, listed: areas.list.map((area) => area.id) },
        };
        const plan = planChoice(decision);
        if (!plan.ok) return errorState(plan.error, { [plan.field]: plan.error });
        if (choiceNeedsNoAnswers(decision)) unanswered.push(custom.id);
        custom.answerType = plan.type;
        custom.options = plan.options;
        if (plan.allowOther) custom.allowOther = true;
        else delete custom.allowOther;
        if (plan.maxChoices) custom.maxChoices = plan.maxChoices;
        else delete custom.maxChoices;
      } else if (!canLimitByArea(custom.answerType)) {
        // (Privacy) Una scala vale per tutti: un limite chiesto si rifiuta, uno salvato prima si toglie.
        if (areaIdsInput?.length) return areasRefused;
        nextAreas = [];
      }
      custom.label = label;
      custom.description = description || undefined;
      custom.required = required;
      if (!isChoiceType(custom.answerType)) custom.levels = levels;
      limitsChanged = !sameAreaIds(savedAreas, nextAreas);
      if (nextAreas.length) custom.areaIds = nextAreas;
      else delete custom.areaIds;
    } else {
      // Una domanda del modello: le aree non valgono per lei.
      if (areaIdsInput?.length) return areasRefused;
      edited[questionId] = { label, description, required, levels };
    }
  } else if (op === "add") {
    const sectionId = formString(formData, "sectionId");
    const label = textOf("label");
    const description = textOf("description");
    const asked = formString(formData, "answerType");
    const answerType = asked === "text" ? "text" : "scale";
    if (!sectionId || label.length < 5) {
      return errorState("La domanda è troppo corta: almeno 5 caratteri.", {
        label: "Almeno 5 caratteri.",
      });
    }
    const lengthError = tooLong(label, description);
    if (lengthError) return lengthError;
    if (!bundle.templateDefinition.sections.some((s) => s.id === sectionId)) {
      return errorState("Sezione non valida.");
    }
    // (Igiene dei dati) Un numero massimo di domande aggiunte, per tipo e per rilevazione insieme.
    if (added.length >= ADDED_QUESTIONS_MAX) return errorState(Q.tooManyAdded(ADDED_QUESTIONS_MAX));
    // (RB-2) Le aree a cui vale: solo per le domande a scelta e le risposte libere (privacy: una scala vale per tutti).
    if (areaIdsInput?.length && !canLimitByArea(asked)) return areasRefused;
    const areaIds = planQuestionAreas([], areaIdsInput, areas);
    const limited = areaIds.length ? { areaIds } : {};
    if (isChoiceType(asked)) {
      // (RB-1) Scelta singola o multipla: fuori dal punteggio; «obbligatoria» come la segna chi gestisce (P2).
      const plan = planChoice({ existing: null, input: choiceInput(asked), answered: false });
      if (!plan.ok) return errorState(plan.error, { [plan.field]: plan.error });
      added.push({
        id: `custom-${randomUUID().slice(0, 8)}`,
        sectionId,
        label,
        description: description || undefined,
        answerType: plan.type,
        required: formData.get("required") === "on",
        options: plan.options,
        ...(plan.allowOther ? { allowOther: true } : {}),
        ...(plan.maxChoices ? { maxChoices: plan.maxChoices } : {}),
        ...limited,
      });
    } else {
      const addLevels = parseLevels(formData);
      if (addLevels === null) {
        return errorState(
          "Scrivi tutti e cinque i livelli, oppure lasciali tutti vuoti.",
          { level1: "Tutti i livelli o nessuno." }
        );
      }
      added.push({
        id: `custom-${randomUUID().slice(0, 8)}`,
        sectionId,
        label,
        description: description || undefined,
        answerType,
        required: answerType === "scale",
        ...(addLevels ? { levels: addLevels } : {}),
        // (Privacy) Una scala non ha aree: qui arriva solo una risposta libera con le sue.
        ...(answerType === "text" ? limited : {}),
      });
    }
  } else {
    return errorState("Operazione non valida.");
  }

  const nextOverrides: AiReadinessTemplateOverrides = {
    removed: [...removed],
    edited,
    added: added.filter((question) => !isChoiceType(question.answerType)),
    // (RB-1) Le domande a scelta si salvano a parte (`choiceQuestions`): il codice di prima non le legge come scale.
    choices: added.filter((question) => isChoiceType(question.answerType)),
  };
  if (limitsChanged) {
    // (RB-2, P6) Cambiare le aree di una domanda cambia chi entra nei conteggi delle domande a scelta: passa dal controllo
    // unico dei raggruppamenti e dalla sua scrittura, con le domande ancora come sono state lette, anche con risposte
    // inviate. Il rifiuto dice per quante persone cambierebbero i conteggi (decisione del titolare, 12/12/2026).
    const written = await writeQuestionOverrides({ assessmentId, before: savedOverrides, after: nextOverrides, unanswered });
    if (!written.ok) {
      const message = written.reason === "reveals" ? CH.areas.reveals(written.people) : CH.areas.changed;
      return errorState(message, { areaIds: message });
    }
  } else {
    // Ogni altro salvataggio: solo se le domande sono ancora quelle lette all'inizio (lo stesso confronto) e, per le domande
    // a scelta di `unanswered`, se nessuno ha ancora risposto («Le domande sono cambiate nel frattempo: riprova.»; con
    // `unanswered` può essere arrivata una risposta, e lo dice: «Le risposte o le domande sono cambiate…»).
    const saved = await saveQuestionOverrides({ assessmentId, before: savedOverrides, after: nextOverrides, unanswered });
    if (!saved.ok) return errorState(unanswered.length > 0 ? CH.areas.changed : Q.changed);
  }

  const submitted = submittedResponses.length;
  if (submitted > 0) await recomputeAiReadinessScores(assessmentId);

  await createAiReadinessAuditEvent({
    organizationId: manager.access.workspace.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: manager.session.user.id,
    eventType: "template_customized",
    eventPayload: { op, removed: nextOverrides.removed?.length ?? 0, added: added.length },
  });
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness/questions/${assessmentId}`);
  return {
    ok: true,
    message:
      submitted > 0
        ? "Domande salvate. I punteggi delle risposte già arrivate sono ricalcolati sulle domande di adesso."
        : "Domande salvate.",
    fieldErrors: {},
  };
}

export async function generateAiReadinessOpenLinkAction(
  workspaceId: string,
  assessmentId: string,
  _prev: AiReadinessActionState<{ openUrl: string }>,
  formData: FormData
): Promise<AiReadinessActionState<{ openUrl: string }>> {
  void _prev;
  const manager = await assertAssessmentManager(workspaceId);
  if (!manager.ok) return manager.state;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }
  const scope = buildQuestionScopeFromForm({
    formData,
    template: bundle.templateDefinition,
    track: "everyone",
  });
  if (!scope.ok) return scope.state;
  const token = createInviteToken();
  const tokenHash = hashInviteToken(token);
  await setAssessmentOpenLinkTokenHash(assessmentId, tokenHash, scope.scope);
  const baseUrl = await getBaseUrl();
  await createAiReadinessAuditEvent({
    organizationId: manager.access.workspace.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: manager.session.user.id,
    eventType: "open_link_generated",
    eventPayload: { questionScope: scope.scope },
  });
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  return {
    ok: true,
    message: "Link per tutti pronto.",
    fieldErrors: {},
    data: { openUrl: `${baseUrl}/s/${encodeURIComponent(token)}` },
  };
}

/**
 * (Rilascio 10, ondata 7b) «Copia il link per tutti»: un token nuovo per lo stesso link (le stesse domande), che vale
 * insieme a quelli di prima. Il token in chiaro non si salva mai: come «Copia link» dei referenti, ogni copia ne emette
 * uno. Solo con un link già creato; «Crea un link nuovo» li ritira tutti.
 */
export async function copyAiReadinessOpenLinkAction(
  workspaceId: string,
  assessmentId: string
): Promise<AiReadinessActionState<{ openUrl: string }>> {
  const manager = await assertAssessmentManager(workspaceId);
  if (!manager.ok) return manager.state;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }
  const token = createInviteToken();
  const added = await addAssessmentOpenLinkTokenHash(assessmentId, hashInviteToken(token));
  if (!added) return errorState("Il link per tutti non c'è ancora: crealo prima.");
  await createAiReadinessAuditEvent({
    organizationId: manager.access.workspace.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: manager.session.user.id,
    eventType: "open_link_copied",
    eventPayload: {},
  });
  const baseUrl = await getBaseUrl();
  return { ok: true, message: null, fieldErrors: {}, data: { openUrl: `${baseUrl}/s/${encodeURIComponent(token)}` } };
}

const openStartSchema = z.object({
  organizationUnit: z.string().trim().min(2, "Indica la tua area o team."),
  firstName: z.string().trim().optional(),
  lastName: z.string().trim().optional(),
  email: z
    .string()
    .trim()
    .transform((value) => value.toLowerCase())
    .optional(),
});

/** Avvio della survey da link condivisibile: crea un respondent personale
 *  e restituisce il suo link /a/ (il client lo salva sul dispositivo per
 *  evitare doppioni se la stessa persona riapre il link pubblico). */
export async function startOpenSurveyAction(
  openToken: string,
  _prev: AiReadinessActionState<OpenStartData>,
  formData: FormData
): Promise<AiReadinessActionState<OpenStartData>> {
  void _prev;
  const openHash = hashInviteToken(openToken);
  const found = await getAssessmentByOpenLinkTokenHash(openHash);
  if (!found) return errorState("Link non valido o revocato.");
  if (found.assessment.status !== "open") {
    return errorState("La raccolta non è aperta in questo momento.");
  }
  // (Rilascio 10, ondata 7b) Una copia del link per tutti che serve a qualcuno resta valida: l'ultimo uso si aggiorna,
  // dopo la risposta, e la copia non esce più per far posto a quelle nuove.
  const usedAssessmentId = found.assessment.id;
  after(() =>
    touchAssessmentOpenLinkCopy(usedAssessmentId, openHash).catch((error: unknown) =>
      logSafeError("ai-readiness", "open_link_touch_failed", error, { assessmentId: usedAssessmentId })
    )
  );
  const openScope = questionScopeFromUnknown(
    found.assessment.scoringConfig?.openLinkQuestionScope
  );
  const named = found.assessment.anonymousMode === false;
  // (Aree predefinite, RF-4) Accese: un'area dell'elenco (il menu manda `area:<id>`) o, se consentita, «Un'altra area»
  // scritta; lette adesso. Rifiutata, torna il menu di adesso (`data.menu`): chi aveva la pagina aperta mentre l'elenco
  // cambiava sceglie di nuovo. Spente (null): tutto come prima.
  const openArea = await resolveOpenStartArea(found.assessment, formString(formData, "organizationUnit"), formString(formData, "areaFrom") === "menu");
  const parsed = (openArea ? openStartSchema.extend({ organizationUnit: z.string() }) : openStartSchema).safeParse({
    organizationUnit: openArea?.ok ? openArea.unit : formString(formData, "organizationUnit"),
    firstName: formString(formData, "firstName"),
    lastName: formString(formData, "lastName"),
    email: formString(formData, "email") || undefined,
  });
  if (!parsed.success || (openArea && !openArea.ok)) {
    const fieldErrors: Record<string, string> = {};
    if (!parsed.success) for (const issue of parsed.error.issues) fieldErrors[issue.path.join(".")] = issue.message;
    if (openArea && !openArea.ok) {
      const S = SURVEY_TEXT.start;
      fieldErrors.organizationUnit = openArea.error === "stale" ? S.areaChanged : openArea.error === "pick" ? S.areaPick : S.areaOtherMissing;
      return { ok: false, message: "Controlla i campi evidenziati.", fieldErrors, data: { menu: openArea.menu } };
    }
    return errorState("Controlla i campi evidenziati.", fieldErrors);
  }
  if (named && (!parsed.data.firstName || !parsed.data.lastName)) {
    return errorState("Questo questionario è nominativo: inserisci nome e cognome.", {
      ...(parsed.data.firstName ? {} : { firstName: "Richiesto." }),
      ...(parsed.data.lastName ? {} : { lastName: "Richiesto." }),
    });
  }

  const personalToken = createInviteToken();
  const respondent = await createAiReadinessRespondent({
    assessmentId: found.assessment.id,
    organizationId: found.assessment.organizationId,
    workspaceId: found.assessment.workspaceId,
    email: parsed.data.email || null,
    name: parsed.data.firstName || null,
    surname: parsed.data.lastName || null,
    organizationUnit: parsed.data.organizationUnit,
    locale: "it",
    inviteTokenHash: hashInviteToken(personalToken),
    inviteStatus: "opened",
    questionScope: openScope,
    pseudonymousId: createPseudonymousId(
      `${found.assessment.id}:open:${personalToken}`
    ),
  });
  await createAiReadinessAuditEvent({
    organizationId: found.assessment.organizationId,
    workspaceId: found.assessment.workspaceId,
    assessmentId: found.assessment.id,
    respondentId: respondent.id,
    eventType: "respondent_self_registered",
    eventPayload: {
      organizationUnit: respondent.organizationUnit,
      questionScope: openScope,
    },
  });
  const baseUrl = await getBaseUrl();
  return {
    ok: true,
    fieldErrors: {},
    data: { personalUrl: `${baseUrl}/a/${encodeURIComponent(personalToken)}` },
  };
}

export async function createAiReadinessRespondentInviteAction(
  workspaceId: string,
  assessmentId: string,
  _prev: AiReadinessActionState<CreateRespondentInviteData>,
  formData: FormData
): Promise<AiReadinessActionState<CreateRespondentInviteData>> {
  const manager = await assertAssessmentManager(workspaceId);
  if (!manager.ok) return manager.state;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }

  // (Aree predefinite, RF-5) Accese: un'area dell'elenco; la «Scheda per i referenti» anche nessuna («Trasversale»).
  // Spente (null): il testo libero di sempre.
  const invitedArea = inviteArea(
    formString(formData, "organizationUnit"),
    formString(formData, "surveyTrack") || "internal",
    areasConfigOf(bundle.assessment.scoringConfig)
  );
  const parsed = (invitedArea ? inviteRespondentSchema.extend({ organizationUnit: z.string().nullable() }) : inviteRespondentSchema).safeParse({
    email: formString(formData, "email"),
    name: formString(formData, "name"),
    surname: formString(formData, "surname"),
    role: formString(formData, "role"),
    seniority: formString(formData, "seniority"),
    organizationUnit: invitedArea?.ok ? invitedArea.unit : formString(formData, "organizationUnit"),
    country: formString(formData, "country"),
    locale: formString(formData, "locale") || "it",
    surveyTrack: formString(formData, "surveyTrack") || "internal",
  });
  if (!parsed.success || (invitedArea && !invitedArea.ok)) {
    const fieldErrors: Record<string, string> = {};
    if (!parsed.success) for (const issue of parsed.error.issues) fieldErrors[issue.path.join(".")] = issue.message;
    if (invitedArea && !invitedArea.ok) fieldErrors.organizationUnit = READINESS_TEXT.invite.errors.unitChoose;
    return errorState("Controlla i campi evidenziati.", fieldErrors);
  }
  const scope = buildQuestionScopeFromForm({
    formData,
    template: bundle.templateDefinition,
    track: parsed.data.surveyTrack,
  });
  if (!scope.ok) return scope.state;

  const token = createInviteToken();
  const respondent = await createAiReadinessRespondent({
    assessmentId,
    organizationId: manager.access.workspace.organizationId,
    workspaceId,
    email: parsed.data.email,
    name: parsed.data.name || null,
    surname: parsed.data.surname || null,
    role: parsed.data.role || null,
    seniority: parsed.data.seniority || null,
    organizationUnit: parsed.data.organizationUnit,
    country: parsed.data.country || null,
    locale: parsed.data.locale || "it",
    inviteTokenHash: hashInviteToken(token),
    inviteStatus: "invited",
    surveyTrack: parsed.data.surveyTrack,
    questionScope: scope.scope,
    pseudonymousId: createPseudonymousId(`${assessmentId}:${parsed.data.email}:${Date.now()}`),
  });
  const baseUrl = await getBaseUrl();
  const inviteUrl = `${baseUrl}/a/${encodeURIComponent(token)}`;

  await createAiReadinessAuditEvent({
    organizationId: manager.access.workspace.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: manager.session.user.id,
    respondentId: respondent.id,
    eventType: "respondent_invited",
    eventPayload: {
      organizationUnit: respondent.organizationUnit,
      role: respondent.role,
      hasEmail: Boolean(respondent.email),
      surveyTrack: respondent.surveyTrack,
      questionScope: scope.scope,
    },
  });

  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  return {
    ok: true,
    message: `Link personale pronto (${trackLabel(parsed.data.surveyTrack).toLowerCase()}): copialo e mandalo solo a questa persona.`,
    fieldErrors: {},
    data: {
      respondentId: respondent.id,
      inviteUrl,
      email: respondent.email,
      surveyTrack: parsed.data.surveyTrack,
      expiresWithAssessment: true,
    },
  };
}

function collectAnswersFromForm(formData: FormData, bundle: Awaited<ReturnType<typeof getAssessmentBundleById>>) {
  if (!bundle) return { answers: [] as AiReadinessAnswer[], fieldErrors: {} as Record<string, string>, changedChoices: [] as string[] };
  const fieldErrors: Record<string, string> = {};
  // (RB-1) Le domande a scelta che la pagina mostra com'erano prima di un cambio (`choiceChangedSince`).
  const changedChoices: string[] = [];
  const now = new Date().toISOString();
  const answers = bundle.templateDefinition.questions.map((question): AiReadinessAnswer => {
    const fieldName = `question__${question.id}`;
    // (RB-1) Una domanda a scelta aggiunta: le scelte della domanda (più d'una nella multipla, al più il massimo) e il
    // testo di «Altro», obbligatorio quando «Altro» è scelto.
    if (isAddedChoice(question)) {
      const values = formData.getAll(fieldName);
      const read = readChoiceAnswer(question, values, formData.get(`${fieldName}${CHOICE_OTHER_SUFFIX}`), true);
      if (!read.ok) {
        fieldErrors[fieldName] = choiceAnswerMessage(question, read.error);
        if (choiceChangedSince(question, values, read.error)) changedChoices.push(question.id);
      } else if (!read.answer && question.required) {
        fieldErrors[fieldName] = choiceAnswerMessage(question, "missing");
      }
      const answer = read.ok ? read.answer : null;
      return {
        questionId: question.id,
        value: answer?.value ?? null,
        ...(answer?.other ? { other: answer.other } : {}),
        answerType: question.answerType,
        sectionId: question.sectionId,
        pillarId: question.pillarId,
        answeredAt: now,
      } satisfies AiReadinessAnswer;
    }
    let raw: string | number | string[] | null = formString(formData, fieldName);
    if (question.answerType === "scale") {
      raw = numberOrNull(String(raw ?? ""));
    }
    if (question.required && (raw == null || raw === "" || (Array.isArray(raw) && raw.length === 0))) {
      fieldErrors[fieldName] = "Risposta obbligatoria.";
    }
    return {
      questionId: question.id,
      value: raw,
      answerType: question.answerType,
      sectionId: question.sectionId,
      pillarId: question.pillarId,
      answeredAt: now,
    } satisfies AiReadinessAnswer;
  });
  return { answers, fieldErrors, changedChoices };
}

/** Un esperto di business invia un caso d'uso (form OPIT). Puo inviarne piu
 *  di uno: ogni invio e una submission indipendente. */
export async function submitUseCaseExpertCaseAction(
  token: string,
  _prev: AiReadinessActionState<{ savedCount: number }>,
  formData: FormData
): Promise<AiReadinessActionState<{ savedCount: number }>> {
  void _prev;
  const found = await getRespondentByInviteTokenHash(hashInviteToken(token));
  if (!found) return errorState("Invito non valido o revocato.");
  const { respondent, assessment } = found;
  if (respondent.surveyTrack !== "use_case_expert") {
    return errorState("Questo link non è per la raccolta use case.");
  }
  if (
    respondent.inviteStatus === "revoked" ||
    respondent.inviteStatus === "expired" ||
    respondent.inviteStatus === "privacy_deleted"
  ) {
    return errorState("Questo invito non è più valido.");
  }
  if (assessment.status !== "open") {
    return errorState("La raccolta non è aperta in questo momento.");
  }

  const values = collectUseCaseValues((name) => {
    const v = formData.get(name);
    return typeof v === "string" ? v : null;
  });
  const fieldIds = questionScopeFromUnknown(respondent.questionScope)?.useCaseFieldIds;
  const validationErrors = validateUseCaseValues(values, fieldIds);
  if (Object.keys(validationErrors).length > 0) {
    return errorState("Completa i campi richiesti per questo link.", validationErrors);
  }
  const columns = mapUseCaseColumns(values);
  if (!columns) {
    return errorState("Manca il titolo del caso.", {
      title: "Dai un nome al caso.",
    });
  }

  await createAiReadinessUseCaseSubmission({
    assessmentId: assessment.id,
    workspaceId: assessment.workspaceId,
    respondentId: respondent.id,
    pseudonymousId: respondent.pseudonymousId,
    source: "use_case_expert",
    status: "submitted",
    ...columns,
  });
  await markRespondentStarted(respondent.id);

  const cases = await listUseCaseSubmissionsByRespondent(respondent.id);
  await createAiReadinessAuditEvent({
    organizationId: respondent.organizationId,
    workspaceId: respondent.workspaceId,
    assessmentId: assessment.id,
    respondentId: respondent.id,
    eventType: "use_case_expert_case_submitted",
    eventPayload: { totalCases: cases.length, title: columns.title },
  });
  revalidatePath(`/dashboard/${respondent.workspaceId}/ai-readiness`);

  return {
    ok: true,
    message: `Caso «${columns.title}» salvato. Puoi aggiungerne un altro o chiudere.`,
    fieldErrors: {},
    data: { savedCount: cases.length },
  };
}

/** L'esperto chiude la raccolta: segna il respondent come completato. */
export async function finishUseCaseExpertAction(
  token: string,
  _prev: AiReadinessActionState<{ completed: true }>,
  _formData: FormData
): Promise<AiReadinessActionState<{ completed: true }>> {
  void _prev;
  void _formData;
  const found = await getRespondentByInviteTokenHash(hashInviteToken(token));
  if (!found) return errorState("Invito non valido o revocato.");
  const { respondent } = found;
  if (respondent.surveyTrack !== "use_case_expert") {
    return errorState("Questo link non è per la raccolta use case.");
  }
  await completeAiReadinessRespondent({
    respondentId: respondent.id,
    privacyAccepted: true,
    marketingConsent: false,
    benchmarkConsent: false,
  });
  return { ok: true, message: null, fieldErrors: {}, data: { completed: true } };
}

export async function saveAiReadinessSurveyDraftAction(
  token: string,
  payload: AiReadinessDraftPayload
): Promise<AiReadinessActionState<{ savedAt: string }>> {
  const found = await getRespondentByInviteTokenHash(hashInviteToken(token));
  if (!found) return errorState("Invito non valido o revocato.");
  const { respondent, assessment } = found;
  if (
    respondent.inviteStatus === "revoked" ||
    respondent.inviteStatus === "expired" ||
    respondent.inviteStatus === "privacy_deleted"
  ) {
    return errorState("Questo invito non è più valido.");
  }
  if (respondent.inviteStatus === "completed") {
    return errorState("Le risposte sono già state inviate.");
  }
  if (assessment.status !== "open") {
    return errorState("La raccolta non è aperta in questo momento.");
  }

  const normalized = normalizeDraftPayload(found.templateDefinition, payload);
  const savedAt = new Date().toISOString();
  // (RB-2, P5) Alla prima risposta salvata, con le aree accese, l'area con cui comincia: le sue domande restano quelle.
  await snapshotStartArea(found);
  await saveAiReadinessDraftResponse({
    respondent,
    answers: normalized.answers,
    metadata: {
      draft: {
        consents: normalized.consents,
        useCase: normalized.useCase,
        identity: normalized.identity,
      },
      draftSavedAt: savedAt,
      templateVersion: found.template.version,
    },
  });
  if (
    assessment.anonymousMode === false &&
    (normalized.identity.firstName || normalized.identity.lastName)
  ) {
    await updateAiReadinessRespondentIdentity({
      respondentId: respondent.id,
      name: normalized.identity.firstName,
      surname: normalized.identity.lastName,
    });
  }
  await markRespondentStarted(respondent.id);

  return { ok: true, fieldErrors: {}, data: { savedAt } };
}

export async function submitAiReadinessResponseAction(
  token: string,
  _prev: AiReadinessActionState,
  formData: FormData
): Promise<AiReadinessActionState<{ completed: true }>> {
  const found = await getRespondentByInviteTokenHash(hashInviteToken(token));
  if (!found) return errorState("Invito non valido o revocato.");
  const { respondent, assessment } = found;
  if (
    respondent.inviteStatus === "revoked" ||
    respondent.inviteStatus === "expired" ||
    respondent.inviteStatus === "privacy_deleted"
  ) {
    return errorState("Questo invito non è più valido.");
  }
  if (respondent.inviteStatus === "completed") {
    // Idempotenza: un secondo submit (doppio click, replay) non deve
    // sovrascrivere le risposte né duplicare gli use case proposti.
    return {
      ok: true,
      message: "Risposte già inviate in precedenza.",
      fieldErrors: {},
      data: { completed: true },
    };
  }
  if (assessment.status !== "open") {
    return errorState("La raccolta non è aperta in questo momento.");
  }

  const acceptedPrivacy = formData.get("privacyAccepted") === "on";
  if (!acceptedPrivacy) {
    return errorState("Per iniziare devi accettare l'informativa privacy.", {
      privacyAccepted: "Richiesto.",
    });
  }

  // Survey nominativa: nome e cognome obbligatori (nessuna registrazione richiesta).
  const respondentFirstName = formString(formData, "respondentFirstName").slice(0, 120);
  const respondentLastName = formString(formData, "respondentLastName").slice(0, 120);
  if (assessment.anonymousMode === false) {
    const identityErrors: Record<string, string> = {};
    if (!respondentFirstName) identityErrors.respondentFirstName = "Inserisci il nome.";
    if (!respondentLastName) identityErrors.respondentLastName = "Inserisci il cognome.";
    if (Object.keys(identityErrors).length > 0) {
      return errorState("Inserisci nome e cognome per inviare le risposte.", identityErrors);
    }
  }

  const collected = collectAnswersFromForm(formData, found);
  if (Object.keys(collected.fieldErrors).length > 0) {
    // (RB-1, RB-2) Una pagina aperta prima che le domande della persona cambiassero: gli errori sarebbero su domande che
    // non vede, o su scelte che una domanda a scelta non ha più mentre la pagina le offre ancora (sceglierne una di nuovo
    // sulla stessa pagina non basterebbe). Si dice di ricaricare, invece di errori che dalla pagina non si correggono.
    if (questionsChangedSince(shownQuestionsFrom(formData.get(SHOWN_QUESTIONS_FIELD)), collected.fieldErrors, collected.changedChoices)) {
      return errorState(SURVEY_TEXT.form.changed);
    }
    return errorState("Completa le risposte obbligatorie.", collected.fieldErrors);
  }

  // (RB-2, P5) Chi invia senza aver mai salvato una bozza comincia adesso: la sua area, se le aree sono accese.
  await snapshotStartArea(found);
  const derivedScores = scoreResponse({
    template: found.templateDefinition,
    answers: collected.answers,
  });
  const freeTextAnswers: Record<string, string> = {};
  for (const answer of collected.answers) {
    if (answer.answerType === "text" && typeof answer.value === "string") {
      freeTextAnswers[answer.questionId] = answer.value;
    } else if (typeof answer.other === "string" && answer.other) {
      // (RB-1, P3) Il testo di «Altro» è una risposta libera: sta con le risposte libere, con le stesse regole.
      freeTextAnswers[answer.questionId] = answer.other;
    }
  }
  const headerStore = await headers();
  const submitted = await upsertAiReadinessResponse({
    respondent,
    answers: collected.answers,
    derivedScores,
    freeTextAnswers,
    metadata: {
      locale: respondent.locale ?? "it",
      version: "phase-1",
      templateVersion: found.template.version,
      userAgent: headerStore.get("user-agent")?.slice(0, 500) ?? null,
    },
  });

  if (assessment.anonymousMode === false) {
    await updateAiReadinessRespondentIdentity({
      respondentId: respondent.id,
      name: respondentFirstName,
      surname: respondentLastName,
    });
  }

  await completeAiReadinessRespondent({
    respondentId: respondent.id,
    privacyAccepted: true,
    marketingConsent: formData.get("marketingConsent") === "on",
    benchmarkConsent: formData.get("benchmarkConsent") === "on",
  });

  const useCaseTitle = formString(formData, "useCaseTitle");
  if (useCaseTitle.length > 0) {
    await createAiReadinessUseCaseSubmission({
      assessmentId: assessment.id,
      workspaceId: assessment.workspaceId,
      respondentId: respondent.id,
      pseudonymousId: respondent.pseudonymousId,
      title: useCaseTitle,
      currentProcess: formString(formData, "useCaseCurrentProcess") || null,
      painPoint: formString(formData, "useCasePainPoint") || null,
      desiredOutcome: formString(formData, "useCaseDesiredOutcome") || null,
      frequency: formString(formData, "useCaseFrequency") || null,
      estimatedBeneficiaries: numberOrNull(formString(formData, "useCaseBeneficiaries")),
      dataNeeded: formString(formData, "useCaseDataNeeded") || null,
      toolsUsed: formString(formData, "useCaseToolsUsed") || null,
      humanInLoop: formString(formData, "useCaseHumanInLoop") || null,
      riskLevel: formString(formData, "useCaseRiskLevel") || null,
      riskReasoning: formString(formData, "useCaseRiskReasoning") || null,
      impactEstimate: formString(formData, "useCaseImpactEstimate") || null,
      aiSolutionHypothesis: formString(formData, "useCaseAiHypothesis") || null,
      source: "assessment",
      status: "submitted",
    });
  }

  const dashboard = await recomputeAiReadinessScores(assessment.id);
  // (Rilascio 10, ondata 7b) La campanella di chi gestisce la rilevazione: una riga per rilevazione, aggiornata sul
  // posto, e una quando le risposte arrivano alla soglia. Dopo la risposta: chi ha risposto non aspetta.
  if (dashboard) {
    const notice = {
      workspaceId: assessment.workspaceId,
      assessmentId: assessment.id,
      name: assessment.name,
      responses: dashboard.responseCount,
      expected: expectedRespondentsOf(assessment.scoringConfig),
      threshold: assessment.aggregationThreshold,
      // (0044) Le risposte nuove dell'email si contano dall'invio di questo questionario.
      submittedAt: submitted?.submittedAt ?? new Date(),
    };
    after(() => notifyReadinessResponse(notice));
  }
  await createAiReadinessAuditEvent({
    organizationId: respondent.organizationId,
    workspaceId: respondent.workspaceId,
    assessmentId: assessment.id,
    respondentId: respondent.id,
    eventType: "response_submitted",
    eventPayload: {
      answeredScoredQuestions: derivedScores.answeredScoredQuestions,
      totalScoredQuestions: derivedScores.totalScoredQuestions,
      useCaseSubmitted: useCaseTitle.length > 0,
    },
    userAgent: headerStore.get("user-agent")?.slice(0, 500) ?? null,
  });

  return {
    ok: true,
    message: "Risposte inviate. Grazie per il contributo.",
    fieldErrors: {},
    data: { completed: true },
  };
}

export async function recomputeAiReadinessScoresAction(
  workspaceId: string,
  assessmentId: string,
  _prev: AiReadinessActionState,
  _formData: FormData
): Promise<AiReadinessActionState> {
  void _prev;
  void _formData;
  const reviewer = await assertAssessmentReviewer(workspaceId);
  if (!reviewer.ok) return reviewer.state;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }
  const dashboard = await recomputeAiReadinessScores(assessmentId);
  await createAiReadinessAuditEvent({
    organizationId: reviewer.access.workspace.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: reviewer.session.user.id,
    eventType: "scores_recomputed",
    eventPayload: {
      responseCount: dashboard?.responseCount ?? 0,
      aggregationThresholdMet: dashboard?.aggregationThresholdMet ?? false,
    },
  });
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  return { ok: true, message: "Punteggi ricalcolati.", fieldErrors: {} };
}

export async function generateAiReadinessInsightsAction(
  workspaceId: string,
  assessmentId: string,
  _prev: AiReadinessActionState,
  _formData: FormData
): Promise<AiReadinessActionState<{ generated: number }>> {
  void _prev;
  void _formData;
  const reviewer = await assertAssessmentReviewer(workspaceId);
  if (!reviewer.ok) return reviewer.state;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }

  const [dashboard, respondents, useCases] = await Promise.all([
    recomputeAiReadinessScores(assessmentId),
    listRespondentsByAssessment(assessmentId),
    listUseCaseSubmissionsByAssessment(assessmentId),
  ]);
  if (!dashboard) return errorState("I risultati non si leggono adesso: riprova.");

  const generated = generateAiReadinessIntelligence({
    assessmentId,
    workspaceId,
    template: bundle.templateDefinition,
    dashboard,
    useCases: useCases.map((item) => ({
      id: item.id,
      title: item.title,
      currentProcess: item.currentProcess,
      painPoint: item.painPoint,
      desiredOutcome: item.desiredOutcome,
      frequency: item.frequency,
      estimatedBeneficiaries: item.estimatedBeneficiaries,
      dataNeeded: item.dataNeeded,
      humanInLoop: item.humanInLoop,
      riskLevel: item.riskLevel,
      impactEstimate: item.impactEstimate,
      feasibilityScore: item.feasibilityScore,
      strategicValueScore: item.strategicValueScore,
      linkedUseCaseId: item.linkedUseCaseId,
    })),
    privacyConfig: bundle.assessment.privacyConfig ?? null,
    aggregationThreshold: bundle.assessment.aggregationThreshold,
    benchmarkConsentCount: respondents.filter(
      (respondent) => respondent.hasBenchmarkConsent
    ).length,
  });

  await deleteDraftAiReadinessInsights(assessmentId);
  await createAiReadinessInsights(
    generated.map((item) => ({
      assessmentId,
      workspaceId,
      scopeType: item.scopeType,
      scopeKey: item.scopeKey,
      insightType: item.insightType,
      title: item.title,
      body: item.body,
      evidence: item.evidence,
      aiGenerated: item.aiGenerated,
      humanValidated: item.humanValidated,
      validationStatus: item.validationStatus,
      model: item.model,
      promptVersion: item.promptVersion,
      inputScope: item.inputScope,
    }))
  );
  await createAiReadinessAuditEvent({
    organizationId: bundle.assessment.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: reviewer.session.user.id,
    eventType: "insights_generated",
    eventPayload: {
      generated: generated.length,
      responseCount: dashboard.responseCount,
      aggregationThresholdMet: dashboard.aggregationThresholdMet,
    },
  });
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  return {
    ok: true,
    message: generated.length === 1 ? "Sintesi pronta: 1 punto da rivedere." : `Sintesi pronta: ${generated.length} punti da rivedere.`,
    fieldErrors: {},
    data: { generated: generated.length },
  };
}

export async function updateAiReadinessInsightStatusAction(
  workspaceId: string,
  assessmentId: string,
  insightId: string,
  status: "reviewed" | "approved" | "rejected",
  _prev: AiReadinessActionState,
  _formData: FormData
): Promise<AiReadinessActionState> {
  void _prev;
  void _formData;
  const reviewer = await assertAssessmentReviewer(workspaceId);
  if (!reviewer.ok) return reviewer.state;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }
  const updated = await updateAiReadinessInsightValidation({
    insightId,
    workspaceId,
    status,
    validatedByUserId: reviewer.session.user.id,
  });
  if (!updated) return errorState("Insight non trovato.");

  await createAiReadinessAuditEvent({
    organizationId: bundle.assessment.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: reviewer.session.user.id,
    eventType: "insight_validation_updated",
    eventPayload: {
      insightId,
      insightType: updated.insightType,
      validationStatus: status,
    },
  });
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  return { ok: true, message: status === "approved" ? "Insight approvato." : status === "rejected" ? "Insight scartato." : "Insight segnato come visto.", fieldErrors: {} };
}

export async function promoteAiReadinessUseCaseToPortfolioAction(
  workspaceId: string,
  assessmentId: string,
  submissionId: string,
  _prev: AiReadinessActionState<{ useCaseId: string }>,
  _formData: FormData
): Promise<AiReadinessActionState<{ useCaseId: string }>> {
  void _prev;
  void _formData;
  const reviewer = await assertAssessmentReviewer(workspaceId);
  if (!reviewer.ok) return reviewer.state;
  const [bundle, submission] = await Promise.all([
    getAssessmentBundleById(assessmentId),
    getUseCaseSubmissionById(submissionId),
  ]);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) {
    return errorState("Rilevazione non trovata.");
  }
  if (
    !submission ||
    submission.assessmentId !== assessmentId ||
    submission.workspaceId !== workspaceId
  ) {
    return errorState("Use case proposto non trovato.");
  }
  if (submission.linkedUseCaseId) {
    return {
      ok: true,
      message: "Questo use case è già tra gli use case.",
      fieldErrors: {},
      data: { useCaseId: submission.linkedUseCaseId },
    };
  }

  const created = await createUseCase({
    workspaceId,
    title: submission.title,
    description:
      submission.desiredOutcome ||
      submission.painPoint ||
      submission.currentProcess ||
      "Use case importato da AI Readiness.",
    businessCase: [
      submission.painPoint ? `Pain point: ${submission.painPoint}` : null,
      submission.desiredOutcome ? `Outcome: ${submission.desiredOutcome}` : null,
      submission.impactEstimate ? `Impatto atteso: ${submission.impactEstimate}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    portfolioKind: "use_case_ai",
    status: "proposed",
    source: "ai_readiness_assessment",
    proposedBy: "AI Readiness respondent",
    portfolioReviewStatus: "needs_inputs",
    submittedAt: new Date(),
    flowDescription: submission.currentProcess,
    humanInTheLoop: submission.humanInLoop,
    guardrails: submission.riskReasoning,
    dataRequirements: submission.dataNeeded,
    reviewNotes:
      "Importato dalla diagnostica AI Readiness. I punteggi economici restano da validare manualmente.",
  });
  await updateAiReadinessUseCaseSubmission(submission.id, {
    linkedUseCaseId: created.id,
    status: "promoted",
    humanValidated: true,
    reviewerUserId: reviewer.session.user.id,
    reviewedAt: new Date(),
  });
  await createAiReadinessAuditEvent({
    organizationId: bundle.assessment.organizationId,
    workspaceId,
    assessmentId,
    actorUserId: reviewer.session.user.id,
    eventType: "assessment_use_case_promoted",
    eventPayload: {
      submissionId: submission.id,
      useCaseId: created.id,
      title: submission.title,
    },
  });
  revalidatePath(`/dashboard/${workspaceId}/ai-readiness`);
  revalidatePath(`/dashboard/${workspaceId}/portfolio`);
  return {
    ok: true,
    message: "Aggiunto agli use case.",
    fieldErrors: {},
    data: { useCaseId: created.id },
  };
}
