import "server-only";
import { getAppUcExecutor, type UcExecutor, type UcRow } from "@/lib/db/uc-executor";
import {
  afterResponse,
  isUuid,
  readReferentPerson,
  referentBatch,
  referentStoreReady,
  templateFilesStoreReady,
  type Env,
  type ReferentLink,
} from "@/lib/db/queries/use-case-referent-base";
import { dispatchRequesterAlerts } from "@/lib/db/queries/use-case-notifications";
import { dispatchReferentEmails } from "@/lib/db/queries/use-case-referent-dispatch";
import { processReferentSuggestions, suggestionQueueSql } from "@/lib/db/queries/use-case-referent-ai";
import { referentSourceStatements } from "@/lib/db/queries/context-referent";
import { measureStoreReady, openMeasuresCountSql, referentMeasureViews, saveMeasureAnswer } from "@/lib/db/queries/use-case-misura";
import { parseMeasureAnswer } from "@/lib/use-cases/misura/inputs";
import type { RispondiMisuraValue } from "@/lib/use-cases/valore/contract";
import { deleteFileObjects, referentBeginClient, referentCompleteClient, referentUploadServer } from "@/lib/db/queries/use-case-referent-files";
import type { Issue } from "@/lib/uc/answers/issues";
import { romeDate } from "@/lib/uc/calendar";
import { RATE_LIMITS, type RateLimitKind, type RateLimitRule } from "@/lib/uc/http";
import { ucLog } from "@/lib/uc/log";
import { publicFail, type PublicOutcome } from "@/lib/uc/public-view";
import { rowBool, rowDate, rowNumber, rowString } from "@/lib/uc/sql/readiness";
import { cast, raw, toStatement, ucSql, type UcStatement } from "@/lib/uc/sql/statement";
import { clientUploadAvailable } from "@/lib/uc/storage";
import type { Result } from "@/lib/uc/types";
import { referentAskEnabled } from "@/lib/use-cases/referent/availability";
import { alertSchedule } from "@/lib/use-cases/referent/alerts";
import { cardSyncStatements } from "@/lib/use-cases/case-alerts/sql";
import {
  REFERENT_LIMITS,
  type CheckResult,
  type ReferentCheckView,
  type DraftResult,
  type ReferentAskView,
  type ReferentClientTicket,
  type ReferentFileView,
  type ReferentPageResult,
  type ReferentThreadMessageView,
  type ReferentUploadResult,
  type SubmitResult,
} from "@/lib/use-cases/referent/contract";
import { PENDING_QUARANTINE_MS, rejectionMessage } from "@/lib/use-cases/referent/files";
import { REFERENT_ERROR_MESSAGES, REFERENT_PRIVACY_CONTACT, REFERENT_PRIVACY_NOTICE } from "@/lib/use-cases/referent/labels";
import {
  cancelQueuedForRequestsStatements,
  draftsCleanupStatements,
  needTransitionSql,
  notifyReviewersSql,
  openItemSql,
  openItemsCountSql,
  queueRequesterAlertSql,
  referentEventSql,
  referentEventsForRequestsSql,
  casTail,
  lockRequestSql,
  activeRequestSql,
} from "@/lib/use-cases/referent/sql";
import { HANDLED_NEED_STATUSES, PRIVACY_NOT_SHOWN, linkPrivacyWait, privacyAccepted, privacyAcceptanceShown, privacyWaitOf } from "@/lib/use-cases/referent/state";
import { REFERENT_EDIT_LOCKED_STATUSES, waitsForReferent, type ThreadMessageFact } from "@/lib/use-cases/referent/thread";
import { threadRowOf } from "@/lib/db/queries/use-case-referent-thread";
import { checkDraftText, checkSubmitText } from "@/lib/use-cases/referent/text";
import { hashReferentToken, looksLikeReferentToken, RECIPIENT_HASH_SQL } from "@/lib/use-cases/referent/tokens";
import { templateDownloadDecision, toPublicView, type PublicFileRow, type PublicItemRow, type PublicTemplateRow } from "@/lib/use-cases/referent/view";
import { submitClosureOf, submitTransitionsOf, type SubmitTarget } from "@/lib/use-cases/referent/submit";
import { openLinkTemplateDownload, requestTemplatesByNeed, requestTemplatesStatement, type TemplateDownload } from "@/lib/db/queries/use-case-template-files";
import { referentDescription } from "@/lib/use-cases/referent/description";
import { REFERENT_NUMBER_MAX, referentNumber, sameTeamEstimate, type TeamSnapshot } from "@/lib/use-cases/referent/estimate";
import { REFERENT_CHECK_LIMITS } from "@/lib/db/use-case-hub-referent-check-ddl";
import { REFERENT_BENEFIT_LIMITS } from "@/lib/db/use-case-hub-referent-benefits-ddl";
import {
  benefitAnswerOf,
  benefitDiffers,
  BENEFITS_FLAG_SQL,
  benefitTeamFromBody,
  impactRowsOf,
  sameBenefitTeam,
  storedBenefitAnswered,
  storedBenefitOf,
  type ImpactRow,
  type StoredBenefit,
} from "@/lib/use-cases/referent/impact";
import { benefitFormOf } from "@/lib/use-cases/referent/impact-text";
import type { ReferentItemState, ReferentRequestStatus } from "@/lib/db/use-case-hub-referents-ddl";

/**
 * La pagina pubblica `/rispondi/<token>` (SPEC §2.3, §3.8, §4): l'unico modulo della funzione che le
 * rotte pubbliche importano. Il link arriva sempre da `resolveReferentToken`; ogni lettura filtra su
 * `link.workspaceId` e `link.requestId`. Nei log solo il nome dell'operazione e un codice: mai il
 * token, il corpo della richiesta o il testo di una risposta.
 */

export { referentStoreReady } from "@/lib/db/queries/use-case-referent-base";
export { referentAskEnabled, referentPublicWritesAvailable } from "@/lib/use-cases/referent/availability";
export type { ReferentLink } from "@/lib/db/queries/use-case-referent-base";
// (Rilascio 6) Il filo dal link: le rotte pubbliche importano solo questo modulo.
export { addToReferentAnswer, editReferentAnswer, postReferentDoubt, replyToReferentClarification } from "@/lib/db/queries/use-case-referent-thread";

const REFERENT_ACTOR = { kind: "referente" } as const;

export function logReferentPublicError(op: string, error: unknown): void {
  const name = error instanceof Error ? error.name : typeof error;
  const pgCode = error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string" ? String((error as { code: string }).code).slice(0, 10) : null;
  ucLog({ level: "error", area: "use-case.rispondi", op: String(op).slice(0, 40), code: /^[A-Za-z]{1,40}$/.test(name) ? name : "errore", pgCode, workspaceId: null });
}

// ─── Il link ─────────────────────────────────────────────────────────

/** La risoluzione del token (§2.3): una lettura, nessuna scrittura. */
export async function resolveReferentToken(token: string, now: Date): Promise<{ access: "ok"; link: ReferentLink } | { access: "non_valido" | "revocato" | "scaduto" }> {
  if (!looksLikeReferentToken(token)) return { access: "non_valido" };
  const hash = hashReferentToken(token);
  const executor = await getAppUcExecutor();
  const [[row]] = await executor.batch([
    toStatement(ucSql`SELECT t.id AS token_id, t.revoked_at AS token_revoked_at, t.expires_at AS token_expires_at,
  r.id, r.workspace_id, r.use_case_id, r.contact_id, r.status, r.expires_at, r.privacy_accepted_at, r.privacy_notice_version,
  (c.id IS NOT NULL AND c.is_active AND c.anonymized_at IS NULL AND c.email IS NOT NULL
    AND ${raw(RECIPIENT_HASH_SQL("c.email"))} = t.recipient_hash) AS contact_ok
FROM use_case_referent_tokens t
JOIN use_case_referent_requests r ON r.id = t.request_id AND r.workspace_id = t.workspace_id
LEFT JOIN uc_contacts c ON c.id = r.contact_id AND c.workspace_id = r.workspace_id
WHERE t.token_hash = ${cast(hash, "text")}`),
  ]);
  if (!row) return { access: "non_valido" };
  if (!rowBool(row.contact_ok)) return { access: "non_valido" };
  const status = (rowString(row.status) ?? "inviata") as ReferentRequestStatus;
  if (rowDate(row.token_revoked_at) !== null || status === "revocata") return { access: "revocato" };
  const tokenExpires = rowDate(row.token_expires_at);
  const expiresAt = rowDate(row.expires_at);
  if (!tokenExpires || !expiresAt || tokenExpires.getTime() <= now.getTime() || expiresAt.getTime() <= now.getTime() || status === "scaduta") return { access: "scaduto" };
  if (status !== "inviata" && status !== "completata") return { access: "non_valido" };
  return {
    access: "ok",
    link: {
      tokenId: String(row.token_id).toLowerCase(),
      requestId: String(row.id).toLowerCase(),
      workspaceId: String(row.workspace_id).toLowerCase(),
      useCaseId: String(row.use_case_id).toLowerCase(),
      contactId: String(row.contact_id).toLowerCase(),
      status,
      privacyAccepted: privacyAccepted({ privacyAcceptedAt: rowDate(row.privacy_accepted_at), privacyNoticeVersion: rowString(row.privacy_notice_version) }),
      // (Rilascio 9b) Mai letta, o letta in una versione vecchia: le scritture rispondono in due modi (`privacyWaitOf`).
      privacyWait: privacyWaitOf({ privacyAcceptedAt: rowDate(row.privacy_accepted_at), privacyNoticeVersion: rowString(row.privacy_notice_version) }),
      expiresAt,
    },
  };
}

