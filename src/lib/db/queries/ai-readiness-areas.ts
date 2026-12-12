import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { db } from "..";
import { ensureDbSchema } from "../ensure-schema";
import {
  THRESHOLD_FLOOR_KEY,
  areaSpellings,
  areasActive,
  areasConfigOf,
  areasConfigValue,
  nextThresholdFloor,
  openStartArea,
  regroupThreshold,
  regroupingReveals,
  thresholdFloorOf,
  type AreaPerson,
  type AreaPlan,
  type ChoiceScope,
  type MovePerson,
  type ReadinessArea,
  type ReadinessAreasConfig,
} from "@/lib/ai-readiness/areas";
import { choiceScopesOf, countedChoices } from "@/lib/ai-readiness/choice";
import {
  CHOICE_QUESTIONS_KEY,
  applyTemplateOverrides,
  filterTemplateDefinition,
  includedPillarsFromScoringConfig,
  templateOverridesFromScoringConfig,
  templateOverridesStorage,
  type AiReadinessTemplateOverrides,
} from "@/lib/ai-readiness/template-scope";
import type { AiReadinessTemplateDefinition } from "@/lib/ai-readiness/types";
import { openStartMenu, type OpenStartMenu } from "@/lib/public/survey";
import { templateDefinitionFromRow } from "./ai-readiness";

/**
 * Le aree aziendali predefinite sul database (docs/ai-readiness/AREE-PREDEFINITE.md, Parte A; le regole in
 * `src/lib/ai-readiness/areas.ts`). Nessuna tabella nuova: l'elenco sta in `scoring_config.areas` della rilevazione e
 * l'area di una persona nel suo `organization_unit` di sempre.
 * - Ogni scrittura dell'elenco è un'istruzione sola, con il controllo che l'elenco sia ancora quello letto (due persone
 *   che lo cambiano insieme: la seconda riprova, mai un elenco perso). Le altre chiavi di `scoring_config` restano.
 * - Rinominare un'area, abbinarle un'area libera o eliminarla con una destinazione sposta le persone collegate nella
 *   stessa istruzione (RF-7: vale per tutte le risposte e gli inviti collegati). Nessuna risposta si cancella mai.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERASED = "privacy_deleted";

/** Le persone della rilevazione, per i conteggi delle aree: mai chi ha chiesto la cancellazione dei suoi dati. */
export async function listAreaPeople(assessmentId: string): Promise<AreaPerson[]> {
  if (!UUID.test(assessmentId)) return [];
  await ensureDbSchema();
  const { rows } = await db.execute(sql`SELECT r.organization_unit AS unit, r.email IS NOT NULL AS invited,
  EXISTS (SELECT 1 FROM ai_readiness_responses x WHERE x.respondent_id = r.id AND x.status = 'submitted') AS submitted
FROM ai_readiness_respondents r
WHERE r.assessment_id = ${assessmentId}::uuid AND r.invite_status <> ${ERASED}`);
  return (rows as Array<Record<string, unknown>>).map((r) => ({ unit: typeof r.unit === "string" ? r.unit : null, invited: r.invited === true, submitted: r.submitted === true }));
}

export interface AreasSnapshot {
  workspaceId: string;
  status: string;
  /** Il valore salvato com'è (JSON), per il controllo della scrittura. */
  raw: unknown;
  config: ReadinessAreasConfig;
}

/** L'elenco di una rilevazione, com'è adesso. */
export async function readAreas(assessmentId: string): Promise<AreasSnapshot | null> {
  if (!UUID.test(assessmentId)) return null;
  await ensureDbSchema();
  const { rows } = await db.execute(sql`SELECT workspace_id, status, scoring_config -> 'areas' AS raw, scoring_config FROM ai_readiness_assessments WHERE id = ${assessmentId}::uuid`);
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return { workspaceId: String(row.workspace_id), status: String(row.status), raw: row.raw ?? null, config: areasConfigOf(row.scoring_config) };
}

export type RegroupResult = { ok: true; moved: number } | { ok: false; reason: "changed" } | { ok: false; reason: "reveals"; people: number; question?: string };

