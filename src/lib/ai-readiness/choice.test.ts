import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { AI_READINESS_SYSTEM_TEMPLATE } from "./default-template.ts";
import {
  AREAS_CLEAR_FIELD,
  CHOICE_OPTION_MAX,
  CHOICE_OTHER,
  CHOICE_OTHER_MAX,
  LEVEL_LABEL_MAX,
  canLimitByArea,
  capText,
  choiceAnswered,
  choiceNeedsNoAnswers,
  choiceResults,
  choiceScopesOf,
  cleanOptionLabel,
  cleanOtherText,
  cleanQuestionText,
  filterTemplateForArea,
  goneChoices,
  isAddedChoice,
  isOtherLabel,
  isScoredQuestion,
  levelLabelsFrom,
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
  stripInvisible,
} from "./choice.ts";
import { AREA_ERRORS, AREA_TRANSVERSAL, areaChoice, blockedMoveChoices, normalizeAreaName, regroupingReveals, respondentMoveCheck, type ChoiceScope, type MovePerson, type ReadinessAreasConfig } from "./areas.ts";
import { CHOICE_QUESTIONS_KEY, applyTemplateOverrides, filterTemplateDefinition, templateOverridesFromScoringConfig, templateOverridesStorage, type AiReadinessCustomQuestion } from "./template-scope.ts";
import { scoreResponse } from "./scoring.ts";
import { draftPrefillFromResponse, normalizeDraftPayload } from "./draft.ts";
import { SHOWN_QUESTIONS_FIELD, choiceAnswerMessage, choiceChangedSince, maxReachedMessage, questionsChangedSince, shownQuestionsFrom, validateSurveyPayload } from "./form-validation.ts";
import { buildAiReadinessExcelBuffer, buildAiReadinessPdfBuffer, splitPdfLines, type AiReadinessExportPayload } from "./export.ts";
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
  // (RB-2) Una risposta libera aggiunta può valere per alcune aree. (Privacy) Una scala no: entra nei punteggi
  // dell'azienda, che con le risposte di un'area sola sarebbero le sue senza soglia. Un limite salvato su una scala (prima
  // si poteva mettere: nessuna rilevazione in produzione ne ha) non vale, e la scala la vedono tutti.
  const added = applyTemplateOverrides(AI_READINESS_SYSTEM_TEMPLATE, {
    added: [
      { id: "custom-scala001", sectionId: "adoption-usage", label: "Quanto ti serve?", answerType: "scale", areaIds: [FINANZA] },
      { id: "custom-testo001", sectionId: "adoption-usage", label: "Che cosa ti servirebbe?", answerType: "text", areaIds: [FINANZA] },
    ],
  });
  assert.equal(added.questions.find((x) => x.id === "custom-scala001")?.areaIds, undefined, "la scala vale per tutti");
  assert.deepEqual(added.questions.find((x) => x.id === "custom-testo001")?.areaIds, [FINANZA]);
  const forSales = filterTemplateForArea(added, VENDITE, AREAS).questions.map((x) => x.id);
  assert.ok(forSales.includes("custom-scala001") && !forSales.includes("custom-testo001"), "la scala anche a Vendite, la libera solo a Finanza");
  // La regola del server e del modulo: solo le domande a scelta e le risposte libere.
  assert.deepEqual(["scale", "text", "single_choice", "multi_choice", undefined].map(canLimitByArea), [false, true, true, true, false]);
  // Anche una scala con un limite arrivato in qualche modo nel questionario: entra nel punteggio, nessuno la perde.
  const forced = { ...added, questions: added.questions.map((x) => (x.id === "custom-scala001" ? { ...x, areaIds: [FINANZA] } : x)) };
  assert.ok(filterTemplateForArea(forced, VENDITE, AREAS).questions.some((x) => x.id === "custom-scala001"));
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
  let n = 0;
  const newId = () => `nuova${String(++n).padStart(7, "0")}`;
  const plan = (rows: Array<{ id?: string; label: string }>, more: Partial<Parameters<typeof planChoice>[0]> = {}) =>
    planChoice({ existing: null, input: { type: "single_choice", rows: rows.map((r) => ({ id: r.id ?? "", label: r.label })), allowOther: false, maxChoices: "" }, answered: false, newId, ...more });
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
  // (Igiene dei dati) I caratteri che non si vedono non fanno due opzioni diverse, e non si salvano.
  assert.deepEqual(plan([{ label: "Gestionale" }, { label: "Ges\u200btionale\u202e" }]), { ok: false, error: "«Gestionale» c'è già (maiuscole e minuscole non contano).", field: "options" });
  const clean = plan([{ label: "\u202eAuto\u200d" }, { label: "\ufeffBici" }]);
  assert.deepEqual(clean.ok && clean.options.map((o) => o.label), ["Auto", "Bici"]);
  // Con «Altro (specificare)» acceso nessuna opzione si chiama «Altro», in qualunque modo sia scritta.
  for (const label of ["Altro", "ALTRO", " altro ", "Altro (specificare)", "altro(specificare)", "Altro:"]) {
    assert.deepEqual(plan([{ label: "Una" }, { label }], { input: { type: "single_choice", rows: optionRowsFrom(["", ""], ["Una", label]), allowOther: true, maxChoices: "" } }), { ok: false, error: CH.errors.otherClash(cleanOptionLabel(label)), field: "options" }, label);
  }
  assert.equal(plan([{ label: "Una" }, { label: "Altro" }]).ok, true, "senza «Altro (specificare)» si può");
  assert.equal(plan([{ label: "Una" }, { label: "Altri strumenti" }], { input: { type: "single_choice", rows: optionRowsFrom(["", ""], ["Una", "Altri strumenti"]), allowOther: true, maxChoices: "" } }).ok, true);
  assert.equal(isOtherLabel("Altro (specificare)") && isOtherLabel("altro") && !isOtherLabel("Altre idee"), true);
  // Il massimo: solo per la multipla, da 1 al numero delle scelte (con «Altro»).
  const multi = (max: string, allowOther = false) => planChoice({ existing: null, input: { type: "multi_choice", rows: optionRowsFrom(["", "", ""], ["A", "B", "C"]), allowOther, maxChoices: max }, answered: false, newId });
  assert.deepEqual(multi("4"), { ok: false, error: "«Al massimo» va da 1 a 3.", field: "maxChoices" });
  assert.equal((multi("4", true) as { maxChoices?: number }).maxChoices, 4, "con «Altro» le scelte sono 4");
  assert.deepEqual(multi("0"), { ok: false, error: "«Al massimo» va da 1 a 3.", field: "maxChoices" });
  assert.deepEqual(multi("2,5"), { ok: false, error: "«Al massimo» va da 1 a 3.", field: "maxChoices" });
  assert.equal("maxChoices" in (multi("") as object), false, "vuoto: nessun limite");
  assert.equal("maxChoices" in (planChoice({ existing: null, input: { type: "single_choice", rows: optionRowsFrom([], ["A", "B"]), allowOther: false, maxChoices: "1" }, answered: false }) as object), false, "la singola non ha massimo");
  // (Igiene dei dati) Il testo di una domanda, di «Altro» e delle opzioni: senza i caratteri che girano il verso o non si vedono.
  assert.equal(cleanQuestionText("  \u202eQuanto usi\u200b l'AI?\u2066 "), "Quanto usi l'AI?");
  assert.equal(cleanOtherText("Un \u202eCRM\u202c   nostro\u200b"), "Un CRM nostro");
  assert.equal(cleanOptionLabel("Foglio\u00ad di\u2060 calcolo"), "Foglio di calcolo");
});