export async function loadReferentAskPage(token: string, o: { env: Env; now: Date }): Promise<ReferentPageResult> {
  if (o.env.USE_CASE_REFERENTS?.trim() === "off" || o.env.VERCEL_ENV === "preview") return { access: "non_disponibile" };
  if (!looksLikeReferentToken(token)) return { access: "non_valido" };
  try {
    if (!(await referentStoreReady())) return { access: "non_disponibile" };
    const resolved = await resolveReferentToken(token, o.now);
    if (resolved.access !== "ok") return { access: resolved.access };
    if (!referentAskEnabled(resolved.link.workspaceId, o.env)) return { access: "non_valido" };
    return { access: "ok", view: await loadReferentAskView(resolved.link, o) };
  } catch (error) {
    logReferentPublicError("pagina", error);
    return { access: "non_disponibile" };
  }
}

// ─── Letture della richiesta ─────────────────────────────────────────

interface ItemFact {
  needId: string;
  position: number;
  question: string;
  state: ReferentItemState;
  open: boolean;
  visible: boolean;
  /** (Parte 3) L'esigenza è già «Da verificare» o «A posto» (`itemHandledByTeam`). */
  handled: boolean;
  /** (Rilascio 5) «Serve un file». */
  fileRequired: boolean;
  /** (Rilascio 6) Aggiunta dopo il primo invio («Nuove domande»). */
  followUp: boolean;
  /** (Rilascio 6, decisione 3) L'informazione non è «A posto» né «Non si applica» né archiviata. */
  editable: boolean;
}

interface AnswerFact {
  needId: string;
  status: "bozza" | "inviata";
  body: string | null;
  dontKnow: boolean;
  /** (Rilascio 5) «È già allegato» e il commento. */
  alreadyAttached: boolean;
  comment: string | null;
  updatedAt: Date;
  submittedAt: Date | null;
  /** (Rilascio 6) Cambiata dopo l'invio. */
  editedAt: Date | null;
}

interface FileFact extends PublicFileRow {
  needId: string;
  createdAt: Date;
  rejectionReason: string | null;
}

/** (Rilascio 5) La riga della conferma di una richiesta al referente, come è salvata. */
interface CheckFact {
  confirm: "si" | "correggi" | null;
  note: string | null;
  team: TeamSnapshot | null;
  estimate: "si" | "meno" | "piu" | null;
  timesPerMonth: number | null;
  minutesEach: number | null;
  updatedAt: Date;
  submittedAt: Date | null;
  /** (Rilascio 5.1) La conferma ha le risposte per beneficio (`use_case_referent_check_benefits`). */
  benefits: boolean;
  /** (Rilascio 5.1) Le risposte per beneficio salvate, nell'ordine delle righe. */
  benefitRows: StoredBenefit[];
}

interface RequestFacts {
  status: ReferentRequestStatus;
  expiresAt: Date;
  privacyAcceptedAt: Date | null;
  privacyNoticeVersion: string | null;
  requesterName: string;
  requesterUserId: string | null;
  message: string | null;
  company: string;
  code: string | null;
  title: string;
  items: ItemFact[];
  answers: AnswerFact[];
  files: FileFact[];
  /** (Rilascio 5) La descrizione e il modello del valore dello use case, per la conferma e la stima. */
  description: string | null;
  valueModel: unknown;
  check: CheckFact | null;
  /** (Rilascio 6) La richiesta è attiva («inviata» o «completata», link valido, dati non cancellati). */
  active: boolean;
  /** (Rilascio 6) I messaggi del filo, in ordine di tempo, senza quelli tolti. */
  messages: ThreadMessageFact[];
  /** («File da compilare») I file da compilare legati alle esigenze delle domande, per esigenza; vuoto senza la 0040. */
  templates: Map<string, PublicTemplateRow[]>;
}

function requestStatements(link: ReferentLink, o: { templates: boolean }): UcStatement[] {
  const req = cast(link.requestId, "uuid");
  const ws = cast(link.workspaceId, "uuid");
  return [
    toStatement(ucSql`SELECT r.status, r.expires_at, r.privacy_accepted_at, r.privacy_notice_version, r.requester_name, r.requested_by_user_id, r.message,
  u.code, u.title, w.name AS company, u.description, u.value_model, ${activeRequestSql("r")} AS active,
  c.request_id IS NOT NULL AS has_check, c.confirm, c.confirm_note, c.team_component_key, c.team_volume_year, c.team_minutes,
  c.estimate, c.times_per_month, c.minutes_each, c.updated_at AS check_updated_at, c.submitted_at AS check_submitted_at, ${raw(BENEFITS_FLAG_SQL("c"))} AS check_benefits
FROM use_case_referent_requests r JOIN use_cases u ON u.id = r.use_case_id AND u.workspace_id = r.workspace_id JOIN workspaces w ON w.id = r.workspace_id
LEFT JOIN use_case_referent_checks c ON c.request_id = r.id AND c.workspace_id = r.workspace_id
WHERE r.id = ${req} AND r.workspace_id = ${ws}`),
    toStatement(ucSql`SELECT i.need_id, i.position, i.question, i.state, i.file_required, i.follow_up, ${openItemSql("i", "r")} AS open,
  EXISTS (SELECT 1 FROM use_case_needs en WHERE en.id = i.need_id AND en.workspace_id = r.workspace_id AND en.archived_at IS NULL
          AND en.status <> ALL(${cast([...REFERENT_EDIT_LOCKED_STATUSES], "text[]")})
          -- (Decisione 3) Un'aggiunta vuol dire che era «A posto»: da lì in poi solo «Aggiungi qualcosa».
          AND NOT EXISTS (SELECT 1 FROM use_case_referent_messages am WHERE am.request_id = i.request_id AND am.anchor = 'domanda' AND am.need_id = i.need_id
            AND am.side = 'referente' AND am.kind = 'aggiunta')) AS editable,
  EXISTS (SELECT 1 FROM use_case_needs vn JOIN use_case_need_links vl ON vl.need_id = vn.id AND vl.use_case_id = r.use_case_id
          WHERE vn.id = i.need_id AND vn.workspace_id = r.workspace_id AND vn.archived_at IS NULL) AS visible,
  EXISTS (SELECT 1 FROM use_case_needs hn JOIN use_case_need_links hl ON hl.need_id = hn.id AND hl.use_case_id = r.use_case_id
          WHERE hn.id = i.need_id AND hn.workspace_id = r.workspace_id AND hn.archived_at IS NULL AND hn.status = ANY(${cast([...HANDLED_NEED_STATUSES], "text[]")})) AS handled
FROM use_case_referent_request_items i JOIN use_case_referent_requests r ON r.id = i.request_id
WHERE i.request_id = ${req} AND r.workspace_id = ${ws}
ORDER BY i.position`),
    toStatement(ucSql`SELECT a.need_id, a.status, a.body, a.dont_know, a.already_attached, a.comment, a.updated_at, a.submitted_at, a.edited_at
FROM use_case_need_answers a
WHERE a.request_id = ${req} AND a.workspace_id = ${ws} AND a.removed_at IS NULL
ORDER BY a.created_at, a.id`),
    toStatement(ucSql`SELECT f.id, f.need_id, f.file_name, f.size_bytes, f.scan_status, f.rejection_reason, f.submitted_at, f.created_at
FROM use_case_need_files f
WHERE f.request_id = ${req} AND f.workspace_id = ${ws} AND f.deleted_at IS NULL
ORDER BY f.created_at, f.id`),
    // (Rilascio 5.1) Le risposte per beneficio di questa richiesta.
    toStatement(ucSql`SELECT b.component_key, b.position, b.kind, b.label, b.team_volume_year, b.team_minutes, b.team_eur_year, b.answer, b.times_per_month, b.minutes_each, b.eur_year,
  b.comment, b.outcome, b.outcome_at
FROM use_case_referent_check_benefits b
WHERE b.request_id = ${req} AND b.workspace_id = ${ws}
ORDER BY b.position, b.component_key`),
    // (Rilascio 6) Il filo di questa richiesta: mai chi del team ha scritto, mai le proposte dell'AI (un'altra tabella).
    toStatement(ucSql`SELECT m.id, m.request_id, m.anchor, m.need_id, m.component_key, m.side, m.kind, m.reply_to_id, m.body, m.created_at, m.seen_at, m.handled_at, m.removed_at
FROM use_case_referent_messages m
WHERE m.request_id = ${req} AND m.workspace_id = ${ws} AND m.removed_at IS NULL AND m.body IS NOT NULL
ORDER BY m.created_at, m.id
LIMIT 400`),
    // («File da compilare») Solo con la 0040: senza, le tabelle non ci sono.
    ...(o.templates ? [requestTemplatesStatement(link)] : []),
  ];
}

function fileStatusOf(value: unknown): ReferentFileView["status"] {
  const s = rowString(value);
  return s === "in_revisione" || s === "pulito" || s === "rifiutato" ? s : "in_quarantena";
}

