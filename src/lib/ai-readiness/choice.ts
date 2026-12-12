/**
 * Le domande a scelta aggiunte e le domande limitate ad alcune aree di una rilevazione AI Readiness
 * (docs/ai-readiness/AREE-PREDEFINITE.md §8, Parte B: RB-1 e RB-2).
 *
 * - **RB-1 «Scelta singola» e «Scelta multipla»** (P1, P2): le opzioni le scrive chi gestisce la rilevazione, da 2 a 20,
 *   ognuna al massimo 120 caratteri, nessun doppione a parte maiuscole e minuscole, ognuna con un id fisso: rinominarla
 *   tiene le sue risposte. «Altro (specificare)» e, per la multipla, «al massimo N scelte» sono facoltativi. Fuori da
 *   ogni punteggio (`unscored`). (Decisione del titolare, 12/12/2026: «più lasco») Anche con risposte inviate si
 *   rinominano, si aggiungono e si tolgono opzioni, «Altro» si spegne, «Al massimo» cambia come si vuole e la singola
 *   diventa multipla: le risposte restano salvate, e una scelta che la domanda non ha più smette di contare nella riga
 *   della sua opzione (`chosenValues`), mentre chi l'aveva fatta resta fra chi ha risposto (`hasChoice`). Solo da
 *   multipla a singola serve che nessuno abbia ancora risposto.
 * - **RB-2** (P5): con le aree predefinite accese, una domanda aggiunta a scelta o a risposta libera può valere solo per
 *   alcune aree: la vede chi sta in una di quelle aree quando comincia (`areaAtStart`, scritta alla prima risposta
 *   salvata); «Trasversale» e «Da abbinare» no. Con le aree spente i limiti restano salvati ma non valgono: la vedono
 *   tutti. (Privacy) Le scale no: entrano nei punteggi dell'azienda, e una scala per un'area sola li farebbe con le
 *   risposte di quell'area, senza soglia. Una scala vale sempre per tutti.
 * - **I conteggi** (P3, P4): per opzione, con la percentuale sulle persone che hanno risposto, solo dalla soglia k della
 *   rilevazione; sotto, «sotto soglia» con quante persone hanno risposto (decisione del titolare, 12/12/2026), nessun
 *   conteggio per opzione. Chi ha risposto è chi ha inviato una scelta non vuota, qualunque siano adesso le opzioni
 *   (`hasChoice`). Nessuna lettura per area. Una domanda limitata conta chi sta adesso nelle sue aree
 *   (`inChoiceScope`): per questo i suoi conteggi sono un gruppo del controllo unico dei raggruppamenti (P6,
 *   `regroupingReveals`), con le stesse persone (`answeredChoiceIds`). I testi di «Altro» qui non ci sono mai.
 *
 * Modulo puro: lo usano il server, i componenti e i test.
 */
import { areasActive, inChoiceScope, placeArea, type ChoiceScope, type ReadinessAreasConfig } from "./areas.ts";
import { READINESS_TEXT } from "./dashboard-text.ts";
import type { AiReadinessChoiceResult, AiReadinessQuestion, AiReadinessTemplateDefinition } from "./types";
import type { AiReadinessCustomQuestion } from "./template-scope.ts";

/** P1: da 2 a 20 opzioni, ognuna al massimo 120 caratteri. */
export const CHOICE_OPTIONS_MIN = 2;
export const CHOICE_OPTIONS_MAX = 20;
export const CHOICE_OPTION_MAX = 120;
/** Il valore di «Altro (specificare)» nelle risposte e nei moduli: mai un id di un'opzione (minuscole e cifre). */
export const CHOICE_OTHER = "__altro__";
/** Il testo di «Altro»: al massimo 500 caratteri. */
export const CHOICE_OTHER_MAX = 500;
/** (Igiene dei dati) Al massimo 60 domande aggiunte per rilevazione (scale, libere e a scelta insieme). */
export const ADDED_QUESTIONS_MAX = 60;
/** (Igiene dei dati) Il testo di una domanda, al massimo 300 caratteri; il suo aiuto, al massimo 500. */
export const QUESTION_LABEL_MAX = 300;
export const QUESTION_HELP_MAX = 500;
/** Il campo del testo di «Altro» nel questionario: `question__<id>__altro`. */
export const CHOICE_OTHER_SUFFIX = "__altro";
/** (RB-2) La chiave di `question_scope` con l'area di quando la persona ha cominciato. */
export const START_AREA_KEY = "areaAtStart";

const ID = /^[a-z0-9]{6,32}$/;
const C = READINESS_TEXT.questions.choices;