test("(data hygiene) invisible characters: also the braille blank, the tag characters and the other blank-looking ones, in options, «Altro», questions and scale levels; Italian text stays", () => {
  const hidden = "\u2800\u{E0001}\u{E0041}\u{E007F}\u00AD\u034F\u115F\u1160\u180E\u2060\u2061\u2062\u2063\u2064\u3164\uFE0F\uFEFF\uFFA0\u{1D159}\u200B\u202E\u2066";
  assert.equal(stripInvisible(`S${hidden}ì`), "Sì");
  assert.equal(cleanOptionLabel(hidden), "", "un'opzione fatta solo di caratteri che non si vedono è vuota");
  assert.equal(cleanQuestionText(` ${hidden} `), "");
  assert.equal(cleanOtherText(`Un CRM${hidden} nostro`), "Un CRM nostro");
  // Il testo italiano resta com'è; gli spazi restano spazi.
  const italian = "Perché è così? Sì, l’àncora dell’azienda — «virgolette» … È già il 50 % ‘ok’ “sì” Ò ù";
  assert.equal(stripInvisible(italian), italian);
  assert.equal(cleanQuestionText(`  ${italian} `), italian);
  assert.equal(cleanOptionLabel("Sì,  grazie\u00a0mille"), "Sì, grazie mille");
  // Due opzioni uguali a vederle sono uguali.
  const twins = planChoice({ existing: null, input: { type: "single_choice", rows: optionRowsFrom(["", ""], ["Sì", "S\u2800ì\u{E0020}"]), allowOther: false, maxChoices: "" }, answered: false });
  assert.deepEqual(twins, { ok: false, error: CH.errors.duplicate("Sì"), field: "options" });
  // I cinque livelli di una scala, come il testo della domanda.
  assert.equal(LEVEL_LABEL_MAX, 160);
  assert.deepEqual(levelLabelsFrom(["Per niente\u2800", "\u{E0041}Poco", " Abbastanza ", "Molto\u200b", "Del tutto\u202e"]), [
    { value: 1, label: "Per niente" },
    { value: 2, label: "Poco" },
    { value: 3, label: "Abbastanza" },
    { value: 4, label: "Molto" },
    { value: 5, label: "Del tutto" },
  ]);
  assert.equal(levelLabelsFrom(["", "", "", "", ""]), undefined, "tutti vuoti: i livelli di sempre");
  assert.equal(levelLabelsFrom(["\u2800", "\u200b", " ", "\u{E0020}", null]), undefined, "fatti solo di caratteri che non si vedono: vuoti");
  assert.equal(levelLabelsFrom(["Uno", "\u2800", "Tre", "Quattro", "Cinque"]), null, "uno vuoto a vederlo: tutti o nessuno");
  assert.equal(levelLabelsFrom(["x".repeat(200), "b", "c", "d", "e"])?.[0].label.length, 160);
});

test("(data hygiene) a cut never splits an emoji: no half character reaches the saved JSON (Postgres would refuse the jsonb)", () => {
  const half = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.equal(capText("ab😀", 3), "ab", "the emoji that does not fit goes whole");
  assert.equal(capText("ab😀", 4), "ab😀");
  assert.equal(capText("abc", 10), "abc");
  const level = "a".repeat(LEVEL_LABEL_MAX - 1) + "😀" + "b";
  const levels = levelLabelsFrom([level, level, level, level, level]);
  assert.ok(levels, "five levels");
  for (const { label } of levels ?? []) {
    assert.equal(label, "a".repeat(LEVEL_LABEL_MAX - 1));
    assert.doesNotMatch(label, half);
  }
  const other = cleanOtherText("x".repeat(CHOICE_OTHER_MAX - 1) + "😀 e poi");
  assert.equal(other, "x".repeat(CHOICE_OTHER_MAX - 1));
  assert.doesNotMatch(other, half);
  const [option] = storedChoiceOptions([{ id: "opt000000001", label: "o".repeat(CHOICE_OPTION_MAX - 1) + "😀" }]);
  assert.equal(option?.label, "o".repeat(CHOICE_OPTION_MAX - 1));
  assert.doesNotMatch(option?.label ?? "", half);
  assert.equal(capText("o".repeat(CHOICE_OPTION_MAX - 2) + "😀", CHOICE_OPTION_MAX), "o".repeat(CHOICE_OPTION_MAX - 2) + "😀", "an emoji that fits stays");
});