async function readRequestFacts(executor: UcExecutor, link: ReferentLink, o: { templates: boolean } = { templates: false }): Promise<RequestFacts | null> {
  const [[r], items, answers, files, benefits, messages, templates] = await executor.batch(requestStatements(link, o));
  if (!r) return null;
  const expiresAt = rowDate(r.expires_at);
  if (!expiresAt) return null;
  return {
    status: (rowString(r.status) ?? "inviata") as ReferentRequestStatus,
    expiresAt,
    privacyAcceptedAt: rowDate(r.privacy_accepted_at),
    privacyNoticeVersion: rowString(r.privacy_notice_version),
    requesterName: rowString(r.requester_name) ?? "",
    requesterUserId: rowString(r.requested_by_user_id)?.toLowerCase() ?? null,
    message: rowString(r.message),
    company: rowString(r.company) ?? "",
    code: rowString(r.code),
    title: rowString(r.title) ?? "",
    items: items.map((i: UcRow) => ({
      needId: String(i.need_id).toLowerCase(),
      position: rowNumber(i.position) ?? 0,
      question: rowString(i.question) ?? "",
      state: (rowString(i.state) ?? "aperta") as ReferentItemState,
      open: rowBool(i.open),
      visible: rowBool(i.visible),
      handled: rowBool(i.handled),
      fileRequired: rowBool(i.file_required),
      followUp: rowBool(i.follow_up),
      editable: rowBool(i.editable),
    })),
    answers: answers.map((a: UcRow) => ({
      needId: String(a.need_id).toLowerCase(),
      status: rowString(a.status) === "inviata" ? "inviata" : "bozza",
      body: rowString(a.body),
      dontKnow: rowBool(a.dont_know),
      alreadyAttached: rowBool(a.already_attached),
      comment: rowString(a.comment),
      updatedAt: rowDate(a.updated_at) ?? new Date(0),
      submittedAt: rowDate(a.submitted_at),
      editedAt: rowDate(a.edited_at),
    })),
    files: files.map((f: UcRow) => {
      const scanStatus = fileStatusOf(f.scan_status);
      const rejectionReason = rowString(f.rejection_reason);
      return {
        id: String(f.id).toLowerCase(),
        needId: String(f.need_id).toLowerCase(),
        fileName: rowString(f.file_name) ?? "file",
        sizeBytes: rowNumber(f.size_bytes),
        scanStatus,
        message: scanStatus === "in_revisione" ? REFERENT_ERROR_MESSAGES.pdf_in_revisione : scanStatus === "rifiutato" ? rejectionMessage(rejectionReason) : null,
        submitted: rowDate(f.submitted_at) !== null,
        createdAt: rowDate(f.created_at) ?? new Date(0),
        rejectionReason,
      };
    }),
    description: rowString(r.description),
    valueModel: rowJsonValue(r.value_model),
    check: rowBool(r.has_check) ? checkFactOf(r, benefits) : null,
    active: rowBool(r.active),
    messages: messages.map(threadRowOf).filter((m): m is NonNullable<ReturnType<typeof threadRowOf>> => m !== null),
    templates: requestTemplatesByNeed(templates ?? []),
  };
}

/** Un numero di una colonna numeric (testo dal driver), oppure null. */
function rowNumeric(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value));
  return Number.isFinite(n) ? n : null;
}

/** Il modello del valore: jsonb arriva come testo dal driver locale, come oggetto da Neon. */
function rowJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function checkFactOf(r: UcRow, benefits: readonly UcRow[]): CheckFact {
  const confirm = rowString(r.confirm);
  const estimate = rowString(r.estimate);
  const key = rowString(r.team_component_key);
  const volume = rowNumeric(r.team_volume_year);
  const minutes = rowNumeric(r.team_minutes);
  return {
    confirm: confirm === "si" || confirm === "correggi" ? confirm : null,
    note: rowString(r.confirm_note),
    team: key !== null && volume !== null && minutes !== null ? { key, volumeYear: volume, minutes } : null,
    estimate: estimate === "si" || estimate === "meno" || estimate === "piu" ? estimate : null,
    timesPerMonth: rowNumeric(r.times_per_month),
    minutesEach: rowNumeric(r.minutes_each),
    updatedAt: rowDate(r.check_updated_at) ?? new Date(0),
    submittedAt: rowDate(r.check_submitted_at),
    benefits: rowBool(r.check_benefits),
    benefitRows: benefits.map(storedBenefitOf),
  };
}

/** Il passo «Il tempo» è stato salvato (una scelta o un numero). */
function estimateSaved(c: CheckFact): boolean {
  return c.estimate !== null || c.timesPerMonth !== null || c.minutesEach !== null;
}

/** (Rilascio 5.1) Una risposta salvata come la vede la sua riga; vuota (`stale`) se la cifra del team è cambiata. */
function benefitDraftOf(stored: StoredBenefit | undefined, row: ImpactRow | null): NonNullable<ReferentCheckView["benefits"]>[number]["draft"] {
  if (!stored) return null;
  const stale = row !== null && !sameBenefitTeam(stored.team, row.team);
  return {
    answer: stale ? null : stored.answer,
    timesPerMonth: stale ? null : stored.timesPerMonth,
    minutesEach: stale ? null : stored.minutesEach,
    eurYear: stale ? null : stored.eurYear,
    comment: stored.comment,
    stale,
  };
}

/**
 * (Rilascio 5.1) Le righe del passo «L'impatto»: prima dell'invio quelle del modello di adesso, ognuna con
 * la sua bozza (vuota se la cifra del team è cambiata nel frattempo); dopo l'invio quelle inviate, con le
 * risposte. null senza modello del valore (prima dell'invio) o per una conferma inviata con la stima del
 * tempo (rilascio 5, o senza modello).
 */
function benefitsViewOf(c: CheckFact, model: unknown): ReferentCheckView["benefits"] {
  if (c.submittedAt) {
    if (!c.benefits) return null;
    return c.benefitRows.map((b) => ({ key: b.key, form: benefitFormOf(b.team), label: b.label, team: b.team, draft: benefitDraftOf(b, null) }));
  }
  const rows = impactRowsOf(model);
  if (!rows) return null;
  const stored = new Map((c.benefits ? c.benefitRows : []).map((b) => [b.key, b]));
  return rows.map((row) => ({ key: row.key, form: row.form, label: row.label, team: row.team, draft: benefitDraftOf(stored.get(row.key), row) }));
}

/**
 * (Rilascio 5, §6.1) La conferma e la stima come le vede il referente: la descrizione filtrata, la sua
 * bozza. Una stima salvata su un'istantanea che non è più quella di adesso è «stale»: la pagina la
 * mostra vuota con «Il team ha appena cambiato la stima: controlla di nuovo.». (Rilascio 5.1) Con un
 * modello del valore, l'impatto per beneficio (`benefits`); senza, i due numeri del tempo.
 */
function checkViewOf(facts: RequestFacts): ReferentCheckView | null {
  const c = facts.check;
  if (!c) return null;
  const saved = estimateSaved(c);
  // Senza voci nel modello non c'è una stima del team: un'istantanea di prima è cambiata.
  const stale = c.submittedAt === null && saved && !sameTeamEstimate(c.team, null);
  const any = c.confirm !== null || saved || (c.benefits && c.benefitRows.length > 0);
  return {
    description: referentDescription(facts.description).text,
    benefits: benefitsViewOf(c, facts.valueModel),
    draft: {
      confirm: c.confirm,
      note: c.note,
      estimate: stale ? null : c.estimate,
      timesPerMonth: stale ? null : c.timesPerMonth,
      minutesEach: stale ? null : c.minutesEach,
      stale,
      savedAt: any ? c.updatedAt.toISOString() : null,
    },
    submittedAt: c.submittedAt ? c.submittedAt.toISOString() : null,
  };
}

/** I file abbandonati in quarantena (più di un'ora) non si mostrano, non si contano, non si aspettano. */
function liveFile(f: FileFact, now: Date): boolean {
  return f.scanStatus !== "in_quarantena" || now.getTime() - f.createdAt.getTime() < PENDING_QUARANTINE_MS;
}

export async function loadReferentAskView(link: ReferentLink, o: { env: Env; now: Date }): Promise<ReferentAskView> {
  const executor = await getAppUcExecutor();
  const facts = await readRequestFacts(executor, link, { templates: await templateFilesStoreReady() });
  if (!facts) throw new Error("richiesta_mancante");
  // (Rilascio 8.3b) La misura del mese della richiesta: si dà, o si cambia, finché la richiesta è attiva. Senza la 0046, niente.
  const measures = await referentMeasureViews(executor, link, { active: facts.active && facts.expiresAt.getTime() > o.now.getTime(), valueModel: facts.valueModel });
  // (B6b) Una richiesta della misura resta tale anche quando «Chiedi di nuovo» le ha ripreso le misure: nessuna domanda,
  // nessuna conferma (`measureOnlySql`, la stessa regola del server di «Ho un dubbio»).
  const measureOnly = facts.items.length === 0 && facts.check === null && (measures.length > 0 || (await measureStoreReady(executor)));
  const items: PublicItemRow[] = facts.items.map((i) => {
    const draft = facts.answers.find((a) => a.needId === i.needId && a.status === "bozza") ?? null;
    const answer = facts.answers.find((a) => a.needId === i.needId && a.status === "inviata") ?? null;
    return {
      needId: i.needId,
      position: i.position,
      question: i.question,
      state: i.state,
      open: i.open && facts.status === "inviata" && facts.expiresAt.getTime() > o.now.getTime(),
      visible: i.visible,
      handled: i.handled,
      fileRequired: i.fileRequired,
      draft: draft ? { body: draft.body, dontKnow: draft.dontKnow, alreadyAttached: draft.alreadyAttached, comment: draft.comment, updatedAt: draft.updatedAt } : null,
      answer:
        answer && answer.submittedAt
          ? { body: answer.body, dontKnow: answer.dontKnow, alreadyAttached: answer.alreadyAttached, comment: answer.comment, submittedAt: answer.submittedAt, editedAt: answer.editedAt }
          : null,
      files: facts.files.filter((f) => f.needId === i.needId && liveFile(f, o.now)),
      templates: facts.templates.get(i.needId) ?? [],
      followUp: i.followUp,
      editable: i.editable,
    };
  });
  return toPublicView({
    request: {
      status: facts.status,
      expiresAt: facts.expiresAt,
      privacyAcceptedAt: facts.privacyAcceptedAt,
      privacyNoticeVersion: facts.privacyNoticeVersion,
      requesterName: facts.requesterName,
      message: facts.message,
    },
    company: facts.company,
    useCase: { code: facts.code, title: facts.title },
    items,
    privacyContact: REFERENT_PRIVACY_CONTACT(o.env),
    clientMode: clientUploadAvailable(o.env),
    check: checkViewOf(facts),
    now: o.now,
    // (Rilascio 8.3b) Una richiesta con la sola misura del mese non apre il filo: il team la segue in «Misura del mese», non tra
    // le richieste di «Cosa serve», e un dubbio lì resterebbe senza nessuno che lo legge.
    thread: { open: !measureOnly && facts.active && facts.expiresAt.getTime() > o.now.getTime(), messages: facts.messages.map(referentMessageView) },
    measures,
  });
}