/**
 * (Decisione del titolare: si blocca quando rivela) La scrittura unica di tutto ciò che può cambiare come si
 * raggruppano, nella lettura per area, le persone che hanno già risposto: l'elenco (`areas`, solo se è ancora quello
 * letto) e l'area delle persone (`move`: tutte le grafie di un'area verso un nome, o una persona sola). Prima il
 * controllo unico (`regroupingReveals`) sullo stato letto (`state`: le risposte, la soglia del controllo e le aree di
 * adesso); poi, in
 * una transazione che tiene ferme la rilevazione e le sue risposte, l'istruzione scrive solo se lo stato è ancora
 * quello (la sua impronta): una risposta o un cambio arrivati nel frattempo fanno riprovare. Nessuna strada la salta:
 * l'elenco e le persone si scrivono solo da qui.
 *
 * (RB-2, P6) Anche le domande (`overrides`, quando cambiano le aree di una domanda), solo se sono ancora quelle lette
 * (`questionsUnchanged`, lo stesso confronto di ogni salvataggio delle domande): i conteggi di ogni domanda a scelta
 * aggiunta sono un gruppo del controllo, con le sue aree prima e dopo.
 */
async function regroup(i: {
  assessmentId: string;
  state: MoveState;
  areas?: { before: AreasSnapshot; after: ReadinessAreasConfig } | null;
  move?: { fromKey: string; toName: string } | { respondentId: string; unit: string | null } | null;
  overrides?: { before: SavedQuestions; after: AiReadinessTemplateOverrides; unanswered?: readonly string[] } | null;
}): Promise<RegroupResult> {
  const move = i.move ?? null;
  const single = move && "respondentId" in move ? move : null;
  const group = move && "fromKey" in move ? move : null;
  const spellings = group ? areaSpellings(i.state.people, group.fromKey) : [];
  const moving = new Set(spellings);
  const unitAfter = (person: MovePerson) =>
    single ? (person.id === single.respondentId ? single.unit : person.unit) : group && person.unit !== null && moving.has(person.unit) ? group.toName : person.unit;
  // (P6) Le domande a scelta dopo il cambio: dal questionario com'è con le domande nuove, come lo leggono i risultati; e
  // chi conta in ognuna, con le opzioni e «Altro» di dopo (un'opzione tolta nello stesso salvataggio non conta più).
  const scopesAfter = i.overrides ? choiceScopesOf(applyTemplateOverrides(i.state.base, i.overrides.after)) : null;
  const questions = { before: i.state.questions, after: scopesAfter ?? i.state.questions };
  const choicesAfter = scopesAfter ? (person: MovePerson) => countedChoices(scopesAfter, (questionId) => i.state.values.get(person.id)?.get(questionId)) : undefined;
  const check = regroupingReveals({ people: i.state.people, unitAfter, before: i.state.config, after: i.areas?.after ?? i.state.config, threshold: i.state.threshold, questions, choicesAfter });
  if (!check.ok) return { ok: false, reason: "reveals", people: check.people, ...(check.question ? { question: check.question } : {}) };
  if (!UUID.test(i.assessmentId) || (single && !UUID.test(single.respondentId))) return { ok: false, reason: "changed" };
  await ensureDbSchema();
  const NIL = "00000000-0000-0000-0000-000000000000";
  const before = JSON.stringify(i.areas?.before.raw ?? null);
  const after = JSON.stringify(i.areas ? areasConfigValue(i.areas.after) : null);
  const withAreas = sql`CASE WHEN ${Boolean(i.areas)} THEN jsonb_set(coalesce(t.scoring_config, '{}'::jsonb), '{areas}', ${after}::jsonb, true) ELSE coalesce(t.scoring_config, '{}'::jsonb) END`;
  const statement = db.execute(sql`WITH guard AS (
  SELECT a.id FROM ai_readiness_assessments a
  WHERE a.id = ${i.assessmentId}::uuid AND ${moveFingerprint(i.assessmentId)} = ${i.state.fingerprint}
    AND (${!i.areas} OR coalesce(a.scoring_config -> 'areas', 'null'::jsonb) = ${before}::jsonb)
    AND (${!i.overrides} OR (${questionsUnchanged(i.overrides?.before ?? null)} AND ${noSubmittedAnswers(i.overrides?.unanswered ?? [])}))
), cfg AS (
  UPDATE ai_readiness_assessments t
  SET scoring_config = CASE WHEN ${Boolean(i.overrides)} THEN ${withQuestions(withAreas, i.overrides?.after ?? null)} ELSE ${withAreas} END,
      updated_at = (now() AT TIME ZONE 'UTC')
  FROM guard WHERE t.id = guard.id AND (${Boolean(i.areas)} OR ${Boolean(i.overrides)})
  RETURNING t.id
), moved AS (
  UPDATE ai_readiness_respondents r
  SET organization_unit = CASE WHEN r.id = ${single?.respondentId ?? NIL}::uuid THEN ${single?.unit ?? null}::text ELSE ${group?.toName ?? null}::text END,
      updated_at = (now() AT TIME ZONE 'UTC')
  FROM guard
  WHERE r.assessment_id = guard.id AND r.invite_status <> ${ERASED}
    AND (r.id = ${single?.respondentId ?? NIL}::uuid OR r.organization_unit IN (SELECT jsonb_array_elements_text(${JSON.stringify(spellings)}::jsonb)))
  RETURNING r.id
)
SELECT (SELECT count(*) FROM guard)::int AS updated, (SELECT count(*) FROM cfg)::int AS configured, (SELECT count(*) FROM moved)::int AS moved`);
  const results = await db.batch([
    db.execute(sql`SELECT set_config('lock_timeout', '5s', true)`),
    db.execute(sql`SELECT id FROM ai_readiness_assessments WHERE id = ${i.assessmentId}::uuid FOR UPDATE`),
    db.execute(sql`SELECT id FROM ai_readiness_responses WHERE assessment_id = ${i.assessmentId}::uuid ORDER BY id FOR UPDATE`),
    statement,
  ]);
  const row = (((results[3] as { rows?: unknown[] }).rows ?? [])[0] ?? {}) as Record<string, unknown>;
  if (Number(row.updated ?? 0) !== 1 || (single && Number(row.moved ?? 0) !== 1)) return { ok: false, reason: "changed" };
  return { ok: true, moved: Number(row.moved ?? 0) };
}

