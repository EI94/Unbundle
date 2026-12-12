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
  answeredChoiceIds,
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
  hasChoice,
  isAddedChoice,
  isOtherLabel,
  isScoredQuestion,
  levelLabelsFrom,
  narrowsAreas,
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
import { AREA_ERRORS, AREA_TRANSVERSAL, areaChoice, blockedMoveChoices, blockedMoves, normalizeAreaName, regroupingReveals, respondentMoveCheck, type ChoiceScope, type MovePerson, type ReadinessAreasConfig } from "./areas.ts";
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
  const existing = { type: "single_choice" as const, options: made.options };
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

test("(P1, owner's decision 12/12/2026: «più lasco») with submitted answers: options are renamed, added and removed, «Altro» goes off, any maximum, single → multi; only multi → single is refused", () => {
  const options = storedChoiceOptions(crm.options);
  const existing = { type: "single_choice" as const, options };
  const rows = (keep: string[], more: Array<{ id?: string; label: string }> = []) => [...options.filter((o) => keep.includes(o.id)).map((o) => ({ id: o.id, label: o.label })), ...more.map((r) => ({ id: r.id ?? "", label: r.label }))];
  const plan = (keep: string[], answered: boolean, more: { type?: "single_choice" | "multi_choice"; allowOther?: boolean; add?: Array<{ label: string }>; rename?: Record<string, string> } = {}) =>
    planChoice({
      existing,
      input: { type: more.type ?? "single_choice", rows: rows(keep, more.add).map((r) => ({ ...r, label: more.rename?.[r.id] ?? r.label })), allowOther: more.allowOther ?? true, maxChoices: "" },
      answered,
    });
  const [a, b, c] = options.map((o) => o.id);
  for (const answered of [false, true]) {
    // Togliere un'opzione, o due aggiungendone una: le rimaste tengono il loro id (le loro risposte).
    const fewer = plan([a, c], answered);
    assert.deepEqual(fewer.ok && fewer.options.map((o) => o.id), [a, c], `togliere (${answered})`);
    const swapped = plan([a], answered, { add: [{ label: "Un CRM in cloud" }] });
    assert.deepEqual(swapped.ok && [swapped.options[0].id, swapped.options.length], [a, 2], `togliere due e aggiungerne una (${answered})`);
    // Rinominare e aggiungere.
    const renamed = plan([a, b, c], answered, { rename: { [a]: "Fogli di calcolo" }, add: [{ label: "Un CRM in cloud" }] });
    assert.deepEqual(renamed.ok && renamed.options.map((o) => [o.id === a, o.label]), [[true, "Fogli di calcolo"], [false, "Gestionale"], [false, "Nessuno"], [false, "Un CRM in cloud"]]);
    // «Altro» si spegne, e da singola si passa a multipla.
    assert.equal(plan([a, b, c], answered, { allowOther: false }).ok, true, `«Altro» spento (${answered})`);
    assert.equal(plan([a, b, c], answered, { type: "multi_choice" }).ok, true, `da singola a multipla (${answered})`);
    // Un'opzione svuotata: si scrive, o si toglie con «Togli».
    assert.deepEqual(plan([a, b, c], answered, { rename: { [a]: "  " } }), { ok: false, error: CH.errors.empty, field: "options" });
  }
  // «Al massimo», anche con risposte: si alza, si abbassa, nasce o si toglie (vale per le risposte nuove); sempre entro le scelte.
  const multi = { type: "multi_choice" as const, options: storedChoiceOptions(tools.options) };
  const multiRows = multi.options.map((o) => ({ id: o.id, label: o.label }));
  const max = (to: string) => planChoice({ existing: multi, input: { type: "multi_choice", rows: multiRows, allowOther: false, maxChoices: to }, answered: true });
  assert.deepEqual(
    ["3", "1", "2", ""].map((to) => {
      const p = max(to);
      return p.ok ? (p.maxChoices ?? null) : p.error;
    }),
    [3, 1, 2, null],
  );
  assert.deepEqual(max("4"), { ok: false, error: "«Al massimo» va da 1 a 3.", field: "maxChoices" });
  // Da multipla a singola, solo senza risposte: una risposta con più scelte non entrerebbe in una scelta singola.
  const toSingle = (answered: boolean) => planChoice({ existing: multi, input: { type: "single_choice", rows: multiRows, allowOther: false, maxChoices: "" }, answered });
  assert.equal(toSingle(false).ok, true);
  assert.deepEqual(toSingle(true), { ok: false, error: CH.errors.typeLocked, field: "answerType" });
  assert.equal(CH.errors.typeLocked, "La domanda ha già delle risposte: resta una scelta multipla. Per una scelta singola si può aggiungere una domanda nuova al posto di questa.");
  // La nota del modulo di una domanda con risposte.
  assert.equal(CH.answered(true), "Ci sono già risposte e restano salvate: la scelta di un'opzione tolta, o di «Altro» mentre è spento, smette di contare; chi l'ha fatta resta fra chi ha risposto. «Al massimo» vale per le risposte nuove; una scelta multipla non torna singola.");
  assert.equal(CH.answered(false), "Ci sono già risposte e restano salvate: la scelta di un'opzione tolta, o di «Altro» mentre è spento, smette di contare; chi l'ha fatta resta fra chi ha risposto. Se diventa multipla, non torna singola.");
  assert.doesNotMatch(CH.answered(false), /Al massimo/, "una singola non ha massimo");
  // I blocchi di prima non ci sono più (le opzioni, «Altro», il massimo e le aree fermi con una risposta).
  for (const gone of ["optionsLocked", "otherLocked", "maxLowered", "maxAdded", "emptyKept"]) assert.equal(gone in CH.errors, false, gone);
  for (const gone of ["locked", "keptOption", "maxHintLocked"]) assert.equal(gone in CH, false, gone);
  assert.equal("locked" in CH.areas, false);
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

test("(races) only multi → single relies on «no submitted answers», and the write rechecks it; every other change goes with answers too", () => {
  const options = storedChoiceOptions(tools.options);
  const [a, b] = options.map((o) => o.id);
  const multi = { type: "multi_choice" as const, options };
  const single = { type: "single_choice" as const, options };
  const input = (type: "single_choice" | "multi_choice", more: Partial<{ rows: Array<{ id: string; label: string }>; allowOther: boolean; maxChoices: string }> = {}) => ({
    type,
    rows: options.map((o) => ({ id: o.id, label: o.label })),
    allowOther: false,
    maxChoices: "",
    ...more,
  });
  const needs = (i: Parameters<typeof planChoice>[0]) => {
    assert.equal(planChoice(i).ok, true, "senza risposte si può");
    return choiceNeedsNoAnswers(i);
  };
  assert.equal(needs({ existing: multi, input: input("single_choice"), answered: false }), true, "da multipla a singola");
  // Tutto il resto va anche con risposte: niente da ricontrollare.
  assert.equal(needs({ existing: single, input: input("multi_choice"), answered: false }), false, "da singola a multipla");
  assert.equal(needs({ existing: multi, input: input("multi_choice", { rows: options.filter((o) => o.id !== a).map((o) => ({ id: o.id, label: o.label })) }), answered: false }), false, "un'opzione tolta");
  assert.equal(needs({ existing: multi, input: input("multi_choice", { rows: [{ id: b, label: "Posta" }, { id: "", label: "Chat" }] }), answered: false }), false, "le opzioni sostituite");
  assert.equal(needs({ existing: multi, input: input("multi_choice", { allowOther: true }), answered: false }), false, "«Altro» acceso o spento");
  assert.equal(needs({ existing: multi, input: input("multi_choice", { maxChoices: "1" }), answered: false }), false, "«Al massimo» nuovo o abbassato");
  // Una domanda nuova, o un salvataggio già deciso con risposte (il piano stesso si rifiuta): niente da ricontrollare.
  assert.equal(needs({ existing: null, input: input("single_choice"), answered: false }), false);
  assert.equal(choiceNeedsNoAnswers({ existing: multi, input: input("single_choice"), answered: true }), false, "con risposte il piano stesso si rifiuta");
});

test("(owner's decision 12/12/2026, privacy review B1) after the answers: an option removed or «Altro» off leave only their row; how many answered, the threshold and the % base stay; «Altro» back on counts again", () => {
  const all = people([
    ["Vendite", 3, [answer(Qcrm, "optcrm000001")]],
    ["Vendite", 1, [answer(Qcrm, "optcrm000002")]],
    ["Vendite", 2, [answer(Qcrm, CHOICE_OTHER, "Uno strumento nostro")]],
  ]);
  const results = (question: AiReadinessQuestion, threshold = 3, who = all) => choiceResults({ questions: [question], people: who, areas: AREAS, threshold })[0];
  const counts = (question: AiReadinessQuestion) => {
    const r = results(question);
    return [r.answered, r.visible, r.options?.map((o) => [o.label, o.count, o.percent]), r.other ? [r.other.count, r.other.percent] : null];
  };
  assert.deepEqual(counts(Qcrm), [6, true, [["Foglio di calcolo", 3, 50], ["Gestionale", 1, 17], ["Nessuno", 0, 0]], [2, 33]]);
  // «Gestionale» tolto: sparisce la sua riga e basta. Chi l'aveva scelto resta fra le 6 persone che hanno risposto (la
  // sua risposta è salvata): le percentuali restano sulle 6 e ora sommano meno di 100.
  const withoutGestionale = { ...Qcrm, options: Qcrm.options!.filter((o) => o.value !== "optcrm000002") };
  assert.deepEqual(counts(withoutGestionale), [6, true, [["Foglio di calcolo", 3, 50], ["Nessuno", 0, 0]], [2, 33]]);
  // «Altro» spento: sparisce la riga di «Altro»; riacceso, torna. Le 6 persone restano 6.
  assert.deepEqual(counts({ ...withoutGestionale, allowOther: false }), [6, true, [["Foglio di calcolo", 3, 50], ["Nessuno", 0, 0]], null]);
  assert.deepEqual(counts({ ...withoutGestionale, allowOther: true }), [6, true, [["Foglio di calcolo", 3, 50], ["Nessuno", 0, 0]], [2, 33]]);
  // Sotto la soglia (B1 della revisione): una domanda per Direzione con una persona sola, nota, che ha scelto «Altro».
  // Spegnere «Altro» o togliere l'opzione scelta non cambia «1 risposta»: il numero non dice che cosa aveva scelto.
  const direzione = cfg(["Direzione", "Vendite"]);
  const onlyBoard = { ...Qcrm, areaIds: [direzione.list[0].id] };
  const ceo = people([["Direzione", 1, [answer(Qcrm, CHOICE_OTHER, "Uno strumento nostro")]]]);
  const below = (question: AiReadinessQuestion, who = ceo) => {
    const r = choiceResults({ questions: [question], people: who, areas: direzione, threshold: 5 })[0];
    return [r.answered, r.visible, r.options, r.other];
  };
  for (const question of [onlyBoard, { ...onlyBoard, allowOther: false }]) assert.deepEqual(below(question), [1, false, null, null]);
  const ceoChoseA = people([["Direzione", 1, [answer(Qcrm, "optcrm000001")]]]);
  for (const question of [onlyBoard, { ...onlyBoard, options: onlyBoard.options!.filter((o) => o.value !== "optcrm000001") }]) assert.deepEqual(below(question, ceoChoseA), [1, false, null, null]);
  // Una scelta vuota non è una risposta, come per «ci sono risposte».
  assert.equal(results(Qcrm, 1, people([["Vendite", 2, [answer(Qcrm, "")]], ["Vendite", 1, [answer(Qtools, [])]]])).answered, 0);
  // Da singola a multipla: le risposte di prima contano come una scelta.
  assert.deepEqual(counts({ ...Qcrm, answerType: "multi_choice" }), [6, true, [["Foglio di calcolo", 3, 50], ["Gestionale", 1, 17], ["Nessuno", 0, 0]], [2, 33]]);
  // Una multipla con «Al massimo» abbassato a 1: le risposte già inviate contano con tutte le loro scelte.
  const both = people([["Finanza", 3, [answer(Qtools, ["opttool00001", "opttool00002"])]]]);
  const lower = choiceResults({ questions: [{ ...Qtools, maxChoices: 1 }], people: both, areas: AREAS, threshold: 3 })[0];
  assert.deepEqual([lower.answered, lower.options?.map((o) => o.count)], [3, [3, 3, 0]]);
  // Il controllo conta le stesse persone dei risultati: chi ha inviato una scelta non vuota, qualunque sia
  // (`answeredChoiceIds`, la regola di `hasChoice` e di «ci sono risposte»).
  const ids = [Qcrm.id, Qtools.id];
  assert.deepEqual(answeredChoiceIds(ids, (id) => ({ [Qcrm.id]: "optcrm000002", [Qtools.id]: ["opttool00003"] })[id]), ids, "anche un'opzione tolta");
  assert.deepEqual(answeredChoiceIds(ids, (id) => ({ [Qcrm.id]: [CHOICE_OTHER], [Qtools.id]: [] })[id]), [Qcrm.id], "anche «Altro» spento; un elenco vuoto no");
  assert.deepEqual(answeredChoiceIds(ids, () => ["", null]), []);
  for (const value of ["optcrm000002", CHOICE_OTHER, ["x", ""], "", [], null, ["", 3]]) assert.equal(hasChoice(value), choiceAnswered(Qcrm.id, [{ answers: [{ questionId: Qcrm.id, value }] }]), JSON.stringify(value));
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

test("(P3, P4) counts per option with the percentage, only from the threshold; below, how many answered (owner's decision 12/12/2026) but no counts; «Altro» only as a count", () => {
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
  // Sotto la soglia quante persone hanno risposto, e nient'altro: né i conteggi per opzione né «Altro» (decisione del
  // titolare, 12/12/2026: per una domanda limitata ad aree piccole dice quante hanno partecipato).
  const few = choiceResults({ questions: template.questions, people: all.slice(0, 4), areas: AREAS, threshold: 5 })[0];
  assert.deepEqual([few.answered, few.visible, few.options, few.other], [4, false, null, null]);
  assert.deepEqual(Object.keys(few).sort(), ["answered", "areas", "id", "label", "limited", "multiple", "options", "other", "visible"]);
  assert.equal(choiceResults({ questions: template.questions, people: [], areas: AREAS, threshold: 5 })[0].answered, 0, "nessuna risposta: 0");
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
  // Il controllo fra due letture da solo lascia passare due passi che insieme rivelano: {Vendite, Finanza} → {Logistica}
  // → {Vendite} vanno uno per uno (ogni volta una parte non si vede), mentre il cambio diretto si rifiuta: la differenza
  // è la persona di Finanza. Per questo, con risposte, le aree di una domanda a scelta si possono solo allargare
  // (`planChoice`, il test qui sotto): il primo passo toglie Vendite e Finanza, e si ferma lì.
  const pair: ChoiceScope = { id: Qcrm.id, areaIds: [VENDITE, FINANZA] };
  const logistics: ChoiceScope = { id: Qcrm.id, areaIds: [LOGISTICA] };
  const step = (from: ChoiceScope, to: ChoiceScope) => regroupingReveals({ people: group, unitAfter: same, before: AREAS, after: AREAS, threshold: 5, questions: { before: [from], after: [to] } });
  assert.deepEqual([step(pair, logistics), step(logistics, crmScope)], [{ ok: true }, { ok: true }], "due passi: ognuno va");
  assert.deepEqual(step(pair, crmScope), { ok: false, people: 1, question: Qcrm.id }, "in un passo solo si rifiuta");
  assert.equal(narrowsAreas([VENDITE, FINANZA], [LOGISTICA], AREAS.list.map((a) => a.id)), true, "con risposte, già il primo passo si rifiuta");
  // (Revisione della privacy, B2) Le persone dei gruppi delle domande sono chi ha risposto, qualunque siano adesso le
  // opzioni e «Altro» (`answeredChoiceIds` sulle scelte salvate): v0 ha scelto solo «Altro», v1 solo un'opzione poi
  // tolta, e restano nel gruppo. Togliere un'opzione o spegnere «Altro», anche nello stesso salvataggio che allarga le
  // aree, non cambia né il menu né il controllo, e il numero di un rifiuto conta chi entra o esce, mai per opzione.
  const saved: Array<[string, string, unknown]> = [
    ["v0", "Vendite", CHOICE_OTHER],
    ["v1", "Vendite", "optcrm000002"],
    ...[2, 3, 4, 5].map((n): [string, string, unknown] => [`v${n}`, "Vendite", "optcrm000001"]),
    ["f0", "Finanza", "optcrm000003"],
  ];
  const byStored = saved.map(([id, unit, value]): MovePerson => ({ id, unit, answered: true, choices: answeredChoiceIds([Qcrm.id], () => value) }));
  assert.ok(byStored.every((p) => p.choices?.includes(Qcrm.id)), "tutte le persone che hanno risposto");
  assert.deepEqual(regroupingReveals({ people: byStored, unitAfter: same, before: AREAS, after: AREAS, threshold: 5, questions: { before: [crmScope], after: [wider] } }), { ok: false, people: 1, question: Qcrm.id }, "6 → 7: entra la persona di Finanza, qualunque cosa abbia scelto");
  const menu = blockedMoves(byStored, AREAS, 5, [crmScope]);
  assert.deepEqual([menu.get("v0"), menu.get("v1")], [menu.get("v2"), menu.get("v2")], "chi ha scelto solo «Altro» o un'opzione tolta ha il menu di tutti");
  // I messaggi dicono quale gruppo e per quante persone (decisione del titolare, 12/12/2026: i messaggi spiegano).
  assert.equal(AREA_ERRORS.revealsChange("options", 1, true, true), "Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per questa persona e si capirebbe che cosa ha scelto. Questa rilevazione tiene la lettura di adesso; le aree predefinite si possono usare dalla prossima, anche copiando questo elenco con «Copia da un'altra rilevazione».");
  assert.ok(AREA_ERRORS.revealsChange("match", 3, true, true).startsWith("Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per queste 3 persone e si capirebbe che cosa hanno scelto."));
  assert.equal(CH.areas.reveals(2), "Ora non si può: i conteggi di questa domanda cambierebbero solo per 2 persone e si capirebbe che cosa hanno scelto. Le aree della domanda restano quelle di adesso.");
  assert.equal(CH.areas.reveals(1), "Ora non si può: i conteggi di questa domanda cambierebbero solo per una persona e si capirebbe che cosa ha scelto. Le aree della domanda restano quelle di adesso.");
});

test("(privacy review 12/12/2026) with answers a choice question's areas only widen: the 3-save differencing and the multi-step chain stop at the narrowing step; widening and clearing deleted areas still go", () => {
  const board = cfg(["Vendite", "Marketing", "Direzione", "Acquisti"]);
  const [VEN, MAR, DIR, ACQ] = board.list.map((a) => a.id);
  const listed = board.list.map((a) => a.id);
  const options = storedChoiceOptions(crm.options);
  const existing = { type: "single_choice" as const, options };
  const input = { type: "single_choice" as const, rows: options.map((o) => ({ id: o.id, label: o.label })), allowOther: true, maxChoices: "" };
  const save = (saved: string[], next: string[], answered = true) => planChoice({ existing, input, answered, areas: { saved, next, listed } });
  const refused = { ok: false, error: CH.areas.narrowed, field: "areaIds" };
  // Il caso della revisione: una domanda a cui hanno risposto tutti (Vendite 6, Marketing 5) e l'amministratore delegato,
  // da solo in Direzione. Tre salvataggi, ognuno passa il controllo fra due letture: (1) a {Vendite} (12 → 6), (2) ad
  // Acquisti, vuota (dopo, sotto la soglia: nessun confronto), (3) a {Vendite, Direzione} (prima, sotto la soglia); la
  // lettura (1) e la (3) differiscono per lui.
  const people = [...many("v", "Vendite", 6, [Qcrm.id]), ...many("m", "Marketing", 5, [Qcrm.id]), ...many("d", "Direzione", 1, [Qcrm.id])];
  const scope = (areaIds: string[]): ChoiceScope => ({ id: Qcrm.id, areaIds });
  const step = (from: string[], to: string[]) => regroupingReveals({ people, unitAfter: (p) => p.unit, before: board, after: board, threshold: 5, questions: { before: [scope(from)], after: [scope(to)] } });
  assert.deepEqual([step([], [VEN]), step([VEN], [ACQ]), step([ACQ], [VEN, DIR])], [{ ok: true }, { ok: true }, { ok: true }], "il controllo da solo li lascia passare");
  // Con risposte si ferma al primo passo, e anche al secondo: sono restringimenti.
  assert.deepEqual(save([], [VEN]), refused, "(1) da tutti a un limite");
  assert.deepEqual(save([VEN], [ACQ]), refused, "(2) verso un'altra area");
  // La catena attraverso letture che si vedono: {Vendite} → {Vendite, Marketing} → {Marketing, Direzione}. Il primo passo
  // allarga (e passa dal controllo: 6 → 11), il secondo toglie Vendite: rifiutato.
  assert.equal(save([VEN], [VEN, MAR]).ok, true);
  assert.deepEqual(step([VEN], [VEN, MAR]), { ok: true });
  assert.deepEqual(save([VEN, MAR], [MAR, DIR]), refused);
  // Allargare resta permesso, e bloccato dal controllo come prima quando cambierebbe per poche persone: 11 → 12.
  assert.equal(save([VEN, MAR], [VEN, MAR, DIR]).ok, true);
  assert.deepEqual(step([VEN, MAR], [VEN, MAR, DIR]), { ok: false, people: 1, question: Qcrm.id });
  // Togliere il limite (tutti) è il cambio più largo; lo stesso elenco in un altro ordine non è un cambio.
  assert.equal(save([VEN], []).ok, true);
  assert.equal(save([], []).ok, true);
  assert.equal(save([VEN, MAR], [MAR, VEN]).ok, true);
  // Un'area che non è più nell'elenco non comprende nessuno: «Togli il limite» la toglie anche con risposte.
  assert.equal(save(["area9999", VEN], [VEN]).ok, true);
  assert.equal(save(["area9999"], [MAR]).ok, true, "da nessuno a Marketing: si allarga");
  // Senza risposte si cambia tutto; ma restringere conta su «nessuna risposta inviata», e la scrittura lo ricontrolla.
  assert.equal(save([VEN], [MAR], false).ok, true);
  const needs = (saved: string[], next: string[]) => choiceNeedsNoAnswers({ existing, input, answered: false, areas: { saved, next, listed } });
  assert.deepEqual([needs([VEN], [MAR]), needs([], [VEN]), needs([VEN], [VEN, MAR]), needs([VEN], []), needs(["area9999", VEN], [VEN])], [true, true, false, false, false]);
  assert.deepEqual(
    [narrowsAreas([], [], listed), narrowsAreas([], [VEN], listed), narrowsAreas([VEN], [], listed), narrowsAreas([VEN], [VEN, MAR], listed), narrowsAreas([VEN, MAR], [VEN], listed), narrowsAreas(["area9999"], [MAR], listed)],
    [false, true, false, false, true, false],
  );
  // Le parole: il rifiuto, e le righe del modulo.
  assert.equal(CH.areas.narrowed, "La domanda ha già delle risposte: le sue aree si possono solo aggiungere. Per toglierne una si può aggiungere una domanda nuova al posto di questa.");
  assert.equal(CH.areas.widenOnly, "Ci sono già risposte: le aree si possono solo aggiungere.");
  assert.equal(CH.areas.everyoneStays, "Ci sono già risposte: la vedono tutti, e resta così.");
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
  // Logistica 6 si vede: chi esce da Logistica (6 → 5), per il punteggio; chi da Finanza va in Logistica, per tutti e due.
  const loud = blockedMoves(group(6), AREAS, 5, questions);
  assert.deepEqual(loud.get("l0"), { choices: ["trasversale", "area:area0000", "area:area0001"], why: "score" });
  assert.deepEqual(loud.get("f0"), { choices: ["trasversale", "area:area0002"], why: "both" });
  // Il motivo dice quale gruppo cambierebbe (decisione del titolare, 12/12/2026: i messaggi spiegano).
  assert.equal(AREA_ERRORS.revealsChoice, "Ora non si può: i conteggi di una domanda a scelta cambierebbero solo per questa persona e si capirebbe che cosa ha scelto. Si può spostare chi non ha ancora risposto.");
  assert.equal(AREA_ERRORS.revealsBoth, "Ora non si può: il punteggio di un'area o i conteggi di una domanda a scelta cambierebbero solo per questa persona, e si capirebbe la sua risposta. Si può spostare chi non ha ancora risposto.");
  assert.deepEqual(blockedMoveChoices(group(6), AREAS, 5, questions), new Map([...loud].map(([id, b]) => [id, b.choices])));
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

test("(P7) Excel: «Domande a scelta» with question, option, count and %; below the threshold one row with how many answered and no counts; «Altro» texts only in the single answers sheet", () => {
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
  // Sotto la soglia: una riga, con quante risposte ma senza conteggi (decisione del titolare, 12/12/2026).
  const below = XLSX.read(buildAiReadinessExcelBuffer(exportPayload(false, 6)), { type: "buffer" });
  assert.deepEqual((XLSX.utils.sheet_to_json(below.Sheets["Domande a scelta"], { header: 1, defval: "" }) as unknown[][]).slice(1), [
    [Qcrm.label, "Vendite", 5, "sotto soglia: servono 6 risposte", "", ""],
    [Qtools.label, "", 5, "sotto soglia: servono 6 risposte", "", ""],
  ]);
  // Soglia 1 e nessuna risposta: al singolare.
  assert.equal(READINESS_TEXT.results.choiceBelow(1), "sotto soglia: serve 1 risposta");
});

test("(RB-1, owner's decision 12/12/2026) «Risposte singole»: an option removed after the answers, or a whole question removed, says «Opzione tolta», never an id; «Altro: testo» also while «Altro» is off; never __altro__", () => {
  const payload = exportPayload(true);
  const sent = (i: number, ...given: AiReadinessAnswer[]) => ({ respondentId: `r${i}`, pseudonymousId: `p${i}`, status: "submitted", answers: given, derivedScores: {}, submittedAt: null });
  const answers = [
    sent(0, answer(Qcrm, CHOICE_OTHER, "Un programma nostro")),
    sent(1, answer(Qcrm, CHOICE_OTHER)),
    sent(2, answer(Qtools, ["opttool00001", CHOICE_OTHER], "Uno mio")),
  ];
  const singles = (definition: typeof template, responses = answers) =>
    (XLSX.utils.sheet_to_json(XLSX.read(buildAiReadinessExcelBuffer({ ...payload, template: definition, responses }), { type: "buffer" }).Sheets["Risposte singole"]) as Array<Record<string, unknown>>).map((row) => row.Risposta);
  // Tutta la domanda tolta: le opzioni non hanno più un testo.
  const removedBoth = { ...template, questions: template.questions.filter((q) => q.id !== Qcrm.id && q.id !== Qtools.id) };
  assert.deepEqual(singles(removedBoth), ["Altro: Un programma nostro", "Altro", "Opzione tolta, Altro: Uno mio"]);
  // Un'opzione tolta da una domanda che c'è ancora, e «Altro» spento: la risposta com'è salvata, con le parole.
  const trimmed = { ...template, questions: template.questions.map((q) => (q.id === Qtools.id ? { ...q, options: q.options!.filter((o) => o.value !== "opttool00001") } : q.id === Qcrm.id ? { ...q, allowOther: false } : q)) };
  const kept = [sent(0, answer(Qcrm, CHOICE_OTHER, "Un programma nostro")), sent(1, answer(Qtools, ["opttool00001", "opttool00002"]))];
  assert.deepEqual(singles(trimmed, kept), ["Altro: Un programma nostro", "Opzione tolta, Traduttore"]);
  assert.equal(READINESS_TEXT.files.removedOption, "Opzione tolta");
  // Più opzioni tolte nella stessa risposta: «Opzione tolta» una volta sola.
  const twoGone = { ...template, questions: template.questions.map((q) => (q.id === Qtools.id ? { ...q, options: q.options!.filter((o) => o.value === "opttool00003") } : q)) };
  assert.deepEqual(singles(twoGone, [sent(0, answer(Qtools, ["opttool00001", "opttool00002", "opttool00003"]))]), ["Opzione tolta, Riassunti"]);
  assert.deepEqual(singles(removedBoth, [sent(0, answer(Qtools, ["opttool00001", "opttool00002"]))]), ["Opzione tolta"]);
  const all = JSON.stringify([...singles(removedBoth), ...singles(trimmed, kept)]);
  assert.ok(!all.includes(CHOICE_OTHER) && !/opt(?:tool|crm)\d/.test(all), all);
  // Una domanda del modello tolta (non aggiunta): il valore di sempre, come prima.
  const base = AI_READINESS_SYSTEM_TEMPLATE.questions.find((q) => q.answerType === "single_choice")!;
  const withoutBase = { ...template, questions: template.questions.filter((q) => q.id !== base.id) };
  assert.deepEqual(singles(withoutBase, [sent(0, answer(base, base.options![0].value))]), [base.options![0].value]);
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
  // Sotto la soglia: come le righe dei team, quante risposte e la soglia, nessun conteggio (decisione del titolare, 12/12/2026).
  const below = pdfLines(buildAiReadinessPdfBuffer(exportPayload(true, 6)));
  assert.ok(below.includes(`${Qcrm.label} (solo per Vendite): dati insufficienti (5/6)`), below.join("\n"));
  assert.ok(below.includes(`${Qtools.label}: dati insufficienti (5/6)`));
  assert.equal(READINESS_TEXT.files.pdf.teamBelow(5, 6), "dati insufficienti (5/6)", "la stessa forma dei team");
  assert.ok(!below.some((line) => line.startsWith("- ")), "nessuna riga di opzione");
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
