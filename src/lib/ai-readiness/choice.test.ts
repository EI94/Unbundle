import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { AI_READINESS_SYSTEM_TEMPLATE } from "./default-template.ts";
import {
  CHOICE_OTHER,
  choiceAnswerCounts,
  choiceLocks,
  choiceResults,
  choiceScopesOf,
  filterTemplateForArea,
  isAddedChoice,
  isScoredQuestion,
  optionRowsFrom,
  planChoice,
  planQuestionAreas,
  questionAreasLabel,
  questionVisibleTo,
  readChoiceAnswer,
  respondentAreaId,
  sameAreaIds,
  startAreaOf,
  storedChoiceOptions,
  type ChoiceAnswerCounts,
} from "./choice.ts";
import { AREA_ERRORS, AREA_TRANSVERSAL, areaChoice, blockedMoveChoices, blockedMoves, normalizeAreaName, regroupingReveals, respondentMoveCheck, type ChoiceScope, type MovePerson, type ReadinessAreasConfig } from "./areas.ts";
import { CHOICE_QUESTIONS_KEY, applyTemplateOverrides, templateOverridesFromScoringConfig, templateOverridesStorage, type AiReadinessCustomQuestion } from "./template-scope.ts";
import { scoreResponse } from "./scoring.ts";
import { draftPrefillFromResponse, normalizeDraftPayload } from "./draft.ts";
import { validateSurveyPayload } from "./form-validation.ts";
import { buildAiReadinessExcelBuffer, buildAiReadinessPdfBuffer, type AiReadinessExportPayload } from "./export.ts";
import { buildQuestionDocPdf, buildQuestionDocXlsx } from "./question-doc.ts";
import { READINESS_TEXT } from "./dashboard-text.ts";
import { SURVEY_TEXT } from "../public/survey.ts";
import type { AiReadinessAnswer, AiReadinessQuestion } from "./types.ts";

// (RB-1, RB-2, docs/ai-readiness/AREE-PREDEFINITE.md §8 Parte B) Le domande a scelta aggiunte e le domande per alcune
// aree: le regole pure (P1-P7). Nomi di aree e opzioni inventati; nessun nome di cliente.

const CH = READINESS_TEXT.questions.choices;
const cfg = (names: readonly string[], more: Partial<ReadinessAreasConfig> = {}): ReadinessAreasConfig => ({
  enabled: true,
  allowOther: false,
  list: names.map((name, i) => ({ id: `area${String(i).padStart(4, "0")}`, name })),
  transversal: [],
  ...more,
});
const AREAS = cfg(["Vendite", "Finanza", "Logistica"]);
const [VENDITE, FINANZA, LOGISTICA] = AREAS.list.map((a) => a.id);

const crm: AiReadinessCustomQuestion = {
  id: "custom-crm00001",
  sectionId: "adoption-usage",
  label: "Quale strumento usi per i clienti?",
  answerType: "single_choice",
  options: [
    { id: "optcrm000001", label: "Foglio di calcolo" },
    { id: "optcrm000002", label: "Gestionale" },
    { id: "optcrm000003", label: "Nessuno" },
  ],
  allowOther: true,
  areaIds: [VENDITE],
};
const tools: AiReadinessCustomQuestion = {
  id: "custom-tools001",
  sectionId: "adoption-usage",
  label: "Quali strumenti AI hai provato?",
  answerType: "multi_choice",
  required: true,
  options: [
    { id: "opttool00001", label: "Assistente di scrittura" },
    { id: "opttool00002", label: "Traduttore" },
    { id: "opttool00003", label: "Riassunti" },
  ],
  maxChoices: 2,
};
// Come le salva l'editor: le scelte a parte, in `choiceQuestions`.
const overrides = templateOverridesFromScoringConfig(templateOverridesStorage({ removed: [], edited: {}, added: [], choices: [crm, tools] }));
const template = applyTemplateOverrides(AI_READINESS_SYSTEM_TEMPLATE, overrides);
const Qcrm = template.questions.find((q) => q.id === crm.id)!;
const Qtools = template.questions.find((q) => q.id === tools.id)!;
const answer = (q: AiReadinessQuestion, value: AiReadinessAnswer["value"], other?: string): AiReadinessAnswer => ({
  questionId: q.id,
  value,
  ...(other ? { other } : {}),
  answerType: q.answerType,
  sectionId: q.sectionId,
  pillarId: q.pillarId,
  answeredAt: "2026-12-11T10:00:00.000Z",
});

test("(RB-1, P2) an added choice question is outside every score; «obbligatoria» as saved; options keep their ids", () => {
  assert.deepEqual(
    { type: Qcrm.answerType, unscored: Qcrm.unscored, required: Qcrm.required, allowOther: Qcrm.allowOther, areaIds: Qcrm.areaIds, options: Qcrm.options },
    { type: "single_choice", unscored: true, required: false, allowOther: true, areaIds: [VENDITE], options: crm.options!.map((o) => ({ value: o.id, label: o.label })) },
  );
  assert.deepEqual([Qtools.answerType, Qtools.required, Qtools.maxChoices], ["multi_choice", true, 2]);
  assert.equal(isAddedChoice(Qcrm) && isAddedChoice(Qtools), true);
  // Le scelte del modello di base restano nel punteggio.
  const base = AI_READINESS_SYSTEM_TEMPLATE.questions.find((q) => q.answerType === "single_choice")!;
  assert.equal(isAddedChoice(base), false);
  assert.equal(isScoredQuestion(base), true);
  assert.equal(isScoredQuestion(Qcrm), false);
  // Salvata male (meno di due opzioni valide): si salta, come una domanda senza testo.
  const broken = applyTemplateOverrides(AI_READINESS_SYSTEM_TEMPLATE, { added: [{ ...crm, id: "custom-rotta001", options: [{ id: "BAD", label: "x" }, { id: "optok0000001", label: "Una" }] }] });
  assert.ok(!broken.questions.some((q) => q.id === "custom-rotta001"));
  // Il massimo fuori misura non vale; le aree strane si scartano.
  const odd = applyTemplateOverrides(AI_READINESS_SYSTEM_TEMPLATE, { added: [{ ...tools, id: "custom-strana01", maxChoices: 9, areaIds: ["no", LOGISTICA, LOGISTICA] }] });
  const q = odd.questions.find((x) => x.id === "custom-strana01")!;
  assert.deepEqual([q.maxChoices, q.areaIds], [undefined, [LOGISTICA]]);
  // (RB-2) Anche una scala o una risposta libera aggiunta può valere per alcune aree.
  const scale = applyTemplateOverrides(AI_READINESS_SYSTEM_TEMPLATE, { added: [{ id: "custom-scala001", sectionId: "adoption-usage", label: "Quanto ti serve?", answerType: "scale", areaIds: [FINANZA] }] });
  assert.deepEqual(scale.questions.find((x) => x.id === "custom-scala001")?.areaIds, [FINANZA]);
});