/**
 * (Rilascio 6) Un messaggio del filo per la pagina del referente: il testo, l'ancora, chi aspetta chi. Mai
 * chi del team l'ha scritto, mai quando è stato visto o gestito (solo «aspetta» e «nuova»).
 */
function referentMessageView(m: ThreadMessageFact): ReferentThreadMessageView {
  return {
    id: m.id,
    anchor: m.anchor,
    needId: m.needId,
    componentKey: m.componentKey,
    side: m.side,
    kind: m.kind,
    text: m.body ?? "",
    createdAt: m.createdAt.toISOString(),
    replyTo: m.replyToId,
    waiting: waitsForReferent(m),
    fresh: m.side === "team" && m.kind === "risposta" && m.seenAt === null,
  };
}

/**
 * (Rilascio 6) La pagina ha mostrato queste risposte del team ai dubbi del referente: «viste», così la volta dopo
 * non stanno più in «Da completare» ma sotto la loro domanda. Solo messaggi del team di questa richiesta; nessuna
 * riga nella Storia, nessun avviso. Gli id che non sono suoi non fanno niente.
 */
export async function markReferentMessagesSeen(link: ReferentLink, body: unknown): Promise<PublicOutcome<{ seen: number }>> {
  const raw = field(body, "ids");
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50 || !raw.every(isUuid)) return pfail("dati_non_validi", "Dati non validi.");
  const ids = [...new Set((raw as string[]).map((x) => x.toLowerCase()))];
  const executor = await getAppUcExecutor();
  const [rows] = await executor.batch([
    toStatement(ucSql`UPDATE use_case_referent_messages SET seen_at = now()
WHERE id = ANY(${cast(ids, "uuid[]")}) AND request_id = ${cast(link.requestId, "uuid")} AND workspace_id = ${cast(link.workspaceId, "uuid")}
  AND side = 'team' AND seen_at IS NULL AND removed_at IS NULL
RETURNING id`),
  ]);
  return { ok: true, value: { seen: rows.length } };
}

// ─── Comandi ─────────────────────────────────────────────────────────

const MSG = REFERENT_ERROR_MESSAGES;
const pfail = <T>(code: string, message?: string, issues?: Issue[]): PublicOutcome<T> => publicFail<T>(code, message ?? MSG[code] ?? MSG.riprova, issues);
const notAvailable = <T>() => pfail<T>("domanda_non_disponibile", MSG.domanda_non_disponibile_pubblica);

function field(body: unknown, key: string): unknown {
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>)[key] : undefined;
}

/** La richiesta si può ancora scrivere: viva, non scaduta. */
function writable(link: ReferentLink, now: Date): boolean {
  return link.status === "inviata" && link.expiresAt.getTime() > now.getTime();
}

/**
 * «Iniziamo» di «Prima di iniziare»: l'accettazione della versione di adesso, sulla richiesta. (Rilascio 9b) Solo con la
 * prova del testo che la pagina ha mostrato (`privacyAcceptanceShown`: `version` e `shown`). La pagina di prima del
 * rilascio (49414cc9) mostra il suo testo e manda solo `version`, a volte quella del server dopo una vista riletta: ha
 * `informativa_cambiata`, che mostra con il suo messaggio («ricarica la pagina»), e niente si registra.
 */
export async function acceptReferentPrivacy(link: ReferentLink, body: unknown, now: Date): Promise<PublicOutcome<{ accepted: true }>> {
  if (!privacyAcceptanceShown(body, REFERENT_PRIVACY_NOTICE.version)) return pfail(PRIVACY_NOT_SHOWN);
  if (link.status !== "inviata" && link.status !== "completata") return pfail("link_non_valido");
  if (link.privacyAccepted) return { ok: true, value: { accepted: true } };
  void now;
  const executor = await getAppUcExecutor();
  const run = await referentBatch(executor, [
    toStatement(ucSql`UPDATE use_case_referent_requests SET privacy_accepted_at = now(), privacy_notice_version = ${cast(REFERENT_PRIVACY_NOTICE.version, "text")}
WHERE id = ${cast(link.requestId, "uuid")} AND workspace_id = ${cast(link.workspaceId, "uuid")} AND status IN ('inviata', 'completata')
  AND privacy_notice_version IS DISTINCT FROM ${cast(REFERENT_PRIVACY_NOTICE.version, "text")}`),
  ]);
  if (!run.ok) return pfail(run.error, run.message);
  return { ok: true, value: { accepted: true } };
}

/**
 * La bozza di una domanda: il testo, «Non ce l'ho» (`dontKnow`), «È già allegato» (`alreadyAttached`) e il
 * commento (rilascio 5, §3.6, §6.2). «Non ce l'ho» ed «È già allegato» si escludono e tolgono il testo; il
 * commento c'è solo con una delle due o con un file che si può inviare. Le regole stanno qui e nell'invio,
 * con i test: nessun CHECK nuovo sulla tabella (la regola di §0 della SPEC).
 */
export async function saveReferentDraft(link: ReferentLink, body: unknown, now: Date): Promise<PublicOutcome<DraftResult>> {
  const wait = linkPrivacyWait(link);
  if (wait) return pfail(wait);
  if (!writable(link, now)) return notAvailable();
  const needId = field(body, "needId");
  const rawText = field(body, "text");
  const dontKnowRaw = field(body, "dontKnow");
  const attachedRaw = field(body, "alreadyAttached");
  const rawComment = field(body, "comment");
  if (
    !isUuid(needId) ||
    (rawText !== null && rawText !== undefined && typeof rawText !== "string") ||
    (dontKnowRaw !== undefined && typeof dontKnowRaw !== "boolean") ||
    (attachedRaw !== undefined && typeof attachedRaw !== "boolean") ||
    (rawComment !== null && rawComment !== undefined && typeof rawComment !== "string")
  ) {
    return pfail("dati_non_validi", "Dati non validi.");
  }
  const dontKnow = dontKnowRaw === true;
  const alreadyAttached = attachedRaw === true;
  if (dontKnow && alreadyAttached) return pfail("dati_non_validi", "Dati non validi.");
  let text: string | null = typeof rawText === "string" ? rawText.replace(/\r\n?/g, "\n").trim() : null;
  if (!text || dontKnow || alreadyAttached) text = null;
  if (text && text.length > REFERENT_LIMITS.answerMax) return pfail("testo_troppo_lungo");
  let comment: string | null = typeof rawComment === "string" ? rawComment.replace(/\r\n?/g, "\n").trim() : null;
  if (!comment) comment = null;
  if (comment && comment.length > REFERENT_CHECK_LIMITS.commentMax) return pfail("nota_troppo_lunga");
  let warnings: Issue[] = [];
  for (const value of [text, comment]) {
    if (!value) continue;
    const check = checkDraftText(value);
    if (!check.ok) return pfail(check.issues[0]?.code ?? "risposte_da_correggere", check.issues[0]?.message, check.issues);
    warnings = [...warnings, ...check.warnings];
  }
  const executor = await getAppUcExecutor();
  const need = cast(needId.toLowerCase(), "uuid");
  const req = cast(link.requestId, "uuid");
  const [[state]] = await executor.batch([
    toStatement(ucSql`SELECT ${openItemSql("i", "r")} AS open,
  (SELECT a.status FROM use_case_need_answers a WHERE a.request_id = r.id AND a.need_id = i.need_id) AS answer_status,
  EXISTS (SELECT 1 FROM use_case_need_files f WHERE f.request_id = r.id AND f.need_id = i.need_id AND f.deleted_at IS NULL AND f.submitted_at IS NULL
          AND f.scan_status IN ('pulito', 'in_revisione')) AS has_file
FROM use_case_referent_request_items i JOIN use_case_referent_requests r ON r.id = i.request_id
WHERE i.request_id = ${req} AND i.need_id = ${need} AND r.workspace_id = ${cast(link.workspaceId, "uuid")} AND r.status = 'inviata' AND r.expires_at > now()`),
  ]);
  if (!state) return notAvailable();
  if (rowString(state.answer_status) === "inviata") return pfail("gia_inviata");
  if (!rowBool(state.open)) return notAvailable();
  // Il commento solo con una chiusura senza testo: «Non ce l'ho», «È già allegato» o un file.
  if (comment && !dontKnow && !alreadyAttached && !rowBool(state.has_file)) return pfail("dati_non_validi", "Dati non validi.");
  const run = await referentBatch(executor, [
    toStatement(ucSql`INSERT INTO use_case_need_answers (workspace_id, use_case_id, need_id, request_id, source, body, dont_know, already_attached, comment, status)
SELECT n.workspace_id, l.use_case_id, n.id, r.id, 'referente', ${cast(text, "text")}, ${cast(dontKnow, "boolean")}, ${cast(alreadyAttached, "boolean")}, ${cast(comment, "text")}, 'bozza'
FROM use_case_referent_request_items i
JOIN use_case_referent_requests r ON r.id = i.request_id
JOIN use_case_needs n ON n.id = i.need_id AND n.workspace_id = r.workspace_id
JOIN use_case_need_links l ON l.need_id = n.id AND l.use_case_id = r.use_case_id
WHERE i.request_id = ${req} AND i.need_id = ${need} AND r.workspace_id = ${cast(link.workspaceId, "uuid")} AND r.status = 'inviata' AND r.expires_at > now()
  AND i.state = 'aperta' AND n.status = 'chiesta' AND n.archived_at IS NULL AND n.type = 'requisito'
ON CONFLICT (request_id, need_id) WHERE request_id IS NOT NULL DO UPDATE SET body = EXCLUDED.body, dont_know = EXCLUDED.dont_know,
  already_attached = EXCLUDED.already_attached, comment = EXCLUDED.comment, updated_at = now()
  WHERE use_case_need_answers.status = 'bozza'
RETURNING updated_at`),
  ]);
  if (!run.ok) return pfail(run.error, run.message);
  const savedAt = rowDate(run.rows[0]?.[0]?.updated_at);
  if (!savedAt) return pfail("gia_inviata");
  return { ok: true, value: { savedAt: savedAt.toISOString(), warnings } };
}

