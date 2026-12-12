import type { AiReadinessDraftPayload } from "./draft";
import type { AiReadinessQuestion, AiReadinessTemplateDefinition } from "./types";
import { goneChoices, isAddedChoice, readChoiceAnswer, type ChoiceAnswerError } from "./choice.ts";
import { SURVEY_TEXT, fillSurvey } from "../public/survey.ts";

/** (RB-1) L'errore di una domanda a scelta aggiunta, con le parole del questionario (al singolare quando N è 1). */
export function choiceAnswerMessage(question: Pick<AiReadinessQuestion, "answerType" | "maxChoices">, error: ChoiceAnswerError | "missing"): string {
  const F = SURVEY_TEXT.form;
  if (error === "tooMany") return (question.maxChoices ?? 1) === 1 ? F.tooManyOne : fillSurvey(F.tooMany, { N: question.maxChoices ?? 1 });
  if (error === "single") return F.onlyOne;
  if (error === "otherMissing") return F.otherMissing;
  if (error === "invalid") return F.invalid;
  return question.answerType === "multi_choice" ? F.chooseMany : F.choose;
}

/** (RB-1) La riga che dice che il massimo è raggiunto, al singolare quando N è 1. */
export function maxReachedMessage(max: number): string {
  const F = SURVEY_TEXT.form;
  return max === 1 ? F.maxReachedOne : fillSurvey(F.maxReached, { N: max });
}

/** Il campo nascosto del questionario con gli id delle domande che la pagina mostra, separati da virgole. */
export const SHOWN_QUESTIONS_FIELD = "shownQuestions";

/**
 * (RB-1) Una domanda a scelta che la pagina mostra com'era prima di un cambio: l'invio manda un'opzione che la domanda non
 * ha più (le opzioni sostituite, «Altro» tolto: `goneChoices`) o più scelte in una domanda diventata singola. La pagina
 * offre ancora le scelte di prima: «scegli di nuovo» non basterebbe (si tornerebbe a una scelta che non c'è), si
 * ricarica. Gli altri errori (troppe scelte, «Altro» senza testo, una scelta inventata) si correggono dalla pagina.
 */
export function choiceChangedSince(question: Pick<AiReadinessQuestion, "options" | "allowOther">, raw: unknown, error: ChoiceAnswerError): boolean {
  return error === "single" || (error === "invalid" && goneChoices(question, raw).length > 0);
}

/**
 * (RB-1, RB-2) Le domande di una persona sono cambiate dopo che la pagina si è aperta (una domanda aggiunta, un limite di
 * aree, un cambio d'area prima della prima risposta salvata, una domanda a scelta cambiata): l'invio darebbe errori che
 * dalla pagina non si correggono. Vero quando un errore è di una domanda che la pagina non ha mostrato (`shown`, da
 * `SHOWN_QUESTIONS_FIELD`) o di una domanda a scelta che la pagina ha mostrato com'era prima (`changedChoices`, da
 * `choiceChangedSince`); null (una pagina di prima, senza il campo) non lo sa e vale come prima.
 */
export function questionsChangedSince(shown: ReadonlySet<string> | null, fieldErrors: Readonly<Record<string, string>>, changedChoices: Iterable<string> = []): boolean {
  if (!shown) return false;
  const changed = new Set(changedChoices);
  return Object.keys(fieldErrors).some((key) => {
    if (!key.startsWith("question__")) return false;
    const id = key.slice("question__".length);
    return !shown.has(id) || changed.has(id);
  });
}

/** Gli id delle domande mostrate dalla pagina, dal campo `SHOWN_QUESTIONS_FIELD`; null se il campo non c'è. */
export function shownQuestionsFrom(raw: FormDataEntryValue | null): ReadonlySet<string> | null {
  return typeof raw === "string" ? new Set(raw.split(",").map((id) => id.trim()).filter(Boolean)) : null;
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