export type ChoiceType = "single_choice" | "multi_choice";

export function isChoiceType(value: unknown): value is ChoiceType {
  return value === "single_choice" || value === "multi_choice";
}

/** Una domanda a scelta aggiunta da chi gestisce (fuori dal punteggio), non una scelta del modello di base. */
export function isAddedChoice(question: Pick<AiReadinessQuestion, "answerType" | "unscored">): boolean {
  return question.unscored === true && isChoiceType(question.answerType);
}

/** Entra nel punteggio: non le risposte libere, non le scelte aggiunte (P2). */
export function isScoredQuestion(question: Pick<AiReadinessQuestion, "answerType" | "unscored">): boolean {
  return question.answerType !== "text" && question.unscored !== true;
}

export interface ChoiceOption {
  id: string;
  label: string;
}

/**
 * (Igiene dei dati) I caratteri che non si vedono. Quelli che Unicode dice di non mostrare (`Default_Ignorable_Code_Point`):
 * quelli che girano il verso del testo (bidi: U+202A-U+202E, U+2066-U+2069, U+200E, U+200F, U+061C), quelli a larghezza
 * zero (U+200B-U+200D, U+2060-U+2064, U+FEFF), il trattino morbido (U+00AD), i riempitivi hangul (U+115F, U+1160, U+3164,
 * U+FFA0), U+180E, il segno di unione U+034F, i selettori di variante (U+FE00-U+FE0F, U+E0100-U+E01EF) e i caratteri tag
 * (U+E0000-U+E007F). In più i simboli vuoti che sembrano spazi: il braille vuoto (U+2800) e U+1D159. Con loro due opzioni
 * uguali a vederle sarebbero diverse, un testo sembrerebbe vuoto o si leggerebbe al contrario nei risultati e nei file.
 * Il testo italiano (lettere accentate, apostrofi, «», —, …) e gli spazi restano; un'emoji composta perde l'unione.
 */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\u2800\u{1D159}]/gu;

/** Un testo scritto da una persona, senza i caratteri che non si vedono (`INVISIBLE`). */
export function stripInvisible(text: string): string {
  return text.replace(INVISIBLE, "");
}

/** Il testo di un'opzione come si scrive: senza spazi in più e senza caratteri che non si vedono. */
export function cleanOptionLabel(label: string): string {
  return stripInvisible(label).replace(/\s+/g, " ").trim();
}

/** Il testo o l'aiuto di una domanda, come si salva: senza caratteri che non si vedono e senza spazi ai bordi. */
export function cleanQuestionText(text: string): string {
  return stripInvisible(text).trim();
}

/**
 * (Igiene dei dati) Al massimo `max` unità di un testo, senza spezzare un carattere fatto di due (un'emoji): una metà sola
 * il JSON la scrive come `\ud83d` e Postgres rifiuta il `jsonb`, cioè il salvataggio fallirebbe.
 */
export function capText(text: string, max: number): string {
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** (Igiene dei dati) Un livello di una scala: al massimo 160 caratteri. */
export const LEVEL_LABEL_MAX = 160;

/**
 * (Igiene dei dati) I cinque livelli di una scala dal modulo (`level1`…`level5`), come il testo della domanda: senza
 * caratteri che non si vedono, senza spazi ai bordi, al massimo 160 caratteri. Tutti vuoti: undefined (i livelli di
 * sempre); solo alcuni: null (si scrivono tutti o nessuno). Un livello fatto solo di caratteri che non si vedono è vuoto.
 */
export function levelLabelsFrom(values: readonly unknown[]): Array<{ value: number; label: string }> | null | undefined {
  const labels = [0, 1, 2, 3, 4].map((i) => (typeof values[i] === "string" ? capText(cleanQuestionText(values[i] as string), LEVEL_LABEL_MAX) : ""));
  if (labels.every((label) => label.length === 0)) return undefined;
  if (labels.some((label) => label.length === 0)) return null;
  return labels.map((label, i) => ({ value: i + 1, label }));
}

const optionKey = (label: string) => cleanOptionLabel(label).toLowerCase();

/** «Altro», «ALTRO», «Altro (specificare)»: un'opzione che fa il lavoro di «Altro (specificare)». */
export function isOtherLabel(label: string): boolean {
  const letters = optionKey(label).replace(/[^\p{L}]/gu, "");
  return letters === "altro" || letters === "altrospecificare";
}

/** Un id fisso per un'opzione nuova: 12 caratteri, minuscole e cifre. */
export function newOptionId(random: () => string = () => crypto.randomUUID()): string {
  return random().replace(/-/g, "").slice(0, 12).toLowerCase();
}

/** Le opzioni salvate, lette con prudenza: id validi e diversi, testi puliti; un'opzione strana si salta. */
export function storedChoiceOptions(raw: unknown): ChoiceOption[] {
  if (!Array.isArray(raw)) return [];
  const ids = new Set<string>();
  const options: ChoiceOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || options.length >= CHOICE_OPTIONS_MAX) continue;
    const { id, label } = item as Record<string, unknown>;
    if (typeof id !== "string" || !ID.test(id) || ids.has(id) || typeof label !== "string") continue;
    const clean = capText(cleanOptionLabel(label), CHOICE_OPTION_MAX);
    if (!clean) continue;
    ids.add(id);
    options.push({ id, label: clean });
  }
  return options;
}