test("(RB-1) stored apart: the choice questions live in `choiceQuestions`, where the code before them never reads them as scales", () => {
  const scale: AiReadinessCustomQuestion = { id: "custom-scala001", sectionId: "adoption-usage", label: "Quanto ti serve?", answerType: "scale" };
  const stored = templateOverridesStorage({ removed: ["tech-support"], edited: {}, added: [scale, crm], choices: [tools] });
  assert.deepEqual(Object.keys(stored), ["templateOverrides", CHOICE_QUESTIONS_KEY]);
  assert.deepEqual((stored.templateOverrides as { added: AiReadinessCustomQuestion[] }).added.map((q) => q.id), [scale.id], "fra le aggiunte solo scale e libere");
  assert.deepEqual((stored[CHOICE_QUESTIONS_KEY] as AiReadinessCustomQuestion[]).map((q) => q.id), [crm.id, tools.id]);
  // Il codice di prima legge solo `templateOverrides.added`, e ogni domanda che non è libera come una scala: nessuna scelta.
  const before = (stored.templateOverrides as { added: AiReadinessCustomQuestion[] }).added;
  assert.ok(before.every((q) => q.answerType === "scale" || q.answerType === "text"));
  // Rilette, tornano tutte; senza `choices` la loro chiave non si scrive (resta quella salvata).
  const read = templateOverridesFromScoringConfig(stored);
  assert.deepEqual([read.added?.map((q) => q.id), read.choices?.map((q) => q.id)], [[scale.id], [crm.id, tools.id]]);
  assert.equal(CHOICE_QUESTIONS_KEY in templateOverridesStorage({ removed: [], edited: {}, added: [scale] }), false);
  assert.deepEqual(templateOverridesFromScoringConfig({ [CHOICE_QUESTIONS_KEY]: [tools] }).choices?.map((q) => q.id), [tools.id], "anche senza le altre modifiche");
});

test("(P2) the readiness score, the sections and the confidence ignore the added choice questions", () => {
  const scales = template.questions.filter((q) => q.answerType === "scale").map((q) => answer(q, 3));
  const without = scoreResponse({ template: AI_READINESS_SYSTEM_TEMPLATE, answers: scales });
  const withChoices = scoreResponse({ template, answers: [...scales, answer(Qcrm, "optcrm000001"), answer(Qtools, ["opttool00001"])] });
  assert.deepEqual(withChoices, without, "stessi punteggi, stessa affidabilità, stesso numero di domande a punteggio");
  const unanswered = scoreResponse({ template, answers: scales });
  assert.equal(unanswered.totalScoredQuestions, without.totalScoredQuestions, "una scelta senza risposta non abbassa l'affidabilità");
});