test("(P1, privacy) with one submitted answer: the type, every option, «Altro» and the areas stay, the maximum never goes down; the refusal never says which option was chosen", () => {
  const options = storedChoiceOptions(crm.options);
  const existing = { type: "single_choice" as const, options, allowOther: true };
  const rows = (keep: string[], more: Array<{ id?: string; label: string }> = []) => [...options.filter((o) => keep.includes(o.id)).map((o) => ({ id: o.id, label: o.label })), ...more.map((r) => ({ id: r.id ?? "", label: r.label }))];
  const plan = (keep: string[], answered: boolean, more: { type?: "single_choice" | "multi_choice"; allowOther?: boolean; add?: Array<{ label: string }>; rename?: Record<string, string> } = {}) =>
    planChoice({
      existing,
      input: { type: more.type ?? "single_choice", rows: rows(keep, more.add).map((r) => ({ ...r, label: more.rename?.[r.id] ?? r.label })), allowOther: more.allowOther ?? true, maxChoices: "" },
      answered,
    });
  const [a, b, c] = options.map((o) => o.id);
  // Senza risposte si cambia tutto.
  assert.equal(plan([a, b], false, { type: "multi_choice", allowOther: false }).ok, true);
  // Con una risposta inviata, qualunque sia: il tipo resta.
  assert.deepEqual(plan([a, b, c], true, { type: "multi_choice" }), { ok: false, error: CH.errors.typeLocked, field: "answerType" });
  // Nessuna opzione si toglie, nemmeno una mai scelta: prima, dalla soglia, si toglieva un'opzione mai scelta e il rifiuto
  // diceva il nome di quella scelta; con le aree della domanda e i risultati diversi, il rifiuto rivelava una scelta che i
  // risultati nascondono. Ora il rifiuto è lo stesso per ogni opzione.
  for (const keep of [[a, b], [a, c], [b, c]]) assert.deepEqual(plan(keep, true), { ok: false, error: CH.errors.optionsLocked, field: "options" }, keep.join());
  assert.deepEqual(plan([a], true, { add: [{ label: "Un CRM in cloud" }] }), { ok: false, error: CH.errors.optionsLocked, field: "options" }, "anche togliendone due e aggiungendone una");
  assert.doesNotMatch(CH.errors.optionsLocked, /Foglio|Gestionale|Nessuno/);
  // Nemmeno «Altro».
  assert.deepEqual(plan([a, b, c], true, { allowOther: false }), { ok: false, error: CH.errors.otherLocked, field: "allowOther" });
  // Rinominare e aggiungere si può sempre; anche accendere «Altro» su una domanda che non l'aveva.
  const renamed = plan([a, b, c], true, { rename: { [a]: "Fogli di calcolo" }, add: [{ label: "Un CRM in cloud" }] });
  assert.ok(renamed.ok);
  assert.deepEqual(renamed.ok && renamed.options.map((o) => [o.id === a, o.label]), [[true, "Fogli di calcolo"], [false, "Gestionale"], [false, "Nessuno"], [false, "Un CRM in cloud"]]);
  assert.equal(planChoice({ existing: { ...existing, allowOther: false }, input: { type: "single_choice", rows: rows([a, b, c]), allowOther: true, maxChoices: "" }, answered: true }).ok, true);
  // Un'opzione svuotata: senza risposte «scrivila o toglila»; con risposte non si toglie, e non si dice di toglierla.
  assert.deepEqual(plan([a, b, c], false, { rename: { [a]: "  " } }), { ok: false, error: CH.errors.empty, field: "options" });
  assert.deepEqual(plan([a, b, c], true, { rename: { [a]: "  " } }), { ok: false, error: CH.errors.emptyKept, field: "options" });
  assert.doesNotMatch(CH.errors.emptyKept, /toglila/);
  // Il massimo, con risposte: si alza o si toglie, non scende; e non nasce dove non c'era (lascerebbe fuori scelte fatte).
  const multi = { type: "multi_choice" as const, options: storedChoiceOptions(tools.options), allowOther: false };
  const max = (from: number | undefined, to: string, answered = true) =>
    planChoice({ existing: { ...multi, ...(from ? { maxChoices: from } : {}) }, input: { type: "multi_choice", rows: multi.options.map((o) => ({ id: o.id, label: o.label })), allowOther: false, maxChoices: to }, answered });
  assert.equal((max(2, "3") as { maxChoices?: number }).maxChoices, 3, "alzare");
  assert.equal(max(2, "").ok && !("maxChoices" in max(2, "")), true, "togliere");
  assert.equal((max(2, "2") as { maxChoices?: number }).maxChoices, 2, "lasciare");
  assert.deepEqual(max(2, "1"), { ok: false, error: CH.errors.maxLowered(2), field: "maxChoices" });
  // Le parole: come l'aiuto del campo («si può alzare o lasciare vuoto, non abbassare»).
  assert.equal(CH.errors.maxLowered(2), "La domanda ha già delle risposte: «Al massimo» si può alzare o lasciare vuoto, non abbassare sotto 2.");
  assert.ok(CH.maxHintLocked.endsWith("si può alzare o lasciare vuoto, non abbassare."));
  assert.equal(READINESS_TEXT.questions.helpTooLong(500), "L'aiuto può avere al massimo 500 caratteri.");
  assert.equal(READINESS_TEXT.questions.labelTooLong(300), "Al massimo 300 caratteri.");
  assert.deepEqual(max(undefined, "2"), { ok: false, error: CH.errors.maxAdded, field: "maxChoices" });
  assert.equal((max(2, "1", false) as { maxChoices?: number }).maxChoices, 1, "senza risposte si abbassa");
  // Le aree, con risposte, non cambiano: due cambi che passano il controllo uno per uno ({Vendite, Finanza} → {Logistica}
  // → {Vendite}) insieme rivelerebbero le scelte di chi sta in Finanza. Lo stesso elenco in un altro ordine non è un cambio.
  const areas = (saved: string[], next: string[], answered = true) =>
    planChoice({ existing, input: { type: "single_choice", rows: rows([a, b, c]), allowOther: true, maxChoices: "" }, answered, areas: { saved, next } });
  assert.deepEqual(areas([VENDITE, FINANZA], [LOGISTICA]), { ok: false, error: CH.areas.locked, field: "areaIds" });
  assert.deepEqual(areas([LOGISTICA], [VENDITE]), { ok: false, error: CH.areas.locked, field: "areaIds" });
  assert.deepEqual(areas([VENDITE], []), { ok: false, error: CH.areas.locked, field: "areaIds" }, "nemmeno «per tutti»");
  assert.deepEqual(areas([], [VENDITE]), { ok: false, error: CH.areas.locked, field: "areaIds" }, "nemmeno un limite nuovo");
  assert.equal(areas([VENDITE, FINANZA], [FINANZA, VENDITE]).ok, true);
  assert.equal(areas([VENDITE, FINANZA], [LOGISTICA], false).ok, true, "senza risposte le aree cambiano");
  assert.equal(CH.areas.locked, "Questa domanda ha già delle risposte: le sue aree non cambiano più. Per altre aree si può aggiungere una domanda nuova.");
  // «Ci sono risposte»: una scelta qualunque in un questionario inviato, anche di un'opzione che non c'è più; mai un
  // valore vuoto.
  const sent = (value: unknown) => [{ answers: [answer(Qcrm, value as AiReadinessAnswer["value"])] }];
  assert.equal(choiceAnswered(Qcrm.id, sent("optcrm000003")), true);
  assert.equal(choiceAnswered(Qcrm.id, sent("opzione-tolta")), true);
  assert.equal(choiceAnswered(Qtools.id, [{ answers: [answer(Qtools, ["opttool00001"])] }]), true);
  assert.equal(choiceAnswered(Qcrm.id, sent(null)), false);
  assert.equal(choiceAnswered(Qcrm.id, sent("")), false);
  assert.equal(choiceAnswered(Qtools.id, [{ answers: [answer(Qtools, [])] }]), false);
  assert.equal(choiceAnswered(Qcrm.id, []), false);
  // La stessa regola che la scrittura delle domande ricontrolla in SQL: una scelta non vuota, in una qualunque voce.
  assert.equal(choiceAnswered(Qcrm.id, sent("  ")), true, "un testo non vuoto conta, come in SQL");
  assert.equal(choiceAnswered(Qcrm.id, [{ answers: [{ questionId: Qcrm.id, value: "" }, { questionId: Qcrm.id, value: "optcrm000001" }] }]), true, "una qualunque voce della domanda");
  assert.equal(choiceAnswered(Qtools.id, [{ answers: [{ questionId: Qtools.id, value: ["", 3] }] }]), false, "un elenco senza testi");
  assert.equal(choiceAnswered(Qcrm.id, [{ answers: "non un elenco" }, { answers: [null, ["x"]] }]), false);
});

