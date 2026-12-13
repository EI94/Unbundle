/**
 * «Chiedi al referente»: le proiezioni pure verso la pagina pubblica e verso il pannello dei
 * revisori, e le righe già scritte (SPEC §2.1 `view.ts`, §8).
 *
 * Art. 15.4 (eccezione approvata dal titolare il 27/10/2026, da riportare in docs/use-case/DESIGN.md):
 * nel capitolo «Cosa serve» di una scheda i revisori vedono a chi è stata chiesta un'esigenza e le
 * date («Chiesta a … il …», «Risposta ricevuta il …», «Promemoria inviato il …») e chi ha scritto
 * ogni risposta. Solo lì, solo per quella scheda: mai sommato tra schede o persone, mai ordinato o
 * filtrato per persona, mai trasformato in durate o ritardi. Lo stato «In corso» non esiste: chi
 * ha aperto il link non si vede. («File da compilare», richiesta del titolare del 17/11/2026) Un'eccezione sola: la
 * Storia dice «file da compilare scaricato dal referente» al primo download di ogni versione per ogni richiesta, senza
 * nome, mai in queste viste. Per questo i tipi di ingresso di queste funzioni non hanno
 * l'accettazione dell'informativa né differenze tra date.
 *
 * `toPublicView` è un elenco chiuso (`PUBLIC_VIEW_KEYS`): copia solo i campi del contratto, mai
 * dettaglio, responsabile o stato delle esigenze, mai dati di chi ha proposto, punteggi o note.
 *
 * Modulo puro.
 */
import { parseCivilDate, romeDate } from "../../uc/calendar.ts";
import { formatLongDayIt } from "../../uc/views/format.ts";
import type { ReferentItemState, ReferentRequestStatus } from "../../db/use-case-hub-referents-ddl.ts";
import {
  templateFileHref,
  type NeedTemplateView,
  type ReferentAskView,
  type ReferentCheckView,
  type ReferentFileView,
  type ReferentMeasureView,
  type ReferentQuestionView,
  type ReferentTemplateView,
  type ReferentThreadView,
} from "./contract.ts";
import { REFERENT_PRIVACY_NOTICE, REFERENT_REQUEST_WORD, REFERENT_UI_TEXT, fillText, privacyNoticeView } from "./labels.ts";
import { formatFileSize } from "./upload-transport.ts";
import { nextReminderOn } from "./schedule.ts";
import { privacyAccepted, reviewerStatus } from "./state.ts";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function civilOf(at: Date | string): string | null {
  if (typeof at === "string" && ISO_DATE.test(at)) return at;
  const d = at instanceof Date ? at : new Date(at);
  return Number.isNaN(d.getTime()) ? null : romeDate(d);
}

/** «27/10», oppure «27/10/2025» in un altro anno (a Roma). */
export function referentDateLabel(at: Date | string, today: string): string {
  const civil = civilOf(at);
  if (!civil) return "";
  const { year, month, day } = parseCivilDate(civil);
  const base = `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}`;
  return today.slice(0, 4) === String(year) ? base : `${base}/${year}`;
}

/** «m•••@rondine.it»: la prima lettera, poi •••, poi @dominio; null senza email. */
export function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const clean = email.trim().toLowerCase();
  const at = clean.lastIndexOf("@");
  if (at < 1 || at === clean.length - 1) return null;
  return `${clean[0]}•••${clean.slice(at)}`;
}

/**
 * (Rilascio 4, §11) La parola di una richiesta, una sola, calcolata qui per tutti: «In attesa» (viva),
 * «Nessuna risposta» (viva dopo i due promemoria con domande aperte, oppure scaduta con domande
 * aperte), «Risposte ricevute» (completata), «Chiusa» (scaduta senza domande aperte, o revocata).
 * `status` è quello dei revisori (`reviewerStatus`: oltre la scadenza è già «scaduta»).
 */
export function requestWordOf(r: { status: ReferentRequestStatus; silent: boolean; openItems: number }): string {
  const w = REFERENT_REQUEST_WORD;
  if (r.status === "inviata") return r.silent ? w.silent : w.waiting;
  if (r.status === "completata") return w.answered;
  if (r.status === "scaduta" && r.openItems > 0) return w.silent;
  return w.closed;
}

/** Le colonne di una richiesta per le sue righe. Nessun campo dell'informativa, nessuna differenza tra date. */
export interface RequestRowForView {
  status: ReferentRequestStatus;
  createdAt: Date;
  sentAt: Date | null;
  expiresAt: Date;
  lastEmailAt: Date | null;
  lastReminderAt: Date | null;
  reminderCount: number;
  completedAt: Date | null;
  expiredAt: Date | null;
  revokedAt: Date | null;
  openItems: number;
  /** (Rilascio 6) L'ultima riapertura: il prossimo promemoria conta da lì. */
  remindFrom?: Date | null;
}