test("(P1) options: 2-20, at most 120 characters, no duplicates without case, stable ids; a rename keeps the id", () => {
  const none: ChoiceAnswerCounts = { total: 0, byOption: new Map(), other: 0 };
  let n = 0;
  const newId = () => `nuova${String(++n).padStart(7, "0")}`;
  const plan = (rows: Array<{ id?: string; label: string }>, more: Partial<Parameters<typeof planChoice>[0]> = {}) =>
    planChoice({ existing: null, input: { type: "single_choice", rows: rows.map((r) => ({ id: r.id ?? "", label: r.label })), allowOther: false, maxChoices: "" }, answers: none, threshold: 5, newId, ...more });
  assert.deepEqual(plan([{ label: "Una" }]), { ok: false, error: CH.errors.tooFew(2), field: "options" });
  assert.deepEqual(plan([{ label: "Una" }, { label: "  " }]), { ok: false, error: "Scrivi almeno 2 opzioni.", field: "options" }, "le righe vuote nuove non contano");
  assert.deepEqual(plan(Array.from({ length: 21 }, (_, i) => ({ label: `Opzione ${i}` }))), { ok: false, error: "Al massimo 20 opzioni.", field: "options" });
  assert.equal(plan(Array.from({ length: 20 }, (_, i) => ({ label: `Opzione ${i}` }))).ok, true, "venti vanno");
  assert.deepEqual(plan([{ label: "x".repeat(121) }, { label: "B" }]), { ok: false, error: "Al massimo 120 caratteri per opzione.", field: "options" });
  assert.deepEqual(plan([{ label: "Gestionale" }, { label: "  GESTIONALE " }]), { ok: false, error: "«GESTIONALE» c'è già (maiuscole e minuscole non contano).", field: "options" });
  const made = plan([{ label: " Foglio   di calcolo " }, { label: "Gestionale" }]);
  assert.ok(made.ok);
  if (!made.ok) return;
  assert.deepEqual(made.options.map((o) => o.label), ["Foglio di calcolo", "Gestionale"]);
  assert.ok(made.options.every((o) => /^[a-z0-9]{6,32}$/.test(o.id)), "id fissi, minuscole e cifre");
  // Modifica: la riga con l'id di prima lo tiene (rinominare tiene le risposte); un id inventato non vale.
  const existing = { type: "single_choice" as const, options: made.options, allowOther: false };
  const renamed = plan([{ id: made.options[0].id, label: "Excel o simili" }, { id: "inventato123", label: "Altro gestionale" }, { id: made.options[1].id, label: "Gestionale" }], { existing });
  assert.ok(renamed.ok);
  if (!renamed.ok) return;
  assert.equal(renamed.options[0].id, made.options[0].id);
  assert.equal(renamed.options[0].label, "Excel o simili");
  assert.notEqual(renamed.options[1].id, "inventato123");
  assert.deepEqual(plan([{ id: made.options[0].id, label: "" }, { id: made.options[1].id, label: "Gestionale" }, { label: "Terza" }], { existing }), { ok: false, error: CH.errors.empty, field: "options" }, "un'opzione che c'era, svuotata: si scrive o si toglie");
  // Il massimo: solo per la multipla, da 1 al numero delle scelte (con «Altro»).
  const multi = (max: string, allowOther = false) => planChoice({ existing: null, input: { type: "multi_choice", rows: optionRowsFrom(["", "", ""], ["A", "B", "C"]), allowOther, maxChoices: max }, answers: none, threshold: 5, newId });
  assert.deepEqual(multi("4"), { ok: false, error: "«Al massimo» va da 1 a 3.", field: "maxChoices" });
  assert.equal((multi("4", true) as { maxChoices?: number }).maxChoices, 4, "con «Altro» le scelte sono 4");
  assert.deepEqual(multi("0"), { ok: false, error: "«Al massimo» va da 1 a 3.", field: "maxChoices" });
  assert.deepEqual(multi("2,5"), { ok: false, error: "«Al massimo» va da 1 a 3.", field: "maxChoices" });
  assert.equal("maxChoices" in (multi("") as object), false, "vuoto: nessun limite");
  assert.equal("maxChoices" in (planChoice({ existing: null, input: { type: "single_choice", rows: optionRowsFrom([], ["A", "B"]), allowOther: false, maxChoices: "1" }, answers: none, threshold: 5 }) as object), false, "la singola non ha massimo");
});

test("(P1) with answers: the type stays; a chosen option or «Altro» stays (say what to do instead); below the threshold no option leaves", () => {
  const options = storedChoiceOptions(crm.options);
  const existing = { type: "single_choice" as const, options, allowOther: true };
  const rows = (keep: string[]) => options.filter((o) => keep.includes(o.id)).map((o) => ({ id: o.id, label: o.label }));
  const counts = (total: number, by: Record<string, number>, other = 0): ChoiceAnswerCounts => ({ total, byOption: new Map(Object.entries(by)), other });
  const plan = (keep: string[], answers: ChoiceAnswerCounts, more: { type?: "single_choice" | "multi_choice"; allowOther?: boolean } = {}) =>
    planChoice({ existing, input: { type: more.type ?? "single_choice", rows: rows(keep), allowOther: more.allowOther ?? true, maxChoices: "" }, answers, threshold: 5 });
  const [a, b, c] = options.map((o) => o.id);
  // Senza risposte si cambia tutto.
  assert.equal(plan([a, b], counts(0, {}), { type: "multi_choice", allowOther: false }).ok, true);
  // Con risposte il tipo resta.
  assert.deepEqual(plan([a, b, c], counts(1, { [a]: 1 }), { type: "multi_choice" }), { ok: false, error: CH.errors.typeLocked, field: "answerType" });
  // Dalla soglia: si toglie un'opzione mai scelta; una scelta no, con che cosa fare invece.
  const six = counts(6, { [a]: 4, [b]: 2 }, 0);
  assert.equal(plan([a, b], six).ok, true, "«Nessuno», mai scelta, si toglie");
  assert.deepEqual(plan([a, c], six), { ok: false, error: CH.errors.optionLocked("Gestionale"), field: "options" });
  assert.equal(CH.errors.optionLocked("Gestionale"), "«Gestionale» ha già delle risposte e resta: si può rinominare. Per toglierla si può aggiungere una domanda nuova al posto di questa.");
  assert.equal(plan([a, b, c], six, { allowOther: false }).ok, true, "«Altro» mai scelto si toglie");
  assert.deepEqual(plan([a, b, c], counts(6, { [a]: 5 }, 1), { allowOther: false }), { ok: false, error: CH.errors.otherLocked, field: "allowOther" });
  // Sotto la soglia nessuna opzione si toglie, nemmeno quella mai scelta: il rifiuto non dice quale è stata scelta.
  const two = counts(2, { [a]: 2 });
  assert.deepEqual(plan([a, b], two), { ok: false, error: CH.errors.optionsLocked, field: "options" });
  assert.deepEqual(plan([a, b, c], two, { allowOther: false }), { ok: false, error: CH.errors.optionsLocked, field: "allowOther" });
  assert.equal(plan([a, b, c], two).ok, true, "rinominare e lasciare tutto si può");
  // Le stesse regole per il modulo (le righe spente): sotto la soglia tutte, dalla soglia le scelte.
  const view = { value: "" };
  void view;
  assert.deepEqual(choiceLocks(two, 5, options.map((o) => ({ value: o.id })), true), { typeLocked: true, locked: [a, b, c, CHOICE_OTHER] });
  assert.deepEqual(choiceLocks(six, 5, options.map((o) => ({ value: o.id })), true), { typeLocked: true, locked: [a, b] });
  assert.deepEqual(choiceLocks(counts(0, {}), 5, options.map((o) => ({ value: o.id })), true), { typeLocked: false, locked: [] });
});

