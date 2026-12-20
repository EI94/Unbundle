/**
 * B2 «Misura del mese»: le letture e le scritture di `use_case_value_measures` (RILASCIO-8.3-SPEC.md §2.6, §4.3; il contratto
 * in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B2), con le prove sul database (`use-case-misura.integration.test.ts`).
 *
 * - Solo B2 scrive `use_case_value_measures` (B3 la legge con `valueMeasureColumns` di `valore/rows.ts`). Una riga per use
 *   case, mese e beneficio (`ON CONFLICT (use_case_id, month, benefit_key) DO NOTHING`).
 * - La misura sta accanto alla richiesta al referente, come la conferma della 5.1: se allo stesso referente c'è già una
 *   richiesta viva su quello use case, la misura entra lì (un link solo); se no nasce una richiesta che porta solo la misura,
 *   con il link di 14 giorni (`MEASURE_LINK_DAYS`) e l'e-mail del modello `richiesta` con il testo della misura
 *   (`misura_del_mese`). Le tabelle del referente non cambiano: nessun modello nuovo nella coda delle e-mail.
 * - Una richiesta scaduta o revocata lascia le sue misure ancora `proposta` come `senza_risposta`. I promemoria di oggi
 *   (`promemoria_1`, `promemoria_2`) contano la misura come una domanda.
 * - **La regola del ritorno indietro** (`VALORE_ROLLBACK_REVOKE_SQL`, RUNBOOK §10.32): una richiesta «con la sola misura» è
 *   una richiesta con righe qui e senza domande né conferma della 5.1. Se B2 aggiunge altro a queste richieste, aggiorna
 *   quella SQL e la sua prova. (B2) Queste richieste portano solo la riga della richiesta, i link, l'e-mail `richiesta`, le
 *   voci dei promemoria e la Storia: niente domande, niente conferma; la SQL resta quella di B1.
 * - Le notifiche: `misura` in campanella quando arriva una risposta (al responsabile del caso e a chi rivede il portafoglio:
 *   chi può usare «Chiedi al referente»), mai a chi ha risposto. Nessuna e-mail al team.
 * - Le tabelle del referente che questo modulo tocca (B2 lo aggiunge all'elenco `TABLE_FILES` di
 *   `referent.source.test.ts`, subito dopo `use-case-referent-dispatch.ts`, quando le nomina nel codice):
 *   `use_case_referent_requests` (la richiesta, nuova o già viva), `use_case_referent_tokens` (il link),
 *   `use_case_referent_emails` e `use_case_referent_email_items` (l'e-mail e i promemoria), `use_case_referent_checks` (i
 *   minuti di prima, dalla 5.1), `use_case_notifications` (la campanella `misura`).
 *
 * (B2) Le scelte di questo modulo:
 * - **Quali use case:** il dossier da «In rodaggio» in poi (`stabilizzazione`, `in_esercizio`, `misura_roi`; mai sospeso o
 *   chiuso) e lavoro nel mese (`monthWork`: da solo più controllato più di zero). Senza lavoro nessuna riga. (B6b) Il lavoro
 *   conta dal primo «In rodaggio» del dossier (la Storia del dossier, `uc_events`): quello di prima è collaudo.
 * - **I minuti di prima:** la conferma inviata più recente della 5.1 per quella voce («Sì»: i minuti del team che il
 *   referente ha visto; «È di meno»/«È di più»: i suoi minuti, se li ha scritti), con il suo giorno; senza, i minuti della
 *   stima del team. (B6b) Il giorno («lo avevi confermato il …») resta solo quando la misura si chiede a chi ha confermato
 *   quella voce quel giorno (`attachSql`): a un referente nuovo i minuti arrivano senza. **I minuti di adesso:** quelli
 *   dell'ultimo mese che conta della stessa voce; la prima volta nessuno.
 * - **Il referente:** la persona della richiesta più recente che porta la conferma della 5.1 (R*, come la scheda) o (B6b)
 *   una misura, se non è revocata e il contatto è attivo, con l'email e non cancellato. Senza referente la misura resta
 *   `proposta` senza richiesta («Da fare per te»: `valore_referente`, verso «Misura del mese»); il giro dopo la chiede
 *   appena c'è. (B6b) Dopo l'avvio della realizzazione la scheda non sceglie più il referente: lo si sceglie in «Misura del
 *   mese», dallo stesso elenco di «Chiedi al referente» (`use-case-misura-referente.ts`), e la prima richiesta
 *   (`askMeasure`) o «Chiedi di nuovo» a quella persona la fanno referente della misura per i mesi dopo. Chi chiede ha
 *   l'e-mail verificata (`measureAskGates`).
 * - **Quando si chiede:** dal cron dei giorni feriali, nella finestra d'invio di Roma, con l'e-mail configurata, le scritture
 *   pubbliche accese, la funzione accesa per il workspace e l'ok ai sub-responsabili; prepararla si può sempre.
 * - **Dentro una richiesta viva:** la misura ci entra, il link vale almeno 14 giorni da adesso (la versione sale) e parte
 *   l'e-mail della novità (`nuove`, con il testo della misura) con la regola di sempre: in orario d'ufficio, una al giorno.
 * - **La risposta** vale finché la richiesta è attiva (anche completata, con il link valido); una misura `senza_risposta`
 *   è chiusa. Quando non resta niente di aperto (domande, conferma, chiarimenti, misure) la richiesta si completa, senza
 *   e-mail di conferma: ogni tocco è già salvato.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`): lo usano il cron, le rotte e le prove.
 */
import { randomUUID } from "node:crypto";
import { runUcBatch, type UcExecutor, type UcRow } from "../uc-executor.ts";
import type { Result } from "../../uc/types.ts";
import { inRomeSendWindow, romeDate, romeLocalToUtc } from "../../uc/calendar.ts";
import { ucEmailConfig } from "../../uc/notify/dispatch.ts";
import { rowBool, rowDate, rowJson, rowNumber, rowString } from "../../uc/sql/readiness.ts";
import { cast, raw, toStatement, ucSql, type SqlFragment, type UcStatement } from "../../uc/sql/statement.ts";
import { latestRequest } from "../../use-cases/referent/use-case-state.ts";
import { referentAskEnabled, referentPublicWritesAvailable } from "../../use-cases/referent/availability.ts";
import { requestReferentUserSql } from "../../use-cases/referent/people.ts";
import {
  activeRequestSql,
  cancelQueuedForRequestsStatements,
  draftsCleanupStatements,
  expireStatements,
  lockRequestSql,
  openItemsCountSql,
  queueThreadEmailItemSql,
  referentEventSql,
  referentEventsForRequestsSql,
  reviewerRecipientsSql,
  validLinkSql,
  type ReferentActor,
} from "../../use-cases/referent/sql.ts";
import { threadEmailAt } from "../../use-cases/referent/thread.ts";
import { alertSchedule } from "../../use-cases/referent/alerts.ts";
import { REFERENT_ERROR_MESSAGES, companyLabel, referentErrorMessage } from "../../use-cases/referent/labels.ts";
import { impactRowByKey } from "../../use-cases/referent/impact.ts";
import type { ReferentMeasureView } from "../../use-cases/referent/contract.ts";
import { parseValueModel, resolveValueParams } from "../../use-cases/value-model.ts";
import { HUMAN_OUTCOMES, RUN_OUTCOMES, STEPS, type HumanOutcome, type RunOutcome, type Step } from "../../use-cases/esercizio/vocab.ts";
import type { MeasurePanelView } from "../../use-cases/misura/view.ts";
import { cliMeasurePayload, measurePanelView, monthSummary, referentMeasureView, roundHours, shownUnit } from "../../use-cases/misura/view.ts";
import { monthName } from "../../use-cases/misura/page.ts";
import { MEASURE_TEXT, fillMeasureText } from "../../use-cases/misura/text.ts";
import {
  answerFigures,
  benefitsToMeasure,
  measureCounts,
  monthToPrepare,
  monthWork,
  nextMonth,
  previousMonth,
  proposedValueEur,
  romeMonth,
  type BenefitToMeasure,
  type MonthRunFact,
} from "../../use-cases/misura/calc.ts";
import { valueMeasureColumns, valueMeasureFromRow } from "../../use-cases/valore/rows.ts";
import { MEASURE_ANCHOR, MEASURE_LINK_DAYS, MEASURE_LIMITS, NO_ANSWER_TODO_MONTHS } from "../../use-cases/valore/vocab.ts";
import type { CliMisuraResponse, MonthCode, RispondiMisuraBody, RispondiMisuraValue, ValueMeasureRow, ValueTodo, ValueTodoInput } from "../../use-cases/valore/contract.ts";
import { logSafeError } from "../../log/safe-error.ts";
import { loadSubprocessorAck } from "./uc-subprocessors.ts";
import { esercizioStoreReady } from "./use-case-esercizio-ready.ts";
import { valoreStoreReady } from "./use-case-valore-ready.ts";

/** Uno use case nel suo workspace (come `ExerciseTarget`). */
export interface MeasureTarget {
  workspaceId: string;
  useCaseId: string;
}

/** I conteggi del passo del cron dei giorni feriali (`runReferentCron`): solo numeri. */
export interface MeasureCronCounts {
  /** Le righe nuove (use case × beneficio) del mese preparato. */
  prepared: number;
  /** Le richieste nuove con la sola misura. */
  requests: number;
  /** Le misure entrate in una richiesta già viva dello stesso referente. */
  joined: number;
  /** Gli use case senza referente: la misura resta `proposta`, senza richiesta («Da fare per te»). */
  noReferent: number;
  /** Le misure passate a `senza_risposta` (richiesta scaduta o revocata). */
  unanswered: number;
  /** (B6b) Gli use case che il passo non è riuscito a preparare o a chiedere (il giro dopo riprova): vanno in `errors` del cron. */
  errors: number;
}

/** (B2) Un rifiuto con il campo (`dati_non_validi`): si usa anche come `Result` (il campo è in più). */
export type MeasureResult<T> = { ok: true; value: T } | { ok: false; code: string; message: string; field?: string };