// ─── La conferma e la stima (rilascio 5, §6.2) ───────────────────────

function teamSeenOf(value: unknown): { ok: true; value: TeamSnapshot | null } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== "object" || Array.isArray(value)) return { ok: false };
  const v = value as Record<string, unknown>;
  if (typeof v.key !== "string" || !v.key || v.key.length > 40) return { ok: false };
  if (typeof v.volumeYear !== "number" || !Number.isFinite(v.volumeYear) || typeof v.minutes !== "number" || !Number.isFinite(v.minutes)) return { ok: false };
  return { ok: true, value: { key: v.key, volumeYear: v.volumeYear, minutes: v.minutes } };
}

/** Lo statement della bozza: solo sulla riga di una richiesta viva, mai dopo l'invio. */
function checkUpdateSql(link: ReferentLink, set: ReturnType<typeof ucSql>): UcStatement {
  return toStatement(ucSql`UPDATE use_case_referent_checks c SET ${set}, updated_at = now()
FROM use_case_referent_requests r
WHERE c.request_id = ${cast(link.requestId, "uuid")} AND c.workspace_id = ${cast(link.workspaceId, "uuid")} AND r.id = c.request_id
  AND r.status = 'inviata' AND r.expires_at > now() AND c.submitted_at IS NULL
RETURNING c.updated_at`);
}

/**
 * (Rilascio 5.1) La risposta su una voce di «Benefici e costi» (`{ step: 2, benefit }`): la voce c'è ancora
 * e la sua cifra è quella che la riga mostrava (`seen`), altrimenti `stima_cambiata` e niente di scritto;
 * la scelta e i numeri della sua forma; il commento con i controlli della nota. Poi, nello stesso batch: la
 * conferma passa alle risposte per beneficio (`benefits`, la stima del tempo del rilascio 5 si svuota) e la
 * riga della voce si scrive con l'istantanea di adesso, solo su una richiesta viva non ancora inviata.
 */
function benefitStatements(link: ReferentLink, facts: RequestFacts, raw: unknown): PublicOutcome<{ statements: UcStatement[]; warnings: Issue[] }> {
  const b = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!b || typeof b.key !== "string" || !b.key || b.key.length > REFERENT_BENEFIT_LIMITS.key) return pfail("dati_non_validi", "Dati non validi.");
  if (b.comment !== null && b.comment !== undefined && typeof b.comment !== "string") return pfail("dati_non_validi", "Dati non validi.");
  const seen = benefitTeamFromBody(b.seen);
  if (!seen) return pfail("dati_non_validi", "Dati non validi.");
  const row = impactRowsOf(facts.valueModel)?.find((r) => r.key === b.key) ?? null;
  if (!row || !sameBenefitTeam(seen, row.team)) return pfail("stima_cambiata");
  const answer = benefitAnswerOf(row.form, b);
  if (!answer.ok) return answer.code === "numero_non_valido" ? pfail("numero_non_valido") : pfail("dati_non_validi", "Dati non validi.");
  let comment: string | null = typeof b.comment === "string" ? b.comment.replace(/\r\n?/g, "\n").trim() : null;
  if (!comment) comment = null;
  if (comment && comment.length > REFERENT_BENEFIT_LIMITS.comment) return pfail("commento_troppo_lungo");
  let warnings: Issue[] = [];
  if (comment) {
    const check = checkDraftText(comment);
    if (!check.ok) return pfail(check.issues[0]?.code ?? "risposte_da_correggere", check.issues[0]?.message, check.issues);
    warnings = check.warnings;
  }
  const v = answer.value;
  const t = row.team;
  const req = cast(link.requestId, "uuid");
  const ws = cast(link.workspaceId, "uuid");
  return {
    ok: true,
    value: {
      warnings,
      statements: [
        checkUpdateSql(link, ucSql`benefits = true, team_component_key = NULL, team_volume_year = NULL, team_minutes = NULL, estimate = NULL, times_per_month = NULL, minutes_each = NULL`),
        toStatement(ucSql`INSERT INTO use_case_referent_check_benefits (request_id, component_key, workspace_id, position, kind, label, team_volume_year, team_minutes, team_eur_year,
  answer, times_per_month, minutes_each, eur_year, comment)
SELECT c.request_id, ${cast(row.key, "text")}, c.workspace_id, ${cast(row.position, "int")}, ${cast(t.kind, "text")}, ${cast(row.label, "text")},
  ${cast(t.volumeYear, "numeric")}, ${cast(t.minutes, "numeric")}, ${cast(t.eurYear, "numeric")},
  ${cast(v.answer, "text")}, ${cast(v.timesPerMonth, "numeric")}, ${cast(v.minutesEach, "numeric")}, ${cast(v.eurYear, "numeric")}, ${cast(comment, "text")}
FROM use_case_referent_checks c JOIN use_case_referent_requests r ON r.id = c.request_id
WHERE c.request_id = ${req} AND c.workspace_id = ${ws} AND r.status = 'inviata' AND r.expires_at > now() AND c.submitted_at IS NULL
ON CONFLICT (request_id, component_key) DO UPDATE SET position = EXCLUDED.position, kind = EXCLUDED.kind, label = EXCLUDED.label,
  team_volume_year = EXCLUDED.team_volume_year, team_minutes = EXCLUDED.team_minutes, team_eur_year = EXCLUDED.team_eur_year,
  answer = EXCLUDED.answer, times_per_month = EXCLUDED.times_per_month, minutes_each = EXCLUDED.minutes_each, eur_year = EXCLUDED.eur_year,
  comment = EXCLUDED.comment, updated_at = now()`),
      ],
    },
  };
}

/**
 * (Rilascio 5, §6.2) La bozza del passo «Lo use case» (`{ step: 1, confirm, note }`) o del passo
 * dell'impatto: (rilascio 5.1) con un modello del valore una voce alla volta (`{ step: 2, benefit }`,
 * `benefitStatements`), senza i due numeri del tempo (`{ step: 2, teamSeen: null, estimate: null,
 * timesPerMonth, minutesEach }`).
 * - Il passo 1 scrive solo la conferma e la nota: non legge mai la stima, così un cambio del team non lo
 *   respinge. La nota passa dai controlli delle risposte (dati sanitari rifiutati, il resto avvisi).
 * - Il passo 2 legge il modello di adesso: una forma che non è più la sua (le righe per beneficio senza
 *   voci, una cifra cambiata) non scrive niente e risponde `stima_cambiata`; i due numeri o la stima del
 *   tempo con un modello (una pagina di prima del deploy) rispondono `link_non_valido`, che la ricarica;
 *   altrimenti un solo batch scrive la risposta, così un cambio dell'istantanea toglie sempre quella di prima.
 */
export async function saveReferentCheck(link: ReferentLink, body: unknown, now: Date): Promise<PublicOutcome<CheckResult>> {
  const wait = linkPrivacyWait(link);
  if (wait) return pfail(wait);
  if (!writable(link, now)) return notAvailable();
  const step = field(body, "step");
  if (step !== 1 && step !== 2) return pfail("dati_non_validi", "Dati non validi.");
  const executor = await getAppUcExecutor();
  const facts = await readRequestFacts(executor, link);
  if (!facts || facts.status !== "inviata" || !facts.check) return notAvailable();
  if (facts.check.submittedAt) return pfail("gia_inviata");
  let warnings: Issue[] = [];
  let statements: UcStatement[];
  if (step === 1) {
    const confirm = field(body, "confirm");
    const rawNote = field(body, "note");
    if ((confirm !== null && confirm !== "si" && confirm !== "correggi") || (rawNote !== null && rawNote !== undefined && typeof rawNote !== "string")) {
      return pfail("dati_non_validi", "Dati non validi.");
    }
    let note: string | null = typeof rawNote === "string" ? rawNote.replace(/\r\n?/g, "\n").trim() : null;
    if (!note || confirm !== "correggi") note = null;
    if (note && note.length > REFERENT_CHECK_LIMITS.noteMax) return pfail("nota_troppo_lunga");
    if (note) {
      const check = checkDraftText(note);
      if (!check.ok) return pfail(check.issues[0]?.code ?? "risposte_da_correggere", check.issues[0]?.message, check.issues);
      warnings = check.warnings;
    }
    statements = [checkUpdateSql(link, ucSql`confirm = ${cast(confirm, "text")}, confirm_note = ${cast(note, "text")}`)];
  } else if (field(body, "benefit") !== undefined) {
    const built = benefitStatements(link, facts, field(body, "benefit"));
    if (!built.ok) return built;
    statements = built.value.statements;
    warnings = built.value.warnings;
  } else {
    const seen = teamSeenOf(field(body, "teamSeen"));
    const estimate = field(body, "estimate");
    if (!seen.ok || (estimate !== null && estimate !== undefined && estimate !== "si" && estimate !== "meno" && estimate !== "piu")) return pfail("dati_non_validi", "Dati non validi.");
    const times = referentNumber(field(body, "timesPerMonth"), REFERENT_NUMBER_MAX.timesPerMonth);
    const minutes = referentNumber(field(body, "minutesEach"), REFERENT_NUMBER_MAX.minutesEach);
    if (!times.ok || !minutes.ok) return pfail("numero_non_valido");
    // (Rilascio 5.1) Con un modello del valore il passo è per beneficio. Una pagina di prima (la stima del
    // tempo sulla voce «ore», o i due numeri: il rilascio 5 aperto prima del deploy, senza Skew Protection)
    // con `stima_cambiata` rileggerebbe solo la vista e mostrerebbe di nuovo i due numeri, all'infinito:
    // `link_non_valido` è l'unico codice per cui quella pagina (e questa) si ricarica intera, e arriva alle
    // righe per beneficio. Niente di scritto, il link resta valido. Senza modello non c'è una stima del team.
    if (impactRowsOf(facts.valueModel) !== null || seen.value !== null) return pfail("link_non_valido");
    const choice = estimate === undefined ? null : estimate;
    if (choice !== null) return pfail("dati_non_validi", "Dati non validi.");
    statements = [
      checkUpdateSql(
        link,
        ucSql`benefits = false, team_component_key = NULL, team_volume_year = NULL, team_minutes = NULL,
  estimate = NULL, times_per_month = ${cast(times.value, "numeric")}, minutes_each = ${cast(minutes.value, "numeric")}`,
      ),
      // Le righe per beneficio di prima (un modello che il team ha tolto) non valgono più.
      toStatement(ucSql`DELETE FROM use_case_referent_check_benefits b USING use_case_referent_checks c
WHERE b.request_id = c.request_id AND c.request_id = ${cast(link.requestId, "uuid")} AND c.workspace_id = ${cast(link.workspaceId, "uuid")} AND c.submitted_at IS NULL`),
    ];
  }
  const run = await referentBatch(executor, statements);
  if (!run.ok) return pfail(run.error, run.message);
  const savedAt = rowDate(run.rows[0]?.[0]?.updated_at);
  if (!savedAt) return notAvailable();
  return { ok: true, value: { savedAt: savedAt.toISOString(), warnings } };
}