/** (RB-2) Le aree salvate di una domanda: id validi, senza doppioni. */
export function storedAreaIds(raw: unknown): string[] {
  return Array.isArray(raw) ? [...new Set(raw.filter((x): x is string => typeof x === "string" && ID.test(x)))] : [];
}

/** «Al massimo N scelte» salvato: un intero da 1 al numero delle scelte possibili, se no nessun limite. */
export function storedMaxChoices(raw: unknown, choosable: number): number | undefined {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= choosable ? raw : undefined;
}

/**
 * Una domanda a scelta aggiunta come la usano il questionario, i conteggi e il controllo: le opzioni con il loro id come
 * valore, «Altro», il massimo, le aree. null se è salvata male (meno di 2 opzioni).
 */
export function addedChoiceQuestion(custom: AiReadinessCustomQuestion): Pick<AiReadinessQuestion, "answerType" | "options" | "allowOther" | "maxChoices" | "areaIds"> | null {
  if (!isChoiceType(custom.answerType)) return null;
  const options = storedChoiceOptions(custom.options);
  if (options.length < CHOICE_OPTIONS_MIN) return null;
  const allowOther = custom.allowOther === true;
  const max = custom.answerType === "multi_choice" ? storedMaxChoices(custom.maxChoices, options.length + (allowOther ? 1 : 0)) : undefined;
  const areaIds = storedAreaIds(custom.areaIds);
  return {
    answerType: custom.answerType,
    options: options.map((option) => ({ value: option.id, label: option.label })),
    ...(allowOther ? { allowOther: true } : {}),
    ...(max ? { maxChoices: max } : {}),
    ...(areaIds.length ? { areaIds } : {}),
  };
}

/**
 * (P6) Le domande a scelta aggiunte di una rilevazione, per il controllo unico: le loro aree e le loro opzioni. Dal
 * questionario com'è dopo le modifiche (`applyTemplateOverrides` sui pilastri inclusi): le stesse domande che contano i
 * risultati, quindi niente che `applyTemplateOverrides` salta (una sezione fuori dai pilastri inclusi, un testo vuoto,
 * una domanda rimossa o salvata male).
 */
export function choiceScopesOf(definition: Pick<AiReadinessTemplateDefinition, "questions">): Array<ChoiceScope & { question: Pick<AiReadinessQuestion, "answerType" | "options" | "allowOther"> }> {
  return definition.questions.filter(isAddedChoice).map((question) => ({ id: question.id, areaIds: [...(question.areaIds ?? [])], question }));
}

/**
 * (P6) Le domande a scelta (`questionIds`) a cui una persona che ha inviato le risposte ha risposto: una scelta inviata
 * non vuota (`hasChoice`), qualunque siano adesso le opzioni e «Altro». Sono i gruppi del controllo unico e del menu di
 * «Cambia area», le stesse persone del numero delle risposte nei risultati (`choiceResults`). (Revisione della privacy)
 * Mai solo le scelte che la domanda ha ancora: togliere un'opzione o spegnere «Altro» cambierebbe allora i gruppi, il
 * menu e i rifiuti di una persona nota, e direbbe che cosa aveva scelto.
 */
export function answeredChoiceIds(questionIds: readonly string[], valueOf: (questionId: string) => unknown): string[] {
  return questionIds.filter((id) => hasChoice(valueOf(id)));
}

// ── Le risposte ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** La risposta salvata di una persona a una domanda (dalle risposte di un questionario, lette con prudenza). */
export function answerFor(answers: unknown, questionId: string): { value: unknown; other?: unknown } | null {
  if (!Array.isArray(answers)) return null;
  for (const item of answers) {
    if (item && typeof item === "object" && (item as Record<string, unknown>).questionId === questionId) {
      const record = item as Record<string, unknown>;
      return { value: record.value, other: record.other };
    }
  }
  return null;
}