const ZERO_COUNTS: MeasureCronCounts = Object.freeze({ prepared: 0, requests: 0, joined: 0, noReferent: 0, unanswered: 0, errors: 0 });

/** I dossier con l'agente al lavoro: da «In rodaggio» in poi, mai sospesi o chiusi. */
export const MEASURED_CASE_STATUSES = Object.freeze(["stabilizzazione", "in_esercizio", "misura_roi"] as const);

/** Use case letti per pagina del cron: le pagine vanno in ordine di use case, fino in fondo. */
const CRON_BATCH = 200;
/** Le pagine di un passo del cron, al massimo: gli use case oltre aspettano il giro dopo (preparare e chiedere si ripetono). */
const CRON_PAGES = 50;
/** L'inizio delle pagine: prima di ogni use case. */
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

/** (B6b) Un caso che il passo del cron non riesce a preparare o a chiedere: nel log solo il codice, mai id o testi. */
function logMeasureFailure(event: "misura_non_preparata" | "misura_non_chiesta", error: unknown): void {
  logSafeError("use-case.misura", event, error);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const fail = <T>(code: string, message: string, field?: string): MeasureResult<T> => (field ? { ok: false, code, message, field } : { ok: false, code, message });

// ─── La sonda ────────────────────────────────────────────────────────

let measureReady = false;

/**
 * La 0046 c'è (la sonda di B1, `valoreStoreReady`): ricordata quando è vera, perché le tabelle non spariscono (un ritorno
 * indietro rimette il codice di prima). Falsa: nessuna lettura chiede le tabelle nuove.
 */
export async function measureStoreReady(executor: UcExecutor): Promise<boolean> {
  if (measureReady) return true;
  measureReady = await valoreStoreReady(executor);
  return measureReady;
}

// ─── I frammenti per gli altri moduli del referente ──────────────────

const ALIAS = /^[a-z][a-z0-9_]{0,19}$/;

/**
 * Le misure ancora da rispondere della richiesta `r` (una sottoquery per richiesta, mai per persona). Solo con la 0046
 * pronta (`measureStoreReady`): chi la usa la aggiunge a `openItemsCountSql`, così cron, invio delle risposte e promemoria
 * contano la misura come una domanda.
 */
export function openMeasuresCountSql(request: string): SqlFragment {
  if (!ALIAS.test(request)) throw new Error("Alias non valido");
  return raw(`(SELECT count(*)::int FROM use_case_value_measures om WHERE om.request_id = ${request}.id AND om.status = 'proposta')`);
}

/**
 * (B2) Per l'invio delle e-mail: le misure aperte della richiesta `r`, in JSON (mese, voce, tipo, lavoro, quando è entrata
 * nella richiesta). Solo con la 0046 pronta.
 */
export function openMeasuresJsonSql(request: string): SqlFragment {
  if (!ALIAS.test(request)) throw new Error("Alias non valido");
  return raw(`(SELECT coalesce(json_agg(json_build_object('month', jm.month, 'benefit', jm.benefit_key, 'kind', jm.kind,
    'work', coalesce(jm.work_alone, 0) + coalesce(jm.work_checked, 0), 'askedAt', jm.asked_at) ORDER BY jm.month, jm.benefit_key), '[]'::json)
  FROM use_case_value_measures jm WHERE jm.request_id = ${request}.id AND jm.status = 'proposta')`);
}

/**
 * (B2) La richiesta `r` è della misura del mese: nessuna domanda, nessuna conferma della 5.1. Solo la misura fa richieste
 * così («Chiedi al referente» ne fa sempre con una domanda o con la conferma), e lo restano anche quando «Chiedi di nuovo»
 * ha ripreso le loro misure (le righe tornano senza richiesta): né «Cosa serve» né «Nessuna risposta» le contano. Solo la
 * SQL del ritorno indietro (`VALORE_ROLLBACK_REVOKE_SQL`) vuole anche le misure (`EXISTS`): revoca le richieste vive che ne
 * portano.
 */
export function measureOnlySql(request: string): SqlFragment {
  if (!ALIAS.test(request)) throw new Error("Alias non valido");
  return raw(`(NOT EXISTS (SELECT 1 FROM use_case_referent_request_items xi WHERE xi.request_id = ${request}.id)
    AND NOT EXISTS (SELECT 1 FROM use_case_referent_checks xk WHERE xk.request_id = ${request}.id))`);
}

const COLUMN = /^[a-z][a-z0-9_]{0,19}\.[a-z][a-z0-9_]{0,40}$/;

/**
 * (B2) Per la voce «nuove» di un promemoria: le misure entrate nella richiesta `r` dalla nascita della sua e-mail (`since`,
 * una colonna) e dopo il primo invio della richiesta (quelle di prima le ha dette la prima e-mail). Tutte, qualunque sia il
 * loro stato (`open` false: una misura già risposta non è più una novità), o solo quelle ancora da rispondere. Solo con la
 * 0046 pronta.
 */
export function measureNewsCountSql(request: string, since: string, o: { open: boolean }): SqlFragment {
  if (!ALIAS.test(request) || !COLUMN.test(since)) throw new Error("Alias non valido");
  const open = o.open ? " AND nm.status = 'proposta'" : "";
  return raw(`(SELECT count(*)::int FROM use_case_value_measures nm WHERE nm.request_id = ${request}.id${open} AND nm.asked_at >= ${since} AND nm.asked_at > ${request}.sent_at)`);
}

/**
 * (B6b) Il mese della novità di {@link measureNewsCountSql}: il più recente tra le misure ancora aperte entrate dalla nascita
 * dell'e-mail, non tra tutte quelle aperte («Chiedi di nuovo» porta un mese vecchio in una richiesta che ne ha uno più
 * nuovo). Null senza novità aperte.
 */
export function measureNewsMonthSql(request: string, since: string): SqlFragment {
  if (!ALIAS.test(request) || !COLUMN.test(since)) throw new Error("Alias non valido");
  return raw(`(SELECT max(nm.month) FROM use_case_value_measures nm WHERE nm.request_id = ${request}.id AND nm.status = 'proposta' AND nm.asked_at >= ${since} AND nm.asked_at > ${request}.sent_at)`);
}

/** Una misura aperta nell'e-mail: il mese, la voce, il tipo, il lavoro, quando è entrata nella richiesta. */
export interface OpenMeasureFact {
  month: MonthCode;
  benefit: string;
  kind: "ore" | "euro";
  work: number;
  askedAt: Date | null;
}

/** Le misure aperte dalla colonna di {@link openMeasuresJsonSql}. */
export function openMeasuresOf(value: unknown): OpenMeasureFact[] {
  const list = rowJson<unknown[]>(value);
  if (!Array.isArray(list)) return [];
  const out: OpenMeasureFact[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const month = rowString(o.month);
    const benefit = rowString(o.benefit);
    const kind = o.kind === "ore" || o.kind === "euro" ? o.kind : null;
    if (!month || !benefit || !kind) continue;
    out.push({ month: month as MonthCode, benefit, kind, work: rowNumber(o.work) ?? 0, askedAt: rowDate(o.askedAt) });
  }
  return out;
}

// ─── Le letture comuni ───────────────────────────────────────────────

const MEASURE_COLUMNS = raw(valueMeasureColumns("m"));

function rowsOf(rows: readonly UcRow[]): ValueMeasureRow[] {
  return rows.map(valueMeasureFromRow).filter((r): r is ValueMeasureRow => r !== null);
}

/**
 * Il referente della misura di ogni use case: la persona della richiesta più recente che porta la conferma della 5.1 (R*, come
 * la scheda) o (B6b) una misura, se non è revocata e si può scrivere. Una richiesta con la conferma conta da quando è nata,
 * una con una misura da quando l'ultima misura ci è entrata (anche in una richiesta viva nata prima). Dopo l'avvio della
 * realizzazione la scheda non sceglie più il referente: chi lo sceglie in «Misura del mese» (`askMeasure`, «Chiedi di
 * nuovo») ne apre una con la misura, e i mesi dopo vanno a quella persona.
 */
async function readReferents(executor: UcExecutor, workspaceId: string, useCaseIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (useCaseIds.length === 0) return out;
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT r.id, r.use_case_id, r.contact_id, r.status,
  greatest(CASE WHEN EXISTS (SELECT 1 FROM use_case_referent_checks k WHERE k.request_id = r.id) THEN r.created_at END,
    (SELECT max(vm.asked_at) FROM use_case_value_measures vm WHERE vm.request_id = r.id)) AS at,
  (c.id IS NOT NULL AND c.is_active AND c.anonymized_at IS NULL AND c.email IS NOT NULL) AS contact_ok
FROM use_case_referent_requests r
LEFT JOIN uc_contacts c ON c.id = r.contact_id AND c.workspace_id = r.workspace_id
WHERE r.workspace_id = ${cast(workspaceId, "uuid")} AND r.use_case_id = ANY(${cast([...useCaseIds], "uuid[]")})
  AND (EXISTS (SELECT 1 FROM use_case_referent_checks k WHERE k.request_id = r.id)
    OR EXISTS (SELECT 1 FROM use_case_value_measures vm WHERE vm.request_id = r.id AND vm.asked_at IS NOT NULL))`),
  ]);
  const byCase = new Map<string, Array<{ id: string; createdAt: Date; contactId: string; status: string; ok: boolean }>>();
  for (const r of rows) {
    const createdAt = rowDate(r.at);
    if (!createdAt) continue;
    const useCase = String(r.use_case_id).toLowerCase();
    byCase.set(useCase, [...(byCase.get(useCase) ?? []), { id: String(r.id).toLowerCase(), createdAt, contactId: String(r.contact_id).toLowerCase(), status: rowString(r.status) ?? "", ok: rowBool(r.contact_ok) }]);
  }
  // R* in TypeScript (per data, poi id): mai un ORDER BY per persona.
  for (const [useCase, list] of byCase) {
    const star = latestRequest(list);
    if (star && star.status !== "revocata" && star.ok) out.set(useCase, star.contactId);
  }
  return out;
}

/** (B6b) Il referente della misura di uno use case (il contatto), oppure null: per il selettore di «Misura del mese». */
export async function readMeasureReferent(executor: UcExecutor, target: MeasureTarget): Promise<string | null> {
  if (!isUuid(target.workspaceId) || !isUuid(target.useCaseId) || !(await measureStoreReady(executor))) return null;
  return (await readReferents(executor, target.workspaceId, [target.useCaseId])).get(target.useCaseId.toLowerCase()) ?? null;
}

// ─── Il cron ─────────────────────────────────────────────────────────

/**
 * Le misure ancora da rispondere che nessuno risponderà più: `senza_risposta`, così il pannello lo dice e «Chiedi di nuovo» le
 * riprende. Quelle chieste in una richiesta non più attiva (scaduta, revocata, cancellata), e quelle mai chieste (lo use case
 * non aveva un referente) di un mese più vecchio del mese prima di oggi: il giro dei suoi giorni per chiederle è passato.
 */
function unansweredSweepSql(now: Date): UcStatement {
  const lastAskable = previousMonth(romeMonth(now));
  return toStatement(ucSql`UPDATE use_case_value_measures m SET status = 'senza_risposta', updated_at = now()
WHERE m.status = 'proposta'
  AND ((m.asked_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM use_case_referent_requests r WHERE r.id = m.request_id AND r.workspace_id = m.workspace_id AND ${activeRequestSql("r")}))
    OR (m.asked_at IS NULL AND m.request_id IS NULL AND m.month < ${cast(lastAskable, "text")}))
RETURNING m.id`);
}

/** L'inizio di un mese a Roma, come istante. */
function monthStart(month: MonthCode): Date {
  return romeLocalToUtc(`${month}-01`, 0, 0);
}

interface Candidate {
  workspaceId: string;
  useCaseId: string;
  valueModel: unknown;
  benefits: string[] | null;
  config: unknown;
  /** Da quando conta il lavoro del mese: l'inizio del mese, o il primo «In rodaggio» se è dopo. */
  since: Date;
}

const HUMAN = new Set<string>(HUMAN_OUTCOMES);
const OUTCOMES = new Set<string>(RUN_OUTCOMES);
const STEP_SET = new Set<string>(STEPS);

/** I fatti delle esecuzioni del mese, a gruppi uguali (esito, esito della persona, gradino) con la somma delle unità. */
function runFactOf(r: UcRow): MonthRunFact | null {
  const outcome = rowString(r.outcome);
  if (!outcome || !OUTCOMES.has(outcome)) return null;
  const human = rowString(r.human_outcome);
  const step = rowString(r.step);
  return {
    outcome: outcome as RunOutcome,
    humanOutcome: human && HUMAN.has(human) ? (human as HumanOutcome) : null,
    step: step && STEP_SET.has(step) ? (step as Step) : null,
    units: Math.max(0, rowNumber(r.units) ?? 0),
  };
}

/** I minuti di prima confermati dalla 5.1, per use case e voce: la conferma inviata più recente. */
interface ConfirmedMinutes {
  minutes: number;
  on: string;
  at: number;
}

function keepLatest(map: Map<string, ConfirmedMinutes>, key: string, value: ConfirmedMinutes) {
  const prev = map.get(key);
  if (!prev || value.at > prev.at) map.set(key, value);
}

async function readConfirmedMinutes(executor: UcExecutor, useCaseIds: readonly string[]): Promise<Map<string, ConfirmedMinutes>> {
  const ids = cast([...useCaseIds], "uuid[]");
  const [benefits, single] = await executor.batch([
    // (5.1) Le risposte per beneficio: «Sì» (i minuti del team che il referente ha visto), «È di meno» o «È di più» (i suoi).
    toStatement(ucSql`SELECT k.use_case_id, k.submitted_at, b.component_key, b.answer, b.team_minutes, b.minutes_each
FROM use_case_referent_checks k JOIN use_case_referent_check_benefits b ON b.request_id = k.request_id
WHERE k.use_case_id = ANY(${ids}) AND k.submitted_at IS NOT NULL AND k.purged_at IS NULL AND b.kind = 'ore' AND b.answer IN ('si', 'meno', 'piu')`),
    // (5) La stima del tempo su una voce sola, prima delle risposte per beneficio.
    toStatement(ucSql`SELECT k.use_case_id, k.submitted_at, k.team_component_key AS component_key, k.estimate AS answer, k.team_minutes, k.minutes_each
FROM use_case_referent_checks k
WHERE k.use_case_id = ANY(${ids}) AND k.submitted_at IS NOT NULL AND k.purged_at IS NULL AND NOT k.benefits
  AND k.team_component_key IS NOT NULL AND k.estimate IN ('si', 'meno', 'piu')`),
  ]);
  const out = new Map<string, ConfirmedMinutes>();
  for (const r of [...benefits, ...single]) {
    const at = rowDate(r.submitted_at);
    const key = rowString(r.component_key);
    if (!at || !key) continue;
    const answer = rowString(r.answer);
    const team = rowNumber(r.team_minutes);
    const own = rowNumber(r.minutes_each);
    const minutes = answer === "si" ? team : (own ?? team);
    if (minutes === null || minutes < 0 || minutes > MEASURE_LIMITS.minutesMax) continue;
    keepLatest(out, `${String(r.use_case_id).toLowerCase()}:${key}`, { minutes, on: romeDate(at), at: at.getTime() });
  }
  return out;
}

/** I minuti di adesso: quelli dell'ultimo mese che conta della stessa voce, prima del mese preparato. */
async function readMinutesNow(executor: UcExecutor, useCaseIds: readonly string[], month: MonthCode): Promise<Map<string, number>> {
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT m.use_case_id, m.benefit_key, m.month, m.minutes_now, m.answer_minutes_now FROM use_case_value_measures m
WHERE m.use_case_id = ANY(${cast([...useCaseIds], "uuid[]")}) AND m.kind = 'ore' AND m.status IN ('confermata', 'corretta') AND m.month < ${cast(month, "text")}
  AND coalesce(m.answer_minutes_now, m.minutes_now) IS NOT NULL`),
  ]);
  const best = new Map<string, { month: string; minutes: number }>();
  for (const r of rows) {
    const key = `${String(r.use_case_id).toLowerCase()}:${rowString(r.benefit_key)}`;
    const minutes = rowNumber(r.answer_minutes_now) ?? rowNumber(r.minutes_now);
    const m = rowString(r.month) ?? "";
    if (minutes === null) continue;
    const prev = best.get(key);
    if (!prev || m > prev.month) best.set(key, { month: m, minutes });
  }
  return new Map([...best].map(([k, v]) => [k, v.minutes]));
}