// (Rilascio 5, §3.6) Le chiusure e gli stati dopo l'invio sono puri (`referent/submit.ts`): un file da compilare del
// team non chiude mai una domanda, la chiude il file ricaricato dal referente.
type Target = SubmitTarget;
const closureOf = submitClosureOf;

/**
 * L'invio (§3.8; rilascio 5 §6.2): tutto in un batch, oppure niente; e (D17) solo quando ogni domanda
 * aperta è chiusa, la conferma data e la stima completa. Altrimenti `domande_aperte` con una voce per
 * domanda che manca; una domanda aggiunta dal team mentre la pagina era aperta (`shown` non la ha) dà
 * `domande_nuove` e la pagina si rilegge.
 */
export async function submitReferentAnswers(link: ReferentLink, body: unknown, now: Date): Promise<PublicOutcome<SubmitResult>> {
  const wait = linkPrivacyWait(link);
  if (wait) return pfail(wait);
  if (!writable(link, now)) return notAvailable();
  const idsOf = (raw: unknown): string[] | null | "x" => {
    if (raw === undefined || raw === null) return null;
    if (!Array.isArray(raw) || raw.length > REFERENT_LIMITS.questionsPerRequest || !raw.every(isUuid)) return "x";
    return [...new Set(raw.map((x) => (x as string).toLowerCase()))];
  };
  const wanted = idsOf(field(body, "needIds"));
  const shown = idsOf(field(body, "shown"));
  if (wanted === "x" || shown === "x") return pfail("dati_non_validi", "Dati non validi.");
  const executor = await getAppUcExecutor();
  const facts = await readRequestFacts(executor, link);
  if (!facts || facts.status !== "inviata") return notAvailable();
  const factsWait = privacyWaitOf(facts);
  if (factsWait) return pfail(factsWait);

  const openItems = facts.items.filter((i) => i.open);
  const openIds = new Set(openItems.map((i) => i.needId));
  const pending = (needId: string) => facts.files.filter((f) => f.needId === needId && !f.submitted && liveFile(f, now));
  const usable = (needId: string) => pending(needId).filter((f) => f.scanStatus === "pulito" || f.scanStatus === "in_revisione");
  const draftOf = (needId: string) => facts.answers.find((a) => a.needId === needId && a.status === "bozza") ?? null;
  // `needIds` del rilascio 4: solo domande ancora aperte (le altre non sono più per il referente).
  if (wanted && wanted.some((id) => !openIds.has(id))) return notAvailable();
  // Una domanda aperta che la pagina non mostrava: aggiunta dal team intanto.
  if (shown) {
    const fresh = openItems.filter((i) => !shown.includes(i.needId));
    if (fresh.length) return pfail("domande_nuove", undefined, fresh.map((i) => ({ code: "domande_nuove", message: MSG.domande_nuove, field: i.needId })));
  }

  const issues: Issue[] = [];
  const missing: Issue[] = [];
  const ready: Target[] = [];
  for (const item of openItems) {
    const needId = item.needId;
    const draft = draftOf(needId);
    const files = usable(needId);
    const closure = closureOf(item, draft, files.length);
    if (closure === "non_so" && files.length > 0) return pfail("non_so_con_file");
    if (closure === null) {
      missing.push({ code: "domanda_aperta", message: item.fileRequired ? MSG.domanda_aperta_file : MSG.domanda_aperta, field: needId });
      continue;
    }
    if (pending(needId).some((f) => f.scanStatus === "in_quarantena")) return pfail("file_in_controllo");
    const text = closure === "testo" || (closure === "file" && !item.fileRequired && draft?.body?.trim()) ? (draft?.body ?? null) : null;
    for (const [value, where] of [[text, needId], [closure !== "testo" ? (draft?.comment ?? null) : null, `${needId}.commento`]] as const) {
      if (!value) continue;
      const check = checkSubmitText(value, where);
      if (!check.ok) issues.push(...check.issues);
    }
    ready.push({ needId, dontKnow: closure === "non_so", alreadyAttached: closure === "allegato", hasDraft: draft !== null, hasText: text !== null, documents: files.length });
  }
  // (Rilascio 5, §6.2 punto 2) La conferma e la stima, quando la richiesta è al referente: la conferma
  // data (con «Correggi», una nota), il passo dell'impatto completo per la sua istantanea. Mai un confronto
  // con la cifra di adesso: un cambio dopo la risposta lo vede il team sulla scheda.
  // (Rilascio 5.1) Con un modello del valore: ogni voce di adesso ha la sua risposta, dello stesso tipo
  // (una voce aggiunta dal team intanto riporta al passo); le risposte di voci tolte dal team si cancellano.
  const check = facts.check && !facts.check.submittedAt ? facts.check : null;
  const rows = check ? impactRowsOf(facts.valueModel) : null;
  let differs = false;
  let goneKeys: string[] = [];
  if (check) {
    const note = check.note?.trim() ?? "";
    if (!check.confirm || (check.confirm === "correggi" && note.length < 2)) return pfail("conferma_mancante");
    if (check.confirm === "correggi") {
      const text = checkSubmitText(note, "conferma");
      if (!text.ok) issues.push(...text.issues);
    }
    if (rows) {
      // Le voci senza una risposta del loro tipo (una voce aggiunta o cambiata dal team intanto, una risposta
      // tolta da un'altra finestra): tutte, nei campi `beneficio.<chiave>`, così la pagina rilegge e le evidenzia.
      const stored = new Map((check.benefits ? check.benefitRows : []).map((b) => [b.key, b]));
      const unanswered = rows.filter((row) => {
        const b = stored.get(row.key);
        return !b || b.team.kind !== row.team.kind || !storedBenefitAnswered(b);
      });
      if (unanswered.length) return pfail("stima_mancante", undefined, unanswered.map((row) => ({ code: "stima_mancante", message: MSG.stima_mancante, field: `beneficio.${row.key}` })));
      for (const row of rows) {
        const b = stored.get(row.key)!;
        // «Non so» su una cifra aspetta il team sulla scheda, ma non è una stima diversa (nessuna riga «stima diversa» nella Storia).
        if (benefitDiffers(b)) differs = true;
        if (b.comment) {
          const text = checkSubmitText(b.comment, `beneficio.${row.key}`);
          if (!text.ok) issues.push(...text.issues);
        }
      }
      goneKeys = check.benefitRows.map((b) => b.key).filter((key) => !rows.some((r) => r.key === key));
    } else {
      const complete = !check.benefits && (check.team ? check.estimate !== null : check.timesPerMonth !== null && check.minutesEach !== null);
      if (!complete) return pfail("stima_mancante");
      differs = check.estimate !== "si";
    }
  }
  if (missing.length > 0) return pfail("domande_aperte", missing.length === 1 ? MSG.domande_aperte_una : MSG.domande_aperte, missing);
  if (issues.length > 0) return pfail("risposte_da_correggere", undefined, issues);
  if (ready.length === 0 && !check) return pfail("nessuna_risposta");

  // (Parte 3) Chi risponde, se è anche una persona di Unbundle: non riceve la notifica né l'avviso di
  // quello che ha fatto lui. Si rilegge adesso (ruolo e account di questo momento); la Storia resta «Referente».
  const actorUserId = (await readReferentPerson(executor, link.workspaceId, link.contactId)).userId;
  // (Rilascio 9b) Le risposte con un testo diventano una fonte di «Contesto», solo con l'informativa che lo dice: la
  // legge la notte, o Lateral Space aprendo «Contesto». Vuoto se non serve: mai un errore in più per il referente.
  const contextStatements = ready.length > 0 ? await referentSourceStatements({ workspaceId: link.workspaceId, requestId: link.requestId }) : [];
  const ws = cast(link.workspaceId, "uuid");
  const req = cast(link.requestId, "uuid");
  const all = ready.map((t) => t.needId);
  const { inVerifica: answerIds, mancante: unknownIds } = submitTransitionsOf(ready);
  // (Rilascio 5) Un testo che non chiude la domanda (con un file su «Serve un file») non parte; il
  // commento parte solo con una chiusura senza testo.
  const textless = ready.filter((t) => !t.hasText && t.hasDraft).map((t) => t.needId);
  const commentless = ready.filter((t) => t.hasText && t.hasDraft).map((t) => t.needId);
  const drafted = ready.filter((t) => t.hasDraft).map((t) => t.needId);
  const fileOnly = ready.filter((t) => !t.hasDraft).map((t) => t.needId);
  // Le risposte con un testo; una domanda con solo file conta tra i documenti, mai due volte.
  // (Rilascio 5, §13) La conferma inviata conta come una risposta: la campanella e l'avviso partono
  // anche quando il referente ha detto solo «Sì» e «Sì».
  const answers = ready.filter((t) => t.hasText || t.alreadyAttached).length + (check ? 1 : 0);
  const unknowns = unknownIds.length;
  // (Rilascio 8.3b) Una misura del mese ancora da rispondere tiene aperta la richiesta, come una domanda.
  const openMeasures = (await measureStoreReady(executor)) ? ucSql` + ${openMeasuresCountSql("r")}` : raw("");
  const documents = ready.reduce((n, t) => n + t.documents, 0);
  const completedFilter = ucSql`r.id = ${req} AND r.workspace_id = ${ws} AND r.status = 'completata' AND r.completed_at = now()`;

  // Prima la riga della richiesta, come revoca e scadenza: le due transazioni si mettono in fila.
  const statements: UcStatement[] = [lockRequestSql(link.workspaceId, link.requestId)];
  if (drafted.length) {
    statements.push(
      toStatement(ucSql`WITH upd AS (
  UPDATE use_case_need_answers SET status = 'inviata', submitted_at = now(), updated_at = now(),
    body = CASE WHEN need_id = ANY(${cast(textless, "uuid[]")}) THEN NULL ELSE body END,
    comment = CASE WHEN need_id = ANY(${cast(commentless, "uuid[]")}) THEN NULL ELSE comment END
  WHERE request_id = ${req} AND workspace_id = ${ws} AND need_id = ANY(${cast(drafted, "uuid[]")}) AND status = 'bozza'
  RETURNING id
)
${casTail("upd", drafted.length, "conflitto")}`),
    );
  }
  if (fileOnly.length) {
    statements.push(
      toStatement(ucSql`WITH ins AS (
  INSERT INTO use_case_need_answers (workspace_id, use_case_id, need_id, request_id, source, body, dont_know, status, submitted_at)
  SELECT n.workspace_id, l.use_case_id, n.id, ${req}, 'referente', NULL, false, 'inviata', now()
  FROM use_case_needs n JOIN use_case_need_links l ON l.need_id = n.id
  WHERE n.id = ANY(${cast(fileOnly, "uuid[]")}) AND n.workspace_id = ${ws} AND l.use_case_id = ${cast(link.useCaseId, "uuid")} AND n.archived_at IS NULL AND n.type = 'requisito'
  RETURNING id
)
${casTail("ins", fileOnly.length, "domanda_non_disponibile")}`),
    );
  }
  if (all.length) {
    statements.push(
      toStatement(ucSql`WITH upd AS (
  UPDATE use_case_referent_request_items i
  SET state = CASE WHEN i.need_id = ANY(${cast(unknownIds, "uuid[]")}) THEN 'non_so' ELSE 'risposta' END, answered_at = now()
  FROM use_case_referent_requests r
  WHERE r.id = i.request_id AND i.request_id = ${req} AND r.workspace_id = ${ws} AND r.status = 'inviata' AND r.expires_at > now()
    AND i.need_id = ANY(${cast(all, "uuid[]")}) AND ${openItemSql("i", "r")}
  RETURNING i.need_id
)
${casTail("upd", all.length, "conflitto")}`),
      toStatement(ucSql`UPDATE use_case_need_files SET submitted_at = now()
WHERE request_id = ${req} AND workspace_id = ${ws} AND need_id = ANY(${cast(all, "uuid[]")})
  AND deleted_at IS NULL AND submitted_at IS NULL AND scan_status IN ('pulito', 'in_revisione')`),
    );
  }
  if (check && goneKeys.length) {
    // (Rilascio 5.1) Le risposte su voci che il team ha tolto: non vanno al team.
    statements.push(
      toStatement(ucSql`DELETE FROM use_case_referent_check_benefits WHERE request_id = ${req} AND workspace_id = ${ws} AND component_key = ANY(${cast(goneKeys, "text[]")})`),
    );
  }
  if (check) {
    // La conferma e la stima inviate, prima del completamento (che conta ancora la conferma da inviare).
    statements.push(
      toStatement(ucSql`WITH upd AS (
  UPDATE use_case_referent_checks SET submitted_at = now(), updated_at = now()
  WHERE request_id = ${req} AND workspace_id = ${ws} AND submitted_at IS NULL
  RETURNING request_id
)
${casTail("upd", 1, "conflitto")}`),
    );
  }
  if (answerIds.length) statements.push(needTransitionSql({ workspaceId: link.workspaceId, needIds: answerIds, from: ["chiesta"], to: "in_verifica", actor: REFERENT_ACTOR }));
  if (unknownIds.length) statements.push(needTransitionSql({ workspaceId: link.workspaceId, needIds: unknownIds, from: ["chiesta"], to: "mancante", actor: REFERENT_ACTOR }));
  if (check) {
    statements.push(referentEventSql({ workspaceId: link.workspaceId, useCaseId: link.useCaseId, code: check.confirm === "correggi" ? "correzione" : "conferma", actor: REFERENT_ACTOR }));
    // (Rilascio 5.1) Una sola riga per l'invio, anche con più voci diverse da quelle del team.
    if (differs) statements.push(referentEventSql({ workspaceId: link.workspaceId, useCaseId: link.useCaseId, code: "stima_diversa", actor: REFERENT_ACTOR }));
  }
  statements.push(
    referentEventSql({ workspaceId: link.workspaceId, useCaseId: link.useCaseId, code: "risposte", actor: REFERENT_ACTOR }),
    toStatement(ucSql`UPDATE use_case_referent_requests r SET status = 'completata', completed_at = now(), version = version + 1
WHERE r.id = ${req} AND r.workspace_id = ${ws} AND r.status = 'inviata' AND (${openItemsCountSql("r")}${openMeasures}) = 0`),
    ...cancelQueuedForRequestsStatements({ workspaceId: link.workspaceId, filter: completedFilter, reason: "completata" }),
    ...draftsCleanupStatements({ workspaceId: link.workspaceId, filter: completedFilter }),
    referentEventsForRequestsSql({ filter: completedFilter, code: "completata", actor: REFERENT_ACTOR }),
    toStatement(ucSql`INSERT INTO use_case_referent_emails (workspace_id, contact_id, request_id, template, dedupe_key, due_at, scheduled_at)
SELECT r.workspace_id, r.contact_id, r.id, 'conferma', ${cast(`conf:${link.requestId}:${romeDate(now)}`, "text")}, now(), now()
FROM use_case_referent_requests r WHERE r.id = ${req} AND r.workspace_id = ${ws}
ON CONFLICT (dedupe_key) DO NOTHING`),
    notifyReviewersSql({ workspaceId: link.workspaceId, useCaseId: link.useCaseId, kind: "risposte", answers, unknowns, documents, actorUserId }),
    queueRequesterAlertSql({
      workspaceId: link.workspaceId,
      target: { requestId: link.requestId },
      answers,
      unknowns,
      documents,
      followUp: null,
      actorUserId,
      immediate: true,
      schedule: alertSchedule(now),
      now,
    }),
    // (Rilascio 6, decisione 2) L'aiuto dell'AI guarda le risposte con un testo, le voci con una risposta
    // diversa o un commento e la correzione dello use case: dopo, mai qui dentro (le righe «da_fare»).
    ...[
      suggestionQueueSql({
        workspaceId: link.workspaceId,
        requestId: link.requestId,
        anchors: [
          ...ready.filter((t) => t.hasText).map((t) => ({ anchor: "domanda" as const, needId: t.needId, componentKey: null })),
          ...(check && rows
            ? check.benefitRows
                .filter((b) => rows.some((r) => r.key === b.key) && (b.answer === "meno" || b.answer === "piu" || b.answer === "no" || b.answer === "non_so" || Boolean(b.comment?.trim())))
                .map((b) => ({ anchor: "beneficio" as const, needId: null, componentKey: b.key }))
            : []),
          ...(check?.confirm === "correggi" ? [{ anchor: "generale" as const, needId: null, componentKey: null }] : []),
        ],
        env: process.env,
      }),
    ].filter((x): x is UcStatement => x !== null),
    // (Rilascio 9b) Dopo le risposte inviate: la fonte le vede.
    ...contextStatements,
    // Le risposte del referente non chiudono mai un'esigenza («Da verificare», «Manca il dato»): niente
    // «Pronto da avviare» da controllare qui (`readiness: null`), solo «Informazioni complete».
    ...cardSyncStatements({ workspaceId: link.workspaceId, useCaseIds: [link.useCaseId], actorUserId, readiness: null }),
    toStatement(ucSql`SELECT r.status, (${openItemsCountSql("r")}${openMeasures}) AS open_items FROM use_case_referent_requests r WHERE r.id = ${req} AND r.workspace_id = ${ws}`),
  );
  const run = await referentBatch(executor, statements);
  if (!run.ok) {
    if (run.error === "conflitto" || run.error === "domanda_non_disponibile") return notAvailable();
    return pfail(run.error, run.message);
  }
  const last = run.rows[run.rows.length - 1]?.[0];
  const open = rowNumber(last?.open_items) ?? 0;
  return { ok: true, value: { submitted: ready.length + (check ? 1 : 0), open, state: rowString(last?.status) === "completata" || open === 0 ? "completata" : "aperta" } };
}

