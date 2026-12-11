import type { AiReadinessDraftPayload } from "./draft";
import type { AiReadinessQuestion, AiReadinessTemplateDefinition } from "./types";
import { isAddedChoice, readChoiceAnswer, type ChoiceAnswerError } from "./choice.ts";
import { SURVEY_TEXT, fillSurvey } from "../public/survey.ts";

/** (RB-1) L'errore di una domanda a scelta aggiunta, con le parole del questionario. */
export function choiceAnswerMessage(question: Pick<AiReadinessQuestion, "answerType" | "maxChoices">, error: ChoiceAnswerError | "missing"): string {
  const F = SURVEY_TEXT.form;
  if (error === "tooMany") return fillSurvey(F.tooMany, { N: question.maxChoices ?? 1 });
  if (error === "otherMissing") return F.otherMissing;
  if (error === "invalid") return F.invalid;
  return question.answerType === "multi_choice" ? F.chooseMany : F.choose;
}

export function validateSurveyPayload(params: {
  template: AiReadinessTemplateDefinition;
  payload: AiReadinessDraftPayload;
  anonymousMode: boolean;
}) {
  const errors: Record<string, string> = {};
  if (!params.payload.consents.privacyAccepted) {
    errors.privacyAccepted = "Accetta l'informativa privacy per inviare.";
  }
  if (!params.anonymousMode) {
    if (!params.payload.identity?.firstName) {
      errors.respondentFirstName = "Inserisci il nome.";
    }
    if (!params.payload.identity?.lastName) {
      errors.respondentLastName = "Inserisci il cognome.";
    }
  }
  for (const question of params.template.questions) {
    // (RB-1) Una domanda a scelta aggiunta: le scelte della domanda, al più il massimo, «Altro» con il suo testo; se
    // obbligatoria, almeno una scelta.
    if (isAddedChoice(question)) {
      const read = readChoiceAnswer(question, params.payload.answers[question.id], params.payload.other?.[question.id], true);
      if (!read.ok) errors[`question__${question.id}`] = choiceAnswerMessage(question, read.error);
      else if (!read.answer && question.required) errors[`question__${question.id}`] = choiceAnswerMessage(question, "missing");
      continue;
    }
    if (!question.required) continue;
    if (params.payload.answers[question.id] == null && question.answerType === "text") {
      // (RB-3) Una domanda libera obbligatoria: si scrive, non si seleziona.
      errors[`question__${question.id}`] = "Scrivi una risposta.";
      continue;
    }
    if (params.payload.answers[question.id] == null) {
      // Solo le domande con allowUnsure mostrano davvero l'opzione «Non so»:
      // promettergliela altrove lascia il rispondente a cercare un pulsante
      // che non esiste.
      errors[`question__${question.id}`] = question.allowUnsure
        ? "Seleziona una risposta oppure «Non so»."
        : "Seleziona una risposta.";
    }
  }
  return errors;
}

export function validateOpenSurveyStartFields(params: {
  named: boolean;
  firstName: string;
  lastName: string;
  organizationUnit: string;
  /** Le voci del menu: una voce scelta va bene anche se corta (un'area predefinita di un carattere). */
  areas?: readonly string[];
}) {
  const errors: Record<string, string> = {};
  if (params.named) {
    if (!params.firstName.trim()) errors.firstName = "Inserisci il nome.";
    if (!params.lastName.trim()) errors.lastName = "Inserisci il cognome.";
  }
  const listed = Boolean(params.organizationUnit) && (params.areas ?? []).includes(params.organizationUnit);
  if (!listed && params.organizationUnit.trim().length < 2) {
    errors.organizationUnit = "Indica la tua area o team.";
  }
  return errors;
}