/**
 * Scrive l'elenco nuovo, solo se quello salvato è ancora `before.raw`; con `move`, nella stessa istruzione, porta a
 * `toName` le persone con le grafie che la lettura mette nell'area `fromKey` (`areaSpellings`: il database confronta
 * solo testi uguali). Passa dal controllo unico e dalla scrittura unica (`regroup`). `ok: false`: è cambiato qualcosa,
 * o lo spostamento renderebbe riconoscibile un punteggio; niente scritto.
 */
export async function writeAreas(i: {
  assessmentId: string;
  before: AreasSnapshot;
  after: ReadinessAreasConfig;
  move?: { fromKey: string; toName: string } | null;
}): Promise<RegroupResult> {
  const state = await readMoveState(i.assessmentId);
  if (!state) return { ok: false, reason: "changed" };
  return regroup({ assessmentId: i.assessmentId, state, areas: { before: i.before, after: i.after }, move: i.move ?? null });
}

/** Scrive un cambio deciso dalle regole (`plan…` di `areas.ts`): l'elenco e, se serve, le persone. Lo usano le azioni e i test. */
export async function applyAreaPlan(i: { assessmentId: string; before: AreasSnapshot; plan: Extract<AreaPlan, { ok: true }> }): Promise<RegroupResult> {
  return writeAreas({ assessmentId: i.assessmentId, before: i.before, after: i.plan.after, move: i.plan.move });
}

/**
 * (RB-2, P6) Le domande della rilevazione quando cambiano le aree di una domanda aggiunta: i conteggi di una domanda a
 * scelta non devono cambiare solo per poche persone (che cosa hanno scelto). Passa dal controllo unico e dalla scrittura
 * unica (`regroup`), solo se le domande salvate sono ancora quelle lette (`before`, il valore com'era) e lo stato è
 * quello del controllo. `ok: false`: è cambiato qualcosa, o i conteggi rivelerebbero una scelta; niente scritto.
 * `unanswered`: le domande a scelta il cui cambio conta su «nessuna risposta inviata» (`noSubmittedAnswers`).
 */