test("(privacy, races) a save relies on «no submitted answers» exactly when a submitted answer would refuse it", () => {
  const options = storedChoiceOptions(crm.options);
  const [a, b, c] = options.map((o) => o.id);
  const single = { type: "single_choice" as const, options, allowOther: true };
  const multi = { type: "multi_choice" as const, options, allowOther: false };
  const rows = (ids: string[], more: string[] = [], rename: Record<string, string> = {}) => [
    ...options.filter((o) => ids.includes(o.id)).map((o) => ({ id: o.id, label: rename[o.id] ?? o.label })),
    ...more.map((label) => ({ id: "", label })),
  ];
  const input = (o: Partial<{ type: "single_choice" | "multi_choice"; rows: Array<{ id: string; label: string }>; allowOther: boolean; maxChoices: string }> = {}) => ({
    type: "single_choice" as "single_choice" | "multi_choice",
    rows: rows([a, b, c]),
    allowOther: true,
    maxChoices: "",
    ...o,
  });
  const needs = (i: Parameters<typeof planChoice>[0]) => {
    assert.equal(planChoice(i).ok, true, "senza risposte si può");
    return choiceNeedsNoAnswers(i);
  };
  // Sì: il tipo, un'opzione tolta, «Altro» tolto, «Al massimo» nuovo o abbassato, le aree.
  assert.equal(needs({ existing: single, input: input({ type: "multi_choice" }), answered: false }), true, "il tipo");
  assert.equal(needs({ existing: single, input: input({ rows: rows([a, b]) }), answered: false }), true, "un'opzione tolta");
  assert.equal(needs({ existing: single, input: input({ rows: rows([a], ["Posta", "Chat"]) }), answered: false }), true, "le opzioni sostituite");
  assert.equal(needs({ existing: single, input: input({ allowOther: false }), answered: false }), true, "«Altro» tolto");
  const multiInput = (maxChoices: string) => input({ type: "multi_choice", allowOther: false, maxChoices });
  assert.equal(needs({ existing: multi, input: multiInput("2"), answered: false }), true, "«Al massimo» nuovo");
  assert.equal(needs({ existing: { ...multi, maxChoices: 3 }, input: multiInput("2"), answered: false }), true, "«Al massimo» abbassato");
  assert.equal(needs({ existing: single, input: input(), answered: false, areas: { saved: [VENDITE], next: [FINANZA] } }), true, "le aree");
  assert.equal(needs({ existing: single, input: input(), answered: false, areas: { saved: [VENDITE], next: [] } }), true, "anche «per tutti»");
  // No: rinominare, aggiungere, accendere «Altro», alzare o togliere «Al massimo», le stesse aree in un altro ordine.
  assert.equal(needs({ existing: single, input: input({ rows: rows([a, b, c], [], { [a]: "Fogli di calcolo" }) }), answered: false }), false, "rinominare");
  assert.equal(needs({ existing: single, input: input({ rows: rows([a, b, c], ["Un CRM in cloud"]) }), answered: false }), false, "aggiungere");
  assert.equal(needs({ existing: { ...single, allowOther: false }, input: input({ allowOther: true }), answered: false }), false, "accendere «Altro»");
  assert.equal(needs({ existing: { ...multi, maxChoices: 2 }, input: multiInput("3"), answered: false }), false, "alzare");
  assert.equal(needs({ existing: { ...multi, maxChoices: 2 }, input: multiInput(""), answered: false }), false, "togliere il massimo");
  assert.equal(needs({ existing: single, input: input(), answered: false, areas: { saved: [VENDITE, FINANZA], next: [FINANZA, VENDITE] } }), false);
  // Una domanda nuova, o un salvataggio già deciso con risposte: niente da ricontrollare.
  assert.equal(needs({ existing: null, input: input(), answered: false }), false);
  assert.equal(choiceNeedsNoAnswers({ existing: single, input: input({ type: "multi_choice" }), answered: true }), false, "con risposte il piano stesso si rifiuta");
});

