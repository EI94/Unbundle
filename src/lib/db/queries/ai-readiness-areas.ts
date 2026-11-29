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
  type AreaPerson,
  type AreaPlan,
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
 * Il database confronta solo testi uguali, mai maiuscole e minuscole a modo suo. `ok: false`: l'elenco è cambiato nel
 * frattempo, niente scritto.
 */
export async function writeAreas(i: {
  assessmentId: string;
  before: AreasSnapshot;
  after: ReadinessAreasConfig;
  move?: { spellings: readonly string[]; toName: string } | null;
}): Promise<{ ok: true; moved: number } | { ok: false }> {
  const before = JSON.stringify(i.before.raw ?? null);
  const after = JSON.stringify(areasConfigValue(i.after));
  const move = i.move ?? null;
  const spellings = JSON.stringify(move ? [...move.spellings] : []);
  const { rows } = await db.execute(sql`WITH cfg AS (
  UPDATE ai_readiness_assessments
  SET scoring_config = jsonb_set(coalesce(scoring_config, '{}'::jsonb), '{areas}', ${after}::jsonb, true), updated_at = (now() AT TIME ZONE 'UTC')
  WHERE id = ${i.assessmentId}::uuid AND coalesce(scoring_config -> 'areas', 'null'::jsonb) = ${before}::jsonb
  RETURNING id
), moved AS (
  UPDATE ai_readiness_respondents r SET organization_unit = ${move?.toName ?? null}, updated_at = (now() AT TIME ZONE 'UTC')
  FROM cfg
  WHERE r.assessment_id = cfg.id AND r.invite_status <> ${ERASED}
    AND r.organization_unit IN (SELECT jsonb_array_elements_text(${spellings}::jsonb))
  RETURNING r.id
)
SELECT (SELECT count(*) FROM cfg)::int AS updated, (SELECT count(*) FROM moved)::int AS moved`);
  const row = rows[0] as Record<string, unknown> | undefined;
  if (Number(row?.updated ?? 0) !== 1) return { ok: false };
  return { ok: true, moved: Number(row?.moved ?? 0) };
}

/**
 * Scrive un cambio deciso dalle regole (`plan…` di `areas.ts`): l'elenco e, se il cambio sposta persone, quelle con le
 * grafie che la lettura mette nell'area di partenza, lette adesso. Lo usano le azioni e i test.
 */
export async function applyAreaPlan(i: { assessmentId: string; before: AreasSnapshot; plan: Extract<AreaPlan, { ok: true }> }): Promise<{ ok: true; moved: number } | { ok: false }> {
  const move = i.plan.move ? { spellings: areaSpellings(await listAreaPeople(i.assessmentId), i.plan.move.fromKey), toName: i.plan.move.toName } : null;
  return writeAreas({ assessmentId: i.assessmentId, before: i.before, after: i.plan.after, move });
}

/** RF-5: l'area di una persona (un invito già creato, anche dopo la risposta). null: nessuna area. */
export async function setRespondentArea(i: { assessmentId: string; respondentId: string; unit: string | null }): Promise<boolean> {
  if (!UUID.test(i.assessmentId) || !UUID.test(i.respondentId)) return false;
  await ensureDbSchema();
  const { rows } = await db.execute(sql`UPDATE ai_readiness_respondents SET organization_unit = ${i.unit}, updated_at = (now() AT TIME ZONE 'UTC')
WHERE id = ${i.respondentId}::uuid AND assessment_id = ${i.assessmentId}::uuid AND invite_status <> ${ERASED}
RETURNING id`);
  return rows.length === 1;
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