test("(RB-1) answers: only the question's options, at most N, «Altro» with its text; the draft keeps what is valid", () => {
  const strict = (q: AiReadinessQuestion, raw: unknown, other?: unknown) => readChoiceAnswer(q, raw, other, true);
  assert.deepEqual(strict(Qcrm, "optcrm000002"), { ok: true, answer: { value: "optcrm000002" } });
  assert.deepEqual(strict(Qcrm, ["optcrm000002", "optcrm000001"]), { ok: false, error: "invalid" }, "singola: una scelta");
  assert.deepEqual(strict(Qcrm, "inventata"), { ok: false, error: "invalid" });
  assert.deepEqual(strict(Qcrm, CHOICE_OTHER, "  "), { ok: false, error: "otherMissing" });
  assert.deepEqual(strict(Qcrm, CHOICE_OTHER, "  Un   CRM fatto in casa "), { ok: true, answer: { value: CHOICE_OTHER, other: "Un CRM fatto in casa" } });
  assert.deepEqual(strict(Qcrm, "optcrm000001", "testo senza Altro"), { ok: true, answer: { value: "optcrm000001" } }, "il testo vale solo con «Altro» scelto");
  assert.deepEqual(strict(Qtools, ["opttool00003", "opttool00001"]), { ok: true, answer: { value: ["opttool00001", "opttool00003"] } }, "nell'ordine della domanda");
  assert.deepEqual(strict(Qtools, ["opttool00001", "opttool00002", "opttool00003"]), { ok: false, error: "tooMany" });
  assert.deepEqual(strict(Qtools, CHOICE_OTHER), { ok: false, error: "invalid" }, "«Altro» non c'è");
  assert.deepEqual(strict(Qtools, []), { ok: true, answer: null });
  // La bozza: si tiene quello che vale.
  assert.deepEqual(readChoiceAnswer(Qtools, ["opttool00001", "x", "opttool00002", "opttool00003"], undefined, false), { ok: true, answer: { value: ["opttool00001", "opttool00002"] } });
  assert.deepEqual(readChoiceAnswer(Qcrm, CHOICE_OTHER, "", false), { ok: true, answer: { value: CHOICE_OTHER } }, "«Altro» senza testo resta scelto");
  // La bozza sul server e di ritorno nel modulo.
  const normalized = normalizeDraftPayload(template, { answers: { [Qcrm.id]: CHOICE_OTHER, [Qtools.id]: ["opttool00002", "opttool00001"] }, other: { [Qcrm.id]: "Un CRM fatto in casa" }, consents: {}, useCase: {} });
  const byId = new Map(normalized.answers.map((a) => [a.questionId, a]));
  assert.deepEqual([byId.get(Qcrm.id)?.value, byId.get(Qcrm.id)?.other, byId.get(Qtools.id)?.value], [CHOICE_OTHER, "Un CRM fatto in casa", ["opttool00001", "opttool00002"]]);
  const prefill = draftPrefillFromResponse({ answers: normalized.answers, metadata: {} });
  assert.deepEqual([prefill.answers[Qcrm.id], prefill.other?.[Qcrm.id], prefill.answers[Qtools.id]], [CHOICE_OTHER, "Un CRM fatto in casa", ["opttool00001", "opttool00002"]]);
  // Chi risponde: obbligatoria, troppe scelte, «Altro» senza testo, con le parole del questionario.
  const only = { ...template, questions: [Qcrm, Qtools] };
  const errors = (answers: Record<string, string | string[]>, other: Record<string, string> = {}) =>
    validateSurveyPayload({ template: only, payload: { answers, other, consents: { privacyAccepted: true, benchmarkConsent: false, marketingConsent: false }, useCase: {} }, anonymousMode: true });
  assert.deepEqual(errors({}), { [`question__${Qtools.id}`]: SURVEY_TEXT.form.chooseMany }, "la multipla è obbligatoria, la singola no");
  assert.deepEqual(errors({ [Qtools.id]: ["opttool00001", "opttool00002", "opttool00003"], [Qcrm.id]: CHOICE_OTHER }), {
    [`question__${Qtools.id}`]: "Al massimo 2 scelte: togline qualcuna.",
    [`question__${Qcrm.id}`]: "Scrivi la tua risposta in «Altro», oppure togli la scelta.",
  });
  assert.deepEqual(errors({ [Qtools.id]: "opttool00001", [Qcrm.id]: CHOICE_OTHER }, { [Qcrm.id]: "Fatto in casa" }), {}, "una scelta sola arriva come testo");
});

