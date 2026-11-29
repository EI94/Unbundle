import "server-only";
import { sql } from "drizzle-orm";
import { db } from "..";
import { ensureDbSchema } from "../ensure-schema";
import {
  areaSpellings,
  areasActive,
  areasConfigOf,
  areasConfigValue,
  groupMoveCheck,
  openStartArea,
  respondentMoveCheck,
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

/**
 * Scrive l'elenco nuovo, solo se quello salvato è ancora `before.raw`; con `move`, nella stessa istruzione, porta a
 * `toName` le persone con una delle grafie `spellings` (quelle che il confronto dell'app ha trovato: `areaSpellings`).
 * Il database confronta solo testi uguali, mai maiuscole e minuscole a modo suo. Con `fingerprint` (uno spostamento di
 * persone deciso sulle risposte di adesso) la scrittura passa in una transazione che prima tiene ferme la rilevazione e
 * le sue risposte, poi ricontrolla l'impronta (`moveFingerprint`). `ok: false`: qualcosa è cambiato, niente scritto.
 */
export async function writeAreas(i: {
  assessmentId: string;
  before: AreasSnapshot;
  after: ReadinessAreasConfig;
  move?: { spellings: readonly string[]; toName: string } | null;
  fingerprint?: string | null;
}): Promise<{ ok: true; moved: number } | { ok: false }> {
  const before = JSON.stringify(i.before.raw ?? null);
  const after = JSON.stringify(areasConfigValue(i.after));
  const move = i.move ?? null;
  const spellings = JSON.stringify(move ? [...move.spellings] : []);
  const guard = i.fingerprint ? sql` AND ${moveFingerprint(i.assessmentId)} = ${i.fingerprint}` : sql``;
  const statement = db.execute(sql`WITH cfg AS (
  UPDATE ai_readiness_assessments
  SET scoring_config = jsonb_set(coalesce(scoring_config, '{}'::jsonb), '{areas}', ${after}::jsonb, true), updated_at = (now() AT TIME ZONE 'UTC')
  WHERE id = ${i.assessmentId}::uuid AND coalesce(scoring_config -> 'areas', 'null'::jsonb) = ${before}::jsonb${guard}
  RETURNING id
), moved AS (
  UPDATE ai_readiness_respondents r SET organization_unit = ${move?.toName ?? null}, updated_at = (now() AT TIME ZONE 'UTC')
  FROM cfg
  WHERE r.assessment_id = cfg.id AND r.invite_status <> ${ERASED}
    AND r.organization_unit IN (SELECT jsonb_array_elements_text(${spellings}::jsonb))
  RETURNING r.id
)
SELECT (SELECT count(*) FROM cfg)::int AS updated, (SELECT count(*) FROM moved)::int AS moved`);
  const result = i.fingerprint ? (await db.batch([...lockAnswers(i.assessmentId), statement]))[3] : await statement;
  const row = ((result as { rows?: unknown[] }).rows ?? [])[0] as Record<string, unknown> | undefined;
  if (Number(row?.updated ?? 0) !== 1) return { ok: false };
  return { ok: true, moved: Number(row?.moved ?? 0) };
}

/** Le tre istruzioni che aprono una scrittura decisa sulle risposte: un limite all'attesa, la rilevazione, le risposte. */
function lockAnswers(assessmentId: string) {
  return [
    db.execute(sql`SELECT set_config('lock_timeout', '5s', true)`),
    db.execute(sql`SELECT id FROM ai_readiness_assessments WHERE id = ${assessmentId}::uuid FOR UPDATE`),
    db.execute(sql`SELECT id FROM ai_readiness_responses WHERE assessment_id = ${assessmentId}::uuid ORDER BY id FOR UPDATE`),
  ] as const;
}

/**
 * Scrive un cambio deciso dalle regole (`plan…` di `areas.ts`): l'elenco e, se il cambio sposta persone, quelle con le
 * grafie che la lettura mette nell'area di partenza. (Decisione del titolare: si blocca quando rivela) Uno spostamento
 * di persone che hanno già risposto passa dalla regola dei gruppi (`groupMoveCheck`) con le risposte e la soglia di
 * adesso, ricontrollate nella scrittura. Lo usano le azioni e i test.
 */
export async function applyAreaPlan(i: {
  assessmentId: string;
  before: AreasSnapshot;
  plan: Extract<AreaPlan, { ok: true }>;
}): Promise<{ ok: true; moved: number } | { ok: false; reason: "changed" } | { ok: false; reason: "reveals"; people: number }> {
  if (!i.plan.move) {
    const written = await writeAreas({ assessmentId: i.assessmentId, before: i.before, after: i.plan.after, move: null });
    return written.ok ? written : { ok: false, reason: "changed" };
  }
  const state = await readMoveState(i.assessmentId);
  if (!state) return { ok: false, reason: "changed" };
  const check = groupMoveCheck({ people: state.people, fromKey: i.plan.move.fromKey, toName: i.plan.move.toName, before: state.config, after: i.plan.after, threshold: state.threshold });
  if (!check.ok) return check;
  const written = await writeAreas({
    assessmentId: i.assessmentId,
    before: i.before,
    after: i.plan.after,
    move: { spellings: areaSpellings(state.people, i.plan.move.fromKey), toName: i.plan.move.toName },
    fingerprint: state.fingerprint,
  });
  return written.ok ? written : { ok: false, reason: "changed" };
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
 * Scrive l'area nuova solo se lo stato è ancora quello della decisione, in una transazione: prima la rilevazione e le sue
 * risposte restano ferme (`FOR UPDATE`: un questionario inviato adesso, nuovo o da una bozza, aspetta la fine), poi
 * l'istruzione ricontrolla l'impronta con i dati di quell'istante. false: qualcosa è cambiato, niente scritto.
 */
export async function writeRespondentMove(i: { assessmentId: string; respondentId: string; unit: string | null; fingerprint: string }): Promise<boolean> {
  if (!UUID.test(i.assessmentId) || !UUID.test(i.respondentId)) return false;
  await ensureDbSchema();
  const results = await db.batch([
    ...lockAnswers(i.assessmentId),
    db.execute(sql`UPDATE ai_readiness_respondents SET organization_unit = ${i.unit}, updated_at = (now() AT TIME ZONE 'UTC')
WHERE id = ${i.respondentId}::uuid AND assessment_id = ${i.assessmentId}::uuid AND invite_status <> ${ERASED}
  AND ${moveFingerprint(i.assessmentId)} = ${i.fingerprint}
RETURNING id`),
  ]);
  const moved = (results[3] as { rows?: unknown[] } | undefined)?.rows;
  return Array.isArray(moved) && moved.length === 1;
}

/**
 * RF-5 con la decisione del titolare: l'area di un invito già creato, dalla riga in «Raccolta». Prima della risposta va
 * sempre; dopo, si blocca quando renderebbe riconoscibile un punteggio (`respondentMoveCheck`), con le risposte e la
 * soglia di adesso, ricontrollate nella scrittura (`writeRespondentMove`). null come area: nessuna area.
 */
export async function moveRespondentArea(i: {
  assessmentId: string;
  respondentId: string;
  unit: string | null;
}): Promise<{ ok: true } | { ok: false; reason: "missing" | "reveals" | "changed" }> {
  const state = await readMoveState(i.assessmentId);
  if (!state) return { ok: false, reason: "missing" };
  const check = respondentMoveCheck({ people: state.people, respondentId: i.respondentId, toUnit: i.unit, config: state.config, threshold: state.threshold });
  if (!check.ok) return check;
  return (await writeRespondentMove({ ...i, fingerprint: state.fingerprint })) ? { ok: true } : { ok: false, reason: "changed" };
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