test("(RB-1) answers: only the question's options, at most N, «Altro» with its text; the draft keeps what is valid", () => {
  const strict = (q: AiReadinessQuestion, raw: unknown, other?: unknown) => readChoiceAnswer(q, raw, other, true);
  assert.deepEqual(strict(Qcrm, "optcrm000002"), { ok: true, answer: { value: "optcrm000002" } });
  // Singola con due scelte (era multipla quando la pagina si è aperta): un errore suo, non «questa scelta non c'è più».
  assert.deepEqual(strict(Qcrm, ["optcrm000002", "optcrm000001"]), { ok: false, error: "single" }, "singola: una scelta");
  assert.equal(choiceAnswerMessage(Qcrm, "single"), "Puoi sceglierne una sola: togli le altre.");
  assert.notEqual(choiceAnswerMessage(Qcrm, "single"), SURVEY_TEXT.form.invalid);
  assert.deepEqual(strict(Qcrm, "inventata"), { ok: false, error: "invalid" });
  assert.deepEqual(strict(Qcrm, CHOICE_OTHER, "  "), { ok: false, error: "otherMissing" });
  assert.deepEqual(strict(Qcrm, CHOICE_OTHER, "  Un   CRM fatto in casa "), { ok: true, answer: { value: CHOICE_OTHER, other: "Un CRM fatto in casa" } });
  assert.deepEqual(strict(Qcrm, "optcrm000001", "testo senza Altro"), { ok: true, answer: { value: "optcrm000001" } }, "il testo vale solo con «Altro» scelto");
  assert.deepEqual(strict(Qtools, ["opttool00003", "opttool00001"]), { ok: true, answer: { value: ["opttool00001", "opttool00003"] } }, "nell'ordine della domanda");
  assert.deepEqual(strict(Qtools, ["opttool00001", "opttool00002", "opttool00003"]), { ok: false, error: "tooMany" });
  assert.deepEqual(strict(Qtools, CHOICE_OTHER), { ok: false, error: "invalid" }, "«Altro» non c'è");
  assert.deepEqual(strict(Qtools, []), { ok: true, answer: null });
  // La bozza: si tiene quello che vale. Oltre il massimo (sceso mentre la pagina era aperta) si tiene tutto: niente si
  // toglie di nascosto (prima restavano le prime N nell'ordine della domanda, mentre la pagina le mostrava tutte).
  assert.deepEqual(readChoiceAnswer(Qtools, ["opttool00001", "x", "opttool00002", "opttool00003"], undefined, false), { ok: true, answer: { value: ["opttool00001", "opttool00002", "opttool00003"] } });
  const kept = normalizeDraftPayload(template, { answers: { [Qtools.id]: ["opttool00003", "opttool00002", "opttool00001"] }, consents: {}, useCase: {} });
  assert.deepEqual(kept.answers.find((a) => a.questionId === Qtools.id)?.value, ["opttool00001", "opttool00002", "opttool00003"]);
  // L'invio le rifiuta su quella domanda: «Puoi sceglierne al massimo N».
  assert.equal(choiceAnswerMessage(Qtools, "tooMany"), "Puoi sceglierne al massimo 2: togline qualcuna.");
  assert.equal(choiceAnswerMessage({ ...Qtools, maxChoices: 1 }, "tooMany"), "Puoi sceglierne al massimo 1: togli le altre.");
  // La riga del massimo raggiunto, al singolare con 1.
  assert.equal(maxReachedMessage(2), "Hai già scelto 2 risposte: togline una per sceglierne un'altra.");
  assert.equal(maxReachedMessage(1), "Hai già scelto 1 risposta: toglila per sceglierne un'altra.");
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
    [`question__${Qtools.id}`]: "Puoi sceglierne al massimo 2: togline qualcuna.",
    [`question__${Qcrm.id}`]: "Scrivi la tua risposta in «Altro», oppure togli la scelta.",
  });
  assert.deepEqual(errors({ [Qtools.id]: "opttool00001", [Qcrm.id]: CHOICE_OTHER }, { [Qcrm.id]: "Fatto in casa" }), {}, "una scelta sola arriva come testo");
});