/** Le righe da preparare per uno use case: una per beneficio, con il lavoro, i minuti e il costo orario. */
export function preparedRows(i: {
  benefits: readonly BenefitToMeasure[];
  work: { alone: number; checked: number };
  confirmed: (key: string) => ConfirmedMinutes | null;
  minutesNow: (key: string) => number | null;
  hourlyCostEur: number;
}): Array<Pick<ValueMeasureRow, "benefitKey" | "kind" | "workAlone" | "workChecked" | "minutesBefore" | "minutesBeforeOn" | "minutesNow" | "hourlyCostEur" | "valueEur">> {
  return i.benefits.map((b) => {
    if (b.kind === "euro") {
      return { benefitKey: b.key, kind: "euro", workAlone: null, workChecked: null, minutesBefore: null, minutesBeforeOn: null, minutesNow: null, hourlyCostEur: null, valueEur: null };
    }
    const confirmed = i.confirmed(b.key);
    const before = confirmed ? confirmed.minutes : Math.min(MEASURE_LIMITS.minutesMax, Math.max(0, b.teamMinutes ?? 0));
    const now = i.minutesNow(b.key);
    const hourly = Math.min(MEASURE_LIMITS.hourlyCostMax, Math.max(0, i.hourlyCostEur));
    const row = {
      benefitKey: b.key,
      kind: "ore" as const,
      workAlone: i.work.alone,
      workChecked: i.work.checked,
      minutesBefore: Math.round(before * 100) / 100,
      minutesBeforeOn: confirmed ? (confirmed.on as ValueMeasureRow["minutesBeforeOn"]) : null,
      minutesNow: now === null ? null : Math.round(now * 100) / 100,
      hourlyCostEur: Math.round(hourly * 100) / 100,
      valueEur: null as number | null,
    };
    row.valueEur = proposedValueEur({ ...row, id: "", workspaceId: "", useCaseId: "", month: "2000-01" as MonthCode, status: "proposta", answerWork: null, answerMinutesNow: null, answerEur: null, requestId: null, askedAt: null, answeredAt: null });
    return row;
  });
}

/**
 * Prepara le misure del mese per gli use case con l'agente al lavoro; le righe che ci sono già restano come sono. Va per
 * pagine, in ordine di use case (`after`), fino in fondo: uno use case che non dà righe (lavoro che non conta, nessun
 * beneficio da misurare) resta da preparare, ma non tiene fermi quelli dopo. Uno che non si scrive (un vincolo, una corsa) si
 * conta in `errors`, con il codice nel log, e non ferma gli altri: il giro dopo riprova.
 *
 * (B6b) Il lavoro del mese conta solo dal primo «In rodaggio» del dossier (`since`: il primo passaggio a una fase misurata
 * in `uc_events`, `caso.stato_cambiato`): le esecuzioni di prima sono collaudo, non esercizio. Uno use case arrivato «In
 * rodaggio» dopo il mese non ha la misura di quel mese. Senza il passaggio nella Storia (un dossier messo nella fase a mano,
 * fuori dalle transizioni) conta tutto il mese.
 */
