import type { AiReadinessTemplateDefinition } from "./types";
import { addedChoiceQuestion, isChoiceType, storedAreaIds } from "./choice.ts";

export type AiReadinessQuestionScope = {
  sectionIds?: string[];
  useCaseFieldIds?: string[];
};

/**
 * Pilastri inclusi in un assessment, letti da scoringConfig.includedPillars.
 * `null` = tutti i pilastri del template (default, retrocompatibile con gli
 * assessment esistenti che non hanno la chiave).
 */
export function includedPillarsFromScoringConfig(
  scoringConfig: Record<string, unknown> | null | undefined
): string[] | null {
  const raw = scoringConfig?.includedPillars;
  if (!Array.isArray(raw)) return null;
  const pillars = raw.filter(
    (item): item is string => typeof item === "string" && item.length > 0
  );
  return pillars.length > 0 ? pillars : null;
}

/**
 * Restringe il template ai soli pilastri selezionati: sezioni e domande dei
 * pilastri esclusi spariscono da survey, scoring e dashboard.
 */
export function filterTemplateDefinition(
  definition: AiReadinessTemplateDefinition,
  includedPillars: string[] | null
): AiReadinessTemplateDefinition {
  if (!includedPillars) return definition;
  const allowed = new Set(includedPillars);
  const pillars = definition.pillars.filter((pillar) => allowed.has(pillar.id));
  // Se la selezione non matcha nessun pilastro reale (config corrotta),
  // meglio il template completo di una survey vuota.
  if (pillars.length === 0) return definition;
  return {
    ...definition,
    pillars,
    sections: definition.sections.filter((section) => allowed.has(section.pillarId)),
    questions: definition.questions.filter((question) => allowed.has(question.pillarId)),
  };
}


/**
 * Filtra il template per binario: "everyone" = survey per tutta
 * l'organizzazione; "internal" = schede compilate dai referenti (IT, HR,
 * business). Le sezioni senza audience contano come "everyone".
 */
export function filterTemplateForTrack(
  definition: AiReadinessTemplateDefinition,
  track: string | null | undefined
): AiReadinessTemplateDefinition {
  const wantInternal = track === "internal";
  const sections = definition.sections.filter((section) =>
    wantInternal
      ? section.audience === "internal"
      : section.audience !== "internal"
  );
  if (sections.length === 0) return definition;
  const sectionIds = new Set(sections.map((section) => section.id));
  const questions = definition.questions.filter((question) =>
    sectionIds.has(question.sectionId)
  );
  const pillarIds = new Set(questions.map((question) => question.pillarId));
  return {
    ...definition,
    sections,
    questions,
    pillars: definition.pillars.filter((pillar) => pillarIds.has(pillar.id)),
  };
}

function cleanStringList(value: unknown) {
  if (!Array.isArray(value)) return null;
  const list = value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
  return list.length > 0 ? [...new Set(list)] : null;
}

export function questionScopeFromUnknown(
  value: unknown
): AiReadinessQuestionScope | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const sectionIds = cleanStringList(raw.sectionIds);
  const useCaseFieldIds = cleanStringList(raw.useCaseFieldIds);
  if (!sectionIds && !useCaseFieldIds) return null;
  return {
    ...(sectionIds ? { sectionIds } : {}),
    ...(useCaseFieldIds ? { useCaseFieldIds } : {}),
  };
}

/**
 * Restringe un template gia filtrato per track alle sezioni scelte per quel
 * link/respondent. Scope assente o corrotto = full track, per compatibilita.
 */
export function filterTemplateForQuestionScope(
  definition: AiReadinessTemplateDefinition,
  scope: AiReadinessQuestionScope | null | undefined
): AiReadinessTemplateDefinition {
  const requested = scope?.sectionIds;
  if (!requested?.length) return definition;
  const allowed = new Set(requested);
  const sections = definition.sections.filter((section) => allowed.has(section.id));
  if (sections.length === 0) return definition;
  const sectionIds = new Set(sections.map((section) => section.id));
  const questions = definition.questions.filter((question) =>
    sectionIds.has(question.sectionId)
  );
  const pillarIds = new Set(questions.map((question) => question.pillarId));
  return {
    ...definition,
    sections,
    questions,
    pillars: definition.pillars.filter((pillar) => pillarIds.has(pillar.id)),
  };
}