export async function writeQuestionOverrides(i: { assessmentId: string; before: SavedQuestions; after: AiReadinessTemplateOverrides; unanswered?: readonly string[] }): Promise<RegroupResult> {
  const state = await readMoveState(i.assessmentId);
  if (!state) return { ok: false, reason: "changed" };
  return regroup({ assessmentId: i.assessmentId, state, overrides: { before: i.before, after: i.after, unanswered: i.unanswered ?? [] } });
}

/** (RB-1) Le domande come sono salvate, i due valori com'erano (JSON): `templateOverrides` e `choiceQuestions`. */
export interface SavedQuestions {
  templateOverrides: unknown;
  choiceQuestions: unknown;
}

/**
 * Le domande salvate sono ancora quelle lette (`before`): `templateOverrides` e `choiceQuestions` della rilevazione
 * `a`, confrontati come JSON. Lo stesso confronto per ogni salvataggio delle domande (`saveQuestionOverrides`) e per la
 * scrittura unica (`regroup`).
 */
function questionsUnchanged(before: SavedQuestions | null) {
  return sql`(coalesce(a.scoring_config -> 'templateOverrides', 'null'::jsonb) = ${JSON.stringify(before?.templateOverrides ?? null)}::jsonb
      AND coalesce(a.scoring_config -> 'choiceQuestions', 'null'::jsonb) = ${JSON.stringify(before?.choiceQuestions ?? null)}::jsonb)`;
}

/**
 * (Privacy, gare) Nessun questionario inviato della rilevazione `a` ha una scelta per queste domande (`questionIds`): la
 * regola di `choiceAnswered`, in SQL (una voce della domanda con un testo non vuoto, o un elenco con almeno un testo non
 * vuoto). Un salvataggio deciso su «nessuna risposta inviata» (`choiceNeedsNoAnswers`: il tipo, un'opzione o «Altro» tolti,
 * «Al massimo» abbassato o nuovo, le aree) lo ricontrolla nella sua stessa istruzione: una prima risposta arrivata dopo
 * la lettura non lo lascia scrivere. Senza domande: vero.
 */
function noSubmittedAnswers(questionIds: readonly string[]) {
  if (questionIds.length === 0) return sql`true`;
  return sql`NOT EXISTS (
    SELECT 1 FROM ai_readiness_responses x,
      jsonb_array_elements(CASE WHEN jsonb_typeof(x.answers) = 'array' THEN x.answers ELSE '[]'::jsonb END) e
    WHERE x.assessment_id = a.id AND x.status = 'submitted'
      AND jsonb_typeof(e -> 'questionId') = 'string'
      AND e ->> 'questionId' IN (SELECT jsonb_array_elements_text(${JSON.stringify(questionIds)}::jsonb))
      AND ((jsonb_typeof(e -> 'value') = 'string' AND e ->> 'value' <> '')
        OR (jsonb_typeof(e -> 'value') = 'array'
          AND EXISTS (SELECT 1 FROM jsonb_array_elements(e -> 'value') v WHERE jsonb_typeof(v) = 'string' AND v #>> '{}' <> ''))))`;
}

/**
 * `config` con le domande nuove, come le salva l'editor (`templateOverridesStorage`): `templateOverrides` e, a parte,
 * `choiceQuestions` (RB-1). Le altre chiavi restano.
 */
function withQuestions(config: SQL, after: AiReadinessTemplateOverrides | null) {
  const storage = after ? templateOverridesStorage({ ...after, choices: after.choices ?? [] }) : {};
  return sql`jsonb_set(jsonb_set(${config}, '{templateOverrides}', ${JSON.stringify(storage.templateOverrides ?? null)}::jsonb, true), '{choiceQuestions}', ${JSON.stringify(storage[CHOICE_QUESTIONS_KEY] ?? [])}::jsonb, true)`;
}

/**
 * Ogni altro salvataggio delle domande (rimuovere, ripristinare, modificare, aggiungere): un'istruzione sola, che scrive
 * solo se le domande salvate sono ancora quelle lette all'inizio (`before`, `questionsUnchanged`) e, per le domande a
 * scelta il cui cambio conta su «nessuna risposta inviata» (`unanswered`), se nessun questionario inviato ha ancora una
 * scelta per loro (`noSubmittedAnswers`). Due persone che salvano insieme, o una prima risposta arrivata dopo la
 * lettura: non scrive (riprova), mai una modifica persa. Le altre chiavi di `scoring_config` restano.
 */