async function prepareMonth(executor: UcExecutor, month: MonthCode, now: Date, counts: MeasureCronCounts, pageSize: number): Promise<void> {
  const start = cast(monthStart(month).toISOString(), "timestamptz");
  const end = cast(monthStart(nextMonth(month)).toISOString(), "timestamptz");
  const measured = cast([...MEASURED_CASE_STATUSES], "text[]");
  let after = NIL_UUID;
  for (let page = 0; page < CRON_PAGES; page++) {
    const [candidateRows] = await executor.batch([
      toStatement(ucSql`SELECT DISTINCT ON (u.id) u.id AS use_case_id, u.workspace_id, u.value_model, s.benefits, sm.config, x.since
FROM uc_cases c
JOIN use_cases u ON u.id = c.portfolio_use_case_id AND u.workspace_id = c.workspace_id
CROSS JOIN LATERAL (SELECT greatest(${start}, (SELECT min(e.created_at) FROM uc_events e
  WHERE e.case_id = c.id AND e.workspace_id = c.workspace_id AND e.event_type = 'caso.stato_cambiato' AND e.to_state = ANY(${measured}))) AS since) x
LEFT JOIN use_case_agent_settings s ON s.use_case_id = u.id AND s.workspace_id = u.workspace_id
LEFT JOIN workspace_scoring_models sm ON sm.workspace_id = u.workspace_id
WHERE c.status = ANY(${measured}) AND u.id > ${cast(after, "uuid")}
  AND EXISTS (SELECT 1 FROM use_case_agent_runs ar WHERE ar.use_case_id = u.id AND ar.occurred_at >= x.since AND ar.occurred_at < ${end})
  AND NOT EXISTS (SELECT 1 FROM use_case_value_measures vm WHERE vm.use_case_id = u.id AND vm.month = ${cast(month, "text")})
ORDER BY u.id, x.since
LIMIT ${cast(pageSize, "int")}`),
    ]);
    if (candidateRows.length === 0) return;
    after = String(candidateRows[candidateRows.length - 1].use_case_id).toLowerCase();
    const candidates: Candidate[] = [];
    for (const r of candidateRows) {
      const since = rowDate(r.since);
      if (!since) continue;
      candidates.push({
        workspaceId: String(r.workspace_id).toLowerCase(),
        useCaseId: String(r.use_case_id).toLowerCase(),
        valueModel: rowJson(r.value_model),
        benefits: Array.isArray(rowJson(r.benefits)) ? (rowJson<unknown[]>(r.benefits) ?? []).filter((x): x is string => typeof x === "string") : null,
        config: rowJson(r.config),
        since,
      });
    }
    if (candidates.length > 0) await preparePage(executor, month, now, end, candidates, counts);
    if (candidateRows.length < pageSize) return;
  }
}

/** Una pagina di {@link prepareMonth}: il lavoro del mese (dal primo «In rodaggio»), i minuti, le righe di ogni use case. */
async function preparePage(executor: UcExecutor, month: MonthCode, now: Date, end: SqlFragment, candidates: readonly Candidate[], counts: MeasureCronCounts): Promise<void> {
  const ids = candidates.map((c) => c.useCaseId);
  const [[runRows], confirmed, minutesNow] = await Promise.all([
    executor.batch([
      toStatement(ucSql`SELECT x.use_case_id, ar.outcome, ar.human_outcome, ar.step, sum(coalesce(ar.units, 1))::bigint AS units
FROM unnest(${cast(ids, "uuid[]")}, ${cast(candidates.map((c) => c.since.toISOString()), "text[]")}::timestamptz[]) AS x(use_case_id, since)
JOIN use_case_agent_runs ar ON ar.use_case_id = x.use_case_id AND ar.occurred_at >= x.since AND ar.occurred_at < ${end}
GROUP BY x.use_case_id, ar.outcome, ar.human_outcome, ar.step`),
    ]),
    readConfirmedMinutes(executor, ids),
    readMinutesNow(executor, ids, month),
  ]);
  const runsByCase = new Map<string, MonthRunFact[]>();
  for (const r of runRows) {
    const fact = runFactOf(r);
    if (!fact) continue;
    const id = String(r.use_case_id).toLowerCase();
    runsByCase.set(id, [...(runsByCase.get(id) ?? []), fact]);
  }
  for (const c of candidates) {
    const work = monthWork(runsByCase.get(c.useCaseId) ?? []);
    if (work.alone + work.checked <= 0) continue;
    const benefits = benefitsToMeasure(parseValueModel(c.valueModel), c.benefits);
    if (benefits.length === 0) continue;
    const rows = preparedRows({
      benefits,
      work,
      confirmed: (key) => confirmed.get(`${c.useCaseId}:${key}`) ?? null,
      minutesNow: (key) => minutesNow.get(`${c.useCaseId}:${key}`) ?? null,
      hourlyCostEur: resolveValueParams(c.config, now).hourlyCostEur,
    });
    const statements = rows.map((r) =>
      toStatement(ucSql`INSERT INTO use_case_value_measures (workspace_id, use_case_id, month, benefit_key, kind, work_alone, work_checked, minutes_before,
  minutes_before_on, minutes_now, hourly_cost_eur, value_eur)
VALUES (${cast(c.workspaceId, "uuid")}, ${cast(c.useCaseId, "uuid")}, ${cast(month, "text")}, ${cast(r.benefitKey, "text")}, ${cast(r.kind, "text")},
  ${cast(r.workAlone, "int")}, ${cast(r.workChecked, "int")}, ${cast(r.minutesBefore, "numeric")}, ${cast(r.minutesBeforeOn, "date")}, ${cast(r.minutesNow, "numeric")},
  ${cast(r.hourlyCostEur, "numeric")}, ${cast(r.valueEur, "numeric")})
ON CONFLICT (use_case_id, month, benefit_key) DO NOTHING
RETURNING id`),
    );
    try {
      const done = await executor.batch(statements);
      counts.prepared += done.reduce((n, list) => n + list.length, 0);
    } catch (error) {
      // Un caso che non si scrive (un vincolo, una corsa) non ferma gli altri: il giro dopo riprova.
      counts.errors++;
      logMeasureFailure("misura_non_preparata", error);
    }
  }
}