// ─── (Rilascio 8.3b) La misura del mese ─────────────────────────────

/**
 * `POST /api/rispondi/[token]/misura` (`RispondiMisuraBody`): la risposta sulla misura del mese di un beneficio, «Sì», «Di
 * meno», «Di più» (con i numeri), «Non so» o la cifra in euro. Una per beneficio; si cambia finché la richiesta è attiva
 * (l'ultima vale). Con l'informativa letta, come ogni scrittura. Gli errori: `dati_non_validi` con il campo, `misura_chiusa`
 * (la richiesta non è più attiva, o la misura è passata senza risposta). La campanella `misura` è nella stessa transazione;
 * nessuna e-mail.
 */
export async function saveReferentMeasure(link: ReferentLink, body: unknown, now: Date): Promise<PublicOutcome<RispondiMisuraValue>> {
  const wait = linkPrivacyWait(link);
  if (wait) return pfail(wait);
  const parsed = parseMeasureAnswer(body);
  if (!parsed.ok) return pfail("dati_non_validi", parsed.message, [{ code: "dati_non_validi", message: parsed.message, field: parsed.field }]);
  const executor = await getAppUcExecutor();
  const saved = await saveMeasureAnswer(executor, link, parsed.value, now);
  if (saved.ok) return { ok: true, value: saved.value };
  if (saved.code === "dati_non_validi") return pfail("dati_non_validi", saved.message, saved.field ? [{ code: "dati_non_validi", message: saved.message, field: saved.field }] : undefined);
  return pfail(saved.code, saved.message);
}