export async function saveQuestionOverrides(i: { assessmentId: string; before: SavedQuestions; after: AiReadinessTemplateOverrides; unanswered?: readonly string[] }): Promise<{ ok: true } | { ok: false; reason: "changed" }> {
  if (!UUID.test(i.assessmentId)) return { ok: false, reason: "changed" };
  await ensureDbSchema();
  const { rows } = await db.execute(sql`UPDATE ai_readiness_assessments a
SET scoring_config = ${withQuestions(sql`coalesce(a.scoring_config, '{}'::jsonb)`, i.after)}, updated_at = (now() AT TIME ZONE 'UTC')
WHERE a.id = ${i.assessmentId}::uuid AND ${questionsUnchanged(i.before)} AND ${noSubmittedAnswers(i.unanswered ?? [])}
RETURNING a.id`);
  return rows.length === 1 ? { ok: true } : { ok: false, reason: "changed" };
}

/**
 * L'impronta dello stato su cui si decide «Cambia area»: chi c'è, con quale area, chi ha inviato le risposte, la soglia e
 * la più bassa in vigore dalla prima risposta inviata (`thresholdFloor`: un cambio di soglia arrivato nel frattempo fa
 * riprovare), le aree della rilevazione e (P6) le sue domande (quali sono a scelta, con le loro aree). La stessa
 * espressione si legge prima della decisione e si ricontrolla nella scrittura. Le risposte inviate non cambiano più:
 * bastano chi le ha inviate.
 */
function moveFingerprint(assessmentId: string) {
  return sql`(SELECT md5(
    coalesce((SELECT string_agg(r.id::text || '|' || coalesce(r.organization_unit, '') || '|' ||
        (EXISTS (SELECT 1 FROM ai_readiness_responses x WHERE x.respondent_id = r.id AND x.status = 'submitted'))::text, ',' ORDER BY r.id)
      FROM ai_readiness_respondents r WHERE r.assessment_id = ${assessmentId}::uuid AND r.invite_status <> ${ERASED}), '')
    || '#' || a.aggregation_threshold::text || '#' || coalesce(a.scoring_config -> 'thresholdFloor', 'null'::jsonb)::text
    || '#' || coalesce(a.scoring_config -> 'areas', 'null'::jsonb)::text
    || '#' || coalesce(a.scoring_config -> 'templateOverrides', 'null'::jsonb)::text
    || '#' || coalesce(a.scoring_config -> 'choiceQuestions', 'null'::jsonb)::text)
  FROM ai_readiness_assessments a WHERE a.id = ${assessmentId}::uuid)`;
}

export interface MoveState {
  /** (P6) Per chi ha inviato le risposte, anche le domande a scelta aggiunte a cui ha risposto (`choices`). */
  people: MovePerson[];
  /**
   * La soglia del controllo (`regroupThreshold`): la più bassa fra quella di adesso e la più bassa in vigore dalla prima
   * risposta inviata (`scoring_config.thresholdFloor`). La usano la scrittura unica e il menu di «Cambia area»; i
   * risultati si vedono con la soglia di adesso.
   */
  threshold: number;
  config: ReadinessAreasConfig;
  /** (P6) Le domande a scelta aggiunte, con le loro aree. */
  questions: ChoiceScope[];
  /**
   * (P6) Le scelte inviate di ogni persona alle domande aggiunte (id della persona → id della domanda → valore), per
   * contare chi resta in una domanda quando un salvataggio ne cambia insieme le aree e le opzioni. Solo sul server.
   */
  values: Map<string, Map<string, unknown>>;
  /**
   * (P6) Il modello della rilevazione sui pilastri inclusi, senza le modifiche alle domande: con le domande nuove dà il
   * questionario di dopo, e le sue domande a scelta (`choiceScopesOf`), come lo leggono i risultati.
   */
  base: AiReadinessTemplateDefinition;
  fingerprint: string;
}