export function filterTemplateForRespondent(
  definition: AiReadinessTemplateDefinition,
  track: string | null | undefined,
  scope: unknown
): AiReadinessTemplateDefinition {
  return filterTemplateForQuestionScope(
    filterTemplateForTrack(definition, track),
    questionScopeFromUnknown(scope)
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Personalizzazione per assessment: ogni singola domanda puo essere rimossa,
// modificata (testo/descrizione/obbligatorieta) o aggiunta (scala 0–5 o testo
// libero, cosi lo scoring resta sempre 0–5). Salvata in
// scoringConfig.templateOverrides.
// (RB-1) Si aggiungono anche domande a scelta singola o multipla, fuori da ogni
// punteggio; (RB-2) una domanda aggiunta a scelta o a risposta libera può
// valere solo per alcune aree (`areaIds`), una scala mai. Le regole stanno in
// `choice.ts`.
// ────────────────────────────────────────────────────────────────────────────

export type AiReadinessQuestionEdit = {
  label?: string;
  description?: string;
  required?: boolean;
  scaleAnchors?: { min: string; max: string };
  levels?: Array<{ value: number; label: string }>;
};

export type AiReadinessCustomQuestion = {
  id: string;
  sectionId: string;
  label: string;
  description?: string;
  answerType: "scale" | "text" | "single_choice" | "multi_choice";
  required?: boolean;
  scaleAnchors?: { min: string; max: string };
  levels?: Array<{ value: number; label: string }>;
  /** (RB-1) Le opzioni di una domanda a scelta, ognuna con il suo id fisso. */
  options?: Array<{ id: string; label: string }>;
  /** (RB-1) «Altro (specificare)». */
  allowOther?: boolean;
  /** (RB-1) Scelta multipla: al massimo N scelte. */
  maxChoices?: number;
  /**
   * (RB-2) Le aree dell'elenco (id) che la vedono, con le aree accese; assente: tutti. Solo per le domande a scelta e le
   * risposte libere: le scale valgono sempre per tutti.
   */
  areaIds?: string[];
};

export type AiReadinessTemplateOverrides = {
  removed?: string[];
  edited?: Record<string, AiReadinessQuestionEdit>;
  added?: AiReadinessCustomQuestion[];
  /**
   * (RB-1) Le domande a scelta aggiunte. Si salvano a parte, in `scoringConfig.choiceQuestions` (`CHOICE_QUESTIONS_KEY`,
   * `templateOverridesStorage`): il codice di prima legge ogni domanda di `added` come una scala, e tornando indietro le
   * scelte sarebbero diventate scale con il punteggio; quella chiave non la legge e, quando salva le domande, non la tocca.
   */
  choices?: AiReadinessCustomQuestion[];
};

/** (RB-1) La chiave di `scoringConfig` con le domande a scelta aggiunte. */
export const CHOICE_QUESTIONS_KEY = "choiceQuestions";

export function templateOverridesFromScoringConfig(
  scoringConfig: Record<string, unknown> | null | undefined
): AiReadinessTemplateOverrides {
  const raw = scoringConfig?.templateOverrides;
  const storedChoices = scoringConfig?.[CHOICE_QUESTIONS_KEY];
  const choices = Array.isArray(storedChoices) ? (storedChoices as AiReadinessCustomQuestion[]) : [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return choices.length ? { choices } : {};
  const overrides = raw as AiReadinessTemplateOverrides;
  return {
    removed: Array.isArray(overrides.removed)
      ? overrides.removed.filter((id): id is string => typeof id === "string")
      : [],
    edited:
      overrides.edited && typeof overrides.edited === "object"
        ? overrides.edited
        : {},
    added: Array.isArray(overrides.added) ? overrides.added : [],
    choices,
  };
}

/**
 * (RB-1) Come si salvano le domande: `templateOverrides` com'era (rimosse, modificate, aggiunte scale e libere) e le
 * domande a scelta in `choiceQuestions`, a parte. Una scelta finita fra le aggiunte passa nella sua chiave. Senza
 * `choices` la chiave delle scelte non si scrive (resta quella salvata).
 */
export function templateOverridesStorage(overrides: AiReadinessTemplateOverrides): Record<string, unknown> {
  const all = [...(overrides.added ?? []), ...(overrides.choices ?? [])];
  return {
    templateOverrides: { removed: overrides.removed ?? [], edited: overrides.edited ?? {}, added: all.filter((q) => !isChoiceType(q?.answerType)) },
    ...(overrides.choices ? { [CHOICE_QUESTIONS_KEY]: all.filter((q) => isChoiceType(q?.answerType)) } : {}),
  };
}

export function applyTemplateOverrides(
  definition: AiReadinessTemplateDefinition,
  overrides: AiReadinessTemplateOverrides
): AiReadinessTemplateDefinition {
  const removed = new Set(overrides.removed ?? []);
  const edited = overrides.edited ?? {};
  const sectionById = new Map(definition.sections.map((s) => [s.id, s]));

  const questions = definition.questions
    .filter((question) => !removed.has(question.id))
    .map((question) => {
      const edit = edited[question.id];
      if (!edit) return question;
      return {
        ...question,
        ...(typeof edit.label === "string" && edit.label.trim()
          ? { label: edit.label.trim() }
          : {}),
        ...(typeof edit.description === "string"
          ? { description: edit.description.trim() || undefined }
          : {}),
        ...(typeof edit.required === "boolean"
          ? { required: edit.required }
          : {}),
        ...(edit.scaleAnchors?.min?.trim() && edit.scaleAnchors?.max?.trim()
          ? {
              scaleAnchors: {
                min: edit.scaleAnchors.min.trim(),
                max: edit.scaleAnchors.max.trim(),
              },
            }
          : {}),
        ...(Array.isArray(edit.levels) && edit.levels.length === 5
          ? {
              levels: edit.levels.map((level, i) => ({
                value: i + 1,
                label: String(level.label ?? "").trim(),
              })),
            }
          : {}),
      };
    });

  // (RB-1) Le aggiunte e poi le domande a scelta (salvate a parte, `choices`).
  for (const custom of [...(overrides.added ?? []), ...(overrides.choices ?? [])]) {
    if (!custom || typeof custom !== "object") continue;
    const section = sectionById.get(custom.sectionId);
    if (!section) continue; // sezione fuori dai pilastri inclusi: ignora
    if (removed.has(custom.id)) continue;
    if (!custom.label?.trim()) continue;
    // (RB-1) Scelta singola o multipla: fuori da ogni punteggio, le opzioni con il loro id come valore; salvata male
    // (meno di due opzioni) si salta, come una domanda senza testo.
    if (isChoiceType(custom.answerType)) {
      const choice = addedChoiceQuestion(custom);
      if (!choice) continue;
      questions.push({
        id: custom.id,
        pillarId: section.pillarId,
        sectionId: section.id,
        label: custom.label.trim(),
        description: custom.description?.trim() || undefined,
        // (P2, RB-3) «Obbligatoria» come per le altre aggiunte: vale come la segna chi gestisce.
        required: custom.required === true,
        unscored: true,
        ...choice,
      });
      continue;
    }
    // (RB-2) Le aree a cui è limitata una risposta libera. (Privacy) Mai una scala: entra nei punteggi dell'azienda, e un
    // limite li farebbe con le risposte di poche aree senza soglia. Un limite salvato su una scala non vale.
    const areaIds = custom.answerType === "text" ? storedAreaIds(custom.areaIds) : [];
    questions.push({
      ...(areaIds.length ? { areaIds } : {}),
      id: custom.id,
      pillarId: section.pillarId,
      sectionId: section.id,
      label: custom.label.trim(),
      description: custom.description?.trim() || undefined,
      answerType: custom.answerType === "text" ? "text" : "scale",
      // (RB-3) «Obbligatoria» si salva come per le scale: una domanda libera aggiunta nasce facoltativa e diventa
      // obbligatoria solo se chi gestisce la segna così (prima il segno si salvava ma la domanda restava facoltativa).
      required: custom.answerType === "text" ? custom.required === true : custom.required !== false,
      min: 0,
      max: 5,
      weight: 1,
      ...(custom.answerType !== "text"
        ? {
            allowUnsure: true,
            levels:
              Array.isArray(custom.levels) && custom.levels.length === 5
                ? custom.levels.map((level, i) => ({
                    value: i + 1,
                    label: String(level.label ?? "").trim(),
                  }))
                : [
                    { value: 1, label: "Per niente / mai" },
                    { value: 2, label: "Poco" },
                    { value: 3, label: "In parte" },
                    { value: 4, label: "Molto" },
                    { value: 5, label: "Completamente / sempre" },
                  ],
          }
        : {}),
      ...(custom.scaleAnchors?.min?.trim() && custom.scaleAnchors?.max?.trim()
        ? {
            scaleAnchors: {
              min: custom.scaleAnchors.min.trim(),
              max: custom.scaleAnchors.max.trim(),
            },
          }
        : {}),
    });
  }

  return { ...definition, questions };
}