/** Le scelte valide di una risposta: solo opzioni della domanda (e «Altro», se c'è), nell'ordine della domanda. */
export function chosenValues(question: Pick<AiReadinessQuestion, "answerType" | "options" | "allowOther">, value: unknown): string[] {
  const given = new Set((Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string"));
  const allowed = [...(question.options ?? []).map((option) => option.value), ...(question.allowOther ? [CHOICE_OTHER] : [])];
  const chosen = allowed.filter((v) => given.has(v));
  return question.answerType === "single_choice" ? chosen.slice(0, 1) : chosen;
}

/** Il testo di «Altro» com'è salvato: una riga, al massimo 500 caratteri, senza caratteri che non si vedono. */
export function cleanOtherText(raw: unknown): string {
  return typeof raw === "string" ? capText(stripInvisible(raw).replace(/\s+/g, " ").trim(), CHOICE_OTHER_MAX) : "";
}

/** `single`: più scelte in una scelta singola (era una scelta multipla quando la pagina si è aperta). */
export type ChoiceAnswerError = "invalid" | "single" | "tooMany" | "otherMissing";

/**
 * Le scelte di una persona per una domanda a scelta aggiunta, dal modulo o dalla bozza. Solo opzioni della domanda (e
 * «Altro», se c'è), nell'ordine della domanda; il testo di «Altro» solo se «Altro» è scelto. `strict` (l'invio): una
 * scelta che la domanda non ha, più scelte in una scelta singola, più del massimo o «Altro» senza testo sono errori;
 * nella bozza si tiene quello che vale. Oltre il massimo (abbassato mentre la pagina era aperta) la bozza tiene tutte le
 * scelte: niente si toglie di nascosto, l'invio dice «Puoi sceglierne al massimo N». `answer` null: nessuna scelta.
 */
export function readChoiceAnswer(
  question: Pick<AiReadinessQuestion, "answerType" | "options" | "allowOther" | "maxChoices">,
  raw: unknown,
  otherRaw: unknown,
  strict: boolean,
): { ok: true; answer: { value: string | string[]; other?: string } | null } | { ok: false; error: ChoiceAnswerError } {
  const values = (Array.isArray(raw) ? raw : [raw]).filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean);
  const allowed = [...(question.options ?? []).map((option) => option.value), ...(question.allowOther ? [CHOICE_OTHER] : [])];
  const unique = [...new Set(values)];
  if (strict && unique.some((v) => !allowed.includes(v))) return { ok: false, error: "invalid" };
  let chosen = allowed.filter((v) => unique.includes(v));
  if (question.answerType === "single_choice" && chosen.length > 1) {
    if (strict) return { ok: false, error: "single" };
    chosen = [unique.find((v) => allowed.includes(v)) as string];
  }
  const max = question.answerType === "multi_choice" ? question.maxChoices : undefined;
  if (strict && max && chosen.length > max) return { ok: false, error: "tooMany" };
  if (chosen.length === 0) return { ok: true, answer: null };
  const other = chosen.includes(CHOICE_OTHER) ? cleanOtherText(otherRaw) : "";
  if (strict && chosen.includes(CHOICE_OTHER) && !other) return { ok: false, error: "otherMissing" };
  return { ok: true, answer: { value: question.answerType === "multi_choice" ? chosen : chosen[0], ...(other ? { other } : {}) } };
}

/**
 * (RB-1) Le scelte mandate che la domanda non ha più ma che una pagina aperta prima poteva offrire: un valore fatto come
 * l'id di un'opzione, o «Altro» quando la domanda non ha più «Altro». Una scelta inventata (un testo qualunque) no.
 */
export function goneChoices(question: Pick<AiReadinessQuestion, "options" | "allowOther">, raw: unknown): string[] {
  const allowed = new Set([...(question.options ?? []).map((option) => option.value), ...(question.allowOther ? [CHOICE_OTHER] : [])]);
  const values = (Array.isArray(raw) ? raw : [raw]).filter((v): v is string => typeof v === "string").map((v) => v.trim());
  return [...new Set(values.filter((v) => !allowed.has(v) && (ID.test(v) || v === CHOICE_OTHER)))];
}

// ── RB-2: chi vede la domanda ────────────────────────────────────────────────────────────────────────────────────────

/** L'area presa quando la persona ha cominciato: un id, null (nessuna area), undefined se non è stata presa. */
export function startAreaOf(scope: unknown): string | null | undefined {
  if (!scope || typeof scope !== "object" || Array.isArray(scope) || !Object.hasOwn(scope, START_AREA_KEY)) return undefined;
  const value = (scope as Record<string, unknown>)[START_AREA_KEY];
  return typeof value === "string" && ID.test(value) ? value : null;
}

/** L'area dell'elenco in cui sta adesso una persona (null: nessuna, o aree spente). */
export function currentAreaId(unit: string | null | undefined, cfg: ReadinessAreasConfig | null | undefined): string | null {
  const placed = placeArea(unit, cfg);
  return placed?.kind === "area" ? placed.id : null;
}

/** (P5) L'area che decide le domande di una persona: quella di quando ha cominciato, se c'è; se no quella di adesso. */
export function respondentAreaId(i: { questionScope: unknown; unit: string | null | undefined; areas: ReadinessAreasConfig | null | undefined }): string | null {
  const start = startAreaOf(i.questionScope);
  return start !== undefined ? start : currentAreaId(i.unit, i.areas);
}

/** (P5) La vede chi sta in una delle sue aree; con le aree spente, o senza limiti, tutti. */
export function questionVisibleTo(question: { areaIds?: readonly string[] }, areaId: string | null, cfg: ReadinessAreasConfig | null | undefined): boolean {
  if (!areasActive(cfg) || !question.areaIds?.length) return true;
  return areaId !== null && question.areaIds.includes(areaId);
}

/**
 * (RB-2) Il questionario di una persona: senza le domande limitate ad aree che non sono la sua. Una sezione o un'area di
 * punteggio rimaste senza domande escono, come per le sezioni del link. (Privacy) Solo le domande fuori dal punteggio si
 * limitano: una domanda che entra nel punteggio la vedono tutti, anche con un limite salvato.
 */
export function filterTemplateForArea(definition: AiReadinessTemplateDefinition, areaId: string | null, cfg: ReadinessAreasConfig | null | undefined): AiReadinessTemplateDefinition {
  if (!areasActive(cfg)) return definition;
  const questions = definition.questions.filter((question) => isScoredQuestion(question) || questionVisibleTo(question, areaId, cfg));
  if (questions.length === definition.questions.length) return definition;
  const sectionsBefore = new Set(definition.questions.map((q) => q.sectionId));
  const sectionsAfter = new Set(questions.map((q) => q.sectionId));
  const pillarsBefore = new Set(definition.questions.map((q) => q.pillarId));
  const pillarsAfter = new Set(questions.map((q) => q.pillarId));
  return {
    ...definition,
    questions,
    sections: definition.sections.filter((s) => !sectionsBefore.has(s.id) || sectionsAfter.has(s.id)),
    pillars: definition.pillars.filter((p) => !pillarsBefore.has(p.id) || pillarsAfter.has(p.id)),
  };
}

/** (RB-2) Il campo del modulo di «Togli il limite»: escono dal limite anche le aree che non sono più nell'elenco. */
export const AREAS_CLEAR_FIELD = "areasClear";

/**
 * (RB-2) Le aree di una domanda dal modulo. null: il campo non c'era, restano quelle salvate. Le aree salvate che non
 * sono più nell'elenco le tiene il server, nel loro ordine, qualunque cosa mandi il modulo, finché non arriva «Togli il
 * limite» (`clear`, dal campo `AREAS_CLEAR_FIELD`): correggere il testo non toglie un limite, e un modulo o un client che
 * non le rimanda non fa passare a tutti una domanda per un'area eliminata. Le aree dell'elenco seguono le spunte: le
 * salvate spuntate restano al loro posto, le nuove vanno in fondo, nell'ordine dell'elenco. Un id che non è né salvato
 * né nell'elenco non entra. Nessuna area: tutti (lo si sceglie togliendo le spunte e, se ci sono aree tolte dall'elenco,
 * con «Togli il limite»).
 */
export function planQuestionAreas(saved: readonly string[], input: readonly string[] | null, cfg: ReadinessAreasConfig, clear = false): string[] {
  if (input === null) return [...saved];
  const listed = new Set(cfg.list.map((area) => area.id));
  const wanted = new Set(input);
  const kept = saved.filter((id) => (listed.has(id) ? wanted.has(id) : !clear));
  return [...kept, ...cfg.list.filter((area) => wanted.has(area.id) && !kept.includes(area.id)).map((area) => area.id)];
}

/**
 * (RB-2, privacy) Le domande che possono valere solo per alcune aree: le aggiunte a scelta e a risposta libera. Una scala
 * no: entra nei punteggi di sezione e di pilastro dell'azienda, e limitata a un'area li farebbe con le risposte di
 * quell'area sola, senza soglia. Lo usano il server (che rifiuta un limite su una scala) e il modulo di chi gestisce.
 */
export function canLimitByArea(answerType: string | undefined): boolean {
  return answerType === "text" || isChoiceType(answerType);
}

/** Due elenchi di aree uguali, a parte l'ordine. */
export function sameAreaIds(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const x = new Set(a ?? []);
  const y = new Set(b ?? []);
  return x.size === y.size && [...x].every((id) => y.has(id));
}

/**
 * (Revisione della privacy, 12/12/2026) Le aree di una domanda si restringono: da tutti (nessun limite) a un limite, o un
 * limite che perde un'area dell'elenco (`listed`). Toglierne una che non è più nell'elenco no: non comprende nessuno
 * («Togli il limite»), e passare a tutti è il cambio più largo. Con risposte inviate a una domanda a scelta restringere si
 * rifiuta (`planChoice`): restringere e poi riallargare, anche passando da un gruppo sotto la soglia, farebbe due
 * letture che differiscono per una persona nota (tutti → {Vendite} → un'area vuota → {Vendite, Direzione}: la
 * differenza è la scelta di chi sta, da solo, in Direzione), e un controllo fra due letture alla volta non lo vede.
 */
export function narrowsAreas(saved: readonly string[], next: readonly string[], listed: readonly string[]): boolean {
  if (next.length === 0) return false;
  if (saved.length === 0) return true;
  const inList = new Set(listed);
  return saved.some((id) => inList.has(id) && !next.includes(id));
}

/** Le parole delle aree di una domanda: «solo per Sales, Finance»; con le aree spente o senza limiti, null. */
export function questionAreasLabel(areaIds: readonly string[] | undefined, cfg: ReadinessAreasConfig | null | undefined): string | null {
  if (!areasActive(cfg) || !areaIds?.length) return null;
  const names = cfg.list.filter((area) => areaIds.includes(area.id)).map((area) => area.name);
  return names.length ? C.areas.only(names.join(", ")) : C.areas.nobody;
}

// ── P1: le opzioni, il tipo e «Altro» dal modulo di chi gestisce ─────────────────────────────────────────────────────

/** Una riga del modulo delle opzioni: l'id di un'opzione che c'era (vuoto per una nuova) e il testo. */
export interface OptionRow {
  id: string;
  label: string;
}

/** Le righe del modulo: gli id e i testi nello stesso ordine (`optionId` e `optionLabel`, una coppia per riga). */
export function optionRowsFrom(ids: readonly unknown[], labels: readonly unknown[]): OptionRow[] {
  return labels.map((label, i) => ({ id: typeof ids[i] === "string" ? (ids[i] as string) : "", label: typeof label === "string" ? label : "" }));
}

/**
 * Una scelta inviata non vuota: un testo, o un elenco con almeno un testo, qualunque sia (anche un'opzione che la domanda
 * non ha più, o «Altro» mentre è spento). È la regola di chi ha risposto a una domanda a scelta, per tutto: il numero
 * delle risposte e la soglia dei risultati (`choiceResults`), i gruppi del controllo (`answeredChoiceIds`), «ci sono
 * risposte» (`choiceAnswered`) e, in SQL, la scrittura delle domande (`noSubmittedAnswers`).
 */
export function hasChoice(value: unknown): boolean {
  return (typeof value === "string" && value !== "") || (Array.isArray(value) && value.some((v) => typeof v === "string" && v !== ""));
}

/**
 * Una domanda ha già almeno una risposta inviata: in un questionario inviato c'è una scelta per lei, qualunque sia (anche
 * un'opzione che la domanda non ha più) e in qualunque area. Decide se una scelta multipla può tornare singola
 * (`planChoice`) e arriva al modulo di chi gestisce per la sua nota: mai quali opzioni sono state scelte. La stessa
 * regola, una per una, la ricontrolla in SQL la scrittura delle domande (`unanswered` di `saveQuestionOverrides`): una
 * scelta non vuota, in una qualunque voce della domanda.
 */
export function choiceAnswered(questionId: string, responses: ReadonlyArray<{ answers: unknown }>): boolean {
  return responses.some(
    (response) =>
      Array.isArray(response.answers) &&
      response.answers.some((item) => item !== null && typeof item === "object" && (item as Record<string, unknown>).questionId === questionId && hasChoice((item as Record<string, unknown>).value)),
  );
}

export interface ChoiceInput {
  type: ChoiceType;
  rows: readonly OptionRow[];
  allowOther: boolean;
  /** Il campo «Al massimo» com'è scritto: vuoto, nessun limite. */
  maxChoices: string;
}

export type ChoicePlan =
  | { ok: true; type: ChoiceType; options: ChoiceOption[]; allowOther: boolean; maxChoices?: number }
  | { ok: false; error: string; field: string };

/** Da multipla a singola: una risposta inviata con più scelte non entrerebbe più nella domanda. */
function multiToSingle(i: { existing: { type: ChoiceType } | null; input: { type: ChoiceType } }): boolean {
  return i.existing?.type === "multi_choice" && i.input.type === "single_choice";
}

/** Le aree di una domanda che si restringono (`narrowsAreas`), se il piano le conosce. */
function narrows(i: { areas?: { saved: readonly string[]; next: readonly string[]; listed: readonly string[] } }): boolean {
  return Boolean(i.areas && narrowsAreas(i.areas.saved, i.areas.next, i.areas.listed));
}

/**
 * P1: una domanda a scelta nuova (`existing` null) o modificata. Le righe con l'id di un'opzione che c'era la tengono
 * (rinominarla tiene le sue risposte); le altre nascono con un id nuovo. Con «Altro (specificare)» nessuna opzione si
 * chiama «Altro». (Decisione del titolare, 12/12/2026: «più lasco») Anche con una
 * risposta inviata (`answered`) si rinominano, si aggiungono e si tolgono opzioni, «Altro» si spegne e si riaccende,
 * «Al massimo» si alza, si abbassa, nasce o si toglie, e la singola diventa multipla. Le risposte inviate restano salvate
 * com'erano: la scelta di un'opzione tolta, o di «Altro» mentre è spento, non conta più nella riga della sua opzione
 * (`chosenValues`; riacceso, «Altro» torna a contare), e chi l'aveva fatta resta fra chi ha risposto (`hasChoice`); «Al
 * massimo» vale per le risposte nuove. Con risposte si rifiutano solo due cambi: da multipla a singola (una risposta con
 * più scelte non entrerebbe in una scelta singola: integrità dei dati) e le aree che si restringono (`areas`,
 * `narrowsAreas`: si possono solo allargare, o togliere il limite). Ogni cambio delle aree passa poi dal controllo unico
 * dei raggruppamenti (`writeQuestionOverrides`).
 */
export function planChoice(i: {
  existing: { type: ChoiceType; options: readonly ChoiceOption[] } | null;
  input: ChoiceInput;
  answered: boolean;
  /** Le aree della domanda: le salvate, quelle dopo il salvataggio e gli id dell'elenco. */
  areas?: { saved: readonly string[]; next: readonly string[]; listed: readonly string[] };
  newId?: () => string;
}): ChoicePlan {
  const E = C.errors;
  const newId = i.newId ?? newOptionId;
  const existing = i.existing;
  if (existing && i.answered && multiToSingle(i)) return { ok: false, error: E.typeLocked, field: "answerType" };
  if (existing && i.answered && narrows(i)) return { ok: false, error: C.areas.narrowed, field: "areaIds" };
  const known = new Map((existing?.options ?? []).map((option) => [option.id, option]));
  const used = new Set<string>();
  const keys = new Set<string>();
  const options: ChoiceOption[] = [];
  for (const row of i.input.rows) {
    const label = cleanOptionLabel(row.label);
    const kept = known.has(row.id) && !used.has(row.id);
    if (!label) {
      // Svuotata: si scrive, o si toglie con «Togli».
      if (kept) return { ok: false, error: E.empty, field: "options" };
      continue;
    }
    if (label.length > CHOICE_OPTION_MAX) return { ok: false, error: E.tooLong(CHOICE_OPTION_MAX), field: "options" };
    const key = optionKey(label);
    if (keys.has(key)) return { ok: false, error: E.duplicate(label), field: "options" };
    if (i.input.allowOther && isOtherLabel(label)) return { ok: false, error: E.otherClash(label), field: "options" };
    keys.add(key);
    let id = kept ? row.id : newId();
    while (!ID.test(id) || used.has(id) || (!kept && known.has(id))) id = newId();
    used.add(id);
    options.push({ id, label });
  }
  if (options.length < CHOICE_OPTIONS_MIN) return { ok: false, error: E.tooFew(CHOICE_OPTIONS_MIN), field: "options" };
  if (options.length > CHOICE_OPTIONS_MAX) return { ok: false, error: E.tooMany(CHOICE_OPTIONS_MAX), field: "options" };
  // «Al massimo» da 1 al numero delle scelte; con risposte vale per quelle nuove: le inviate contano come sono.
  let maxChoices: number | undefined;
  const rawMax = i.input.maxChoices.trim();
  if (i.input.type === "multi_choice" && rawMax) {
    const choosable = options.length + (i.input.allowOther ? 1 : 0);
    const n = Number(rawMax);
    if (!Number.isInteger(n) || n < 1 || n > choosable) return { ok: false, error: E.maxRange(choosable), field: "maxChoices" };
    maxChoices = n;
  }
  return { ok: true, type: i.input.type, options, allowOther: i.input.allowOther, ...(maxChoices ? { maxChoices } : {}) };
}

/**
 * (Gare) I cambi di una domanda a scelta che contano su «nessuna risposta inviata»: da multipla a singola e le aree che
 * si restringono (`narrowsAreas`), decisi senza risposte (con risposte `planChoice` li rifiuta). La loro scrittura deve
 * trovare la domanda ancora senza risposte inviate (`unanswered` di `saveQuestionOverrides` e `writeQuestionOverrides`):
 * una prima risposta arrivata dopo la lettura la fa riprovare, e riprovando il modulo dice che cosa non si può fare.
 * Ogni altro cambio va anche con risposte, e non ne ha bisogno.
 */
export function choiceNeedsNoAnswers(i: Parameters<typeof planChoice>[0]): boolean {
  return i.existing !== null && !i.answered && (multiToSingle(i) || narrows(i));
}

// ── P3: i conteggi ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * (P3, P4) I risultati delle domande a scelta aggiunte: per ognuna quante persone hanno risposto nelle sue aree (le
 * persone di adesso, `inChoiceScope`; `answered`) e, dalla soglia, il conteggio e la percentuale di ogni opzione e di
 * «Altro». Sotto la soglia nessun conteggio per opzione e nessun «Altro», ma quante persone sì (decisione del titolare,
 * 12/12/2026: «più lasco»; per una domanda limitata ad aree piccole dice quante hanno partecipato). Mai i testi di
 * «Altro».
 *
 * (Revisione della privacy) Chi ha risposto è chi ha inviato una scelta non vuota (`hasChoice`), qualunque siano adesso
 * le opzioni e «Altro»: il numero delle risposte, la soglia e la base delle percentuali non cambiano quando si toglie
 * un'opzione o si spegne «Altro» (se cambiassero, con una persona nota direbbero che cosa aveva scelto). Le righe contano
 * solo le scelte che la domanda ha ancora (`chosenValues`): togliere un'opzione o spegnere «Altro» toglie solo la sua
 * riga, e le percentuali possono sommare meno di 100 (nella multipla possono passare 100).
 */