/** I giorni (Roma) in cui la persona ha già un promemoria partito o in coda: un'e-mail al giorno. */
async function readRemindedOn(executor: UcExecutor, workspaceId: string, contactId: string): Promise<Set<string>> {
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT e.status, e.sent_at, e.scheduled_at FROM use_case_referent_emails e
WHERE e.workspace_id = ${cast(workspaceId, "uuid")} AND e.template = 'promemoria' AND e.contact_id = ${cast(contactId, "uuid")}
  AND ((e.status = 'inviata' AND e.sent_at > now() - interval '10 days') OR e.status = 'in_coda' OR (e.status = 'errore' AND e.attempts < 3))`),
  ]);
  const out = new Set<string>();
  for (const r of rows) {
    const at = rowString(r.status) === "inviata" ? rowDate(r.sent_at) : rowDate(r.scheduled_at);
    if (at) out.add(romeDate(at));
  }
  return out;
}

/** La richiesta viva della persona su questo use case (al più una: l'indice della 0024), oppure null. */
async function readLiveRequest(
  executor: UcExecutor,
  workspaceId: string,
  useCaseId: string,
  contactId: string,
): Promise<{ id: string; expiresAt: Date; sentAt: Date | null; lastEmailAt: Date | null; validLink: boolean } | null> {
  const [[r]] = await executor.batch([
    toStatement(ucSql`SELECT r.id, r.expires_at, r.sent_at, r.last_email_at, ${validLinkSql("r")} AS valid_link
FROM use_case_referent_requests r
WHERE r.workspace_id = ${cast(workspaceId, "uuid")} AND r.use_case_id = ${cast(useCaseId, "uuid")} AND r.contact_id = ${cast(contactId, "uuid")}
  AND r.status = 'inviata' AND r.expires_at > now()`),
  ]);
  const expiresAt = rowDate(r?.expires_at);
  if (!r || !expiresAt) return null;
  return { id: String(r.id).toLowerCase(), expiresAt, sentAt: rowDate(r.sent_at), lastEmailAt: rowDate(r.last_email_at), validLink: rowBool(r.valid_link) };
}

/**
 * Le misure del mese ancora da chiedere entrano nella richiesta `request` (che deve essere ancora viva) della persona
 * `contactId`. (B6b) Il giorno della conferma dei minuti di prima (`minutes_before_on`, «lo avevi confermato il …») resta
 * solo se quella persona ha confermato questa voce quel giorno (le stesse conferme della 5.1 di `readConfirmedMinutes`): a un
 * referente nuovo, o a un'altra persona di «Chiedi di nuovo», i minuti arrivano senza il giorno.
 */
function attachSql(target: MeasureTarget, month: MonthCode, requestId: string, contactId: string): UcStatement {
  return toStatement(ucSql`WITH upd AS (
  UPDATE use_case_value_measures m SET request_id = ${cast(requestId, "uuid")}, asked_at = now(), updated_at = now(),
    minutes_before_on = CASE WHEN m.minutes_before_on IS NOT NULL AND EXISTS (
      SELECT 1 FROM use_case_referent_checks k JOIN use_case_referent_requests kr ON kr.id = k.request_id AND kr.workspace_id = k.workspace_id
      WHERE k.use_case_id = m.use_case_id AND kr.contact_id = ${cast(contactId, "uuid")} AND k.submitted_at IS NOT NULL AND k.purged_at IS NULL
        AND (k.submitted_at AT TIME ZONE 'Europe/Rome')::date = m.minutes_before_on
        AND (EXISTS (SELECT 1 FROM use_case_referent_check_benefits b WHERE b.request_id = k.request_id AND b.component_key = m.benefit_key
               AND b.kind = 'ore' AND b.answer IN ('si', 'meno', 'piu'))
          OR (NOT k.benefits AND k.team_component_key = m.benefit_key AND k.estimate IN ('si', 'meno', 'piu')))
    ) THEN m.minutes_before_on END
  WHERE m.workspace_id = ${cast(target.workspaceId, "uuid")} AND m.use_case_id = ${cast(target.useCaseId, "uuid")} AND m.month = ${cast(month, "text")}
    AND m.status = 'proposta' AND m.request_id IS NULL AND m.asked_at IS NULL
    AND EXISTS (SELECT 1 FROM use_case_referent_requests r WHERE r.id = ${cast(requestId, "uuid")} AND r.status = 'inviata' AND r.expires_at > now())
  RETURNING m.id
)
SELECT uc_require((SELECT count(*) FROM upd) > 0, 'conflitto') AS ok`);
}

/** Chi chiede: Unbundle (il cron) o una persona del team («Chiedi di nuovo»). */
type Asker = { kind: "sistema" } | { kind: "persona"; userId: string; name: string | null };

/**
 * Chiede le misure del mese ancora da chiedere di uno use case alla persona `contactId`: dentro la sua richiesta viva, se c'è,
 * altrimenti in una richiesta nuova con la sola misura. `before`: le istruzioni da mettere prima nello stesso batch (le
 * righe rimesse a `proposta` di «Chiedi di nuovo»). Una corsa (un'altra richiesta nata intanto) annulla tutto: si riprova.
 */
async function askMonth(
  executor: UcExecutor,
  target: MeasureTarget,
  month: MonthCode,
  contactId: string,
  asker: Asker,
  now: Date,
  before: readonly UcStatement[] = [],
): Promise<MeasureResult<{ requestId: string; joined: boolean }>> {
  const ws = cast(target.workspaceId, "uuid");
  const actor: ReferentActor = asker.kind === "persona" ? { kind: "persona", userId: asker.userId } : { kind: "sistema" };
  const live = await readLiveRequest(executor, target.workspaceId, target.useCaseId, contactId);
  if (live) {
    // Dentro la richiesta viva: il link vale almeno 14 giorni da adesso, la versione sale, la novità con la regola di sempre.
    const renewed = new Date(Math.max(live.expiresAt.getTime(), now.getTime() + MEASURE_LINK_DAYS * 86_400_000));
    const remindedOn = await readRemindedOn(executor, target.workspaceId, contactId);
    const emailAt = threadEmailAt(
      { status: "inviata", revokedAt: null, expiresAt: renewed, sentAt: live.sentAt, lastEmailAt: live.lastEmailAt, addressChanged: live.sentAt !== null && !live.validLink },
      now,
      remindedOn,
    );
    const req = cast(live.id, "uuid");
    const statements: UcStatement[] = [
      lockRequestSql(target.workspaceId, live.id),
      ...before,
      attachSql(target, month, live.id, contactId),
      // (B6b) Una richiesta che ha già avuto i suoi due promemoria li fa ripartire da adesso, come una riapertura
      // (`reopened_at`): la misura che entra ha i suoi promemoria.
      toStatement(ucSql`UPDATE use_case_referent_requests r SET expires_at = greatest(r.expires_at, now() + make_interval(days => ${cast(MEASURE_LINK_DAYS, "int")})),
  version = r.version + 1,
  reopened_at = CASE WHEN r.reminder_count >= 2 THEN now() ELSE r.reopened_at END,
  reminder_count = CASE WHEN r.reminder_count >= 2 THEN 0 ELSE r.reminder_count END
WHERE r.id = ${req} AND r.workspace_id = ${ws} AND r.status = 'inviata'`),
      toStatement(ucSql`UPDATE use_case_referent_tokens t SET expires_at = r.expires_at
FROM use_case_referent_requests r
WHERE t.request_id = r.id AND r.id = ${req} AND r.workspace_id = ${ws} AND t.revoked_at IS NULL AND t.expires_at > now() AND t.expires_at < r.expires_at`),
      referentEventSql({ workspaceId: target.workspaceId, useCaseId: target.useCaseId, code: "misura_aggiunta", actor }),
    ];
    if (emailAt) {
      // Le misure rimesse a «proposta» nello stesso batch («Chiedi di nuovo») non si contano ancora: si aggiungono.
      const count = (await countUnasked(executor, target, month)) + before.length;
      statements.push(
        queueThreadEmailItemSql({
          workspaceId: target.workspaceId,
          contactId,
          requestId: live.id,
          newQuestions: Math.max(1, count),
          dedupeKey: live.sentAt && !live.validLink ? `pm:${live.id}:${romeDate(emailAt)}:m${month}` : `pm:${live.id}:${romeDate(emailAt)}`,
          at: emailAt,
        }),
      );
    }
    const run = await runUcBatch(executor, statements);
    if (!run.ok) return fail(run.code, run.message);
    return { ok: true, value: { requestId: live.id, joined: true } };
  }
  const requestId = randomUUID();
  const requesterName = asker.kind === "persona" ? (asker.name ?? "").replace(/\s+/g, " ").trim().slice(0, 120) : "";
  const statements: UcStatement[] = [
    // La scadenza pigra delle richieste di questo use case, come i batch del team: una richiesta oltre la scadenza non blocca.
    ...expireStatements({ workspaceId: target.workspaceId, useCaseId: target.useCaseId, actorUserId: null, schedule: alertSchedule(now), now }),
    ...before,
    toStatement(ucSql`WITH ins AS (
  INSERT INTO use_case_referent_requests (id, workspace_id, use_case_id, contact_id, requested_by_user_id, requester_name, message, expires_at)
  SELECT ${cast(requestId, "uuid")}, w.id, u.id, ${cast(contactId, "uuid")}, ${cast(asker.kind === "persona" ? asker.userId : null, "uuid")},
    coalesce(nullif(${cast(requesterName, "text")}, ''), left('Il team di ' || w.name, 120)), NULL, now() + make_interval(days => ${cast(MEASURE_LINK_DAYS, "int")})
  FROM workspaces w JOIN use_cases u ON u.workspace_id = w.id AND u.id = ${cast(target.useCaseId, "uuid")}
  WHERE w.id = ${ws}
    AND NOT EXISTS (SELECT 1 FROM use_case_referent_requests o WHERE o.use_case_id = u.id AND o.contact_id = ${cast(contactId, "uuid")} AND o.status = 'inviata')
  RETURNING id
)
SELECT uc_require((SELECT count(*) FROM ins) = 1, 'richiesta_aperta') AS ok`),
    attachSql(target, month, requestId, contactId),
    toStatement(ucSql`INSERT INTO use_case_referent_emails (workspace_id, contact_id, request_id, template, dedupe_key, due_at, scheduled_at)
VALUES (${ws}, ${cast(contactId, "uuid")}, ${cast(requestId, "uuid")}, 'richiesta', ${cast(`ric:${requestId}:1`, "text")}, now(), now())`),
    referentEventSql({ workspaceId: target.workspaceId, useCaseId: target.useCaseId, code: "inviata", actor }),
  ];
  const run = await runUcBatch(executor, statements);
  if (!run.ok) return fail(run.code, run.message);
  return { ok: true, value: { requestId, joined: false } };
}

/** Quante misure del mese aspettano di essere chieste (per il numero delle novità dell'e-mail). */
async function countUnasked(executor: UcExecutor, target: MeasureTarget, month: MonthCode): Promise<number> {
  const [[row]] = await executor.batch([
    toStatement(ucSql`SELECT count(*)::int AS n FROM use_case_value_measures m
WHERE m.workspace_id = ${cast(target.workspaceId, "uuid")} AND m.use_case_id = ${cast(target.useCaseId, "uuid")} AND m.month = ${cast(month, "text")}
  AND m.status = 'proposta' AND m.request_id IS NULL AND m.asked_at IS NULL`),
  ]);
  return rowNumber(row?.n) ?? 0;
}

/** Le porte dell'invio per un workspace (come «Chiedi al referente»): la funzione accesa e l'ok ai sub-responsabili. */
async function workspaceGate(executor: UcExecutor, workspaceId: string, env: Readonly<Record<string, string | undefined>>): Promise<"ok" | "funzione_spenta" | "sub_responsabili_mancanti"> {
  if (!referentAskEnabled(workspaceId, env)) return "funzione_spenta";
  return (await loadSubprocessorAck(executor, workspaceId)) ? "ok" : "sub_responsabili_mancanti";
}

/** Le porte dell'invio uguali per tutti: l'e-mail configurata e le scritture della pagina pubblica. */
function deliveryGate(env: Readonly<Record<string, string | undefined>>): "ok" | "email_non_configurata" | "risposte_non_attive" {
  if (!ucEmailConfig(env).ok) return "email_non_configurata";
  if (!referentPublicWritesAvailable(env)) return "risposte_non_attive";
  return "ok";
}

/**
 * Le misure del mese preparato ancora da chiedere: ai referenti, nella finestra d'invio. Va per pagine, in ordine di use case
 * (`after`), fino in fondo: quelli che non si possono chiedere (senza referente, la funzione spenta, nessun ok ai
 * sub-responsabili) restano da chiedere, ma non tengono fermi quelli dopo. Una richiesta che non riesce si conta in `errors`,
 * con il codice nel log, e non ferma le altre: il giro dopo riprova.
 */
async function askPrepared(executor: UcExecutor, month: MonthCode, env: Readonly<Record<string, string | undefined>>, now: Date, counts: MeasureCronCounts, pageSize: number): Promise<void> {
  const gates = new Map<string, Awaited<ReturnType<typeof workspaceGate>>>();
  let after = NIL_UUID;
  for (let page = 0; page < CRON_PAGES; page++) {
    const [rows] = await executor.batch([
      toStatement(ucSql`SELECT DISTINCT m.use_case_id, m.workspace_id FROM use_case_value_measures m
WHERE m.month = ${cast(month, "text")} AND m.status = 'proposta' AND m.request_id IS NULL AND m.asked_at IS NULL AND m.use_case_id > ${cast(after, "uuid")}
ORDER BY m.use_case_id
LIMIT ${cast(pageSize, "int")}`),
    ]);
    if (rows.length === 0) return;
    after = String(rows[rows.length - 1].use_case_id).toLowerCase();
    const byWorkspace = new Map<string, string[]>();
    for (const r of rows) {
      const ws = String(r.workspace_id).toLowerCase();
      byWorkspace.set(ws, [...(byWorkspace.get(ws) ?? []), String(r.use_case_id).toLowerCase()]);
    }
    for (const [workspaceId, useCaseIds] of byWorkspace) {
      if (!gates.has(workspaceId)) gates.set(workspaceId, await workspaceGate(executor, workspaceId, env));
      if (gates.get(workspaceId) !== "ok") continue;
      const referents = await readReferents(executor, workspaceId, useCaseIds);
      for (const useCaseId of useCaseIds) {
        const contactId = referents.get(useCaseId);
        if (!contactId) {
          counts.noReferent++;
          continue;
        }
        try {
          // (B6b) La richiesta viva del referente qui non ha ancora mandato la sua prima e-mail (parte con l'invio, poco dopo): la
          // misura aspetta il giro dopo ed entra con la sua novità. La prima e-mail non la conterebbe tra le domande, ma quella
          // della richiesta al referente, al limite delle parole del modello, non ha posto per dirla.
          const live = await readLiveRequest(executor, workspaceId, useCaseId, contactId);
          if (live && live.sentAt === null) continue;
          const asked = await askMonth(executor, { workspaceId, useCaseId }, month, contactId, { kind: "sistema" }, now);
          if (asked.ok) {
            if (asked.value.joined) counts.joined++;
            else counts.requests++;
          } else {
            // Una corsa con un'altra richiesta (l'indice della 0024) o con un'altra scrittura: il giro dopo riprova.
            counts.errors++;
            logMeasureFailure("misura_non_chiesta", { name: asked.code });
          }
        } catch (error) {
          counts.errors++;
          logMeasureFailure("misura_non_chiesta", error);
        }
      }
    }
    if (rows.length < pageSize) return;
  }
}

/**
 * Il passo nuovo del cron dei giorni feriali (§4.3 «API e lavori»): dal primo giorno lavorativo del mese, nella finestra
 * d'invio di Roma, prepara le misure del mese prima per ogni use case con l'agente al lavoro (dossier da «In rodaggio» in
 * poi, e almeno un'esecuzione nel mese) e le richieste; segna `senza_risposta` le misure delle richieste chiuse senza risposta.
 */
export async function runMeasureCron(
  executor: UcExecutor,
  o: { now: Date; env: Readonly<Record<string, string | undefined>>; lsDomains: readonly string[]; /** Solo per le prove: gli use case per pagina. */ pageSize?: number },
): Promise<MeasureCronCounts> {
  void o.lsDomains;
  const counts: MeasureCronCounts = { ...ZERO_COUNTS };
  if (!(await measureStoreReady(executor)) || !(await esercizioStoreReady(executor))) return counts;
  const pageSize = Math.max(1, Math.min(CRON_BATCH, Math.trunc(o.pageSize ?? CRON_BATCH) || CRON_BATCH));
  const [swept] = await executor.batch([unansweredSweepSql(o.now)]);
  counts.unanswered += swept.length;
  const month = monthToPrepare(o.now);
  if (!month) return counts;
  await prepareMonth(executor, month, o.now, counts, pageSize);
  if (inRomeSendWindow(o.now) && deliveryGate(o.env) === "ok") await askPrepared(executor, month, o.env, o.now, counts, pageSize);
  return counts;
}

// ─── La pagina del referente ─────────────────────────────────────────

/** Le misure di una richiesta, per la pagina del referente (nell'ordine dei benefici dello use case). */
export async function readMeasuresForRequest(executor: UcExecutor, workspaceId: string, requestId: string): Promise<ValueMeasureRow[]> {
  if (!isUuid(workspaceId) || !isUuid(requestId)) return [];
  const [rows, [card]] = await executor.batch([
    toStatement(ucSql`SELECT ${MEASURE_COLUMNS} FROM use_case_value_measures m
WHERE m.request_id = ${cast(requestId, "uuid")} AND m.workspace_id = ${cast(workspaceId, "uuid")}
ORDER BY m.month, m.benefit_key`),
    toStatement(ucSql`SELECT u.value_model FROM use_case_referent_requests r JOIN use_cases u ON u.id = r.use_case_id AND u.workspace_id = r.workspace_id
WHERE r.id = ${cast(requestId, "uuid")} AND r.workspace_id = ${cast(workspaceId, "uuid")}`),
  ]);
  const order = new Map((parseValueModel(rowJson(card?.value_model))?.components ?? []).map((c, i) => [c.key, i]));
  return rowsOf(rows).sort((a, b) => (a.month === b.month ? (order.get(a.benefitKey) ?? 99) - (order.get(b.benefitKey) ?? 99) : a.month < b.month ? -1 : 1));
}

/**
 * (B2) Le misure della richiesta come le vede la pagina del referente: il blocco di ogni beneficio, il nome della voce che può
 * leggere (lo stesso filtro della 5.1: `impactRowByKey`), se la può dare o cambiare. Vuoto senza la 0046.
 */
export async function referentMeasureViews(executor: UcExecutor, link: { workspaceId: string; requestId: string }, o: { active: boolean; valueModel: unknown }): Promise<ReferentMeasureView[]> {
  if (!(await measureStoreReady(executor))) return [];
  const rows = await readMeasuresForRequest(executor, link.workspaceId, link.requestId);
  if (rows.length === 0) return [];
  const model = parseValueModel(o.valueModel);
  const benefits = benefitsToMeasure(model, rows.map((r) => r.benefitKey));
  return rows.map((r) =>
    referentMeasureView(r, benefits.find((b) => b.key === r.benefitKey) ?? null, { label: impactRowByKey(o.valueModel, r.benefitKey)?.label ?? null, open: o.active }),
  );
}

/**
 * I destinatari della campanella `misura`: il responsabile del caso e chi rivede il portafoglio, mai la persona del referente.
 * (B6b) «Non so» ha il suo tipo, `misura_non_so`, con il suo testo: non porta un valore misurato.
 */
function measureNoticeSql(link: { workspaceId: string; useCaseId: string; requestId: string }, kind: "misura" | "misura_non_so"): UcStatement {
  return toStatement(ucSql`INSERT INTO use_case_notifications (workspace_id, use_case_id, recipient_user_id, kind, rome_day)
SELECT DISTINCT u.workspace_id, u.id, rcp.user_id, ${cast(kind, "text")}, (now() AT TIME ZONE 'Europe/Rome')::date
FROM use_cases u
CROSS JOIN LATERAL (
  (${reviewerRecipientsSql(raw("u.workspace_id"), null)})
  UNION
  (SELECT lm.user_id FROM uc_cases lc JOIN uc_case_members lm ON lm.case_id = lc.id
   WHERE lc.portfolio_use_case_id = u.id AND lc.workspace_id = u.workspace_id AND lm.role = 'ls_lead')
) rcp
WHERE u.id = ${cast(link.useCaseId, "uuid")} AND u.workspace_id = ${cast(link.workspaceId, "uuid")}
  AND rcp.user_id IS DISTINCT FROM (SELECT ${requestReferentUserSql("xr")} FROM use_case_referent_requests xr
                                    WHERE xr.id = ${cast(link.requestId, "uuid")} AND xr.workspace_id = u.workspace_id)
ON CONFLICT (recipient_user_id, use_case_id, kind, rome_day) DO UPDATE SET last_event_at = now(), read_at = NULL`);
}

/** I testi dei rifiuti della risposta del referente. */
export const MEASURE_ANSWER_REFUSALS = Object.freeze({
  misura_chiusa: "Questa misura è chiusa: non serve altro.",
  beneficio: "beneficio: la misura non è in questa richiesta.",
  non_disponibile: "Non ancora disponibile: riprova tra qualche minuto.",
});

/** La risposta del referente dal link (`POST /api/rispondi/[token]/misura`): scrive la riga e la campanella `misura`. */
export async function saveMeasureAnswer(
  executor: UcExecutor,
  link: { workspaceId: string; useCaseId: string; requestId: string },
  body: RispondiMisuraBody,
  now: Date,
): Promise<MeasureResult<RispondiMisuraValue>> {
  void now;
  if (!(await measureStoreReady(executor))) return fail("non_disponibile", MEASURE_ANSWER_REFUSALS.non_disponibile);
  const ws = cast(link.workspaceId, "uuid");
  const req = cast(link.requestId, "uuid");
  const [[found]] = await executor.batch([
    toStatement(ucSql`SELECT ${MEASURE_COLUMNS}, ${activeRequestSql("r")} AS active
FROM use_case_value_measures m JOIN use_case_referent_requests r ON r.id = m.request_id AND r.workspace_id = m.workspace_id
WHERE m.request_id = ${req} AND m.workspace_id = ${ws} AND m.use_case_id = ${cast(link.useCaseId, "uuid")}
  AND m.month = ${cast(body.mese, "text")} AND m.benefit_key = ${cast(body.beneficio, "text")}`),
  ]);
  const row = found ? valueMeasureFromRow(found) : null;
  if (!row) return fail("dati_non_validi", MEASURE_ANSWER_REFUSALS.beneficio, "beneficio");
  if (!rowBool(found.active) || row.status === "senza_risposta") return fail("misura_chiusa", MEASURE_ANSWER_REFUSALS.misura_chiusa);
  const figures = answerFigures(row, body);
  if (!figures.ok) return fail("dati_non_validi", figures.message, figures.field);
  const completedFilter = ucSql`r.id = ${req} AND r.workspace_id = ${ws} AND r.status = 'completata' AND r.completed_at = now()`;
  const statements: UcStatement[] = [
    // Prima la riga della richiesta, come le altre scritture del referente: due transazioni si mettono in fila.
    lockRequestSql(link.workspaceId, link.requestId),
    toStatement(ucSql`WITH upd AS (
  UPDATE use_case_value_measures m SET status = ${cast(figures.status, "text")}, value_eur = ${cast(figures.valueEur, "numeric")},
    answer_work = ${cast(figures.answerWork, "int")}, answer_minutes_now = ${cast(figures.answerMinutesNow, "numeric")}, answer_eur = ${cast(figures.answerEur, "numeric")},
    answered_at = now(), updated_at = now()
  FROM use_case_referent_requests r
  WHERE m.id = ${cast(row.id, "uuid")} AND m.request_id = r.id AND r.id = ${req} AND r.workspace_id = ${ws} AND m.status <> 'senza_risposta' AND ${activeRequestSql("r")}
  RETURNING m.id
)
SELECT uc_require((SELECT count(*) FROM upd) = 1, 'misura_chiusa') AS ok`),
    measureNoticeSql(link, figures.status === "non_so" ? "misura_non_so" : "misura"),
  ];
  // La Storia, solo alla prima risposta (cambiarla non aggiunge righe).
  if (row.status === "proposta") statements.push(referentEventSql({ workspaceId: link.workspaceId, useCaseId: link.useCaseId, code: "risposte", actor: { kind: "referente" } }));
  // Niente di aperto (domande, conferma, chiarimenti, misure): la richiesta si completa, senza e-mail.
  statements.push(
    toStatement(ucSql`UPDATE use_case_referent_requests r SET status = 'completata', completed_at = now(), version = version + 1
WHERE r.id = ${req} AND r.workspace_id = ${ws} AND r.status = 'inviata' AND (${openItemsCountSql("r")} + ${openMeasuresCountSql("r")}) = 0`),
    ...cancelQueuedForRequestsStatements({ workspaceId: link.workspaceId, filter: completedFilter, reason: "completata" }),
    ...draftsCleanupStatements({ workspaceId: link.workspaceId, filter: completedFilter }),
    referentEventsForRequestsSql({ filter: completedFilter, code: "completata", actor: { kind: "referente" } }),
  );
  const run = await runUcBatch(executor, statements);
  if (!run.ok) return run.code === "misura_chiusa" ? fail("misura_chiusa", MEASURE_ANSWER_REFUSALS.misura_chiusa) : fail(run.code, run.message);
  return { ok: true, value: { stato: figures.status, ore: figures.hours === null ? null : roundHours(figures.hours) } };
}

// ─── «Esercizio» › «Misura del mese» ─────────────────────────────────

/** I mesi letti per il pannello, la CLI e «Da fare per te», al massimo (sei mesi per venti voci). */
const ROWS_CAP = 120;

async function readCaseRows(executor: UcExecutor, target: MeasureTarget, month: MonthCode | null = null): Promise<ValueMeasureRow[]> {
  const only = month ? ucSql` AND m.month = ${cast(month, "text")}` : raw("");
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT ${MEASURE_COLUMNS} FROM use_case_value_measures m
WHERE m.workspace_id = ${cast(target.workspaceId, "uuid")} AND m.use_case_id = ${cast(target.useCaseId, "uuid")}${only}
ORDER BY m.month DESC, m.benefit_key
LIMIT ${cast(ROWS_CAP, "int")}`),
  ]);
  return rowsOf(rows);
}