test("(RB-2, P5) who sees a question limited to areas: those in one of its areas when they start; never «Trasversale» or «Da abbinare»; areas off, everyone", () => {
  assert.equal(questionVisibleTo(Qcrm, VENDITE, AREAS), true);
  assert.equal(questionVisibleTo(Qcrm, FINANZA, AREAS), false);
  assert.equal(questionVisibleTo(Qcrm, null, AREAS), false, "«Trasversale» e «Da abbinare» no");
  assert.equal(questionVisibleTo(Qcrm, null, { ...AREAS, enabled: false }), true, "spente: tutti");
  assert.equal(questionVisibleTo(Qtools, null, AREAS), true, "senza limiti: tutti");
  // L'area di quando ha cominciato, se c'è; se no quella di adesso.
  assert.equal(startAreaOf(null), undefined);
  assert.equal(startAreaOf({ sectionIds: ["a"] }), undefined);
  assert.equal(startAreaOf({ areaAtStart: null }), null);
  assert.equal(startAreaOf({ areaAtStart: VENDITE }), VENDITE);
  assert.equal(respondentAreaId({ questionScope: null, unit: " vendite ", areas: AREAS }), VENDITE);
  assert.equal(respondentAreaId({ questionScope: null, unit: "Ufficio", areas: AREAS }), null, "da abbinare");
  assert.equal(respondentAreaId({ questionScope: { areaAtStart: VENDITE }, unit: "Finanza", areas: AREAS }), VENDITE, "spostata dopo l'inizio: le sue domande restano");
  assert.equal(respondentAreaId({ questionScope: { areaAtStart: null }, unit: "Vendite", areas: AREAS }), null);
  // Il questionario: la domanda per Vendite solo a Vendite; una sezione rimasta vuota esce.
  const onlyLimited = { ...template, questions: template.questions.filter((q) => q.sectionId !== "adoption-usage" || q.id === Qcrm.id) };
  const finance = filterTemplateForArea(onlyLimited, FINANZA, AREAS);
  assert.ok(!finance.questions.some((q) => q.id === Qcrm.id));
  assert.ok(!finance.sections.some((s) => s.id === "adoption-usage"), "la sezione senza domande esce");
  assert.ok(finance.sections.length === onlyLimited.sections.length - 1);
  assert.ok(filterTemplateForArea(onlyLimited, VENDITE, AREAS).questions.some((q) => q.id === Qcrm.id));
  assert.equal(filterTemplateForArea(template, FINANZA, { ...AREAS, enabled: false }), template, "spente: lo stesso questionario");
  // Le aree dal modulo: solo dell'elenco, nel suo ordine; senza il campo restano quelle salvate.
  assert.deepEqual(planQuestionAreas([VENDITE], [LOGISTICA, "inventata", VENDITE], AREAS), [VENDITE, LOGISTICA]);
  assert.deepEqual(planQuestionAreas([VENDITE, "area9999"], null, AREAS), [VENDITE, "area9999"]);
  assert.deepEqual(planQuestionAreas([VENDITE], [], AREAS), [], "nessuna spunta: tutti");
  assert.equal(sameAreaIds([VENDITE, FINANZA], [FINANZA, VENDITE]), true);
  assert.equal(sameAreaIds([VENDITE], undefined), false);
  assert.equal(questionAreasLabel([VENDITE, LOGISTICA], AREAS), "solo per Vendite, Logistica");
  assert.equal(questionAreasLabel(["area9999"], AREAS), "per nessuna area dell'elenco", "un'area eliminata non comprende più nessuno");
  assert.equal(questionAreasLabel([VENDITE], { ...AREAS, enabled: false }), null);
});

/** Persone con le risposte inviate: l'area di adesso e le risposte. */
function people(spec: Array<[string | null, number, AiReadinessAnswer[]]>) {
  return spec.flatMap(([unit, n, answers]) => Array.from({ length: n }, () => ({ unit, answers })));
}

test("(P3, P4) counts per option with the percentage, only from the threshold; below, only how many answered; «Altro» only as a count", () => {
  const all = people([
    ["Vendite", 3, [answer(Qcrm, "optcrm000001"), answer(Qtools, ["opttool00001", "opttool00002"])]],
    ["vendite", 1, [answer(Qcrm, "optcrm000002"), answer(Qtools, ["opttool00001"])]],
    ["Vendite", 1, [answer(Qcrm, CHOICE_OTHER, "Uno strumento segreto"), answer(Qtools, ["opttool00003"])]],
    ["Finanza", 2, [answer(Qcrm, "optcrm000003"), answer(Qtools, ["opttool00002"])]],
    [null, 1, [answer(Qtools, [])]],
  ]);
  const results = choiceResults({ questions: template.questions, people: all, areas: AREAS, threshold: 5 });
  assert.deepEqual(results.map((r) => r.id), [Qcrm.id, Qtools.id], "solo le scelte aggiunte, nell'ordine");
  const [first, second] = results;
  // CRM, solo per Vendite: le 5 persone di Vendite (le 2 di Finanza non contano: la domanda non è loro).
  assert.deepEqual(
    { answered: first.answered, visible: first.visible, limited: first.limited, areas: first.areas, multiple: first.multiple },
    { answered: 5, visible: true, limited: true, areas: ["Vendite"], multiple: false },
  );
  assert.deepEqual(first.options?.map((o) => [o.label, o.count, o.percent]), [["Foglio di calcolo", 3, 60], ["Gestionale", 1, 20], ["Nessuno", 0, 0]]);
  assert.deepEqual(first.other, { count: 1, percent: 20 });
  assert.ok(!JSON.stringify(results).includes("segreto"), "mai i testi di «Altro»");
  // Strumenti, per tutti: 7 persone che hanno scelto qualcosa (chi non ha scelto niente non conta); la somma passa 100.
  assert.deepEqual([second.answered, second.limited, second.other], [7, false, null]);
  assert.deepEqual(second.options?.map((o) => [o.count, o.percent]), [[4, 57], [5, 71], [1, 14]]);
  // Sotto la soglia: solo quante persone, mai i conteggi.
  const few = choiceResults({ questions: template.questions, people: all.slice(0, 4), areas: AREAS, threshold: 5 })[0];
  assert.deepEqual([few.answered, few.visible, few.options, few.other], [4, false, null, null]);
  // Aree spente: il limite non vale, contano tutti.
  assert.equal(choiceResults({ questions: template.questions, people: all, areas: { ...AREAS, enabled: false }, threshold: 5 })[0].answered, 7);
  // Le risposte per le regole del modulo: in tutte le aree.
  const counts = choiceAnswerCounts(Qcrm, all.map((p) => ({ answers: p.answers })));
  assert.deepEqual([counts.total, counts.byOption.get("optcrm000001"), counts.other], [7, 3, 1]);
});

// ── P6: i conteggi di una domanda a scelta sono un gruppo del controllo unico ───────────────────────────────────────

const many = (prefix: string, unit: string | null, n: number, choices: string[] = [], answered = true): MovePerson[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, unit, answered, ...(choices.length ? { choices } : {}) }));
const crmScope: ChoiceScope = { id: Qcrm.id, areaIds: [VENDITE] };
const openScope: ChoiceScope = { id: Qtools.id, areaIds: [] };