/** «Inviata il 27/10 · scade il 26/11», i promemoria, il prossimo promemoria, la fine. */
export function requestLines(r: RequestRowForView, today: string, now: Date): string[] {
  const t = REFERENT_UI_TEXT.requestLines;
  const out: string[] = [];
  const d = (at: Date | string) => referentDateLabel(at, today);
  if (r.sentAt) out.push(fillText(t.sent, { data: d(r.sentAt), scadenza: d(r.expiresAt) }));
  if (r.lastReminderAt) out.push(fillText(r.reminderCount >= 2 ? t.lastReminder : t.reminded, { data: d(r.lastReminderAt) }));
  const status = reviewerStatus(r, now);
  if (status === "inviata") {
    const next = nextReminderOn(
      { status: r.status, sentAt: r.sentAt, expiresAt: r.expiresAt, revokedAt: r.revokedAt, reminderCount: r.reminderCount, lastEmailAt: r.lastEmailAt, openItems: r.openItems, remindFrom: r.remindFrom ?? null },
      now,
    );
    if (next) out.push(fillText(t.nextReminder, { data: d(next) }));
  } else if (status === "completata" && r.completedAt) {
    out.push(fillText(t.completed, { data: d(r.completedAt) }));
  } else if (status === "revocata" && r.revokedAt) {
    out.push(fillText(t.revoked, { data: d(r.revokedAt) }));
  } else if (status === "scaduta") {
    out.push(fillText(t.expired, { data: d(r.expiredAt ?? r.expiresAt) }));
  }
  return out;
}

/** L'ultima richiesta di un'esigenza, per la sua riga. Nessun campo dell'informativa. */
export interface LatestAskForNeed {
  contactName: string;
  /** Lo use case della richiesta (un'esigenza può essere di più schede). */
  useCaseId: string;
  useCaseCode: string | null;
  /** Lo stato come lo vedono i revisori (`reviewerStatus`: oltre la scadenza è già «scaduta»). */
  status: ReferentRequestStatus;
  createdAt: Date;
  sentAt: Date | null;
  expiresAt: Date;
  expiredAt: Date | null;
  revokedAt: Date | null;
  reminderCount: number;
  lastReminderAt: Date | null;
  itemState: ReferentItemState;
  answeredAt: Date | null;
}

/**
 * La riga di un'esigenza: «Chiesta a Mario Rossi il 27/10 · Promemoria inviato il 30/10»,
 * «… · Risposta ricevuta il 2/11», «Link scaduto il 26/11 senza risposta», «Link revocato il …»,
 * «Email non ancora partita»; « (per RD-0004)» quando la richiesta era per un'altra scheda.
 */
export function needReferentLine(latest: LatestAskForNeed | null, today: string, currentUseCaseId: string): string | null {
  if (!latest) return null;
  const t = REFERENT_UI_TEXT.needLine;
  const d = (at: Date) => referentDateLabel(at, today);
  const asked = fillText(t.askedTo, { Nome: latest.contactName, data: d(latest.sentAt ?? latest.createdAt) });
  let line: string;
  if (latest.itemState === "risposta") line = `${asked}${fillText(t.answered, { data: d(latest.answeredAt ?? latest.createdAt) })}`;
  else if (latest.itemState === "non_so") line = `${asked}${fillText(t.dontKnow, { data: d(latest.answeredAt ?? latest.createdAt) })}`;
  else if (latest.status === "revocata") line = fillText(t.revoked, { data: d(latest.revokedAt ?? latest.createdAt) });
  else if (latest.status === "scaduta") line = fillText(t.expired, { data: d(latest.expiredAt ?? latest.expiresAt) });
  else if (latest.status === "inviata" && !latest.sentAt) line = t.notSent;
  else {
    line = asked;
    if (latest.lastReminderAt) line += fillText(latest.reminderCount >= 2 ? t.lastReminder : t.reminded, { data: d(latest.lastReminderAt) });
  }
  if (latest.useCaseId.toLowerCase() !== currentUseCaseId.toLowerCase() && latest.useCaseCode) line += fillText(t.forOther, { CODE: latest.useCaseCode });
  return line;
}

// ─── Pagina pubblica ─────────────────────────────────────────────────

