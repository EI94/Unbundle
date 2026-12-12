"use client";

import { startTransition, useActionState, useId, useState } from "react";
import { ChevronRight, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";
import {
  customizeAssessmentQuestionAction,
  type AiReadinessActionState,
} from "@/lib/actions/ai-readiness";
import { AREAS_CLEAR_FIELD, CHOICE_OPTIONS_MAX, CHOICE_OPTION_MAX, QUESTION_HELP_MAX, QUESTION_LABEL_MAX, canLimitByArea, isAddedChoice, isChoiceType } from "@/lib/ai-readiness/choice";
import { READINESS_TEXT } from "@/lib/ai-readiness/dashboard-text";
import type { AiReadinessQuestion } from "@/lib/ai-readiness/types";
import { CONFIRM_TEXT } from "@/lib/confirm-text";
import { ActionMenu } from "@/components/uc/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, useSubmitConfirmation } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Fold } from "@/components/ui-10/fold";
import { cn } from "@/lib/utils";
import { downloadFile } from "./assessment-actions";

const INITIAL: AiReadinessActionState = { ok: true };
const ASK = CONFIRM_TEXT.aiReadiness;
const Q = READINESS_TEXT.questions;
const CH = Q.choices;
const FIELD = "h-11 text-base sm:h-9 sm:text-sm";
const SELECT = "h-11 w-full rounded-lg border border-input bg-background px-2 text-base sm:h-9 sm:text-sm";

type SectionView = {
  id: string;
  title: string;
  area: string;
  description?: string;
};

/** (RB-2) Le aree della rilevazione: accese o spente, e l'elenco. */
export type QuestionAreasView = { active: boolean; list: ReadonlyArray<{ id: string; name: string }> } | null;

/**
 * I moduli aperti dopo un salvataggio: si chiude solo quello che ha salvato, e solo se è riuscito. «Modifica» chiude la
 * sua domanda; «Aggiungi» il modulo della sua sezione; rimuovere e ripristinare non chiudono niente (prima ogni
 * salvataggio riuscito chiudeva anche il modulo dell'aggiunta, e quello che c'era scritto si perdeva).
 */
export function formsAfterSave(
  open: { editingId: string | null; addingSection: string | null },
  sent: { op: string; questionId: string; sectionId: string },
  ok: boolean,
): { editingId: string | null; addingSection: string | null } {
  if (!ok) return open;
  return {
    editingId: sent.op === "edit" && open.editingId === sent.questionId ? null : open.editingId,
    addingSection: sent.op === "add" && open.addingSection === sent.sectionId ? null : open.addingSection,
  };
}

/** «Scarica ▾» della pagina «Domande»: i cinque file di oggi, in un menu (audit «Fuori» AD-14). */
export function QuestionDownloads({ assessmentId }: { assessmentId: string }) {
  const base = `/api/ai-readiness/assessments/${assessmentId}/questions-export`;
  const D = Q.downloads;
  return (
    <ActionMenu
      trigger="altro"
      label={Q.download}
      items={[
        { label: D.everyonePdf, onSelect: () => downloadFile(`${base}?track=everyone&format=pdf`) },
        { label: D.everyoneXlsx, onSelect: () => downloadFile(`${base}?track=everyone&format=xlsx`) },
        { label: D.internalPdf, onSelect: () => downloadFile(`${base}?track=internal&format=pdf`) },
        { label: D.internalXlsx, onSelect: () => downloadFile(`${base}?track=internal&format=xlsx`) },
        { label: D.useCasePdf, onSelect: () => downloadFile(`${base}?track=use_case&format=pdf`) },
      ]}
    />
  );
}

function kindOf(question: AiReadinessQuestion): string {
  if (question.answerType === "scale") return Q.scale;
  if (question.answerType === "single_choice") return Q.choice;
  if (question.answerType === "multi_choice") return CH.multi;
  return Q.text;
}

/** (RB-2) «solo per Sales, Finance» con le aree accese; null se la vedono tutti. */
function areasMark(question: AiReadinessQuestion, areas: QuestionAreasView): string | null {
  if (!areas?.active || !question.areaIds?.length) return null;
  const names = areas.list.filter((area) => question.areaIds?.includes(area.id)).map((area) => area.name);
  return names.length ? CH.areas.only(names.join(", ")) : CH.areas.nobody;
}

/** (RB-2, P5) Con le aree spente il limite resta salvato ma non vale: lo si dice, con i nomi che l'elenco ha ancora. */
function areasOffNote(question: AiReadinessQuestion, areas: QuestionAreasView): string | null {
  if (areas?.active || !question.areaIds?.length) return null;
  const names = (areas?.list ?? []).filter((area) => question.areaIds?.includes(area.id)).map((area) => area.name);
  return CH.areas.off(names.length ? names.join(", ") : null);
}

/**
 * Le domande di una rilevazione (rilascio 10, ondata 7b, §3.9; audit «Fuori» AD-14, §8.4): righe chiuse, una per
 * domanda, con il tipo e i segni («obbligatoria», «aggiunta», «modificata»); aperta, la riga mostra i livelli e
 * «Modifica» e «Rimuovi». Rimuovere chiede prima nella finestra dell'app e si annulla con «Ripristina» dalle domande
 * rimosse. Ogni campo ha la sua etichetta. Le azioni sono quelle di oggi.
 *
 * (RB-1, RB-2) Si aggiungono anche domande a scelta singola o multipla (fuori dal punteggio) e, con le aree predefinite,
 * una domanda aggiunta a scelta o a risposta libera può valere solo per alcune aree. Il modulo resta aperto finché il
 * salvataggio non riesce: un errore si legge accanto al campo, e quello che si è scritto resta.
 */
export function QuestionEditor({
  workspaceId,
  assessmentId,
  sections,
  questions,
  removedQuestions,
  editedIds,
  hasResponses,
  areas = null,
  answeredChoices = [],
}: {
  workspaceId: string;
  assessmentId: string;
  sections: SectionView[];
  questions: AiReadinessQuestion[];
  removedQuestions: AiReadinessQuestion[];
  editedIds: string[];
  hasResponses: boolean;
  /** (RB-2) Le aree della rilevazione, per «Solo per alcune aree»; null senza elenco. */
  areas?: QuestionAreasView;
  /**
   * (RB-1) Le domande a scelta aggiunte con almeno una risposta inviata: la nota dice che cosa succede alle risposte
   * quando si cambiano, e una multipla non torna singola. Solo questo arriva qui, mai quali opzioni sono state scelte.
   */
  answeredChoices?: readonly string[];
}) {
  const action = customizeAssessmentQuestionAction.bind(null, workspaceId, assessmentId);
  const [openId, setOpenId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [addingSection, setAddingSection] = useState<string | null>(null);
  // Gli errori accanto ai campi valgono per il modulo che li ha mandati (la domanda o la sezione).
  const [errorsOf, setErrorsOf] = useState<string | null>(null);
  // Si chiude solo il modulo che ha salvato, e solo quando il salvataggio riesce: un'altra azione riuscita (modificare,
  // rimuovere, ripristinare un'altra domanda) lascia aperto il modulo dell'aggiunta, con quello che si è scritto.
  const [state, formAction, pending] = useActionState(async (previous: AiReadinessActionState, formData: FormData) => {
    const result = await action(previous, formData);
    const sent = { op: String(formData.get("op") ?? ""), questionId: String(formData.get("questionId") ?? ""), sectionId: String(formData.get("sectionId") ?? "") };
    setErrorsOf(sent.questionId || sent.sectionId);
    setEditingId((current) => formsAfterSave({ editingId: current, addingSection: null }, sent, result.ok).editingId);
    setAddingSection((current) => formsAfterSave({ editingId: null, addingSection: current }, sent, result.ok).addingSection);
    return result;
  }, INITIAL);
  // «Rimuovi» chiede prima, nella finestra dell'app; la conferma rimanda il modulo di quella domanda.
  const removal = useSubmitConfirmation();
  const edited = new Set(editedIds);
  const errorsFor = (key: string) => (state.ok || errorsOf !== key ? undefined : state.fieldErrors);
  // Il numero di ogni domanda, nell'ordine delle sezioni.
  const numbers = new Map(sections.flatMap((section) => questions.filter((q) => q.sectionId === section.id)).map((q, index) => [q.id, index + 1]));

  return (
    <div className="space-y-8">
      {hasResponses ? <p className="text-sm text-muted-foreground">{Q.hasAnswers}</p> : null}
      {state.message ? (
        <p className={cn("text-sm", state.ok ? "text-muted-foreground" : "text-destructive")} role="status">
          {state.message}
        </p>
      ) : null}

      {sections.map((section) => {
        const sectionQuestions = questions.filter((question) => question.sectionId === section.id);
        return (
          <section key={section.id} aria-labelledby={`sezione-${section.id}`} className="space-y-2">
            <h2 id={`sezione-${section.id}`} className="flex flex-wrap items-baseline gap-x-2 text-base font-semibold">
              {section.title}
              <span className="text-xs font-normal text-muted-foreground">{section.area}</span>
            </h2>
            <ul className="divide-y overflow-hidden rounded-xl border bg-card">
              {sectionQuestions.map((question) => {
                const open = openId === question.id;
                const marks = [
                  question.required ? Q.required : null,
                  question.id.startsWith("custom-") ? Q.added : null,
                  edited.has(question.id) ? Q.edited : null,
                  isAddedChoice(question) ? CH.unscored : null,
                  areasMark(question, areas),
                ].filter(Boolean);
                if (editingId === question.id) {
                  return (
                    <li key={question.id} className="p-4">
                      <QuestionForm
                        op="edit"
                        question={question}
                        formAction={formAction}
                        pending={pending}
                        onCancel={() => setEditingId(null)}
                        areas={question.id.startsWith("custom-") ? areas : null}
                        answered={answeredChoices.includes(question.id)}
                        errors={errorsFor(question.id)}
                      />
                    </li>
                  );
                }
                const offNote = question.id.startsWith("custom-") ? areasOffNote(question, areas) : null;
                return (
                  <li key={question.id} data-testid="question-row">
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={`domanda-${question.id}`}
                      onClick={() => setOpenId(open ? null : question.id)}
                      className="flex min-h-11 w-full items-start gap-3 px-4 py-3 text-left text-sm outline-none hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 sm:min-h-12"
                    >
                      <span className="shrink-0 tabular-nums text-muted-foreground">{numbers.get(question.id)}.</span>
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="break-words">{question.label}</span>
                        <span className="text-xs text-muted-foreground">{[kindOf(question), ...marks].join(" · ")}</span>
                      </span>
                      <ChevronRight aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")} />
                    </button>
                    <div id={`domanda-${question.id}`} hidden={!open} className="space-y-3 px-4 pb-4 pl-11 text-sm">
                      {question.description ? <p className="text-muted-foreground">{question.description}</p> : null}
                      {question.answerType === "scale" && question.levels?.length ? (
                        <ol className="space-y-0.5 text-muted-foreground">
                          {question.levels.map((level) => (
                            <li key={level.value}>
                              <span className="font-medium text-foreground">{level.value}</span> · {level.label}
                            </li>
                          ))}
                        </ol>
                      ) : null}
                      {question.answerType === "scale" && question.allowUnsure ? <p className="text-xs text-muted-foreground">{Q.unsure}</p> : null}
                      {isChoiceType(question.answerType) && question.options?.length ? (
                        <ul className="list-inside list-disc text-muted-foreground">
                          {question.options.map((option) => (
                            <li key={option.value}>{option.label}</li>
                          ))}
                          {question.allowOther ? <li>{CH.otherLabel}</li> : null}
                        </ul>
                      ) : null}
                      {question.maxChoices ? <p className="text-xs text-muted-foreground">{CH.maxShort(question.maxChoices)}</p> : null}
                      {offNote ? <p className="text-xs text-muted-foreground">{offNote}</p> : null}
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" variant="outline" className="min-h-11 sm:min-h-8" onClick={() => setEditingId(question.id)}>
                          <Pencil aria-hidden data-icon="inline-start" />
                          {Q.edit}
                        </Button>
                        <form
                          action={formAction}
                          onSubmit={(event) => {
                            removal.ask(event, true);
                          }}
                        >
                          <input type="hidden" name="op" value="remove" />
                          <input type="hidden" name="questionId" value={question.id} />
                          <Button type="submit" variant="ghost" className="min-h-11 sm:min-h-8" disabled={pending}>
                            <Trash2 aria-hidden data-icon="inline-start" />
                            {Q.remove}
                          </Button>
                        </form>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            {addingSection === section.id ? (
              <div className="rounded-xl border border-dashed p-4">
                <QuestionForm op="add" sectionId={section.id} formAction={formAction} pending={pending} onCancel={() => setAddingSection(null)} areas={areas} errors={errorsFor(section.id)} />
              </div>
            ) : (
              <Button type="button" variant="ghost" className="min-h-11 sm:min-h-8" onClick={() => setAddingSection(section.id)} data-testid={`add-question-${section.id}`}>
                <Plus aria-hidden data-icon="inline-start" />
                {Q.add}
              </Button>
            )}
          </section>
        );
      })}

      {removedQuestions.length > 0 ? (
        <div>
          <Fold id="domande-rimosse" title={Q.removed(removedQuestions.length)}>
            <ul className="mb-4 divide-y rounded-xl border">
              {removedQuestions.map((question) => (
                <li key={question.id} className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm text-muted-foreground">
                  <span className="min-w-0 break-words">{question.label}</span>
                  <form action={formAction}>
                    <input type="hidden" name="op" value="restore" />
                    <input type="hidden" name="questionId" value={question.id} />
                    <Button type="submit" variant="outline" className="min-h-11 sm:min-h-8" disabled={pending}>
                      <RotateCcw aria-hidden data-icon="inline-start" />
                      {Q.restore}
                    </Button>
                  </form>
                </li>
              ))}
            </ul>
          </Fold>
        </div>
      ) : null}
      <ConfirmDialog
        open={removal.open}
        onOpenChange={removal.onOpenChange}
        title={ASK.removeQuestionTitle}
        description={ASK.removeQuestionBody}
        confirmLabel={ASK.removeQuestion}
        destructive
        onConfirm={removal.confirm}
      />
    </div>
  );
}

type QuestionType = "scale" | "text" | "single_choice" | "multi_choice";

/** Un errore accanto al suo campo. */
function FieldError({ id, text }: { id: string; text?: string }) {
  return text ? (
    <p id={id} role="alert" className="text-xs text-destructive">
      {text}
    </p>
  ) : null;
}

/**
 * (RB-1, P1) Le opzioni di una domanda a scelta: una riga per opzione, con il suo id nascosto (rinominarla tiene le sue
 * risposte), «Togli» e «Aggiungi un'opzione». (Decisione del titolare, 12/12/2026) Ogni opzione si toglie, anche con
 * risposte inviate: le risposte restano salvate e quella scelta smette di contare (lo dice la nota del modulo).
 */
function OptionsField({ idBase, initial, error }: { idBase: string; initial: ReadonlyArray<{ id: string; label: string }>; error?: string }) {
  const [rows, setRows] = useState(() => (initial.length ? initial.map((row, i) => ({ key: `r${i}`, ...row })) : [{ key: "r0", id: "", label: "" }, { key: "r1", id: "", label: "" }]));
  const [next, setNext] = useState(rows.length);
  const errorId = `${idBase}-opzioni-errore`;
  return (
    <fieldset className="grid gap-2" aria-describedby={[`${idBase}-opzioni-aiuto`, error ? errorId : null].filter(Boolean).join(" ")}>
      <legend className="mb-1 text-sm font-medium">{CH.options}</legend>
      <p id={`${idBase}-opzioni-aiuto`} className="text-xs text-muted-foreground">
        {CH.optionsHint}
      </p>
      {rows.map((row, index) => (
        <div key={row.key} className="flex items-center gap-2">
          <input type="hidden" name="optionId" value={row.id} />
          <Label htmlFor={`${idBase}-opzione-${row.key}`} className="sr-only">
            {CH.option(index + 1)}
          </Label>
          <Input
            id={`${idBase}-opzione-${row.key}`}
            name="optionLabel"
            value={row.label}
            maxLength={CHOICE_OPTION_MAX}
            placeholder={CH.option(index + 1)}
            onChange={(event) => setRows((current) => current.map((r) => (r.key === row.key ? { ...r, label: event.target.value } : r)))}
            aria-invalid={error ? true : undefined}
            className={cn(FIELD, "min-w-0 flex-1")}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 shrink-0 sm:size-8"
            aria-label={CH.removeOption(index + 1)}
            onClick={() => setRows((current) => current.filter((r) => r.key !== row.key))}
          >
            <X aria-hidden />
          </Button>
        </div>
      ))}
      <div>
        <Button
          type="button"
          variant="ghost"
          className="min-h-11 sm:min-h-8"
          disabled={rows.length >= CHOICE_OPTIONS_MAX}
          onClick={() => {
            setRows((current) => [...current, { key: `r${next}`, id: "", label: "" }]);
            setNext((n) => n + 1);
          }}
        >
          <Plus aria-hidden data-icon="inline-start" />
          {CH.addOption}
        </Button>
      </div>
      <FieldError id={errorId} text={error} />
    </fieldset>
  );
}

/**
 * (RB-2, P5) «Solo per alcune aree», solo con le aree accese: le aree dell'elenco da spuntare; nessuna spunta, la vedono
 * tutti. Spente, il campo non c'è e i limiti salvati restano (lo si dice). `areasShown` dice al server che il campo c'era.
 * Ogni cambio passa dal controllo unico dei raggruppamenti, e se renderebbe riconoscibili le scelte di qualcuno il server
 * lo dice accanto al campo. (Revisione della privacy) Una domanda a scelta con risposte (`widenOnly`): le aree si possono
 * solo aggiungere.
 */
function AreasField({ idBase, question, areas, widenOnly = false, error }: { idBase: string; question?: AiReadinessQuestion; areas: QuestionAreasView; widenOnly?: boolean; error?: string }) {
  if (!areas) return null;
  const offNote = question ? areasOffNote(question, areas) : null;
  if (!areas.active) return offNote ? <p className="text-xs text-muted-foreground">{offNote}</p> : null;
  return <AreasChoice idBase={idBase} saved={question?.areaIds ?? []} list={areas.list} widenOnly={widenOnly} error={error} />;
}

/**
 * Le spunte delle aree. Le aree salvate che non sono più nell'elenco le tiene il server (`planQuestionAreas`): correggere
 * il testo non toglie un limite, e una domanda per un'area eliminata non passa a tutti senza volerlo. Il modulo le
 * rimanda anche, nascoste, come prima. «Togli il limite» toglie le spunte e manda il segno esplicito (`AREAS_CLEAR_FIELD`):
 * quando si salva, la vedono tutti.
 *
 * (Revisione della privacy, `widenOnly`: una domanda a scelta con risposte) Le aree si possono solo aggiungere: quelle
 * salvate restano spuntate e spente, e viaggiano nascoste (una casella spenta non si manda); se la vedono tutti, nessuna
 * si spunta. «Togli il limite» c'è anche qui: la vedono tutti, il cambio più largo. Il server lo ricontrolla comunque.
 */
function AreasChoice({ idBase, saved, list, widenOnly = false, error }: { idBase: string; saved: readonly string[]; list: ReadonlyArray<{ id: string; name: string }>; widenOnly?: boolean; error?: string }) {
  const listed = new Set(list.map((area) => area.id));
  const gone = saved.filter((id) => !listed.has(id));
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set(saved.filter((id) => listed.has(id))));
  const [cleared, setCleared] = useState(false);
  const kept = cleared ? [] : gone;
  // Con risposte: le aree salvate dell'elenco restano (spente); per tutti (o dopo «Togli il limite») nessuna si spunta.
  const fixed = widenOnly && !cleared ? saved.filter((id) => listed.has(id)) : [];
  const everyone = widenOnly && (saved.length === 0 || cleared);
  const errorId = `${idBase}-aree-errore`;
  const main = kept.length ? (kept.length === saved.length ? CH.areas.gone : CH.areas.partlyGone) : cleared && checked.size === 0 ? CH.areas.cleared : widenOnly ? null : CH.areas.hint;
  const rule = widenOnly && !cleared ? (saved.length ? CH.areas.widenOnly : CH.areas.everyoneStays) : null;
  return (
    <fieldset className="grid gap-1" aria-describedby={[`${idBase}-aree-aiuto`, error ? errorId : null].filter(Boolean).join(" ")}>
      <input type="hidden" name="areasShown" value="1" />
      {cleared ? <input type="hidden" name={AREAS_CLEAR_FIELD} value="1" /> : null}
      {[...kept, ...fixed].map((id) => (
        <input key={id} type="hidden" name="areaIds" value={id} />
      ))}
      <legend className="mb-1 text-sm font-medium">{CH.areas.legend}</legend>
      <p id={`${idBase}-aree-aiuto`} className="text-xs text-muted-foreground" data-testid="question-areas-hint">
        {[main, rule].filter(Boolean).join(" ")}
      </p>
      <div className="grid gap-x-4 sm:grid-cols-2">
        {list.map((area) => {
          const locked = fixed.includes(area.id);
          return (
            <label key={area.id} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
              <input
                type="checkbox"
                name={locked ? undefined : "areaIds"}
                value={area.id}
                checked={checked.has(area.id)}
                disabled={locked || everyone}
                onChange={(event) => {
                  const on = event.currentTarget.checked;
                  setChecked((current) => {
                    const next = new Set(current);
                    if (on) next.add(area.id);
                    else next.delete(area.id);
                    return next;
                  });
                }}
                className="size-4 shrink-0"
              />
              <span className="min-w-0 break-words">{area.name}</span>
            </label>
          );
        })}
      </div>
      {kept.length || fixed.length ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 sm:min-h-8"
            onClick={() => {
              setCleared(true);
              setChecked(new Set());
            }}
          >
            {CH.areas.clear}
          </Button>
        </div>
      ) : null}
      <FieldError id={errorId} text={error} />
    </fieldset>
  );
}

/**
 * Il modulo di una domanda: modificarne una («edit») o aggiungerne una a una sezione («add»). Ogni campo ha la sua
 * etichetta. (RB-1) Per le domande a scelta: il tipo (singola o multipla), le opzioni, «Altro» e il massimo; «Risposta
 * obbligatoria» anche all'aggiunta. (RB-2) Per le domande aggiunte a scelta o a risposta libera: le aree. (Decisione del
 * titolare, 12/12/2026: «più lasco») Con una risposta inviata (`answered`) si cambia tutto, e una nota dice che cosa
 * succede alle risposte; solo una scelta multipla non torna singola (la voce del menu è spenta, e il server lo
 * ricontrolla). Esportato per i test, che lo rendono da solo.
 */
export function QuestionForm({
  op,
  question,
  sectionId,
  formAction,
  pending,
  onCancel,
  areas,
  answered = false,
  errors,
}: {
  op: "edit" | "add";
  question?: AiReadinessQuestion;
  sectionId?: string;
  formAction: (formData: FormData) => void;
  pending: boolean;
  onCancel: () => void;
  areas: QuestionAreasView;
  answered?: boolean;
  errors?: Record<string, string>;
}) {
  const id = useId();
  const [type, setType] = useState<QuestionType>(question?.answerType ?? "scale");
  const addedChoice = op === "edit" ? Boolean(question && isAddedChoice(question)) : isChoiceType(type);
  const showLevels = op === "edit" ? question?.answerType === "scale" : type === "scale";
  const withAnswers = addedChoice && answered;
  // Con risposte una scelta multipla non torna singola: una risposta con più scelte non entrerebbe.
  const singleOff = withAnswers && question?.answerType === "multi_choice";
  const showAreas = (op === "add" || Boolean(question?.id.startsWith("custom-"))) && canLimitByArea(op === "add" ? type : question?.answerType);
  return (
    <form
      onSubmit={(event) => {
        // Il salvataggio parte a mano: React non svuota il modulo, e un errore lascia quello che si è scritto.
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => formAction(data));
      }}
      className="space-y-3"
    >
      <input type="hidden" name="op" value={op} />
      {question ? <input type="hidden" name="questionId" value={question.id} /> : null}
      {sectionId ? <input type="hidden" name="sectionId" value={sectionId} /> : null}
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-testo`}>{Q.label}</Label>
        <Textarea id={`${id}-testo`} name="label" defaultValue={question?.label ?? ""} placeholder={op === "add" ? Q.newPlaceholder : undefined} required rows={2} maxLength={QUESTION_LABEL_MAX} className="text-base sm:text-sm" />
        <FieldError id={`${id}-testo-errore`} text={errors?.label} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-aiuto`}>{Q.help}</Label>
        <Input id={`${id}-aiuto`} name="description" defaultValue={question?.description ?? ""} maxLength={QUESTION_HELP_MAX} className={FIELD} />
        <FieldError id={`${id}-aiuto-errore`} text={errors?.description} />
      </div>
      {op === "add" ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-tipo`}>{Q.type}</Label>
          <select id={`${id}-tipo`} name="answerType" value={type} onChange={(event) => setType(event.target.value as QuestionType)} className={SELECT}>
            <option value="scale">{Q.typeScale}</option>
            <option value="text">{Q.typeText}</option>
            <option value="single_choice">{CH.typeSingle}</option>
            <option value="multi_choice">{CH.typeMulti}</option>
          </select>
        </div>
      ) : addedChoice ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-tipo`}>{Q.type}</Label>
          <select
            id={`${id}-tipo`}
            name="answerType"
            value={type}
            onChange={(event) => setType(event.target.value as QuestionType)}
            aria-describedby={withAnswers ? `${id}-risposte` : undefined}
            className={SELECT}
          >
            <option value="single_choice" disabled={singleOff}>
              {CH.typeSingle}
            </option>
            <option value="multi_choice">{CH.typeMulti}</option>
          </select>
          {withAnswers ? (
            <p id={`${id}-risposte`} className="text-xs text-muted-foreground" data-testid="question-answered-note">
              {CH.answered(type === "multi_choice")}
            </p>
          ) : null}
          <FieldError id={`${id}-tipo-errore`} text={errors?.answerType} />
        </div>
      ) : null}
      {addedChoice ? (
        <>
          <OptionsField idBase={id} initial={(question?.options ?? []).map((option) => ({ id: option.value, label: option.label }))} error={errors?.options} />
          <div className="grid gap-1">
            <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
              <input type="checkbox" name="allowOther" defaultChecked={question?.allowOther} aria-describedby={`${id}-altro-aiuto`} className="size-4" />
              {CH.other}
            </label>
            <p id={`${id}-altro-aiuto`} className="text-xs text-muted-foreground">
              {CH.otherHint}
            </p>
          </div>
          {type === "multi_choice" ? (
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-massimo`}>{CH.max}</Label>
              <Input
                id={`${id}-massimo`}
                name="maxChoices"
                type="number"
                inputMode="numeric"
                min={1}
                max={CHOICE_OPTIONS_MAX + 1}
                defaultValue={question?.maxChoices ?? ""}
                aria-describedby={`${id}-massimo-aiuto`}
                aria-invalid={errors?.maxChoices ? true : undefined}
                className={cn(FIELD, "w-32")}
              />
              <p id={`${id}-massimo-aiuto`} className="text-xs text-muted-foreground">
                {CH.maxHint}
              </p>
              <FieldError id={`${id}-massimo-errore`} text={errors?.maxChoices} />
            </div>
          ) : null}
        </>
      ) : null}
      {showLevels ? (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{op === "add" ? Q.levelsNew : Q.levels}</legend>
          {[1, 2, 3, 4, 5].map((value) => (
            <div key={value} className="grid gap-1 sm:grid-cols-[6rem_minmax(0,1fr)] sm:items-center">
              <Label htmlFor={`${id}-livello-${value}`} className="text-muted-foreground">
                {Q.level(value)}
              </Label>
              <Input id={`${id}-livello-${value}`} name={`level${value}`} defaultValue={question?.levels?.find((l) => l.value === value)?.label ?? ""} className={FIELD} />
            </div>
          ))}
          <p className="text-xs text-muted-foreground">{Q.unsure}</p>
          <FieldError id={`${id}-livelli-errore`} text={errors?.level1} />
        </fieldset>
      ) : null}
      {op === "edit" || addedChoice ? (
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
          <input type="checkbox" name="required" defaultChecked={question?.required} className="size-4" />
          {Q.requiredField}
        </label>
      ) : null}
      {showAreas ? <AreasField idBase={id} question={question} areas={areas} widenOnly={withAnswers} error={errors?.areaIds} /> : <FieldError id={`${id}-aree-errore`} text={errors?.areaIds} />}
      <div className="flex gap-2">
        <Button type="submit" variant="outline" className="min-h-11 sm:min-h-8" disabled={pending}>
          {op === "add" ? Q.addSubmit : Q.save}
        </Button>
        <Button type="button" variant="ghost" className="min-h-11 sm:min-h-8" onClick={onCancel}>
          {Q.cancel}
        </Button>
      </div>
    </form>
  );
}