test("(P6) a regrouping that would reveal someone's choice through a before/after difference is refused, like the area scores", () => {
  // Vendite 3 risposte (sotto la soglia: il suo punteggio non si vede mai); la domanda per Vendite e Finanza 6 risposte.
  const both: ChoiceScope = { id: Qcrm.id, areaIds: [VENDITE, FINANZA] };
  const group = [...many("v", "Vendite", 3, [Qcrm.id]), ...many("f", "Finanza", 3, [Qcrm.id]), ...many("l", "Logistica", 2)];
  const check = (id: string, toUnit: string | null, questions: ChoiceScope[] = [both]) => respondentMoveCheck({ people: group, respondentId: id, toUnit, config: AREAS, threshold: 5, questions });
  assert.deepEqual(check("v0", "Logistica"), { ok: false, reason: "reveals", question: Qcrm.id }, "6 → 5: le scelte di chi esce");
  assert.deepEqual(check("v0", "Logistica", []), { ok: true }, "senza la domanda nessuna area si vede: andrebbe");
  assert.deepEqual(check("v0", "Finanza"), { ok: true }, "resta nelle aree della domanda");
  assert.deepEqual(check("l0", "Vendite"), { ok: true }, "chi non ha risposto alla domanda non la cambia");
  assert.deepEqual(check("v0", null), { ok: false, reason: "reveals", question: Qcrm.id }, "anche verso «Trasversale»");
  // Una domanda per tutti non cambia mai con le aree.
  assert.deepEqual(respondentMoveCheck({ people: many("x", "Vendite", 7, [Qtools.id]), respondentId: "x0", toUnit: "Finanza", config: AREAS, threshold: 8, questions: [openScope] }), { ok: true });
  // Chi entra: da «Trasversale» (aveva risposto con le aree spente) verso Finanza. Con 5 nelle aree della domanda e
  // soglia 6 va (prima non si vede); con 6, 6 → 7 si vede prima e dopo. Le aree restano sotto la soglia: è la domanda.
  const entering = (n: number) => [...many("v", "Vendite", 3, [Qcrm.id]), ...many("f", "Finanza", n - 3, [Qcrm.id]), ...many("t", null, 1, [Qcrm.id])];
  assert.deepEqual(respondentMoveCheck({ people: entering(5), respondentId: "t0", toUnit: "Finanza", config: AREAS, threshold: 6, questions: [both] }), { ok: true });
  assert.deepEqual(respondentMoveCheck({ people: entering(6), respondentId: "t0", toUnit: "Finanza", config: AREAS, threshold: 6, questions: [both] }), { ok: false, reason: "reveals", question: Qcrm.id }, "6 → 7: si vede prima e dopo");
  // Soglia 1: niente si rifiuta.
  assert.deepEqual(respondentMoveCheck({ people: group, respondentId: "v0", toUnit: "Logistica", config: AREAS, threshold: 1, questions: [both] }), { ok: true });
});

test("(P6) switching the areas, and changing a question's areas, pass the same check", () => {
  // Spente, la domanda per Vendite conta tutti: 5 di Vendite e 1 di Finanza (aveva risposto con le aree spente). Accese
  // conterebbe 5: la differenza è la scelta di chi è in Finanza.
  const group = [...many("v", "Vendite", 5, [Qcrm.id]), ...many("f", "Finanza", 1, [Qcrm.id])];
  const same = (p: MovePerson) => p.unit;
  const off = { ...AREAS, enabled: false };
  assert.deepEqual(regroupingReveals({ people: group, unitAfter: same, before: off, after: AREAS, threshold: 5, questions: { before: [crmScope], after: [crmScope] } }), { ok: false, people: 1, question: Qcrm.id });
  assert.deepEqual(regroupingReveals({ people: group, unitAfter: same, before: AREAS, after: off, threshold: 5, questions: { before: [crmScope], after: [crmScope] } }), { ok: false, people: 1, question: Qcrm.id }, "spegnere, nell'altro verso");
  assert.deepEqual(regroupingReveals({ people: group, unitAfter: same, before: off, after: AREAS, threshold: 5 }), { ok: true }, "senza le domande: nessun gruppo cambia");
  // Le aree della domanda: da Vendite a Vendite e Finanza (5 → 6) rivela; senza risposte in Finanza no.
  const wider: ChoiceScope = { id: Qcrm.id, areaIds: [VENDITE, FINANZA] };
  assert.deepEqual(regroupingReveals({ people: group, unitAfter: same, before: AREAS, after: AREAS, threshold: 5, questions: { before: [crmScope], after: [wider] } }), { ok: false, people: 1, question: Qcrm.id });
  assert.deepEqual(regroupingReveals({ people: many("v", "Vendite", 6, [Qcrm.id]), unitAfter: same, before: AREAS, after: AREAS, threshold: 5, questions: { before: [crmScope], after: [wider] } }), { ok: true });
  // Togliere i limiti (tutti) conta anche «Trasversale»: 6 → 8 con soglia 5 rivela 2 persone.
  const plus = [...many("v", "Vendite", 6, [Qcrm.id]), ...many("t", null, 2, [Qcrm.id])];
  assert.deepEqual(regroupingReveals({ people: plus, unitAfter: same, before: AREAS, after: AREAS, threshold: 5, questions: { before: [crmScope], after: [{ id: Qcrm.id, areaIds: [] }] } }), { ok: false, people: 2, question: Qcrm.id });
  // Una domanda che nasce o sparisce non si confronta con niente.
  assert.deepEqual(regroupingReveals({ people: plus, unitAfter: same, before: AREAS, after: AREAS, threshold: 5, questions: { before: [crmScope], after: [] } }), { ok: true });
  // A parità vince l'area: il messaggio resta quello del punteggio.
  const tie = [...many("v", "Vendite", 6, [Qcrm.id])];
  assert.deepEqual(regroupingReveals({ people: tie, unitAfter: (p) => (p.id === "v0" ? "Finanza" : p.unit), before: AREAS, after: AREAS, threshold: 5, questions: { before: [crmScope], after: [crmScope] } }), { ok: false, people: 1 });
  // I messaggi, con le parole dei conteggi.
  assert.equal(AREA_ERRORS.revealsChange("options", 1, true, true), "Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per questa persona e si capirebbe che cosa ha scelto. Questa rilevazione tiene la lettura di adesso; le aree predefinite si possono usare dalla prossima, anche copiando questo elenco con «Copia da un'altra rilevazione».");
  assert.ok(AREA_ERRORS.revealsChange("match", 3, true, true).startsWith("Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per queste 3 persone e si capirebbe che cosa hanno scelto."));
  assert.equal(CH.areas.reveals(2), "Ora non si può: i conteggi di questa domanda cambierebbero solo per 2 persone e si capirebbe che cosa hanno scelto. Le aree della domanda restano quelle di adesso.");
});