/** Le persone (con chi ha inviato le risposte), la soglia, le aree e le domande a scelta di adesso, lette insieme, e la loro impronta. */
export async function readMoveState(assessmentId: string): Promise<MoveState | null> {
  if (!UUID.test(assessmentId)) return null;
  await ensureDbSchema();
  // (P6) Delle risposte inviate solo le scelte delle domande aggiunte (`custom-…`): la domanda e il valore, mai i testi.
  const { rows } = await db.execute(sql`SELECT a.aggregation_threshold AS threshold, a.scoring_config,
  t.pillars AS template_pillars, t.sections AS template_sections, t.questions AS template_questions, t.scoring_schema AS template_scoring,
  (SELECT coalesce(json_agg(json_build_object('id', r.id, 'unit', r.organization_unit, 'answered',
      EXISTS (SELECT 1 FROM ai_readiness_responses x WHERE x.respondent_id = r.id AND x.status = 'submitted'),
      'custom', (SELECT coalesce(json_agg(json_build_object('q', e ->> 'questionId', 'v', e -> 'value')), '[]'::json)
        FROM ai_readiness_responses x, jsonb_array_elements(CASE WHEN jsonb_typeof(x.answers) = 'array' THEN x.answers ELSE '[]'::jsonb END) e
        WHERE x.respondent_id = r.id AND x.status = 'submitted' AND e ->> 'questionId' LIKE 'custom-%')) ORDER BY r.id), '[]'::json)
    FROM ai_readiness_respondents r WHERE r.assessment_id = a.id AND r.invite_status <> ${ERASED}) AS people,
  ${moveFingerprint(assessmentId)} AS fingerprint
FROM ai_readiness_assessments a JOIN ai_readiness_assessment_templates t ON t.id = a.template_id
WHERE a.id = ${assessmentId}::uuid`);
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  const people = (Array.isArray(row.people) ? row.people : []) as Array<Record<string, unknown>>;
  const scoringConfig = (row.scoring_config ?? null) as Record<string, unknown> | null;
  // Come `getAssessmentBundleById`: il modello sui pilastri inclusi, poi le modifiche alle domande.
  const base = filterTemplateDefinition(
    templateDefinitionFromRow({ pillars: row.template_pillars, sections: row.template_sections, questions: row.template_questions, scoringSchema: row.template_scoring } as Parameters<typeof templateDefinitionFromRow>[0]),
    includedPillarsFromScoringConfig(scoringConfig),
  );
  const scopes = choiceScopesOf(applyTemplateOverrides(base, templateOverridesFromScoringConfig(scoringConfig)));
  const values = new Map<string, Map<string, unknown>>();
  return {
    people: people.map((p) => {
      const id = String(p.id);
      const answered = p.answered === true;
      // La prima voce di ogni domanda, come la legge `answerFor`.
      const mine = new Map<string, unknown>();
      for (const c of (Array.isArray(p.custom) ? p.custom : []) as Array<Record<string, unknown>>) if (typeof c.q === "string" && !mine.has(c.q)) mine.set(c.q, c.v);
      if (answered) values.set(id, mine);
      const choices = answered ? countedChoices(scopes, (questionId) => mine.get(questionId)) : [];
      return { id, unit: typeof p.unit === "string" ? p.unit : null, answered, ...(choices.length ? { choices } : {}) };
    }),
    threshold: regroupThreshold(Number(row.threshold), thresholdFloorOf(scoringConfig)),
    config: areasConfigOf(row.scoring_config),
    questions: scopes.map(({ id, areaIds }) => ({ id, areaIds: [...areaIds] })),
    values,
    base,
    fingerprint: String(row.fingerprint),
  };
}

/** La soglia di una rilevazione come la legge il suo cambio (`writeAggregationThreshold`). */
export interface ThresholdState {
  threshold: number;
  /** `scoring_config.thresholdFloor` com'è salvato (JSON), per il confronto della scrittura. */
  floorRaw: unknown;
  /** C'è almeno un questionario inviato. */
  submitted: boolean;
}