/** Una domanda della richiesta come la legge il server: già con il suo stato e i suoi file. */
export interface PublicItemRow {
  needId: string;
  position: number;
  /** Il testo all'invio (`use_case_referent_request_items.question`). */
  question: string;
  state: ReferentItemState;
  /** `itemIsOpen`. */
  open: boolean;
  /** L'esigenza è ancora collegata e non archiviata. */
  visible: boolean;
  /**
   * (Parte 3) La domanda è ancora «aperta» per il referente ma l'esigenza è già stata data da altri
   * (`itemHandledByTeam`: «Da verificare» o «A posto»): si mostra «gestita».
   */
  handled?: boolean;
  /** (Rilascio 5) «Serve un file». */
  fileRequired?: boolean;
  draft: { body: string | null; dontKnow: boolean; alreadyAttached?: boolean; comment?: string | null; updatedAt: Date } | null;
  answer: { body: string | null; dontKnow: boolean; alreadyAttached?: boolean; comment?: string | null; submittedAt: Date; editedAt?: Date | null } | null;
  files: PublicFileRow[];
  /** («File da compilare») I file da compilare legati all'esigenza, come li legge il server (anche quelli non puliti). */
  templates?: PublicTemplateRow[];
  /** (Rilascio 6) Aggiunta dopo il primo invio («Nuove domande»). */
  followUp?: boolean;
  /** (Rilascio 6) L'informazione non è «A posto» né «Non si applica»: la risposta inviata si può cambiare. */
  editable?: boolean;
}

/** («File da compilare») Un file da compilare legato all'esigenza della domanda, non cancellato. */
export interface PublicTemplateRow {
  id: string;
  fileName: string;
  sizeBytes: number | null;
  scanStatus: "in_quarantena" | "in_revisione" | "pulito" | "rifiutato";
}

export interface PublicFileRow {
  id: string;
  fileName: string;
  sizeBytes: number | null;
  scanStatus: ReferentFileView["status"];
  message: string | null;
  submitted: boolean;
}

export interface PublicRows {
  request: {
    status: ReferentRequestStatus;
    expiresAt: Date;
    privacyAcceptedAt: Date | null;
    privacyNoticeVersion: string | null;
    requesterName: string;
    message: string | null;
  };
  company: string;
  useCase: { code: string | null; title: string };
  items: PublicItemRow[];
  privacyContact: string;
  clientMode: boolean;
  /** (Rilascio 5) La conferma e la stima: solo per una richiesta al referente. */
  check?: ReferentCheckView | null;
  /** (Rilascio 5) Adesso, per sapere se la conferma si può ancora inviare (di default l'orologio). */
  now?: Date;
  /** (Rilascio 6) Il filo con il team, già nella forma della pagina (senza: nessun messaggio, niente da scrivere). */
  thread?: Omit<ReferentThreadView, "followUp"> | null;
  /**
   * (Rilascio 8.3b) La misura del mese della richiesta, già nella forma della pagina (`referentMeasureViews`). Una misura
   * ancora da rispondere che si può dare tiene la pagina aperta, come una domanda; una risposta data conta come inviata.
   * Assente o vuota: la vista resta quella di prima, senza la chiave.
   */
  measures?: ReferentMeasureView[] | null;
}

/** (Rilascio 5.1) Un file della pagina: mai un avviso su nomi, email o telefoni, niente da confermare. */
function fileView(f: PublicFileRow): ReferentFileView {
  return { id: f.id, name: f.fileName, sizeBytes: f.sizeBytes, status: f.scanStatus, message: f.message, submitted: f.submitted };
}

/** (Parte 3) Una domanda a cui ha già pensato il team: solo il titolo, mai quello che hanno scritto gli altri. */
const isHandled = (i: PublicItemRow) => !i.open && i.state === "aperta" && i.visible && i.handled === true;

/**
 * («File da compilare») I file che il referente può scaricare da una domanda: solo quelli puliti (un PDF da
 * controllare, un file in quarantena o rifiutato non arriva mai al referente), una volta ciascuno, nell'ordine letto.
 */
export function offeredTemplates(rows: readonly PublicTemplateRow[] | undefined): ReferentTemplateView[] {
  const seen = new Set<string>();
  const out: ReferentTemplateView[] = [];
  for (const t of rows ?? []) {
    const id = t.id.toLowerCase();
    if (t.scanStatus !== "pulito" || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: t.fileName, sizeBytes: t.sizeBytes });
  }
  return out;
}