test("(P6) the «Cambia area» menu agrees with the one check, person by person and choice by choice, and says why", () => {
  const both: ChoiceScope = { id: Qcrm.id, areaIds: [VENDITE, FINANZA] };
  const questions = [both, openScope];
  // Vendite 4 e Finanza 2 hanno risposto alla domanda (6, la soglia è 5); Logistica `logistica` risposte; Ufficio da
  // abbinare 2 (alla domanda, con le aree spente); uno senza risposta.
  const group = (logistica: number) => [
    ...many("v", "Vendite", 4, [Qcrm.id, Qtools.id]),
    ...many("f", "Finanza", 2, [Qcrm.id]),
    ...many("l", "Logistica", logistica, [Qtools.id]),
    ...many("u", "Ufficio", 2, [Qcrm.id]),
    ...many("q", "Vendite", 1, [], false),
  ];
  for (const people of [group(4), group(6)]) {
    const blocked = blockedMoveChoices(people, AREAS, 5, questions);
    for (const person of people) {
      for (const target of [null, ...AREAS.list.map((a) => a.name)]) {
        const value = target === null ? AREA_TRANSVERSAL : areaChoice(AREAS.list.find((a) => a.name === target)!.id);
        const refused = !regroupingReveals({ people, unitAfter: (p) => (p.id === person.id ? target : p.unit), before: AREAS, after: AREAS, threshold: 5, questions: { before: questions, after: questions } }).ok;
        const sameArea = target !== null && normalizeAreaName(person.unit) === normalizeAreaName(target);
        assert.equal(refused, !sameArea && (blocked.get(person.id) ?? []).includes(value), `${person.id} → ${target}`);
      }
    }
  }
  // Nessuna area si vede: solo la domanda. Chi esce dalle sue aree (6 → 5) no; chi resta dentro sì.
  const quiet = blockedMoves(group(4), AREAS, 5, questions);
  assert.deepEqual(quiet.get("f0"), { choices: ["trasversale", "area:area0002"], why: "choice" }, "da Finanza: verso Vendite sì");
  assert.deepEqual(quiet.get("u0"), { choices: ["area:area0000", "area:area0001"], why: "choice" }, "da «Da abbinare» dentro la domanda (6 → 7) no");
  assert.equal(quiet.has("l0"), false, "una domanda per tutti non cambia mai");
  assert.equal(quiet.has("q0"), false, "chi non ha risposto si sposta sempre");
  // Logistica 6 si vede: chi esce da Logistica (6 → 5) per il punteggio; chi da Finanza va in Logistica per tutti e due.
  const loud = blockedMoves(group(6), AREAS, 5, questions);
  assert.equal(loud.get("l0")?.why, "score");
  assert.deepEqual(loud.get("f0"), { choices: ["trasversale", "area:area0002"], why: "both" });
  assert.equal(AREA_ERRORS.revealsChoice, "Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per questa persona e si capirebbe che cosa ha scelto. Si può spostare chi non ha ancora risposto.");
  // Senza domande, il menu di prima.
  assert.deepEqual(blockedMoveChoices(group(6), AREAS, 5), new Map([...blockedMoves(group(6), AREAS, 5)].map(([id, b]) => [id, b.choices])));
  // Le domande a scelta di una rilevazione, per il controllo: le aggiunte, mai le rimosse.
  assert.deepEqual(choiceScopesOf({ removed: [Qtools.id], added: [crm, tools] }).map((s) => [s.id, s.areaIds]), [[Qcrm.id, [VENDITE]]]);
});

// ── P7: Excel e PDF ──────────────────────────────────────────────────────────────────────────────────────────────────

const exportPeople = people([
  ["Vendite", 4, [answer(Qcrm, "optcrm000001"), answer(Qtools, ["opttool00001"])]],
  ["Vendite", 1, [answer(Qcrm, CHOICE_OTHER, "Uno strumento segreto"), answer(Qtools, ["opttool00002"])]],
]);
function exportPayload(includeRaw: boolean, threshold = 5): AiReadinessExportPayload {
  const respondents = exportPeople.map((p, i) => ({ id: `r${i}`, pseudonymousId: `p${i}`, organizationUnit: p.unit, role: null, inviteStatus: "completed", completedAt: null, email: null, name: null, surname: null }));
  return {
    assessment: { id: "a1", name: "Rilevazione di prova", status: "open", aggregationThreshold: threshold, anonymousMode: true, privacyConfig: { allowIndividualView: includeRaw } },
    dashboard: {
      responseCount: 5,
      invitedCount: 5,
      startedCount: 5,
      completedCount: 5,
      overallScore: null,
      bottleneckPillar: null,
      confidence: 0,
      aggregationThresholdMet: true,
      pillarScores: {},
      sectionScores: {},
      units: [],
      choices: choiceResults({ questions: template.questions, people: exportPeople, areas: AREAS, threshold }),
    },
    template,
    respondents,
    responses: exportPeople.map((p, i) => ({ respondentId: `r${i}`, pseudonymousId: `p${i}`, answers: p.answers, derivedScores: {}, submittedAt: null })),
    useCases: [],
    includeRawResponses: includeRaw,
    generatedAt: new Date("2026-12-11T10:00:00.000Z"),
    areas: AREAS,
  };
}