/** «Esercizio» › «Misura del mese»; null con la 0046 non pronta. */
export async function loadMeasurePanel(executor: UcExecutor, target: MeasureTarget, viewer: { userId: string; seesEuros: boolean; canAsk: boolean }, now: Date): Promise<MeasurePanelView | null> {
  if (!isUuid(target.workspaceId) || !isUuid(target.useCaseId) || !(await measureStoreReady(executor))) return null;
  const rows = await readCaseRows(executor, target);
  if (rows.length === 0) return null;
  const referents = await readReferents(executor, target.workspaceId, [target.useCaseId]);
  return measurePanelView(rows, { seesEuros: viewer.seesEuros, canAsk: viewer.canAsk, hasReferent: referents.has(target.useCaseId.toLowerCase()) }, now);
}

/** I codici di «Chiedi di nuovo» e della prima richiesta oltre a quelli del referente (`REFERENT_ERROR_MESSAGES`). */
export type AskAgainCode =
  | keyof typeof MEASURE_TEXT.refusals
  | "email_non_configurata"
  | "risposte_non_attive"
  | "sub_responsabili_mancanti"
  | "email_non_verificata"
  | "conflitto";

/** (B6b) Chi chiede la misura: una persona del team, con l'e-mail verificata (come «Chiedi al referente»). */
export interface MeasureAsker {
  userId: string;
  requesterName: string | null;
  /** L'e-mail dell'account è verificata: le risposte all'e-mail della richiesta arrivano a questa persona. */
  emailVerified: boolean;
}