/** («File da compilare») Un file da compilare vivo di uno use case, come lo legge il server (`readUseCaseTemplates`). */
export interface TemplateFact {
  id: string;
  /** «Sostituisci»: la versione che questa prende il posto, quando è pulita (o accettata). */
  replacesId: string | null;
  name: string;
  sizeBytes: number | null;
  status: "pulito" | "in_revisione";
  uploadedByUserId: string | null;
  /** Le esigenze legate (una versione nuova in controllo non ne ha: prende quelle della vecchia quando è accettata). */
  needIds: string[];
}

/**
 * («File da compilare») I file da compilare di un'esigenza per la scheda, dal più vecchio: «Da compilare: {nome} ·
 * Sostituisci · Togli». Un PDF da controllare lo vede solo chi modifica «Cosa serve» (`canAsk`), e lo scarica o lo
 * controlla solo chi non l'ha caricato; la versione nuova di «Sostituisci» che aspetta il controllo sta sotto quella
 * di adesso. Non sono risposte: un elenco a parte, che «Risposte e file» non conta.
 */
export function needTemplateViews(facts: readonly TemplateFact[], needId: string, o: { workspaceId: string; useCaseId: string; canAsk: boolean; viewerId: string }): NeedTemplateView[] {
  const viewer = o.viewerId.toLowerCase();
  const need = needId.toLowerCase();
  const reviewable = (f: TemplateFact) => f.status === "in_revisione" && o.canAsk && f.uploadedByUserId !== viewer;
  const href = (f: TemplateFact) => (f.status === "pulito" || reviewable(f) ? templateFileHref(o.workspaceId, o.useCaseId, f.id) : null);
  return facts
    .filter((f) => f.needIds.includes(need) && (f.status === "pulito" || o.canAsk))
    .map((f) => {
      const pending = o.canAsk ? (facts.find((p) => p.replacesId === f.id && p.status === "in_revisione") ?? null) : null;
      return {
        id: f.id,
        name: f.name,
        sizeLabel: formatFileSize(f.sizeBytes),
        status: f.status,
        href: href(f),
        canEdit: o.canAsk,
        canReview: reviewable(f),
        pending: pending ? { id: pending.id, name: pending.name, sizeLabel: formatFileSize(pending.sizeBytes), href: href(pending), canReview: reviewable(pending) } : null,
      };
    });
}

/**
 * («File da compilare») Il download vale solo per un file che la pagina di questo link offre adesso: legato a una
 * domanda aperta o già inviata della richiesta (mai a una «gestita»), pulito. Il resto (un'altra richiesta, un file
 * tolto o sostituito, uno da controllare) è il 404 del link non valido.
 */
export function templateDownloadAllowed(view: Pick<ReferentAskView, "questions"> | null, fileId: unknown): boolean {
  if (!view || typeof fileId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(fileId)) return false;
  const id = fileId.toLowerCase();
  return view.questions.some((q) => q.state !== "gestita" && (q.templates ?? []).some((t) => t.id === id));
}

/**
 * («File da compilare») La decisione del download, tutta: il link si può usare (`resolveReferentToken`: né scaduto né
 * revocato), l'informativa è letta, e il file è sulla pagina di questo link (`templateDownloadAllowed`). Ogni «no» è lo
 * stesso 404 del link non valido (`publicAttachmentResponse(null)`), byte per byte.
 */
export function templateDownloadDecision(i: {
  access: "ok" | "non_valido" | "revocato" | "scaduto" | "non_disponibile";
  privacyAccepted: boolean;
  view: Pick<ReferentAskView, "questions"> | null;
  fileId: unknown;
}): boolean {
  return i.access === "ok" && i.privacyAccepted && templateDownloadAllowed(i.view, i.fileId);
}

function questionView(i: PublicItemRow): ReferentQuestionView {
  const fileRequired = i.fileRequired === true;
  const followUp = i.followUp === true;
  // («File da compilare») Una «gestita» non ha file da compilare: niente da scaricare, il team ci ha già pensato.
  if (isHandled(i)) return { needId: i.needId, position: i.position, title: i.question, state: "gestita", fileRequired, draft: null, answer: null, files: [], followUp, editable: false };
  const sent = !i.open;
  // (Rilascio 5) Le chiusure lette come sono salvate: «Non ce l'ho» vince, poi «È già allegato», poi il testo.
  const closureOf = (dontKnow: boolean, attached: boolean | undefined) => ({ dontKnow, alreadyAttached: !dontKnow && attached === true });
  return {
    needId: i.needId,
    position: i.position,
    title: i.question,
    state: sent ? "inviata" : "aperta",
    fileRequired,
    draft:
      !sent && i.draft
        ? { text: i.draft.dontKnow || i.draft.alreadyAttached ? "" : (i.draft.body ?? ""), ...closureOf(i.draft.dontKnow, i.draft.alreadyAttached), comment: i.draft.comment ?? null, savedAt: i.draft.updatedAt.toISOString() }
        : null,
    answer:
      sent && i.answer
        ? {
            text: i.answer.body,
            ...closureOf(i.answer.dontKnow, i.answer.alreadyAttached),
            comment: i.answer.comment ?? null,
            submittedAt: i.answer.submittedAt.toISOString(),
            editedAt: i.answer.editedAt ? i.answer.editedAt.toISOString() : null,
          }
        : null,
    files: i.files.filter((f) => (sent ? f.submitted : true) && f.scanStatus !== "rifiutato").map(fileView),
    templates: offeredTemplates(i.templates),
    followUp,
    // (Rilascio 6, decisione 3) Solo una risposta inviata, del referente, su un'informazione non ancora «A posto».
    editable: sent && i.answer !== null && i.editable === true,
  };
}