/** La soglia, la più bassa salvata (com'è) e se c'è almeno un questionario inviato, letti insieme. */
export async function readThresholdState(assessmentId: string): Promise<ThresholdState | null> {
  if (!UUID.test(assessmentId)) return null;
  await ensureDbSchema();
  const { rows } = await db.execute(sql`SELECT a.aggregation_threshold AS threshold, a.scoring_config -> 'thresholdFloor' AS floor,
  EXISTS (SELECT 1 FROM ai_readiness_responses x WHERE x.assessment_id = a.id AND x.status = 'submitted') AS submitted
FROM ai_readiness_assessments a WHERE a.id = ${assessmentId}::uuid`);
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return { threshold: Number(row.threshold), floorRaw: row.floor ?? null, submitted: row.submitted === true };
}

/**
 * Un tentativo del cambio di soglia, dallo stato letto (`before`): la soglia nuova e, con almeno un questionario
 * inviato, la più bassa in vigore da allora (`nextThresholdFloor`, nella chiave `thresholdFloor` di `scoring_config`; le
 * altre chiavi restano). Scrive solo se la soglia, la più bassa salvata e «c'è un questionario inviato» sono ancora quelli
 * letti: un altro cambio di soglia o il primo questionario inviato arrivati nel frattempo non scrivono niente.
 */
export async function tryWriteAggregationThreshold(i: { assessmentId: string; before: ThresholdState; threshold: number }): Promise<{ written: boolean; floor: number | null }> {
  const floor = nextThresholdFloor({ submitted: i.before.submitted, stored: thresholdFloorOf({ [THRESHOLD_FLOOR_KEY]: i.before.floorRaw }), current: i.before.threshold, next: i.threshold });
  if (!UUID.test(i.assessmentId) || !Number.isSafeInteger(i.threshold)) return { written: false, floor };
  await ensureDbSchema();
  const { rows } = await db.execute(sql`UPDATE ai_readiness_assessments a
SET aggregation_threshold = ${i.threshold},
    scoring_config = CASE WHEN ${floor !== null} THEN jsonb_set(coalesce(a.scoring_config, '{}'::jsonb), '{thresholdFloor}', to_jsonb(${floor ?? 0}::int), true) ELSE a.scoring_config END,
    updated_at = (now() AT TIME ZONE 'UTC')
WHERE a.id = ${i.assessmentId}::uuid AND a.aggregation_threshold = ${i.before.threshold}
  AND coalesce(a.scoring_config -> 'thresholdFloor', 'null'::jsonb) = ${JSON.stringify(i.before.floorRaw ?? null)}::jsonb
  AND (${i.before.submitted} OR NOT EXISTS (SELECT 1 FROM ai_readiness_responses x WHERE x.assessment_id = a.id AND x.status = 'submitted'))
RETURNING a.id`);
  return { written: rows.length === 1, floor };
}

/**
 * (Decisione del titolare: si blocca quando rivela) Il cambio della soglia di una rilevazione: la soglia nuova e, con
 * almeno un questionario inviato, la più bassa in vigore da allora, che il controllo unico dei raggruppamenti e il menu
 * di «Cambia area» usano (`regroupThreshold`). Alzare la soglia, spostare e riabbassarla non rivela niente. Abbassare e
 * alzare restano permessi: chi ha messo la soglia troppo alta la riabbassa per vedere i risultati. Legge e scrive con il
 * confronto (`tryWriteAggregationThreshold`); se nel frattempo è cambiato qualcosa, rilegge, al più tre volte.
 * L'impronta dei raggruppamenti comprende la soglia e la più bassa: un raggruppamento deciso prima di questo cambio non
 * scrive. `floor`: la più bassa salvata dopo il cambio (null: nessuna).
 */
export async function writeAggregationThreshold(i: { assessmentId: string; threshold: number }): Promise<{ ok: true; floor: number | null } | { ok: false; reason: "missing" | "changed" }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await readThresholdState(i.assessmentId);
    if (!before) return { ok: false, reason: "missing" };
    const written = await tryWriteAggregationThreshold({ assessmentId: i.assessmentId, before, threshold: i.threshold });
    if (written.written) return { ok: true, floor: written.floor };
  }
  return { ok: false, reason: "changed" };
}