test("(RB-1, RB-2) a page opened before the person's questions changed: the submit says to reload instead of errors on questions the page does not show, or on choices a shown question no longer has", () => {
  const shown = shownQuestionsFrom(`${Qcrm.id}, ${Qtools.id}`);
  assert.deepEqual(shown && [...shown], [Qcrm.id, Qtools.id]);
  assert.equal(SHOWN_QUESTIONS_FIELD, "shownQuestions");
  // Un errore su una domanda che la pagina ha: il solito errore accanto alla domanda.
  assert.equal(questionsChangedSince(shown, { [`question__${Qtools.id}`]: "Seleziona almeno una risposta." }), false);
  // Una domanda obbligatoria che la pagina non ha (aggiunta dopo, o di un'altra area): si ricarica.
  assert.equal(questionsChangedSince(shown, { [`question__${Qtools.id}`]: "x", "question__custom-nuova001": "Risposta obbligatoria." }), true);
  // Una pagina di prima, senza il campo: come prima.
  assert.equal(questionsChangedSince(shownQuestionsFrom(null), { "question__custom-nuova001": "Risposta obbligatoria." }), false);
  assert.equal(questionsChangedSince(shown, { respondentFirstName: "Inserisci il nome." }), false, "solo le domande");
  // (RB-1) Una domanda a scelta che la pagina mostra è cambiata mentre la pagina era aperta (nessuno aveva ancora risposto):
  // le opzioni sostituite, «Altro» tolto, da multipla a singola. La pagina offre ancora le scelte di prima: «scegli di
  // nuovo» girerebbe a vuoto (si sceglierebbe ancora una scelta che non c'è); si ricarica.
  const replaced = { ...Qcrm, options: [{ value: "optnuova0001", label: "Posta" }, { value: "optnuova0002", label: "Chat" }], allowOther: false };
  assert.deepEqual(readChoiceAnswer(replaced, "optcrm000001", null, true), { ok: false, error: "invalid" });
  assert.equal(choiceChangedSince(replaced, "optcrm000001", "invalid"), true, "un'opzione che non c'è più");
  assert.equal(choiceChangedSince(replaced, [CHOICE_OTHER], "invalid"), true, "«Altro» tolto");
  assert.deepEqual(goneChoices(replaced, ["optcrm000001", "optnuova0001", "Inventata!", CHOICE_OTHER, "optcrm000001"]), ["optcrm000001", CHOICE_OTHER]);
  assert.equal(choiceChangedSince(replaced, "Inventata!", "invalid"), false, "una scelta inventata non viene da una pagina di prima");
  const nowSingle = { ...Qtools, answerType: "single_choice" as const };
  assert.deepEqual(readChoiceAnswer(nowSingle, ["opttool00001", "opttool00002"], null, true), { ok: false, error: "single" });
  assert.equal(choiceChangedSince(nowSingle, ["opttool00001", "opttool00002"], "single"), true, "da multipla a singola");
  assert.equal(choiceChangedSince(Qtools, ["opttool00001", "opttool00002", "opttool00003"], "tooMany"), false, "il massimo sceso: si toglie una scelta dalla stessa pagina");
  assert.equal(choiceChangedSince(Qcrm, CHOICE_OTHER, "otherMissing"), false, "si scrive dalla stessa pagina");
  const onShown = { [`question__${Qcrm.id}`]: SURVEY_TEXT.form.invalid };
  assert.equal(questionsChangedSince(shown, onShown, [Qcrm.id]), true, "una domanda che la pagina mostra, cambiata: si ricarica");
  assert.equal(questionsChangedSince(shown, onShown), false, "un errore che si corregge dalla pagina: accanto alla domanda");
  assert.equal(questionsChangedSince(shownQuestionsFrom(null), onShown, [Qcrm.id]), false, "una pagina senza il campo: come prima");
  assert.equal(SURVEY_TEXT.form.changed, "Il questionario è cambiato nel frattempo: ricarica la pagina.");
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
  // Le aree dal modulo: le aree dell'elenco seguono le spunte (le salvate al loro posto, poi le nuove nell'ordine
  // dell'elenco); senza il campo restano quelle salvate. Un id né salvato né dell'elenco non entra.
  assert.deepEqual(planQuestionAreas([VENDITE], [LOGISTICA, "inventata", VENDITE], AREAS), [VENDITE, LOGISTICA]);
  assert.deepEqual(planQuestionAreas([VENDITE, "area9999"], null, AREAS), [VENDITE, "area9999"]);
  assert.deepEqual(planQuestionAreas([VENDITE, "area9999"], null, AREAS, true), [VENDITE, "area9999"], "senza il campo niente cambia");
  assert.deepEqual(planQuestionAreas([VENDITE], [], AREAS), [], "nessuna spunta: tutti");
  // Un'area eliminata dall'elenco resta: la tiene il server, qualunque cosa mandi il modulo (correggere il testo non toglie
  // il limite, e un client che non rimanda gli id nascosti non fa passare la domanda a tutti), finché non arriva «Togli
  // il limite». [eliminata, Vendite] resta [eliminata, Vendite]; solo [eliminata] resta [eliminata], mai «tutti».
  assert.deepEqual(planQuestionAreas(["area9999", VENDITE], ["area9999", VENDITE], AREAS), ["area9999", VENDITE]);
  assert.deepEqual(planQuestionAreas(["area9999", VENDITE], [VENDITE], AREAS), ["area9999", VENDITE], "senza l'id nascosto");
  assert.deepEqual(planQuestionAreas(["area9999"], ["area9999"], AREAS), ["area9999"]);
  assert.deepEqual(planQuestionAreas(["area9999"], [], AREAS), ["area9999"], "un modulo che non rimanda niente: mai «tutti»");
  assert.deepEqual(planQuestionAreas(["area9999", VENDITE], [], AREAS), ["area9999"], "le aree dell'elenco seguono le spunte");
  assert.deepEqual(planQuestionAreas(["area9999", VENDITE], ["area9999", VENDITE, FINANZA], AREAS), ["area9999", VENDITE, FINANZA]);
  assert.deepEqual(planQuestionAreas(["area9999", VENDITE], [], AREAS, true), [], "«Togli il limite»: la vedono tutti");
  assert.deepEqual(planQuestionAreas(["area9999", VENDITE], ["area9999", FINANZA], AREAS, true), [FINANZA], "«Togli il limite», poi una spunta");
  assert.deepEqual(planQuestionAreas([], ["area9999"], AREAS), [], "un id mai salvato e non dell'elenco non entra");
  assert.equal(AREAS_CLEAR_FIELD, "areasClear");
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

test("(P3, P4) counts per option with the percentage, only from the threshold; below, not even how many answered; «Altro» only as a count", () => {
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
  // Sotto la soglia niente: né i conteggi né quante persone hanno risposto (prima si diceva quante: per una domanda
  // limitata ad aree piccole diceva chi aveva partecipato).
  const few = choiceResults({ questions: template.questions, people: all.slice(0, 4), areas: AREAS, threshold: 5 })[0];
  assert.deepEqual([few.answered, few.visible, few.options, few.other], [null, false, null, null]);
  assert.ok(!JSON.stringify(few).includes("4"), JSON.stringify(few));
  // Aree spente: il limite non vale, contano tutti.
  assert.equal(choiceResults({ questions: template.questions, people: all, areas: { ...AREAS, enabled: false }, threshold: 5 })[0].answered, 7);
  // «Ci sono risposte» per le regole del modulo: in tutte le aree, anche fuori da quelle della domanda.
  assert.equal(choiceAnswered(Qcrm.id, all.filter((p) => p.unit === "Finanza")), true);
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
  // (Privacy) I messaggi: lo stesso testo del punteggio di un'area, senza quante persone né quale gruppo (prima «i
  // conteggi di una domanda a scelta … queste 3 persone»: diceva che la persona aveva risposto a quella domanda, e quante).
  assert.equal(AREA_ERRORS.revealsChange("options"), "Ora non si può: si capirebbero le risposte di singole persone. Questa rilevazione tiene la lettura di adesso; le aree predefinite si possono usare dalla prossima, anche copiando questo elenco con «Copia da un'altra rilevazione».");
  assert.equal(AREA_ERRORS.revealsChange("question"), "Ora non si può: si capirebbero le risposte di singole persone. Le aree della domanda restano quelle di adesso.");
  assert.ok(AREA_ERRORS.revealsChange("match").startsWith("Ora non si può: si capirebbero le risposte di singole persone."));
});

test("(P6) the «Cambia area» menu agrees with the one check, person by person and choice by choice, with one reason", () => {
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
  const quiet = blockedMoveChoices(group(4), AREAS, 5, questions);
  assert.deepEqual(quiet.get("f0"), ["trasversale", "area:area0002"], "da Finanza: verso Vendite sì");
  assert.deepEqual(quiet.get("u0"), ["area:area0000", "area:area0001"], "da «Da abbinare» dentro la domanda (6 → 7) no");
  assert.equal(quiet.has("l0"), false, "una domanda per tutti non cambia mai");
  assert.equal(quiet.has("q0"), false, "chi non ha risposto si sposta sempre");
  // Logistica 6 si vede: chi esce da Logistica (6 → 5), per il punteggio; chi da Finanza va in Logistica, per tutti e due.
  const loud = blockedMoveChoices(group(6), AREAS, 5, questions);
  assert.deepEqual(loud.get("l0"), ["trasversale", "area:area0000", "area:area0001"]);
  assert.deepEqual(loud.get("f0"), ["trasversale", "area:area0002"]);
  // (Privacy) Un motivo solo, lo stesso del punteggio di un'area: il menu non dice se la persona ha risposto a una domanda
  // a scelta (prima tre motivi: «il punteggio», «i conteggi di una domanda a scelta», «tutti e due»).
  assert.equal(AREA_ERRORS.reveals, "Ora non si può: si capirebbero le risposte di una persona. Si può spostare chi non ha ancora risposto.");
  assert.equal("revealsChoice" in AREA_ERRORS || "revealsBoth" in AREA_ERRORS, false);
  // Senza domande, il menu di prima: solo i punteggi delle aree.
  assert.deepEqual(blockedMoveChoices(group(6), AREAS, 5).get("f0"), ["area:area0002"], "senza la domanda: solo Logistica, che si vede");
  assert.deepEqual(blockedMoveChoices(group(6), AREAS, 5).get("l0"), ["trasversale", "area:area0000", "area:area0001"]);
});

test("(P6) the choice questions of the check are those the results count: never one outside the included pillars, with an empty label, or removed", () => {
  // Le domande a scelta di una rilevazione, per il controllo: dal questionario di dopo le modifiche, come i risultati.
  assert.deepEqual(choiceScopesOf(applyTemplateOverrides(AI_READINESS_SYSTEM_TEMPLATE, { removed: [Qtools.id], added: [crm, tools] })).map((s) => [s.id, s.areaIds]), [[Qcrm.id, [VENDITE]]], "mai le rimosse");
  // Una sezione fuori dai pilastri inclusi, un testo vuoto: `applyTemplateOverrides` le salta, il controllo anche.
  const base = AI_READINESS_SYSTEM_TEMPLATE;
  const technology = filterTemplateDefinition(base, ["technology"]);
  assert.ok(!technology.sections.some((section) => section.id === crm.sectionId), "la sezione di prova è fuori da «technology»");
  const outside = applyTemplateOverrides(technology, { choices: [crm] });
  assert.deepEqual(choiceScopesOf(outside), [], "fuori dai pilastri inclusi");
  const blank = applyTemplateOverrides(base, { choices: [{ ...crm, label: "   " }, tools] });
  assert.deepEqual(choiceScopesOf(blank).map((s) => s.id), [Qtools.id], "senza testo");
  // Sempre le stesse domande che contano i risultati.
  for (const definition of [outside, blank, template]) {
    assert.deepEqual(choiceScopesOf(definition).map((s) => s.id), choiceResults({ questions: definition.questions, people: [], areas: AREAS, threshold: 5 }).map((r) => r.id));
  }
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
    responses: exportPeople.map((p, i) => ({ respondentId: `r${i}`, pseudonymousId: `p${i}`, status: "submitted", answers: p.answers, derivedScores: {}, submittedAt: null })),
    useCases: [],
    includeRawResponses: includeRaw,
    generatedAt: new Date("2026-12-11T10:00:00.000Z"),
    areas: AREAS,
  };
}

test("(P7) Excel: «Domande a scelta» with question, option, count and %; below the threshold one row without counts; «Altro» texts only in the single answers sheet", () => {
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
  // Sotto la soglia: una riga, senza conteggi e (privacy) senza quante risposte (prima la colonna diceva 5).
  const below = XLSX.read(buildAiReadinessExcelBuffer(exportPayload(false, 6)), { type: "buffer" });
  assert.deepEqual((XLSX.utils.sheet_to_json(below.Sheets["Domande a scelta"], { header: 1, defval: "" }) as unknown[][]).slice(1), [
    [Qcrm.label, "Vendite", "", "sotto soglia: servono 6 risposte", "", ""],
    [Qtools.label, "", "", "sotto soglia: servono 6 risposte", "", ""],
  ]);
  // Soglia 1 e nessuna risposta: al singolare.
  assert.equal(READINESS_TEXT.results.choiceBelow(1), "sotto soglia: serve 1 risposta");
});

test("(RB-1) «Risposte singole» of a choice question removed after the answers: «Altro: testo» from the stored text, «Altro» without it, never __altro__", () => {
  const payload = exportPayload(true);
  const answers = [
    { respondentId: "r0", pseudonymousId: "p0", status: "submitted", answers: [answer(Qcrm, CHOICE_OTHER, "Un programma nostro")], derivedScores: {}, submittedAt: null },
    { respondentId: "r1", pseudonymousId: "p1", status: "submitted", answers: [answer(Qcrm, CHOICE_OTHER)], derivedScores: {}, submittedAt: null },
    { respondentId: "r2", pseudonymousId: "p2", status: "submitted", answers: [answer(Qtools, ["opttool00001", CHOICE_OTHER], "Uno mio")], derivedScores: {}, submittedAt: null },
  ];
  const removedBoth = { ...template, questions: template.questions.filter((q) => q.id !== Qcrm.id && q.id !== Qtools.id) };
  const book = XLSX.read(buildAiReadinessExcelBuffer({ ...payload, template: removedBoth, responses: answers }), { type: "buffer" });
  const values = (XLSX.utils.sheet_to_json(book.Sheets["Risposte singole"]) as Array<Record<string, unknown>>).map((row) => row.Risposta);
  assert.deepEqual(values, ["Altro: Un programma nostro", "Altro", "opttool00001, Altro: Uno mio"]);
  assert.ok(!JSON.stringify(values).includes(CHOICE_OTHER));
});

test("(privacy) «Risposte singole»: only submitted questionnaires, never a draft", () => {
  const payload = exportPayload(true);
  const draft = { respondentId: "r9", pseudonymousId: "p9", status: "draft", answers: [answer(Qcrm, CHOICE_OTHER, "Una bozza mai inviata")], derivedScores: null, submittedAt: null };
  const erased = { respondentId: "r8", pseudonymousId: "p8", status: "privacy_deleted", answers: [answer(Qcrm, "optcrm000002")], derivedScores: null, submittedAt: null };
  const book = XLSX.read(buildAiReadinessExcelBuffer({ ...payload, responses: [...payload.responses, draft, erased] }), { type: "buffer" });
  const rows = XLSX.utils.sheet_to_json(book.Sheets["Risposte singole"]) as Array<Record<string, unknown>>;
  assert.ok(!JSON.stringify(rows).includes("Una bozza mai inviata"), "la bozza non c'è");
  assert.ok(!rows.some((row) => row.Persona === "p9" || row.Persona === "p8"));
  assert.equal(new Set(rows.map((row) => row.Persona)).size, exportPeople.length, "chi ha inviato, tutti");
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
  // Sotto la soglia (privacy): nemmeno quante risposte, solo la soglia (prima «dati insufficienti (5/6)»).
  const below = pdfLines(buildAiReadinessPdfBuffer(exportPayload(true, 6)));
  assert.ok(below.includes(`${Qcrm.label} (solo per Vendite): sotto soglia (servono 6 risposte)`), below.join("\n"));
  assert.ok(!below.some((line) => line.includes("5/6") || line.startsWith(`${Qcrm.label} (solo per Vendite): 5`)));
  // Venti domande con quattro opzioni: più di 52 righe, più pagine, nessuna riga persa.
  const twenty = Array.from({ length: 20 }, (_, i) => ({ ...exportPayload(true).dashboard.choices![0], id: `custom-q${i}`, label: `Domanda ${i + 1}` }));
  const long = buildAiReadinessPdfBuffer({ ...exportPayload(true), dashboard: { ...exportPayload(true).dashboard, choices: twenty } });
  const text = long.toString("latin1");
  assert.ok((text.match(/\/Type \/Page /g) ?? []).length >= 3, "più pagine");
  assert.match(text, /\/Count \d+/);
  assert.ok(pdfLines(long).includes("Domanda 20 (solo per Vendite): 5 risposte"), "l'ultima domanda c'è");
  // Una parola più lunga della riga (un'opzione di 120 caratteri senza spazi) si spezza: la riga del PDF non va a capo da
  // sola e uscirebbe dalla pagina.
  const word = "x".repeat(120);
  assert.deepEqual(splitPdfLines(`- ${word}: 4 (80 %)`), ["-", "x".repeat(88), `${"x".repeat(32)}: 4 (80 %)`]);
  assert.deepEqual(splitPdfLines("parole corte, come prima"), ["parole corte, come prima"]);
  const wide = buildAiReadinessPdfBuffer({ ...exportPayload(true), dashboard: { ...exportPayload(true).dashboard, choices: [{ ...exportPayload(true).dashboard.choices![0], label: word }] } });
  assert.ok(pdfLines(wide).every((line) => line.length <= 88), "nessuna riga più lunga della pagina");
  assert.ok(pdfLines(wide).join("").includes(word), "la parola c'è tutta");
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