/**
 * La vista della pagina pubblica: solo i campi di `ReferentAskView`. Le domande ritirate (esigenza
 * cambiata di stato, archiviata o scollegata) non si vedono; quelle già risposte si vedono in sola
 * lettura, se l'esigenza è ancora della scheda.
 */
export function toPublicView(rows: PublicRows): ReferentAskView {
  const shown = rows.items
    .filter((i) => i.open || (i.state !== "aperta" && i.visible) || isHandled(i))
    .slice()
    .sort((a, b) => a.position - b.position);
  const check = rows.check ?? null;
  // (Rilascio 5) La conferma ancora da inviare tiene aperta la pagina, anche senza domande.
  const live = rows.request.status === "inviata" && rows.request.expiresAt.getTime() > (rows.now ?? new Date()).getTime();
  const checkOpen = check !== null && check.submittedAt === null && live;
  // (Rilascio 8.3b) La misura del mese: ancora da rispondere (e si può) tiene aperta la pagina; risposta, conta come inviata.
  const measures = rows.measures ?? [];
  const measuresOpen = measures.filter((m) => m.open && m.answer === null).length;
  const measuresAnswered = measures.filter((m) => m.answer !== null).length;
  const open = shown.filter((i) => i.open).length + (checkOpen ? 1 : 0) + measuresOpen;
  const answered = shown.filter((i) => !i.open && i.state !== "aperta").length + (check?.submittedAt ? 1 : 0) + measuresAnswered;
  const handled = shown.filter(isHandled).length;
  // (Parte 3) Tutto fatto dal team, niente dal referente: «vuota», mai «Hai risposto a tutte le domande».
  const state: ReferentAskView["state"] = open > 0 ? "aperta" : answered > 0 || (rows.request.status === "completata" && handled === 0) ? "completata" : "vuota";
  const expiresOn = romeDate(rows.request.expiresAt);
  return {
    state,
    privacy: {
      accepted: privacyAccepted(rows.request),
      version: REFERENT_PRIVACY_NOTICE.version,
      contact: rows.privacyContact,
      // (Rilascio 9b) Il testo da accettare, riempito qui come lo riempiva la pagina (`expiryLabel`): la pagina mostra
      // questo, così una pagina di un altro rilascio non accetta mai una versione sotto un testo diverso.
      notice: privacyNoticeView({ company: rows.company, expires: formatLongDayIt(expiresOn) ?? expiresOn, requester: rows.request.requesterName, contact: rows.privacyContact }),
    },
    company: rows.company,
    useCase: { code: rows.useCase.code, title: rows.useCase.title },
    requester: { name: rows.request.requesterName },
    message: rows.request.message,
    expiresOn,
    questions: shown.map(questionView),
    upload: { clientMode: rows.clientMode },
    kind: check ? "referente" : "domande",
    check,
    // (Rilascio 6) Dopo il primo invio la pagina apre su «Da completare» quando c'è qualcosa di nuovo.
    thread: { followUp: answered > 0, open: rows.thread?.open === true, messages: rows.thread?.messages ?? [] },
    // (Rilascio 8.3b) Solo con una misura: le viste di prima non cambiano.
    ...(measures.length > 0 ? { measures } : {}),
  };
}