/** Che cosa si chiede: la prima volta (righe mai chieste) o di nuovo (senza risposta o «Non so»). */
export type MeasureAskMode = "prima" | "di_nuovo";

/**
 * (B6b) Il testo di un rifiuto nella dashboard: quello della misura quando c'è (i testi del referente che parlano della scheda
 * o di «Cosa serve» qui non valgono), poi quello di «Chiedi al referente».
 */
export function measureRefusalMessage(code: string, fallback: string): string {
  const own = MEASURE_TEXT.refusals as Readonly<Record<string, string>>;
  return Object.prototype.hasOwnProperty.call(own, code) ? own[code] : (REFERENT_ERROR_MESSAGES[code] ?? fallback);
}

/** (B6b) Le righe del mese che si chiedono: la prima volta quelle mai chieste, di nuovo quelle senza una risposta che conta. */
function rowsToAsk(rows: readonly ValueMeasureRow[], mode: MeasureAskMode): ValueMeasureRow[] {
  if (mode === "prima") return rows.filter((r) => r.status === "proposta" && r.requestId === null && r.askedAt === null);
  return monthSummary(rows).counted ? [] : rows.filter((r) => r.status === "senza_risposta" || r.status === "non_so");
}

/**
 * (B6b) C'è qualcosa da chiedere del mese, la prima volta o di nuovo? `niente_da_chiedere` altrimenti. Lo guarda anche chi
 * sceglie una persona nuova prima di crearne il referente (`use-case-misura-referente.ts`).
 */
export async function measureMonthToAsk(executor: UcExecutor, target: MeasureTarget, month: MonthCode, mode: MeasureAskMode): Promise<MeasureResult<ValueMeasureRow[]>> {
  const R = MEASURE_TEXT.refusals;
  if (!isUuid(target.workspaceId) || !isUuid(target.useCaseId) || !(await measureStoreReady(executor))) return fail("non_disponibile", R.non_disponibile);
  const rows = rowsToAsk(await readCaseRows(executor, target, month), mode);
  return rows.length ? { ok: true, value: rows } : fail("niente_da_chiedere", R.niente_da_chiedere);
}

/**
 * (B6b) Le porte di chi chiede la misura, la prima volta e di nuovo, come «Chiedi al referente»: la funzione accesa per il
 * workspace, l'ok ai sub-responsabili, le e-mail e le risposte dal link accese, e l'e-mail verificata di chi chiede (le
 * risposte all'e-mail arrivano a questa persona).
 */
export async function measureAskGates(
  executor: UcExecutor,
  workspaceId: string,
  actor: Pick<MeasureAsker, "emailVerified">,
  env: Readonly<Record<string, string | undefined>>,
): Promise<MeasureResult<null>> {
  const R = MEASURE_TEXT.refusals;
  const gate = await workspaceGate(executor, workspaceId, env);
  if (gate === "funzione_spenta") return fail("funzione_spenta", R.funzione_spenta);
  if (gate === "sub_responsabili_mancanti") {
    const [[w]] = await executor.batch([toStatement(ucSql`SELECT w.name FROM workspaces w WHERE w.id = ${cast(workspaceId, "uuid")}`)]);
    return fail(gate, referentErrorMessage(gate, { Azienda: companyLabel(rowString(w?.name)) }));
  }
  const delivery = deliveryGate(env);
  if (delivery !== "ok") return fail(delivery, REFERENT_ERROR_MESSAGES[delivery] ?? R.non_disponibile);
  if (actor.emailVerified !== true) return fail("email_non_verificata", measureRefusalMessage("email_non_verificata", R.non_disponibile));
  return { ok: true, value: null };
}

/**
 * La misura del mese chiesta da una persona del team alla persona `contactId` (null: il referente della misura): la prima
 * volta le righe mai chieste, di nuovo quelle senza una risposta che conta, che tornano «proposta» nello stesso batch. Dentro
 * la richiesta viva della persona su questo use case, se c'è; se no una richiesta con la sola misura.
 */