export function choiceResults(i: {
  questions: readonly AiReadinessQuestion[];
  /** Le risposte inviate, con l'area di adesso di chi ha risposto. */
  people: ReadonlyArray<{ unit: string | null; answers: unknown }>;
  areas: ReadinessAreasConfig | null | undefined;
  threshold: number;
}): AiReadinessChoiceResult[] {
  const k = Math.max(1, i.threshold);
  const active = areasActive(i.areas) ? i.areas : null;
  return i.questions.filter(isAddedChoice).map((question) => {
    const limits = question.areaIds ?? [];
    let answered = 0;
    let other = 0;
    const counts = new Map<string, number>();
    for (const person of i.people) {
      if (!inChoiceScope(person.unit, i.areas, limits)) continue;
      const value = answerFor(person.answers, question.id)?.value;
      if (!hasChoice(value)) continue;
      answered++;
      for (const chosen of chosenValues(question, value)) {
        if (chosen === CHOICE_OTHER) other++;
        else counts.set(chosen, (counts.get(chosen) ?? 0) + 1);
      }
    }
    const visible = answered > 0 && answered >= k;
    const percent = (n: number) => (answered ? Math.round((n * 100) / answered) : 0);
    const limited = Boolean(active && limits.length);
    return {
      id: question.id,
      label: question.label,
      multiple: question.answerType === "multi_choice",
      limited,
      areas: limited && active ? active.list.filter((area) => limits.includes(area.id)).map((area) => area.name) : [],
      answered,
      visible,
      options: visible ? (question.options ?? []).map((option) => ({ id: option.value, label: option.label, count: counts.get(option.value) ?? 0, percent: percent(counts.get(option.value) ?? 0) })) : null,
      other: visible && question.allowOther ? { count: other, percent: percent(other) } : null,
    };
  });
}