/** Ogni chiave che la vista pubblica può avere (`[]` = elemento di un elenco). */
export const PUBLIC_VIEW_KEYS: readonly string[] = Object.freeze([
  "state",
  "privacy",
  "privacy.accepted",
  "privacy.version",
  "privacy.contact",
  // (Rilascio 9b) Il testo dell'informativa da accettare, già riempito: nessun altro dato.
  "privacy.notice",
  "privacy.notice.version",
  "privacy.notice.title",
  "privacy.notice.lead",
  "privacy.notice.summary",
  "privacy.notice.summary[]",
  "privacy.notice.fullTextLabel",
  "privacy.notice.paragraphs",
  "privacy.notice.paragraphs[]",
  "privacy.notice.button",
  "privacy.notice.footerLabel",
  "company",
  "useCase",
  "useCase.code",
  "useCase.title",
  "requester",
  "requester.name",
  "message",
  "expiresOn",
  "questions",
  "questions[].needId",
  "questions[].position",
  "questions[].title",
  "questions[].state",
  "questions[].fileRequired",
  "questions[].draft",
  "questions[].draft.text",
  "questions[].draft.dontKnow",
  "questions[].draft.alreadyAttached",
  "questions[].draft.comment",
  "questions[].draft.savedAt",
  "questions[].answer",
  "questions[].answer.text",
  "questions[].answer.dontKnow",
  "questions[].answer.alreadyAttached",
  "questions[].answer.comment",
  "questions[].answer.submittedAt",
  "questions[].files",
  "questions[].files[].id",
  "questions[].files[].name",
  "questions[].files[].sizeBytes",
  "questions[].files[].status",
  "questions[].files[].message",
  "questions[].files[].submitted",
  // (Rilascio 6) «Nuove domande», la risposta cambiata, la modifica finché il team non la segna «A posto».
  "questions[].followUp",
  "questions[].editable",
  "questions[].answer.editedAt",
  // («File da compilare») Il nome e la dimensione dei file da scaricare, mai chi li ha caricati né quando.
  "questions[].templates",
  "questions[].templates[].id",
  "questions[].templates[].name",
  "questions[].templates[].sizeBytes",
  "upload",
  "upload.clientMode",
  // (Rilascio 5) La richiesta al referente: la conferma e la stima, mai euro, quote o punteggi.
  "kind",
  "check",
  "check.description",
  // (Rilascio 5.1) Le righe del passo «L'impatto».
  "check.benefits",
  "check.benefits[].key",
  "check.benefits[].form",
  "check.benefits[].label",
  "check.benefits[].team",
  "check.benefits[].team.kind",
  "check.benefits[].team.volumeYear",
  "check.benefits[].team.minutes",
  "check.benefits[].team.eurYear",
  "check.benefits[].draft",
  "check.benefits[].draft.answer",
  "check.benefits[].draft.timesPerMonth",
  "check.benefits[].draft.minutesEach",
  "check.benefits[].draft.eurYear",
  "check.benefits[].draft.comment",
  "check.benefits[].draft.stale",
  "check.draft",
  "check.draft.confirm",
  "check.draft.note",
  "check.draft.estimate",
  "check.draft.timesPerMonth",
  "check.draft.minutesEach",
  "check.draft.stale",
  "check.draft.savedAt",
  "check.submittedAt",
  // (Rilascio 6) Il filo con il team: mai chi del team ha scritto, mai le proposte dell'AI.
  "thread",
  "thread.followUp",
  "thread.open",
  "thread.messages",
  "thread.messages[].id",
  "thread.messages[].anchor",
  "thread.messages[].needId",
  "thread.messages[].componentKey",
  "thread.messages[].side",
  "thread.messages[].kind",
  "thread.messages[].text",
  "thread.messages[].createdAt",
  "thread.messages[].replyTo",
  "thread.messages[].waiting",
  "thread.messages[].fresh",
  // (Rilascio 8.3b) La misura del mese: lavoro, minuti, ore, la sua risposta; mai gli euro del team, mai chi ha chiesto.
  "measures",
  "measures[].month",
  "measures[].monthLabel",
  "measures[].benefitKey",
  "measures[].kind",
  "measures[].unit",
  "measures[].work",
  "measures[].minutesBefore",
  "measures[].minutesBeforeOn",
  "measures[].minutesNow",
  "measures[].hours",
  "measures[].status",
  "measures[].label",
  "measures[].workAlone",
  "measures[].workChecked",
  "measures[].answer",
  "measures[].answer.status",
  "measures[].answer.work",
  "measures[].answer.minutesNow",
  "measures[].answer.eur",
  "measures[].open",
]);