async function askMeasureTo(
  executor: UcExecutor,
  target: MeasureTarget,
  actor: MeasureAsker,
  input: { month: MonthCode; contactId: string | null },
  mode: MeasureAskMode,
  now: Date,
  env: Readonly<Record<string, string | undefined>>,
): Promise<Result<{ requestId: string; joined: boolean }>> {
  const R = MEASURE_TEXT.refusals;
  const toAsk = await measureMonthToAsk(executor, target, input.month, mode);
  if (!toAsk.ok) return fail(toAsk.code, toAsk.message);
  const gates = await measureAskGates(executor, target.workspaceId, actor, env);
  if (!gates.ok) return fail(gates.code, gates.message);
  let contactId = input.contactId?.toLowerCase() ?? null;
  if (contactId !== null && !isUuid(contactId)) return fail("referente_non_valido", R.referente_non_valido);
  if (contactId === null) contactId = (await readReferents(executor, target.workspaceId, [target.useCaseId])).get(target.useCaseId.toLowerCase()) ?? null;
  if (contactId === null) return fail("nessun_referente", R.nessun_referente);
  // La persona: un referente attivo del workspace, con l'e-mail, mai chi chiede. Le altre regole di «A chi» (mai Lateral
  // Space, mai chi costruisce i casi del cliente) le applica chi la sceglie dall'elenco (`resolveReferentChoice`).
  const [[contact]] = await executor.batch([
    toStatement(ucSql`SELECT (c.is_active AND c.anonymized_at IS NULL AND c.email IS NOT NULL) AS ok,
  (SELECT rpu.id FROM users rpu WHERE (c.user_id IS NOT NULL AND rpu.id = c.user_id)
     OR (c.user_id IS NULL AND c.email IS NOT NULL AND rpu.email_verified IS NOT NULL AND lower(btrim(rpu.email)) = lower(btrim(c.email))) LIMIT 1) AS user_id
FROM uc_contacts c WHERE c.id = ${cast(contactId, "uuid")} AND c.workspace_id = ${cast(target.workspaceId, "uuid")}`),
  ]);
  if (!contact || !rowBool(contact.ok)) return fail("referente_non_valido", R.referente_non_valido);
  if (rowString(contact.user_id)?.toLowerCase() === actor.userId.toLowerCase()) return fail("referente_sei_tu", R.referente_sei_tu);
  // Di nuovo: le righe tornano «proposta», senza risposta e senza richiesta, e le chiede `askMonth` nello stesso batch.
  const reset =
    mode === "di_nuovo"
      ? toAsk.value.map((r) =>
          toStatement(ucSql`WITH upd AS (
  UPDATE use_case_value_measures m SET status = 'proposta', answered_at = NULL, answer_work = NULL, answer_minutes_now = NULL, answer_eur = NULL,
    value_eur = ${cast(r.kind === "ore" ? proposedValueEur(r) : null, "numeric")}, request_id = NULL, asked_at = NULL, updated_at = now()
  WHERE m.id = ${cast(r.id, "uuid")} AND m.workspace_id = ${cast(target.workspaceId, "uuid")} AND m.status = ${cast(r.status, "text")}
  RETURNING m.id
)
SELECT uc_require((SELECT count(*) FROM upd) = 1, 'conflitto') AS ok`),
        )
      : [];
  const asked = await askMonth(executor, target, input.month, contactId, { kind: "persona", userId: actor.userId, name: actor.requesterName }, now, reset);
  if (!asked.ok) return fail(asked.code, measureRefusalMessage(asked.code, asked.message));
  return { ok: true, value: asked.value };
}

/**
 * (B6b) La prima volta, dopo la realizzazione: il mese che aspetta un referente (le righe «proposta» mai chieste, perché lo use
 * case non ne aveva uno) va alla persona scelta in «Misura del mese», `contactId`. Da lì quella persona è il referente della
 * misura (`readReferents`): i mesi dopo vanno a lei. Le stesse porte e gli stessi controlli di «Chiedi di nuovo»; lo può fare
 * chi può già usare «Chiedi al referente» su quello use case.
 */
export async function askMeasure(
  executor: UcExecutor,
  target: MeasureTarget,
  actor: MeasureAsker,
  input: { month: MonthCode; contactId: string },
  now: Date,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<Result<{ requestId: string; joined: boolean }>> {
  return askMeasureTo(executor, target, actor, input, "prima", now, env);
}

/**
 * «Chiedi di nuovo»: una richiesta nuova per un mese senza risposta (o «Non so»), allo stesso referente (`contactId` null) o
 * a un altro (`contactId`, che da lì è il referente della misura). Lo può fare chi può già usare «Chiedi al referente» su
 * quello use case, con l'e-mail verificata (B6b).
 */
export async function askMeasureAgain(
  executor: UcExecutor,
  target: MeasureTarget,
  actor: MeasureAsker,
  input: { month: MonthCode; contactId: string | null },
  now: Date,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<Result<{ requestId: string }>> {
  const asked = await askMeasureTo(executor, target, actor, input, "di_nuovo", now, env);
  return asked.ok ? { ok: true, value: { requestId: asked.value.requestId } } : asked;
}

// ─── La CLI ──────────────────────────────────────────────────────────

/** `GET /api/cli/misura?caso=&mese=`; null con la 0046 non pronta. */
export async function readCliMeasure(executor: UcExecutor, target: MeasureTarget & { code: string }, month: MonthCode | null): Promise<CliMisuraResponse | null> {
  if (!isUuid(target.workspaceId) || !isUuid(target.useCaseId) || !(await measureStoreReady(executor))) return null;
  const rows = await readCaseRows(executor, target, month);
  return cliMeasurePayload(target.code, month, rows);
}

// ─── «Da fare per te» (cucitura con B4) ──────────────────────────────

/**
 * Cucitura con B4: le voci `valore_misura` e `valore_referente` di «Da fare per te», al responsabile del caso (`ls_lead`).
 * Risponde `[]` con la 0046 non pronta.
 *
 * - `valore_referente`: lo use case non ha un referente e l'ultimo mese preparato non ha una risposta che conta.
 * - `valore_misura`: gli ultimi due mesi preparati non hanno una risposta che conta (`NO_ANSWER_TODO_MONTHS`) e un referente
 *   c'è: «La misura di {il più vecchio dei due} non ha risposta da 2 mesi».
 */
export async function measureTodos(executor: UcExecutor, input: ValueTodoInput): Promise<ValueTodo[]> {
  if (input.cases.length === 0 || !isUuid(input.workspaceId) || !isUuid(input.userId)) return [];
  if (!(await measureStoreReady(executor))) return [];
  const ws = cast(input.workspaceId, "uuid");
  const ids = input.cases.map((c) => c.useCaseId.toLowerCase()).filter(isUuid);
  const [leadRows] = await executor.batch([
    toStatement(ucSql`SELECT c.portfolio_use_case_id AS use_case_id FROM uc_case_members m JOIN uc_cases c ON c.id = m.case_id
WHERE c.workspace_id = ${ws} AND c.portfolio_use_case_id = ANY(${cast(ids, "uuid[]")}) AND m.user_id = ${cast(input.userId, "uuid")} AND m.role = 'ls_lead'`),
  ]);
  const lead = [...new Set(leadRows.map((r) => String(r.use_case_id).toLowerCase()))];
  if (lead.length === 0) return [];
  // Gli ultimi mesi di ogni use case (quelli che le voci guardano), mai un taglio globale: tanti mesi di un caso non tolgono
  // le righe degli altri.
  const [rowList] = await executor.batch([
    toStatement(ucSql`SELECT ${MEASURE_COLUMNS} FROM (
  SELECT lm.*, dense_rank() OVER (PARTITION BY lm.use_case_id ORDER BY lm.month DESC) AS month_rank
  FROM use_case_value_measures lm
  WHERE lm.workspace_id = ${ws} AND lm.use_case_id = ANY(${cast(lead, "uuid[]")})
) m
WHERE m.month_rank <= ${cast(NO_ANSWER_TODO_MONTHS, "int")}
ORDER BY m.use_case_id, m.month DESC, m.benefit_key`),
  ]);
  const rows = rowsOf(rowList);
  const referents = await readReferents(executor, input.workspaceId, lead);
  const todos: ValueTodo[] = [];
  const T = MEASURE_TEXT.todo;
  for (const c of input.cases) {
    const useCaseId = c.useCaseId.toLowerCase();
    if (!lead.includes(useCaseId)) continue;
    const mine = rows.filter((r) => r.useCaseId === useCaseId);
    const months = [...new Set(mine.map((r) => r.month))].sort().reverse() as MonthCode[];
    if (months.length === 0) continue;
    const latest = mine.filter((r) => r.month === months[0]);
    const hasReferent = referents.has(useCaseId);
    if (!hasReferent) {
      if (!latest.some(measureCounts)) {
        // (B6b) Il referente della misura si sceglie in «Misura del mese»: dopo l'avvio della realizzazione la scheda non lo fa più.
        todos.push({
          kind: "valore_referente",
          useCaseId,
          text: T.noReferent,
          button: T.noReferentButton,
          href: `/dashboard/${input.workspaceId}/casi-duso/${c.caseId}/costruzione#${MEASURE_ANCHOR}`,
        });
      }
      continue;
    }
    const window = months.slice(0, NO_ANSWER_TODO_MONTHS);
    if (window.length < NO_ANSWER_TODO_MONTHS) continue;
    if (window.some((m) => mine.some((r) => r.month === m && measureCounts(r)))) continue;
    todos.push({
      kind: "valore_misura",
      useCaseId,
      text: fillMeasureText(T.noAnswer, { mese: monthName(window[window.length - 1]) }),
      button: T.noAnswerButton,
      href: `/dashboard/${input.workspaceId}/casi-duso/${c.caseId}/costruzione#${MEASURE_ANCHOR}`,
    });
  }
  return todos;
}

/**
 * (B2) Le ore di un mese della richiesta per l'e-mail: il primo beneficio «ore» (nell'ordine delle voci) e la sua unità.
 * `news`: le misure ancora aperte entrate dopo la nascita dell'e-mail della voce («nuove»), contate nel database
 * ({@link measureNewsCountSql}); `newsMonth`: il loro mese ({@link measureNewsMonthSql}), quello che l'e-mail «nuove» dice.
 */
export function emailMeasureOf(
  open: readonly OpenMeasureFact[],
  valueModel: unknown,
  o: { onlyMeasures: boolean; news: number; newsMonth?: MonthCode | null },
): { month: MonthCode; work: number | null; unit: string | null; open: number; only: boolean; news: number; newsMonth: MonthCode | null } | null {
  if (open.length === 0) return null;
  const model = parseValueModel(valueModel);
  const order = new Map((model?.components ?? []).map((c, i) => [c.key, i]));
  const month = open.reduce<MonthCode>((best, m) => (m.month > best ? m.month : best), open[0].month);
  const ofMonth = open.filter((m) => m.month === month).sort((a, b) => (order.get(a.benefit) ?? 99) - (order.get(b.benefit) ?? 99));
  const first = ofMonth.find((m) => m.kind === "ore") ?? null;
  const component = first ? model?.components.find((c) => c.key === first.benefit) : undefined;
  const unit = component && component.kind === "ore" ? shownUnit(component.unit ?? null) : null;
  const news = Number.isFinite(o.news) ? Math.max(0, Math.min(open.length, Math.trunc(o.news))) : 0;
  const newsMonth = news > 0 && o.newsMonth && open.some((m) => m.month === o.newsMonth) ? o.newsMonth : null;
  return { month, work: first ? first.work : null, unit, open: open.length, only: o.onlyMeasures, news, newsMonth };
}