/**
 * Scrive l'area nuova di una persona solo se lo stato è ancora quello della decisione (`fingerprint`): passa dal
 * controllo unico e dalla scrittura unica (`regroup`). false: qualcosa è cambiato, o renderebbe riconoscibile un
 * punteggio; niente scritto.
 */
export async function writeRespondentMove(i: { assessmentId: string; respondentId: string; unit: string | null; fingerprint: string }): Promise<boolean> {
  const state = await readMoveState(i.assessmentId);
  if (!state || state.fingerprint !== i.fingerprint) return false;
  return (await regroup({ assessmentId: i.assessmentId, state, move: { respondentId: i.respondentId, unit: i.unit } })).ok;
}

/**
 * RF-5 con la decisione del titolare: l'area di un invito già creato, dalla riga in «Raccolta». Prima della risposta va
 * sempre; dopo, si blocca quando renderebbe riconoscibile un punteggio, con le risposte e la soglia di adesso,
 * ricontrollate nella scrittura (`regroup`). null come area: nessuna area.
 */
export async function moveRespondentArea(i: {
  assessmentId: string;
  respondentId: string;
  unit: string | null;
}): Promise<{ ok: true } | { ok: false; reason: "missing" | "reveals" | "changed"; question?: string }> {
  const state = await readMoveState(i.assessmentId);
  if (!state || !state.people.some((p) => p.id === i.respondentId)) return { ok: false, reason: "missing" };
  const written = await regroup({ assessmentId: i.assessmentId, state, move: { respondentId: i.respondentId, unit: i.unit } });
  if (written.ok) return { ok: true };
  // (P6) Quando a rivelare sarebbero i conteggi di una domanda a scelta, la domanda: il motivo lo dice.
  return written.reason === "reveals" && written.question ? { ok: false, reason: "reveals", question: written.question } : { ok: false, reason: written.reason };
}

/** D4: le altre rilevazioni dello stesso workspace che hanno un elenco, da cui copiare. */
export async function listAreaSources(workspaceId: string, exceptAssessmentId: string): Promise<Array<{ id: string; name: string; areas: ReadinessArea[] }>> {
  if (!UUID.test(workspaceId)) return [];
  await ensureDbSchema();
  const { rows } = await db.execute(sql`SELECT id, name, scoring_config FROM ai_readiness_assessments
WHERE workspace_id = ${workspaceId}::uuid AND id <> ${UUID.test(exceptAssessmentId) ? exceptAssessmentId : "00000000-0000-0000-0000-000000000000"}::uuid
  AND scoring_config -> 'areas' -> 'list' IS NOT NULL
ORDER BY created_at DESC`);
  return (rows as Array<Record<string, unknown>>)
    .map((r) => ({ id: String(r.id), name: String(r.name), areas: areasConfigOf(r.scoring_config).list }))
    .filter((r) => r.areas.length > 0);
}

/**
 * RF-4, CA-12: l'area scelta all'avvio dal link per tutti, con l'elenco di adesso (`openStartArea`). Rifiutata, anche il
 * menu di adesso, come lo disegnerebbe la pagina (`/s/<token>`): chi aveva la pagina aperta mentre l'elenco cambiava
 * sceglie di nuovo, mai un vicolo cieco e mai «Da abbinare» per una voce di un menu vecchio. null: aree spente, come prima.
 */
export async function resolveOpenStartArea(
  assessment: { id: string; scoringConfig: unknown },
  value: string,
  fromMenu: boolean,
): Promise<{ ok: true; unit: string } | { ok: false; error: "pick" | "other" | "stale"; menu: OpenStartMenu } | null> {
  const config = areasConfigOf(assessment.scoringConfig);
  const picked = openStartArea(value, config, fromMenu);
  if (!picked || picked.ok) return picked;
  let units: Array<string | null> = [];
  if (!areasActive(config) && UUID.test(assessment.id)) {
    await ensureDbSchema();
    const { rows } = await db.execute(sql`SELECT organization_unit FROM ai_readiness_respondents WHERE assessment_id = ${assessment.id}::uuid`);
    units = (rows as Array<Record<string, unknown>>).map((r) => (typeof r.organization_unit === "string" ? r.organization_unit : null));
  }
  return { ok: false, error: picked.error, menu: openStartMenu(config, units) };
}