/** Ogni chiave del pannello dei revisori (`UseCaseReferentPanel` e le viste dentro). `{}` = chiave di un dizionario. */
export const PANEL_VIEW_KEYS: readonly string[] = Object.freeze([
  "available",
  "canAsk",
  "canReviewFiles",
  "gates",
  "gates[].code",
  "gates[].message",
  "gates[].canDeclare",
  "gates[].settingsHref",
  "gates[].linkLabel",
  "contacts",
  "contacts[].id",
  "contacts[].displayName",
  "contacts[].roleLabel",
  "contacts[].emailMasked",
  "contacts[].selectable",
  "contacts[].reason",
  "contacts[].team",
  "contacts[].hasOtherRequests",
  // (Rilascio 5) La richiesta viva della persona su questo use case (id e tipo, mai un conteggio).
  "contacts[].liveRequest",
  "contacts[].liveRequest.id",
  "contacts[].liveRequest.kind",
  "requests",
  "requests[].id",
  "requests[].version",
  "requests[].contact",
  "requests[].contact.id",
  "requests[].contact.name",
  "requests[].contact.roleLabel",
  "requests[].contact.emailMasked",
  "requests[].contact.hubOnly",
  "requests[].status",
  "requests[].statusLabel",
  "requests[].silent",
  "requests[].lines",
  "requests[].lines[]",
  "requests[].notices",
  "requests[].notices[]",
  "requests[].email",
  "requests[].email.state",
  "requests[].email.label",
  "requests[].needIds",
  "requests[].needIds[]",
  "requests[].actions",
  "requests[].actions.remind",
  "requests[].actions.remind.allowed",
  "requests[].actions.remind.reason",
  "requests[].actions.add",
  "requests[].actions.add.allowed",
  "requests[].actions.add.reason",
  "requests[].actions.revoke",
  "requests[].actions.askAgain",
  "requests[].actions.retry",
  "requests[].actions.correctEmail",
  "requests[].actions.erase",
  "requests[].createdAt",
  "requests[].expiresAt",
  // (Rilascio 5) Le domande aperte, il tipo, le date per il blocco «Referente».
  "requests[].openNeedIds",
  "requests[].openNeedIds[]",
  "requests[].kind",
  "requests[].sentAt",
  "requests[].lastReminderAt",
  "needs",
  "needs{}",
  "needs{}.needId",
  "needs{}.line",
  "needs{}.silent",
  "needs{}.answers",
  "needs{}.answers[].id",
  "needs{}.answers[].source",
  "needs{}.answers[].authorLabel",
  "needs{}.answers[].dateLabel",
  "needs{}.answers[].text",
  "needs{}.answers[].dontKnow",
  "needs{}.answers[].canRemove",
  "needs{}.answers[].alreadyAttached",
  "needs{}.answers[].comment",
  "needs{}.files",
  "needs{}.files[].id",
  "needs{}.files[].name",
  "needs{}.files[].sizeLabel",
  "needs{}.files[].dateLabel",
  "needs{}.files[].source",
  "needs{}.files[].authorLabel",
  "needs{}.files[].status",
  "needs{}.files[].href",
  "needs{}.files[].canDelete",
  "needs{}.files[].canReview",
  "needs{}.reviewExpired",
  // («File da compilare») Non sono risposte: un elenco a parte sotto l'esigenza.
  "needs{}.templates",
  "needs{}.templates[].id",
  "needs{}.templates[].name",
  "needs{}.templates[].sizeLabel",
  "needs{}.templates[].status",
  "needs{}.templates[].href",
  "needs{}.templates[].canEdit",
  "needs{}.templates[].canReview",
  "needs{}.templates[].pending",
  "needs{}.templates[].pending.id",
  "needs{}.templates[].pending.name",
  "needs{}.templates[].pending.sizeLabel",
  "needs{}.templates[].pending.href",
  "needs{}.templates[].pending.canReview",
  "askableNeedIds",
  "askableNeedIds[]",
  "answerableNeedIds",
  "answerableNeedIds[]",
  "templateNeedIds",
  "templateNeedIds[]",
  "preparable",
  "preparable[]",
  "prepareGaps",
  "requester",
  "requester.name",
  "requester.email",
  "upload",
  "upload.clientMode",
  "limits",
  "limits.questionsPerRequest",
  "limits.messageMax",
  "limits.answerMax",
  "limits.filesPerQuestion",
  "limits.contactNameMin",
  "limits.contactNameMax",
  "limits.roleLabelMax",
  "limits.serverMaxBytes",
  "limits.clientMaxBytes",
  "limits.linkDays",
  "limits.retentionMonths",
  "limits.accept",
  // (Rilascio 5, §9.5) Il referente dello use case, calcolato dalle richieste.
  "eligible",
  "latestReferentRequestId",
  "referent",
  "referent.contact",
  "referent.contact.id",
  "referent.contact.name",
  "referent.contact.roleLabel",
  "referent.contact.emailMasked",
  "referent.contact.team",
  "referent.requestId",
  "referent.referentRequestId",
  "referent.state",
  "referent.review",
  "referent.live",
  "referent.check",
  "referent.check.submittedAt",
  "referent.check.confirm",
  "referent.check.note",
  "referent.check.estimate",
  "referent.check.timesPerMonth",
  "referent.check.minutesEach",
  "referent.check.correctionDoneAt",
  "referent.check.outcome",
  "referent.check.outcomeAt",
  "referent.check.team",
  "referent.check.team.key",
  "referent.check.team.volumeYear",
  "referent.check.team.minutes",
  "referent.check.team.hours",
  "referent.check.team.perMonth",
  "referent.check.teamChanged",
  "referent.check.teamNow",
  "referent.check.referentHours",
  "referent.check.version",
  // (Rilascio 5.1) La risposta su ogni voce di «Benefici e costi».
  "referent.check.benefits",
  "referent.check.benefits[].key",
  "referent.check.benefits[].form",
  "referent.check.benefits[].label",
  "referent.check.benefits[].team",
  "referent.check.benefits[].team.kind",
  "referent.check.benefits[].team.volumeYear",
  "referent.check.benefits[].team.minutes",
  "referent.check.benefits[].team.eurYear",
  "referent.check.benefits[].answer",
  "referent.check.benefits[].timesPerMonth",
  "referent.check.benefits[].minutesEach",
  "referent.check.benefits[].eurYear",
  "referent.check.benefits[].comment",
  "referent.check.benefits[].outcome",
  "referent.check.benefits[].outcomeAt",
  "referent.check.benefits[].changed",
  "referent.check.benefits[].needsReview",
  "referent.check.benefits[].adoptable",
  "referent.declinedNeedIds",
  "referent.declinedNeedIds[]",
  "referent.hints",
  "referent.hints[]",
  "referent.askableForReferent",
  "referent.askableForReferent[]",
  // (Rilascio 6) «Il filo con il referente»: i messaggi, le proposte dell'AI, «Chiedi un chiarimento», il turno.
  "needs{}.answers[].clarify",
  "needs{}.answers[].clarify.requestId",
  "needs{}.answers[].clarify.anchor",
  "needs{}.answers[].clarify.needId",
  "needs{}.answers[].clarify.componentKey",
  "needs{}.answers[].clarify.contactName",
  "needs{}.answers[].clarify.quote",
  "needs{}.answers[].clarify.pending",
  "needs{}.answers[].editedLabel",
  "referent.turn",
  "referent.check.clarify",
  "referent.check.clarify.requestId",
  "referent.check.clarify.anchor",
  "referent.check.clarify.needId",
  "referent.check.clarify.componentKey",
  "referent.check.clarify.contactName",
  "referent.check.clarify.quote",
  "referent.check.clarify.pending",
  "referent.check.benefits[].clarify",
  "referent.check.benefits[].clarify.requestId",
  "referent.check.benefits[].clarify.anchor",
  "referent.check.benefits[].clarify.needId",
  "referent.check.benefits[].clarify.componentKey",
  "referent.check.benefits[].clarify.contactName",
  "referent.check.benefits[].clarify.quote",
  "referent.check.benefits[].clarify.pending",
  "thread",
  "thread.messages",
  "thread.messages[].id",
  "thread.messages[].requestId",
  "thread.messages[].anchor",
  "thread.messages[].needId",
  "thread.messages[].componentKey",
  "thread.messages[].anchorKey",
  "thread.messages[].anchorLabel",
  "thread.messages[].side",
  "thread.messages[].kind",
  "thread.messages[].header",
  "thread.messages[].text",
  "thread.messages[].waiting",
  "thread.messages[].canReply",
  "thread.messages[].canDone",
  "thread.suggestions",
  "thread.suggestions[].id",
  "thread.suggestions[].requestId",
  "thread.suggestions[].anchorKey",
  "thread.suggestions[].text",
]);

/** Le chiavi di un valore, con lo stesso formato di `PUBLIC_VIEW_KEYS` e `PANEL_VIEW_KEYS` (per i test). */
export function keyPaths(value: unknown, opts: { dictionaries?: readonly string[] } = {}, prefix = ""): string[] {
  const out: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item !== null && typeof item === "object") out.push(...keyPaths(item, opts, `${prefix}[]`));
      else out.push(`${prefix}[]`);
    }
    return [...new Set(out)];
  }
  if (value === null || typeof value !== "object") return out;
  const dictionary = (opts.dictionaries ?? []).includes(prefix);
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const path = dictionary ? `${prefix}{}` : prefix ? `${prefix}.${key}` : key;
    out.push(path);
    out.push(...keyPaths(child, opts, path));
  }
  return [...new Set(out)];
}
