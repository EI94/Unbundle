import "server-only";
import { sql } from "drizzle-orm";
import { db } from "..";
import { ensureDbSchema } from "../ensure-schema";
import {
  areaSpellings,
  areasActive,
  areasConfigOf,
  areasConfigValue,
  openStartArea,
  regroupingReveals,
  type AreaPerson,
  type AreaPlan,
  type MovePerson,
  type ReadinessArea,
  type ReadinessAreasConfig,
} from "@/lib/ai-readiness/areas";
import { openStartMenu, type OpenStartMenu } from "@/lib/public/survey";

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

export type RegroupResult = { ok: true; moved: number } | { ok: false; reason: "changed" } | { ok: false; reason: "reveals"; people: number };

/**
 * (Decisione del titolare: si blocca quando rivela) La scrittura unica di tutto ciò che può cambiare come si
 * raggruppano, nella lettura per area, le persone che hanno già risposto: l'elenco (`areas`, solo se è ancora quello
 * letto) e l'area delle persone (`move`: tutte le grafie di un'area verso un nome, o una persona sola). Prima il
 * controllo unico (`regroupingReveals`) sullo stato letto (`state`: le risposte, la soglia e le aree di adesso); poi, in
 * una transazione che tiene ferme la rilevazione e le sue risposte, l'istruzione scrive solo se lo stato è ancora
 * quello (la sua impronta): una risposta o un cambio arrivati nel frattempo fanno riprovare. Nessuna strada la salta:
 * l'elenco e le persone si scrivono solo da qui.
 */
async function regroup(i: {
  assessmentId: string;
  state: MoveState;
  areas?: { before: AreasSnapshot; after: ReadinessAreasConfig } | null;
  move?: { fromKey: string; toName: string } | { respondentId: string; unit: string | null } | null;
}): Promise<RegroupResult> {
  const move = i.move ?? null;
  const single = move && "respondentId" in move ? move : null;
  const group = move && "fromKey" in move ? move : null;
  const spellings = group ? areaSpellings(i.state.people, group.fromKey) : [];
  const moving = new Set(spellings);
  const unitAfter = (person: MovePerson) =>
    single ? (person.id === single.respondentId ? single.unit : person.unit) : group && person.unit !== null && moving.has(person.unit) ? group.toName : person.unit;
  const check = regroupingReveals({ people: i.state.people, unitAfter, before: i.state.config, after: i.areas?.after ?? i.state.config, threshold: i.state.threshold });
  if (!check.ok) return { ok: false, reason: "reveals", people: check.people };
  if (!UUID.test(i.assessmentId) || (single && !UUID.test(single.respondentId))) return { ok: false, reason: "changed" };
  await ensureDbSchema();
  const NIL = "00000000-0000-0000-0000-000000000000";
  const before = JSON.stringify(i.areas?.before.raw ?? null);
  const after = JSON.stringify(i.areas ? areasConfigValue(i.areas.after) : null);
  const statement = db.execute(sql`WITH guard AS (
  SELECT a.id FROM ai_readiness_assessments a
  WHERE a.id = ${i.assessmentId}::uuid AND ${moveFingerprint(i.assessmentId)} = ${i.state.fingerprint}
    AND (${!i.areas} OR coalesce(a.scoring_config -> 'areas', 'null'::jsonb) = ${before}::jsonb)
), cfg AS (
  UPDATE ai_readiness_assessments t
  SET scoring_config = jsonb_set(coalesce(t.scoring_config, '{}'::jsonb), '{areas}', ${after}::jsonb, true), updated_at = (now() AT TIME ZONE 'UTC')
  FROM guard WHERE t.id = guard.id AND ${Boolean(i.areas)}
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
 * L'impronta dello stato su cui si decide «Cambia area»: chi c'è, con quale area, chi ha inviato le risposte, la soglia e
 * le aree della rilevazione. La stessa espressione si legge prima della decisione e si ricontrolla nella scrittura.
 */
function moveFingerprint(assessmentId: string) {
  return sql`(SELECT md5(
    coalesce((SELECT string_agg(r.id::text || '|' || coalesce(r.organization_unit, '') || '|' ||
        (EXISTS (SELECT 1 FROM ai_readiness_responses x WHERE x.respondent_id = r.id AND x.status = 'submitted'))::text, ',' ORDER BY r.id)
      FROM ai_readiness_respondents r WHERE r.assessment_id = ${assessmentId}::uuid AND r.invite_status <> ${ERASED}), '')
    || '#' || a.aggregation_threshold::text || '#' || coalesce(a.scoring_config -> 'areas', 'null'::jsonb)::text)
  FROM ai_readiness_assessments a WHERE a.id = ${assessmentId}::uuid)`;
}

export interface MoveState {
  people: MovePerson[];
  threshold: number;
  config: ReadinessAreasConfig;
  fingerprint: string;
}

/** Le persone (con chi ha inviato le risposte), la soglia e le aree di adesso, lette insieme, e la loro impronta. */
export async function readMoveState(assessmentId: string): Promise<MoveState | null> {
  if (!UUID.test(assessmentId)) return null;
  await ensureDbSchema();
  const { rows } = await db.execute(sql`SELECT a.aggregation_threshold AS threshold, a.scoring_config,
  (SELECT coalesce(json_agg(json_build_object('id', r.id, 'unit', r.organization_unit, 'answered',
      EXISTS (SELECT 1 FROM ai_readiness_responses x WHERE x.respondent_id = r.id AND x.status = 'submitted')) ORDER BY r.id), '[]'::json)
    FROM ai_readiness_respondents r WHERE r.assessment_id = a.id AND r.invite_status <> ${ERASED}) AS people,
  ${moveFingerprint(assessmentId)} AS fingerprint
FROM ai_readiness_assessments a WHERE a.id = ${assessmentId}::uuid`);
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  const people = (Array.isArray(row.people) ? row.people : []) as Array<Record<string, unknown>>;
  return {
    people: people.map((p) => ({ id: String(p.id), unit: typeof p.unit === "string" ? p.unit : null, answered: p.answered === true })),
    threshold: Number(row.threshold),
    config: areasConfigOf(row.scoring_config),
    fingerprint: String(row.fingerprint),
  };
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
}): Promise<{ ok: true } | { ok: false; reason: "missing" | "reveals" | "changed" }> {
  const state = await readMoveState(i.assessmentId);
  if (!state || !state.people.some((p) => p.id === i.respondentId)) return { ok: false, reason: "missing" };
  const written = await regroup({ assessmentId: i.assessmentId, state, move: { respondentId: i.respondentId, unit: i.unit } });
  return written.ok ? { ok: true } : { ok: false, reason: written.reason };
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