test("(P7) Excel: «Domande a scelta» with question, option, count and %; below the threshold one row; «Altro» texts only in the single answers sheet", () => {
  const book = XLSX.read(buildAiReadinessExcelBuffer(exportPayload(false)), { type: "buffer" });
  assert.ok(book.SheetNames.includes("Domande a scelta"));
  const rows = XLSX.utils.sheet_to_json(book.Sheets["Domande a scelta"], { header: 1 }) as unknown[][];
  assert.deepEqual(rows[0], ["Domanda", "Solo per le aree", "Risposte alla domanda", "Opzione", "Conteggio", "%"]);
  assert.deepEqual(rows.slice(1, 5), [
    [Qcrm.label, "Vendite", 5, "Foglio di calcolo", 4, 80],
    [Qcrm.label, "Vendite", 5, "Gestionale", 0, 0],
    [Qcrm.label, "Vendite", 5, "Nessuno", 0, 0],
    [Qcrm.label, "Vendite", 5, "Altro", 1, 20],
  ]);
  assert.deepEqual(rows[5], [Qtools.label, "", 5, "Assistente di scrittura", 4, 80]);
  // Senza il permesso niente risposte singole: il testo di «Altro» non è in nessun foglio.
  const everything = book.SheetNames.map((name) => JSON.stringify(XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1 }))).join(" ");
  assert.ok(!everything.includes("segreto"));
  // Con il permesso, come le risposte libere: nel foglio delle risposte singole, con i testi delle opzioni.
  const raw = XLSX.read(buildAiReadinessExcelBuffer(exportPayload(true)), { type: "buffer" });
  const answers = (XLSX.utils.sheet_to_json(raw.Sheets["Risposte singole"]) as Array<Record<string, unknown>>).map((row) => row.Risposta);
  assert.ok(answers.includes("Altro: Uno strumento segreto") && answers.includes("Foglio di calcolo") && answers.includes("Traduttore"), JSON.stringify(answers));
  // Sotto la soglia: una riga, senza conteggi.
  const below = XLSX.read(buildAiReadinessExcelBuffer(exportPayload(false, 6)), { type: "buffer" });
  assert.deepEqual((XLSX.utils.sheet_to_json(below.Sheets["Domande a scelta"], { header: 1 }) as unknown[][]).slice(1), [
    [Qcrm.label, "Vendite", 5, "sotto soglia: servono 6 risposte", "", ""],
    [Qtools.label, "", 5, "sotto soglia: servono 6 risposte", "", ""],
  ]);
});

/** Le righe scritte nel PDF, in ordine, da tutte le pagine. */
function pdfLines(buffer: Buffer) {
  return [...buffer.toString("latin1").matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) => m[1].replace(/\\([()\\])/g, "$1"));
}

test("(P7) PDF: the choice lines with the same threshold, never an «Altro» text; a long report goes on to more pages", () => {
  const lines = pdfLines(buildAiReadinessPdfBuffer(exportPayload(true)));
  const at = lines.indexOf("Domande a scelta:");
  assert.ok(at > 0);
  assert.deepEqual(lines.slice(at + 1, at + 6), [
    `${Qcrm.label} (solo per Vendite): 5 risposte`,
    "- Foglio di calcolo: 4 (80 %)",
    "- Gestionale: 0 (0 %)",
    "- Nessuno: 0 (0 %)",
    "- Altro: 1 (20 %)",
  ]);
  assert.ok(!lines.join(" ").includes("segreto"));
  assert.ok(pdfLines(buildAiReadinessPdfBuffer(exportPayload(true, 6))).includes(`${Qcrm.label} (solo per Vendite): dati insufficienti (5/6)`));
  // Venti domande con quattro opzioni: più di 52 righe, più pagine, nessuna riga persa.
  const twenty = Array.from({ length: 20 }, (_, i) => ({ ...exportPayload(true).dashboard.choices![0], id: `custom-q${i}`, label: `Domanda ${i + 1}` }));
  const long = buildAiReadinessPdfBuffer({ ...exportPayload(true), dashboard: { ...exportPayload(true).dashboard, choices: twenty } });
  const text = long.toString("latin1");
  assert.ok((text.match(/\/Type \/Page /g) ?? []).length >= 3, "più pagine");
  assert.match(text, /\/Count \d+/);
  assert.ok(pdfLines(long).includes("Domanda 20 (solo per Vendite): 5 risposte"), "l'ultima domanda c'è");
});

test("(RB-1) the question files: «Scelta multipla», the options with «Altro (specificare)», the maximum, the areas; choice questions not counted as scored", () => {
  const payload = {
    assessmentName: "Rilevazione di prova",
    displayName: "Cliente di prova",
    anonymous: true,
    trackTitle: "Questionario per l'organizzazione",
    trackSubtitle: "Sottotitolo",
    generatedAt: new Date("2026-12-11T10:00:00Z"),
    definition: template,
    areas: AREAS,
  };
  const pdf = buildQuestionDocPdf(payload).toString("latin1");
  assert.ok(pdf.includes("a scelta"), "le scelte contate a parte");
  assert.ok(pdf.includes("Altro \\(specificare\\)"), "le parentesi scritte per il PDF");
  assert.ok(pdf.includes("non entra nel punteggio") && pdf.includes("al massimo 2 scelte") && pdf.includes("solo per Vendite"));
  const rows = XLSX.utils.sheet_to_json(XLSX.read(buildQuestionDocXlsx(payload), { type: "buffer" }).Sheets["Domande"], { header: 1 }) as string[][];
  const crmRow = rows.find((row) => row.includes(Qcrm.label))!;
  assert.ok(crmRow.some((cell) => typeof cell === "string" && cell.includes("• Altro (specificare)")));
  assert.ok(rows.some((row) => row.some((cell) => typeof cell === "string" && cell.startsWith("Scelta multipla"))));
});