// ─── File del referente ──────────────────────────────────────────────

export async function uploadReferentFileServer(
  link: ReferentLink,
  input: { needId: string; fileName: string; declaration: boolean; bytes: Uint8Array },
  env: Env,
): Promise<Result<ReferentUploadResult>> {
  return referentUploadServer(link, input, env);
}

export async function beginReferentClientUpload(link: ReferentLink, body: unknown, env: Env): Promise<Result<ReferentClientTicket>> {
  return referentBeginClient(link, body, env);
}

export async function completeReferentClientUpload(link: ReferentLink, body: unknown, env: Env): Promise<Result<ReferentUploadResult>> {
  return referentCompleteClient(link, body, env);
}

interface OwnFile {
  id: string;
  submitted: boolean;
  personalWarning: boolean;
  blobPath: string | null;
  quarantinePath: string | null;
}

async function ownFile(executor: UcExecutor, link: ReferentLink, fileId: unknown): Promise<OwnFile | null> {
  if (!isUuid(fileId)) return null;
  const [[row]] = await executor.batch([
    toStatement(ucSql`SELECT id, submitted_at, personal_warning, blob_path, quarantine_path FROM use_case_need_files
WHERE id = ${cast(fileId.toLowerCase(), "uuid")} AND request_id = ${cast(link.requestId, "uuid")} AND workspace_id = ${cast(link.workspaceId, "uuid")}
  AND source = 'referente' AND deleted_at IS NULL`),
  ]);
  if (!row) return null;
  return {
    id: String(row.id).toLowerCase(),
    submitted: rowDate(row.submitted_at) !== null,
    personalWarning: rowBool(row.personal_warning),
    blobPath: rowString(row.blob_path),
    quarantinePath: rowString(row.quarantine_path),
  };
}

export async function removeReferentFile(link: ReferentLink, body: unknown, env: Env): Promise<PublicOutcome<{ removed: true }>> {
  const wait = linkPrivacyWait(link);
  if (wait) return pfail(wait);
  const executor = await getAppUcExecutor();
  const file = await ownFile(executor, link, field(body, "fileId"));
  if (!file) return pfail("file_non_trovato");
  if (file.submitted) return pfail("file_gia_inviato");
  const [rows] = await executor.batch([
    toStatement(ucSql`UPDATE use_case_need_files SET deleted_at = now(), deleted_reason = 'referente'
WHERE id = ${cast(file.id, "uuid")} AND request_id = ${cast(link.requestId, "uuid")} AND deleted_at IS NULL AND submitted_at IS NULL RETURNING id`),
  ]);
  if (rows.length !== 1) return pfail("file_gia_inviato");
  afterResponse(async () => {
    try {
      await deleteFileObjects([{ id: file.id, blobPath: file.blobPath, quarantinePath: file.quarantinePath }], env);
    } catch (error) {
      logReferentPublicError("file_tolto", error);
    }
  });
  return { ok: true, value: { removed: true } };
}

/**
 * «Servono, lo lascio» del rilascio 5: (rilascio 5.1) la pagina non lo chiede più e l'invio non lo
 * aspetta. Resta per una pagina aperta prima del rilascio, che lo chiede ancora prima di inviare.
 */
export async function confirmReferentFile(link: ReferentLink, body: unknown): Promise<PublicOutcome<{ confirmed: true }>> {
  const wait = linkPrivacyWait(link);
  if (wait) return pfail(wait);
  const executor = await getAppUcExecutor();
  const file = await ownFile(executor, link, field(body, "fileId"));
  if (!file || file.submitted || !file.personalWarning) return pfail("file_non_trovato");
  const [rows] = await executor.batch([
    toStatement(ucSql`UPDATE use_case_need_files SET warning_confirmed_at = coalesce(warning_confirmed_at, now())
WHERE id = ${cast(file.id, "uuid")} AND request_id = ${cast(link.requestId, "uuid")} AND deleted_at IS NULL AND submitted_at IS NULL AND personal_warning RETURNING id`),
  ]);
  if (rows.length !== 1) return pfail("file_non_trovato");
  return { ok: true, value: { confirmed: true } };
}

// ─── File da compilare ───────────────────────────────────────────────

export type { TemplateDownload } from "@/lib/db/queries/use-case-template-files";

/**
 * («File da compilare») `GET …/da-compilare?file=<id>`: il file, solo se la pagina di questo link lo offre adesso
 * (`templateDownloadAllowed`: legato a una domanda aperta o già inviata della richiesta, pulito) e con l'informativa
 * letta; null in ogni altro caso, e la rotta risponde con lo stesso 404 del link non valido. `record`: una GET (mai una
 * HEAD) scrive il primo download di questa versione per questa richiesta nella Storia.
 */
export async function openReferentTemplateDownload(link: ReferentLink, fileId: unknown, o: { env: Env; now: Date; record: boolean }): Promise<TemplateDownload | null> {
  // Il link arriva da `resolveReferentToken` (`access: "ok"`): scaduto, revocato o non valido non arriva qui.
  if (!link.privacyAccepted || !isUuid(fileId)) return null;
  if (!(await templateFilesStoreReady())) return null;
  const view = await loadReferentAskView(link, { env: o.env, now: o.now });
  if (!templateDownloadDecision({ access: "ok", privacyAccepted: link.privacyAccepted, view, fileId })) return null;
  return openLinkTemplateDownload(link, fileId.toLowerCase(), { env: o.env, record: o.record });
}

// ─── Limiti, invio dopo la risposta, codici HTTP ─────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Il secchio del link del referente per il tipo di chiamata (`ucq:<token>:<tipo>`). */
export function referentRateRule(tokenId: string, kind: RateLimitKind): RateLimitRule {
  if (!UUID.test(tokenId)) throw new Error("Link non valido");
  const spec = RATE_LIMITS[kind];
  return { bucket: `ucq:${tokenId.toLowerCase()}:${kind}`, unit: spec.unit, limit: spec.limit };
}

/**
 * Dopo la risposta: le email in coda di questa richiesta (al massimo 5), poi l'avviso a chi ha
 * chiesto (al massimo 3). Gli errori finiscono nel log con un codice.
 */
export function scheduleReferentDispatch(requestId: string): void {
  if (!isUuid(requestId)) return;
  afterResponse(async () => {
    try {
      await dispatchReferentEmails({ requestId, limit: 5 });
    } catch (error) {
      logReferentPublicError("invio_dopo_risposta", error);
    }
    try {
      const executor = await getAppUcExecutor();
      const [[row]] = await executor.batch([toStatement(ucSql`SELECT requested_by_user_id FROM use_case_referent_requests WHERE id = ${cast(requestId, "uuid")}`)]);
      const userId = rowString(row?.requested_by_user_id);
      if (userId) await dispatchRequesterAlerts({ recipientUserId: userId, limit: 3 });
    } catch (error) {
      logReferentPublicError("avviso_dopo_risposta", error);
    }
    // (Rilascio 6, decisione 2) Le proposte dell'AI per le risposte appena arrivate: mai un errore per il referente.
    await processReferentSuggestions({ requestId, limit: 10 });
  });
}

/** I codici HTTP della pagina pubblica (§4.3); gli altri da `publicStatusFor`/`uploadStatusFor`. */
export const REFERENT_PUBLIC_STATUS: Readonly<Record<string, number>> = Object.freeze({
  link_non_valido: 404,
  informativa_da_leggere: 409,
  // (Rilascio 9b) L'informativa letta in una versione vecchia: niente si salva, come per `informativa_da_leggere`, ma con
  // un codice che la pagina aperta da prima del rilascio (49414cc9) non tratta come una domanda da rileggere: tiene il
  // testo scritto, mostra il messaggio («ricarica la pagina») o «Non salvato: riprova», e riprova. Come per `/r`, un 503.
  informativa_aggiornata: 503,
  informativa_cambiata: 409,
  domanda_non_disponibile: 404,
  gia_inviata: 409,
  // (Rilascio 5) Le domande ancora da chiudere, o domande nuove del team.
  domande_aperte: 422,
  domande_nuove: 409,
  risposte_da_correggere: 422,
  nessuna_risposta: 409,
  risposta_vuota: 422,
  non_so_con_file: 409,
  file_in_controllo: 409,
  troppi_file: 409,
  file_gia_inviato: 409,
  file_non_trovato: 404,
  testo_troppo_lungo: 422,
  modalita_non_disponibile: 409,
  // (Rilascio 5) La conferma e la stima.
  conferma_mancante: 422,
  stima_mancante: 422,
  stima_cambiata: 409,
  numero_non_valido: 422,
  nota_troppo_lunga: 422,
  // (Rilascio 8.3b) La misura del mese: i dati con il campo (400, come `dati_non_validi` di sempre) e la misura chiusa.
  misura_chiusa: 409,
});
