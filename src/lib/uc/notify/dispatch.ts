/**
 * Invio della coda `uc_notifications` (PIANO §7.1, §5.7, b18).
 *
 * - **Campanella** (`in_app`): la riga è già la notifica; l'invio la segna
 *   `inviata`. La legge `unreadForUser` (solo membri Lateral Space del caso).
 * - **Email**: con `RESEND_API_KEY`, `UC_EMAIL_FROM` e l'indirizzo pubblico
 *   dell'app (`NEXT_PUBLIC_APP_URL`) si invia con Resend. Senza, la riga resta
 *   `in_coda` con `hold_reason = 'email_non_configurata'`: l'interfaccia lo dice
 *   e Lateral Space copia il link a mano. Un caso sospeso tiene la coda ferma
 *   (`caso_sospeso`), un caso chiuso la annulla.
 * - **Link**: il token nasce solo al momento dell'invio (`uc_request_live`
 *   ricontrollato nella stessa SQL), se ne salva solo l'impronta e va solo
 *   nell'email: mai nel payload, mai nei log. Se l'invio fallisce in modo certo
 *   il token si revoca; se l'esito è incerto (rete, 5xx) resta valido fino alla
 *   scadenza della richiesta, così un'email partita davvero ha un link che
 *   funziona.
 * - **Tentativi**: `errore` con `attempts + 1` e nuovo tentativo dopo 15 minuti,
 *   al massimo 3. Promemoria, segnalazioni all'Owner e riepiloghi partono solo
 *   nella finestra lun–ven 9–18 di Roma, festivi esclusi.
 * - **Nessun tracciamento**: testo semplice più HTML minimo, senza immagini né
 *   pixel (vedi `email-templates.ts`); il tracciamento di aperture e clic va
 *   spento sul dominio Resend (`AMBIENTE.md`).
 * - **Reply-to**: il mittente sta su un sottodominio che non riceve posta; con
 *   `UC_EMAIL_REPLY_TO` (un indirizzo semplice) le risposte arrivano lì. Senza,
 *   o con un valore non valido, nessuna intestazione reply-to.
 *
 * Il motore (`runDispatch`) e la decisione per riga (`planDelivery`) non toccano
 * il database: lo fanno le funzioni di `queries/uc-notifications-dispatch.ts`
 * attraverso `DispatchStore`. Così il motore si prova senza rete né database.
 * L'unico I/O di questo modulo è il client Resend, caricato solo se serve.
 */
import { inRomeSendWindow, isWorkingDay, romeDate } from "../calendar.ts";
import { emailDomain } from "../lateral-space.ts";
import type { Json, Result } from "../types.ts";
import type { CaseStatus, RequestPurpose, RequestStatus } from "../vocab.ts";
import {
  WEEKLY_CONTEXT_COMMITMENTS_MAX,
  renderCiKeyEmail,
  renderEmail,
  type CiKeyEmailInput,
  type EmailInput,
  type RenderedEmail,
  type WeeklyCaseSummary,
  type WeeklyContextLs,
  type WeeklyContextOwner,
} from "./email-templates.ts";
import { emailBrand } from "./email-render.ts";
import { isExerciseEmailTemplate, planExerciseDelivery, renderExerciseEmail, type ExerciseDeliveryPlan, type ExerciseEmailInput, type ExerciseMailFacts } from "./exercise-email.ts";
import { isoWeekRome, nextReminderAt, type WorkingCalendar } from "./schedule.ts";

// ── Costanti ──────────────────────────────────────────────────────────

/** Tentativi massimi per un'email. */
export const MAX_EMAIL_ATTEMPTS = 3;
/** Attesa prima di un nuovo tentativo. */
export const RETRY_DELAY_MINUTES = 15;
/** Una riga presa in carico non si riprende per questi minuti (due invii in parallelo non la mandano due volte). */
export const DISPATCH_LEASE_MINUTES = 10;
/** Righe email per giro di invio (cron). */
export const DISPATCH_BATCH_LIMIT = 50;
/** Righe email per giro dopo un comando (`after()`): il resto parte col cron. */
export const DISPATCH_AFTER_COMMAND_LIMIT = 30;
/** Tempo massimo di una chiamata a Resend: oltre, l'esito è incerto. */
export const SEND_TIMEOUT_MS = 15_000;
/**
 * Pausa minima tra due invii: Resend accetta di base 2 richieste al secondo per
 * account. Oltre, risponde `rate_limit_exceeded` e il giro si ferma.
 */
export const SEND_INTERVAL_MS = 550;

/** Email che partono solo nella finestra d'invio di Roma. */
export const WINDOWED_TEMPLATES = ["promemoria_1", "promemoria_2", "segnalazione_owner", "riepilogo_settimanale"] as const;

/** Email che il motore sa comporre. Le altre righe email si annullano. */
export const EMAIL_TEMPLATES = [
  "richiesta_inviata",
  "promemoria_1",
  "promemoria_2",
  "segnalazione_owner",
  "riepilogo_settimanale",
  "chiarimento",
  "delega",
  "richiesta_approvazione",
  // (Rilascio 8.0a) Agent Factory: solo a persone di Lateral Space del team del caso, con il link al progetto.
  "progetto_da_approvare",
  "strumento_da_approvare",
  "pacchetto_aggiornato",
  "modifica_richiesta",
  "domanda_proposta",
  // (8.0b) Una CLI di Unbundle collegata all'account: alla persona stessa, di Lateral Space o del cliente.
  "cli_collegata",
  // (8.1a) I compiti: interne, a chi costruisce il caso, con il link ai compiti del progetto dell'agente.
  "compito_chiesto",
  "compito_passato",
  "compito_fermo",
  "compiti_pronti",
  // (8.1b) Una PR di un caso pronta da rivedere: interna, a chi costruisce, con il link ai compiti del progetto.
  "pr_da_rivedere",
  // (8.1b) Ci sono proposte di compito da decidere: interna, a chi costruisce, con il link ai compiti del progetto.
  "compito_proposto",
  // (8.2a) Il banco di prova consiglia un altro modello; le evals di main sono scese: interne, a chi costruisce, con il
  // link al progetto dell'agente.
  "banco_consiglio",
  "evals_in_calo",
  // (8.0c) Chi entra tra chi costruisce i casi di un cliente da fuori Lateral Space, e chi ne esce: senza caso, solo con
  // l'ok ai sub-responsabili del cliente.
  "team_aggiunto",
  "team_tolto",
  // (8.2b) Le chiavi della CI: creata, in scadenza, bloccata. Interne, senza caso, a chi gestisce le chiavi del repository
  // (Lateral Space, riletto all'invio), con il link all'Agent Factory.
  "chiave_ci_creata",
  "chiave_ci_scade",
  "chiave_ci_bloccata",
  // (8.0d-2) L'invito «Solo questo use case» accettato: interna, senza caso, a chi ha invitato (Lateral Space, riletto
  // all'invio), con i repository del caso a cui dare la scrittura su GitHub. L'invito stesso (`invito_caso`) non passa mai
  // dalla coda: parte subito, con il link in memoria.
  "invito_accettato",
  // (8.3a) L'esercizio: un allarme critico, l'agente fermo o riacceso, un gradino da approvare, il gradino cambiato. A chi
  // costruisce, al responsabile, all'AI Board e al responsabile del cliente, sempre con l'ok ai sub-responsabili
  // (`planExerciseDelivery`, con il loro modello).
  "allarme_esercizio",
  "agente_fermo",
  "agente_acceso",
  "gradino_da_approvare",
  "gradino_cambiato",
] as const;
export type EmailTemplateKey = (typeof EMAIL_TEMPLATES)[number];

/** (8.2b) Le e-mail della chiave della CI (`renderCiKeyEmail`). */
export const CI_KEY_EMAIL_TEMPLATES = ["chiave_ci_creata", "chiave_ci_scade", "chiave_ci_bloccata"] as const satisfies readonly EmailTemplateKey[];
export type CiKeyEmailTemplateKey = (typeof CI_KEY_EMAIL_TEMPLATES)[number];

/** Vero per le e-mail della chiave della CI. */
export function isCiKeyEmailTemplate(key: string): key is CiKeyEmailTemplateKey {
  return (CI_KEY_EMAIL_TEMPLATES as readonly string[]).includes(key);
}

/**
 * (8.2a) Le regole dei campi del banco e delle evals che arrivano dalla coda: le stesse del modulo del banco
 * (`use-cases/factory/benchmark.ts`, che qui non si importa; un test controlla che restino uguali). Il nome del modello
 * e la qualità arrivano già scritti («Claude Haiku 5.5», «80%»).
 */
export const NOTICE_ROLE_RE = /^[a-z][a-z0-9_-]{0,39}$/;
export const NOTICE_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,79}$/;
export const NOTICE_QUALITY_TEXT_RE = /^(?:100|[1-9]?[0-9])(?:,[0-9])?[\s\u00a0\u202f]?%$/;
/**
 * (8.2a) I nomi dei modelli del catalogo (`CATALOGUE_MODEL_NAMES` del modulo del banco, nello stesso ordine; un test
 * controlla che restino uguali). Nell'e-mail del banco il modello si scrive solo con uno di questi: mai con un testo
 * arrivato con la richiesta, che chi manda il banco sceglie (potrebbe essere un indirizzo, un dominio, una e-mail).
 */
export const NOTICE_MODEL_NAMES: ReadonlySet<string> = new Set([
  "Claude Fable 5.2",
  "Claude Fable 5.1",
  "Claude Fable 5",
  "Claude Opus 5.5",
  "Claude Opus 5",
  "Claude Opus 4.8",
  "Claude Opus 4.7",
  "Claude Opus 4.6",
  "Claude Sonnet 5.5",
  "Claude Sonnet 5",
  "Claude Sonnet 4.6",
  "Claude Haiku 5.5",
  "Claude Haiku 4.5",
]);

export const HOLD_EMAIL_NOT_CONFIGURED = "email_non_configurata";
export const HOLD_CASE_SUSPENDED = "caso_sospeso";

/**
 * (8.0c) Le e-mail di chi costruisce: a Lateral Space come prima; a chi costruisce da fuori solo se costruisce quel caso
 * adesso (il predicato) e il workspace ha l'ok ai sub-responsabili della versione di oggi (Resend è uno di loro). Le
 * e-mail del responsabile, dell'AI Board e il riepilogo settimanale restano a Lateral Space.
 */
export const BUILDER_EMAIL_TEMPLATES = [
  "pacchetto_aggiornato",
  "compito_chiesto",
  "compito_passato",
  "compito_fermo",
  "compiti_pronti",
  "pr_da_rivedere",
  "compito_proposto",
  "banco_consiglio",
  "evals_in_calo",
] as const satisfies readonly EmailTemplateKey[];

/** (8.0c) Il motivo di un'e-mail a chi costruisce da fuori senza l'ok ai sub-responsabili del cliente: resta la campanella. */
export const SUBPROCESSORS_MISSING = "sub_responsabili_mancanti";

/**
 * (8.0c) Il motivo di un'e-mail a chi costruisce da fuori che aspetta perché non si riesce a sapere chi costruisce (la
 * tabella delle concessioni non c'è ancora, o la sua sonda non risponde): resta in coda e si riprova al prossimo giro.
 * Lo stesso per il link di approvazione del firmatario del cliente, quando non si legge chi costruisce il caso. Una
 * lettura mancata non annulla mai un'e-mail.
 */
export const HOLD_BUILDERS_UNREAD = "concessioni_non_lette";

/** (8.0c) «Costruisci i casi d'uso di…» aspetta l'ok ai sub-responsabili al massimo 14 giorni, poi si annulla. */
export const TEAM_ADDED_WAIT_DAYS = 14;

/** Calendario lavorativo unico (`calendar.ts`) per i solleciti e la finestra d'invio. */
export const ROME_WORKING_CALENDAR: WorkingCalendar = { isWorkingDay: (date) => isWorkingDay(date) };

const WAITING: ReadonlySet<RequestStatus> = new Set(["inviata", "aperta", "in_corso"]);

// ── Configurazione ────────────────────────────────────────────────────

/** Variabili lette dal motore (il chiamante passa `process.env`). */
export interface DispatchEnv {
  readonly [name: string]: string | undefined;
  RESEND_API_KEY?: string;
  UC_EMAIL_FROM?: string;
  /**
   * Indirizzo a cui arrivano le risposte alle email (un solo indirizzo semplice). Il mittente sta su
   * un sottodominio che non riceve posta: senza reply-to una risposta si perde. Facoltativa: assente
   * o non valida, le email partono senza reply-to.
   */
  UC_EMAIL_REPLY_TO?: string;
  NEXT_PUBLIC_APP_URL?: string;
  APP_URL?: string;
  VERCEL_PROJECT_PRODUCTION_URL?: string;
}

export interface UcEmailConfig {
  apiKey: string;
  /** Mittente, es. `Lateral Space via Unbundle <indirizzo@dominio-verificato>`. */
  from: string;
  /** Origine pubblica dell'app per i link (`https://…`, `http://` solo in locale). */
  origin: string;
  /** `UC_EMAIL_REPLY_TO` in minuscolo, solo se è un indirizzo semplice; assente altrimenti. */
  replyTo?: string;
}

export type EmailConfigCheck = { ok: true; config: UcEmailConfig } | { ok: false; missing: ("RESEND_API_KEY" | "UC_EMAIL_FROM" | "NEXT_PUBLIC_APP_URL")[] };

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)$/i;
const PLAIN_ADDRESS = /^[^\s@,;:<>()"'\\[\]]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const SENDER = /^(?:[^\r\n<>@"]{1,80}\s<)?[^\s@,;:<>()"'\\[\]]{1,64}@[a-z0-9.-]{3,253}>?$/i;

/** Un solo indirizzo email semplice: niente nomi, virgole o a capo (nessun destinatario in più). */
export function isPlainAddress(value: string | null | undefined): value is string {
  return typeof value === "string" && value.length <= 320 && PLAIN_ADDRESS.test(value);
}

/**
 * Il reply-to delle email da `UC_EMAIL_REPLY_TO`: un solo indirizzo semplice, in minuscolo. Un nome
 * («Nome <a@b>»), una virgola, un a capo o qualunque altra forma non vale: null, e l'email parte
 * senza reply-to (mai un'intestazione costruita da un valore sporco).
 */
export function emailReplyTo(env: DispatchEnv): string | null {
  const raw = env.UC_EMAIL_REPLY_TO;
  if (typeof raw !== "string" || /[\r\n]/.test(raw)) return null;
  const value = raw.trim().toLowerCase();
  return isPlainAddress(value) ? value : null;
}

/**
 * Origine pubblica per i link nelle email: `NEXT_PUBLIC_APP_URL`, poi `APP_URL`,
 * poi il dominio di produzione Vercel. Mai l'URL della singola anteprima
 * (`VERCEL_URL`), che può essere protetto.
 */
export function emailOrigin(env: DispatchEnv): string | null {
  for (const raw of [env.NEXT_PUBLIC_APP_URL, env.APP_URL, env.VERCEL_PROJECT_PRODUCTION_URL]) {
    const value = raw?.trim();
    if (!value) continue;
    try {
      const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
      if (url.username || url.password) continue;
      if (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.test(url.hostname))) return url.origin;
    } catch {
      // valore non valido: si prova il successivo
    }
  }
  return null;
}

/** Email configurata? Servono la chiave Resend, il mittente e l'indirizzo pubblico dell'app. */
export function ucEmailConfig(env: DispatchEnv): EmailConfigCheck {
  const apiKey = env.RESEND_API_KEY?.trim() ?? "";
  const from = env.UC_EMAIL_FROM?.trim() ?? "";
  const origin = emailOrigin(env);
  const missing: ("RESEND_API_KEY" | "UC_EMAIL_FROM" | "NEXT_PUBLIC_APP_URL")[] = [];
  if (!apiKey) missing.push("RESEND_API_KEY");
  if (!from || !SENDER.test(from)) missing.push("UC_EMAIL_FROM");
  if (!origin) missing.push("NEXT_PUBLIC_APP_URL");
  if (missing.length > 0 || !origin) return { ok: false, missing };
  const replyTo = emailReplyTo(env);
  return { ok: true, config: replyTo ? { apiKey, from, origin, replyTo } : { apiKey, from, origin } };
}

// ── Trasporto ─────────────────────────────────────────────────────────

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  /**
   * Indirizzo a cui arrivano le risposte all'email. Le email dei dossier e gli avvisi ai revisori
   * usano `UC_EMAIL_REPLY_TO` (`UcEmailConfig.replyTo`); «Chiedi al referente» usa l'email verificata
   * di chi ha chiesto finché è revisore, altrimenti lo stesso `UC_EMAIL_REPLY_TO`. Assente: nessuna
   * intestazione. Resend lo accetta così com'è.
   */
  replyTo?: string;
}

/**
 * Esito dell'invio. `ambiguous`: non si sa se l'email è partita (rete, timeout,
 * 5xx); il token non si revoca. `code` è solo un codice, mai il messaggio del
 * fornitore (che potrebbe contenere l'indirizzo).
 */
export type MailResult = { ok: true } | { ok: false; code: string; ambiguous: boolean };

export interface UcMailer {
  send(email: OutgoingEmail, options: { idempotencyKey: string }): Promise<MailResult>;
}

/** Esito da un errore di Resend (`{ name, statusCode }`). */
export function mailResultFromError(error: unknown): MailResult {
  if (!error) return { ok: true };
  const e = error as { name?: unknown; statusCode?: unknown };
  const name = typeof e.name === "string" && /^[a-z_]{1,60}$/.test(e.name) ? e.name : "errore_invio";
  const status = typeof e.statusCode === "number" ? e.statusCode : null;
  const ambiguous = status === null || status >= 500 || name === "application_error" || name === "internal_server_error" || name === "errore_invio";
  return { ok: false, code: name, ambiguous };
}

/**
 * Client Resend creato solo al primo invio (il costruttore lancia un errore
 * senza chiave). Nessun log dell'email, dell'indirizzo o del link.
 */
export function createResendMailer(apiKey: string): UcMailer {
  let client: Promise<{ emails: { send: (payload: OutgoingEmail, options: { idempotencyKey: string }) => Promise<{ error: unknown }> } }> | null = null;
  return {
    async send(email, options) {
      try {
        client ??= import("resend").then(({ Resend }) => new Resend(apiKey));
        const resend = await client;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<{ error: unknown }>((resolve) => {
          timer = setTimeout(() => resolve({ error: { name: "timeout", statusCode: null } }), SEND_TIMEOUT_MS);
        });
        try {
          const { error } = await Promise.race([resend.emails.send(email, { idempotencyKey: options.idempotencyKey }), timeout]);
          return mailResultFromError(error);
        } finally {
          if (timer) clearTimeout(timer);
        }
      } catch {
        return { ok: false, code: "errore_invio", ambiguous: true };
      }
    },
  };
}

/**
 * Chiave di idempotenza per Resend: la chiave della coda più il tentativo. Ogni
 * tentativo porta un token nuovo, e Resend rifiuta la stessa chiave con un corpo
 * diverso: con la sola `dedupe_key` un nuovo tentativo dopo un errore non
 * partirebbe mai. Così un esito incerto può dare al massimo un doppione, mai
 * un'email persa.
 */
export function idempotencyKeyFor(dedupeKey: string, attempt: number): string {
  return `${dedupeKey}:a${attempt}`;
}

// ── Righe e fatti ─────────────────────────────────────────────────────

/** Riga email presa in carico (`claimDue`). */
export interface ClaimedNotification {
  id: string;
  workspaceId: string;
  caseId: string | null;
  requestId: string | null;
  recipientContactId: string | null;
  recipientUserId: string | null;
  templateKey: string;
  payload: Record<string, Json>;
  attempts: number;
  dedupeKey: string;
}

export interface DeliveryRequestFacts {
  id: string;
  purpose: RequestPurpose;
  status: RequestStatus;
  contactId: string;
  delegatedByContactId: string | null;
  /** `uc_request_live`, con l'orologio del database. */
  live: boolean;
  sentAt: Date | null;
  expiresAt: Date | null;
  reminderCount: number;
  escalatedAt: Date | null;
  /** Voci ancora `da_fare` o `bozza`. */
  openItems: number;
  minutes: number | null;
  /** Messaggio di chi ha inviato o delegato (già passato dalla scansione del testo). */
  message: string | null;
  /** Etichetta del ruolo per cui risponde il referente (mai un nome). */
  roleLabel: string | null;
}

/**
 * (9b) Il contesto della settimana di un workspace, per il blocco «Contesto» del riepilogo del lunedì
 * (RILASCIO-9b-COSTRUZIONE.md §2.9, D6). Lo legge `loadWeeklyContext` (`queries/context-weekly.ts`) per il workspace,
 * mai per persona; `planWeekly` sceglie che cosa ne vede ogni pubblico. Solo numeri, più fino a tre impegni del cliente
 * «Per tutti»: nessun testo di un fatto.
 */
export interface WeeklyContext {
  /** Fatti attivi nati negli ultimi 7 giorni (nuovi o versioni nuove): tutti, e solo quelli «Per tutti». */
  novelties: { all: number; shared: number };
  /** Proposte aperte in «Da confermare». */
  toConfirm: number;
  /** Fatti attivi «da verificare»: non riconfermati da più di 6 mesi. */
  toCheck: number;
  /** Impegni aperti scaduti o in scadenza nei 7 giorni, nostri e del cliente, anche «Solo Lateral Space». */
  due: { ours: number; theirs: number };
  /** Fino a tre impegni aperti del cliente «Per tutti», scaduti o in scadenza nei 7 giorni: il testo e la scadenza (AAAA-MM-GG). */
  theirsShared: readonly { statement: string; dueOn: string; visibility: "tutti" | "ls" }[];
}

/** Quello che serve per decidere e comporre un'email: niente valori delle risposte. */
export interface DeliveryFacts {
  /** Nome del cliente (workspace). */
  clientName: string;
  case: { id: string; code: string; title: string; status: CaseStatus; ownerContactId: string | null; designated: { owner: string | null; privacy: string | null } } | null;
  recipient: {
    kind: "contact" | "user";
    id: string;
    email: string | null;
    /** Contatto attivo e non anonimizzato, oppure utente esistente. */
    reachable: boolean;
    digestOptOut: boolean;
    /** Utente con email verificata in un dominio di Lateral Space. */
    lateralSpace: boolean;
  } | null;
  request: DeliveryRequestFacts | null;
  /** Chiarimento: titolo della voce. */
  itemTitle?: string | null;
  /** Segnalazione all'Owner: voci ancora aperte (chiave e titolo). */
  openItemList?: readonly { key: string; title: string }[];
  /** Link di approvazione: firme in attesa e controllo dell'email del firmatario. */
  approvals?: { pending: number; signer: Result<void> };
  /**
   * Riepilogo settimanale: casi del destinatario. (9b) `context`: i numeri di «Contesto» del workspace, null quando
   * l'archivio non c'è o non si legge (il riepilogo parte lo stesso, senza il blocco).
   */
  weekly?: { cases: readonly (WeeklyCaseSummary & { caseId: string })[]; context?: WeeklyContext | null };
  /** CLI collegata: il token del login, della persona destinataria (anche se poi revocato). */
  cliToken?: { createdAt: Date; expiresAt: Date | null } | null;
  /**
   * (8.0c) Per chi non è di Lateral Space, sulle e-mail di chi costruisce e del team: costruisce il caso adesso (il
   * predicato unico), il workspace ha l'ok ai sub-responsabili della versione di oggi, ha ancora una concessione nel
   * workspace. `ready` dice se le concessioni si sono lette davvero (la 0037 pronta): se no, `buildsCase` e `grant` non
   * dicono niente e l'e-mail aspetta ({@link HOLD_BUILDERS_UNREAD}).
   */
  builder?: { ready: boolean; buildsCase: boolean; workspaceAck: boolean; grant: boolean };
  /**
   * (8.2b) Le e-mail della chiave della CI: la chiave della riga (`payload.keyId`, solo nel workspace della riga), se chi
   * riceve gestisce ancora le chiavi del repository (D6, riletto adesso) e se una chiave più nuova l'ha superata. Null:
   * la chiave non c'è più.
   */
  ciKey?: { repo: string; createdAt: Date; expiresAt: Date; revokedAt: Date | null; recipientManages: boolean; superseded: boolean } | null;
  /**
   * (8.0d-2) `invito_accettato`: chi ha accettato (il nome), il caso, i repository e se la sua concessione per il caso c'è
   * ancora, letti all'invio. Null: il caso o la persona non ci sono più.
   */
  caseOnlyAccepted?: { name: string; code: string; title: string; repos: readonly string[]; granted: boolean } | null;
  /** (8.3a) Le e-mail dell'esercizio: l'evento o l'allarme della riga, l'ok ai sub-responsabili, il pubblico (riletto adesso). */
  exercise?: ExerciseMailFacts | null;
}

export type AfterSent = { kind: "promemoria"; reminder: 1 | 2; nextReminderAt: Date | null } | { kind: "segnalazione" } | null;

export type DeliveryPlan =
  | {
      action: "send";
      to: string;
      /** Token da emettere al momento dell'invio, per il link `/r/<token>`. */
      link: { requestId: string; issuedFor: "invio" | "promemoria" | "delega" } | null;
      build: (link: string | null) => EmailInput;
      after: AfterSent;
    }
  | { action: "hold"; reason: string }
  | { action: "cancel"; reason: string };

const cancel = (reason: string): DeliveryPlan => ({ action: "cancel", reason });
const hold = (reason: string): DeliveryPlan => ({ action: "hold", reason });

function isEmailTemplate(key: string): key is EmailTemplateKey {
  return (EMAIL_TEMPLATES as readonly string[]).includes(key);
}

function needLink(link: string | null): string {
  if (!link) throw new Error("Manca il link dell'email");
  return link;
}

const WEEK = /^\d{4}-W\d{2}$/;

/**
 * Controlli comuni dei link ai referenti: la richiesta c'è, è dello stesso
 * contatto, ha lo scopo giusto ed è ancora viva; il destinatario non è di
 * Lateral Space.
 */
function referentRequest(
  f: DeliveryFacts,
  recipient: NonNullable<DeliveryFacts["recipient"]>,
  purpose: RequestPurpose,
  lsDomains: readonly string[],
): { ok: true; request: DeliveryRequestFacts } | { ok: false; plan: DeliveryPlan } {
  const r = f.request;
  if (!r || recipient.kind !== "contact") return { ok: false, plan: cancel("richiesta_assente") };
  if (r.purpose !== purpose) return { ok: false, plan: cancel("richiesta_non_ammessa") };
  if (!r.live || !r.expiresAt) return { ok: false, plan: cancel("richiesta_non_viva") };
  const domain = emailDomain(recipient.email);
  if (domain && lsDomains.includes(domain)) return { ok: false, plan: cancel("destinatario_lateral_space") };
  return { ok: true, request: r };
}

/**
 * Decide che cosa fare di una riga email: inviarla (con il link e l'aggiornamento
 * della richiesta dopo l'invio), tenerla in coda o annullarla. Funzione pura.
 */
export function planDelivery(n: ClaimedNotification, f: DeliveryFacts, o: { origin: string; lsDomains: readonly string[]; now: Date }): DeliveryPlan {
  const tpl = n.templateKey;
  if (!isEmailTemplate(tpl)) return cancel("modello_non_previsto");
  const recipient = f.recipient;
  if (!recipient || !recipient.reachable || !isPlainAddress(recipient.email)) return cancel("destinatario_non_raggiungibile");
  const to = recipient.email.trim().toLowerCase();

  if (tpl === "riepilogo_settimanale") return planWeekly(n, f, recipient, to, o);
  if (tpl === "cli_collegata") return planCliConnected(n, f, recipient, to, o);
  if (tpl === "team_aggiunto" || tpl === "team_tolto") return planTeamChange(tpl, n, f, recipient, to, o);
  if (tpl === "invito_accettato") return planCaseOnlyAccepted(n, f, recipient, to, o);
  // (8.2b) Le e-mail della chiave della CI le decide `planCiKeyDelivery`, con il loro modello: qui non partono mai.
  if (isCiKeyEmailTemplate(tpl)) return cancel("modello_della_chiave_ci");
  // (8.3a) Così quelle dell'esercizio (`planExercise`).
  if (isExerciseEmailTemplate(tpl)) return cancel("modello_dell_esercizio");

  const c = f.case;
  if (!c) return cancel("caso_assente");
  if (c.status === "chiuso") return cancel("caso_chiuso");
  if (c.status === "sospeso") return hold(HOLD_CASE_SUSPENDED);
  const base = { clientName: f.clientName, caseTitle: c.title };

  switch (tpl) {
    case "richiesta_inviata": {
      const checked = referentRequest(f, recipient, "raccolta", o.lsDomains);
      if (!checked.ok) return checked.plan;
      const r = checked.request;
      if (r.contactId !== recipient.id) return cancel("destinatario_cambiato");
      if (r.openItems <= 0) return cancel("nessuna_domanda_aperta");
      return {
        action: "send",
        to,
        link: { requestId: r.id, issuedFor: "invio" },
        build: (link) => ({ ...base, template: "richiesta_inviata", questions: r.openItems, minutes: r.minutes, expiresAt: r.expiresAt as Date, link: needLink(link), message: r.message }),
        after: null,
      };
    }
    case "promemoria_1":
    case "promemoria_2": {
      const reminder = tpl === "promemoria_1" ? 1 : 2;
      const checked = referentRequest(f, recipient, "raccolta", o.lsDomains);
      if (!checked.ok) return checked.plan;
      const r = checked.request;
      if (r.contactId !== recipient.id) return cancel("destinatario_cambiato");
      if (!WAITING.has(r.status)) return cancel("richiesta_completata");
      if (r.reminderCount !== reminder - 1) return cancel("promemoria_gia_fatto");
      if (r.openItems <= 0) return cancel("nessuna_domanda_aperta");
      const next = nextReminderAt(
        { status: r.status, purpose: r.purpose, sentAt: r.sentAt, expiresAt: r.expiresAt, revokedAt: null, reminderCount: reminder, escalatedAt: r.escalatedAt, caseStatus: c.status },
        o.now,
        ROME_WORKING_CALENDAR,
      );
      return {
        action: "send",
        to,
        link: { requestId: r.id, issuedFor: "promemoria" },
        build: (link) => ({ ...base, template: tpl, questions: r.openItems, minutes: r.minutes, expiresAt: r.expiresAt as Date, link: needLink(link) }),
        after: { kind: "promemoria", reminder, nextReminderAt: next },
      };
    }
    case "chiarimento": {
      const checked = referentRequest(f, recipient, "raccolta", o.lsDomains);
      if (!checked.ok) return checked.plan;
      const r = checked.request;
      if (r.contactId !== recipient.id) return cancel("destinatario_cambiato");
      return {
        action: "send",
        to,
        link: { requestId: r.id, issuedFor: "invio" },
        build: (link) => ({ ...base, template: "chiarimento", itemTitle: f.itemTitle ?? null, expiresAt: r.expiresAt as Date, link: needLink(link) }),
        after: null,
      };
    }
    case "delega": {
      const checked = referentRequest(f, recipient, "raccolta", o.lsDomains);
      if (!checked.ok) return checked.plan;
      const r = checked.request;
      if (r.contactId === recipient.id) {
        if (r.openItems <= 0) return cancel("nessuna_domanda_aperta");
        return {
          action: "send",
          to,
          link: { requestId: r.id, issuedFor: "delega" },
          build: (link) => ({
            ...base,
            template: "delega",
            audience: "collega",
            fromRoleLabel: r.roleLabel,
            questions: r.openItems,
            minutes: r.minutes,
            expiresAt: r.expiresAt as Date,
            link: needLink(link),
            message: r.message,
          }),
          after: null,
        };
      }
      if (r.delegatedByContactId && r.delegatedByContactId === recipient.id) {
        const questions = typeof n.payload.items === "number" && n.payload.items > 0 ? n.payload.items : r.openItems;
        return { action: "send", to, link: null, build: () => ({ ...base, template: "delega", audience: "delegante", questions }), after: null };
      }
      return cancel("destinatario_cambiato");
    }
    case "richiesta_approvazione": {
      const checked = referentRequest(f, recipient, "approvazioni", o.lsDomains);
      if (!checked.ok) return checked.plan;
      const r = checked.request;
      if (r.contactId !== recipient.id) return cancel("destinatario_cambiato");
      const designation = n.payload.designation === "privacy" ? "privacy" : n.payload.designation === "owner" ? "owner" : null;
      if (!designation || c.designated[designation] !== recipient.id) return cancel("firmatario_cambiato");
      // (8.0c) Non si riesce a leggere chi costruisce il caso: il link non parte e non si annulla, si riprova al giro dopo.
      if (f.approvals && !f.approvals.signer.ok && f.approvals.signer.code === "non_disponibile") return hold(HOLD_BUILDERS_UNREAD);
      if (!f.approvals || !f.approvals.signer.ok) return cancel("firmatario_non_ammesso");
      const pending = f.approvals.pending;
      if (pending <= 0) return cancel("nessuna_firma_in_attesa");
      return {
        action: "send",
        to,
        link: { requestId: r.id, issuedFor: "invio" },
        build: (link) => ({ ...base, template: "richiesta_approvazione", designation, pending, expiresAt: r.expiresAt as Date, link: needLink(link) }),
        after: null,
      };
    }
    case "progetto_da_approvare":
    case "strumento_da_approvare":
    case "pacchetto_aggiornato":
    case "modifica_richiesta": {
      // Email interne: mai al cliente. (8.0c) «Il pacchetto è cambiato» anche a chi costruisce il caso da fuori, con
      // l'ok ai sub-responsabili; le altre restano del responsabile e dell'AI Board.
      const refused = tpl === "pacchetto_aggiornato" ? builderRecipient(recipient, f) : recipient.kind !== "user" || !recipient.lateralSpace ? cancel("destinatario_non_lateral_space") : null;
      if (refused) return refused;
      const version = typeof n.payload.version === "number" && n.payload.version > 0 ? n.payload.version : null;
      const tools = typeof n.payload.count === "number" && n.payload.count > 0 ? n.payload.count : 0;
      const link = `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/casi-duso/${c.id.toLowerCase()}/progetto`;
      return { action: "send", to, link: null, build: () => ({ ...base, template: tpl, version, tools, link, external: externalBuilder(recipient) }), after: null };
    }
    case "compito_proposto": {
      // Email interna: una al giorno per caso, senza il testo della proposta (lo legge chi decide, nel progetto).
      const refused = builderRecipient(recipient, f);
      if (refused) return refused;
      const useCase = typeof n.payload.useCase === "string" && /^[0-9a-f-]{36}$/i.test(n.payload.useCase) ? n.payload.useCase.toLowerCase() : null;
      if (!useCase) return cancel("use_case_assente");
      const link = `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/use-cases/${useCase}/progetto`;
      // (Slack) «Proponi come compito»: l'e-mail dice da dove arriva; ogni altro valore è GitHub, come prima.
      const from = n.payload.from === "slack" ? "slack" : "github";
      return { action: "send", to, link: null, build: () => ({ ...base, template: "compito_proposto", link, from, external: externalBuilder(recipient) }), after: null };
    }
    case "banco_consiglio": {
      // Email interna: una al giorno per caso. Il ruolo e il modello consigliato vengono dalla coda, controllati con le
      // regole del banco; mai una persona, mai i numeri del cliente. Il modello si scrive solo con il nome del catalogo.
      const refused = builderRecipient(recipient, f);
      if (refused) return refused;
      const useCase = typeof n.payload.useCase === "string" && /^[0-9a-f-]{36}$/i.test(n.payload.useCase) ? n.payload.useCase.toLowerCase() : null;
      if (!useCase) return cancel("use_case_assente");
      const role = typeof n.payload.role === "string" && NOTICE_ROLE_RE.test(n.payload.role) ? n.payload.role : null;
      const model = typeof n.payload.model === "string" && NOTICE_MODEL_RE.test(n.payload.model) ? n.payload.model : null;
      if (!role || !model) return cancel("consiglio_assente");
      // Il nome del catalogo; altrimenti l'e-mail dice «un altro modello» e rimanda al confronto nel progetto. Mai l'id.
      const name = typeof n.payload.label === "string" && NOTICE_MODEL_NAMES.has(n.payload.label) ? n.payload.label : null;
      const link = `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/use-cases/${useCase}/progetto`;
      return { action: "send", to, link: null, build: () => ({ ...base, template: "banco_consiglio", role, model: name, link, external: externalBuilder(recipient) }), after: null };
    }
    case "evals_in_calo": {
      // Email interna: una al giorno per caso. Sotto soglia, o giù rispetto alle precedenti (con il calo): dalla coda,
      // controllati.
      const refused = builderRecipient(recipient, f);
      if (refused) return refused;
      const useCase = typeof n.payload.useCase === "string" && /^[0-9a-f-]{36}$/i.test(n.payload.useCase) ? n.payload.useCase.toLowerCase() : null;
      if (!useCase) return cancel("use_case_assente");
      const alert = n.payload.alert === "sotto_soglia" || n.payload.alert === "in_calo" ? n.payload.alert : null;
      const quality = typeof n.payload.qualityText === "string" && NOTICE_QUALITY_TEXT_RE.test(n.payload.qualityText) ? n.payload.qualityText : null;
      const drop = typeof n.payload.drop === "number" && Number.isFinite(n.payload.drop) && n.payload.drop > 0 && n.payload.drop <= 1 ? n.payload.drop : null;
      if (!alert || quality === null || (alert === "in_calo" && drop === null)) return cancel("avviso_assente");
      const link = `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/use-cases/${useCase}/progetto`;
      // (8.2b) Le ha mandate la CI di main: la riga in più, con il commit (controllato: le 40 cifre).
      const fromCi = n.payload.source === "ci" && typeof n.payload.commit === "string" && /^[0-9a-f]{40}$/.test(n.payload.commit) ? { commit: n.payload.commit } : null;
      return {
        action: "send",
        to,
        link: null,
        build: () => ({ ...base, template: "evals_in_calo", alert, quality, drop: alert === "in_calo" ? drop : null, link, external: externalBuilder(recipient), ...(fromCi ? { fromCi } : {}) }),
        after: null,
      };
    }
    case "compito_chiesto":
    case "compito_passato":
    case "compito_fermo":
    case "compiti_pronti": {
      // Email interne, come quelle dell'Agent Factory: mai a un contatto né a un utente del cliente (dalla 8.0c sì,
      // a chi costruisce il caso da fuori, con l'ok ai sub-responsabili). Il compito (T-n) viene dalla coda, controllato.
      const refused = builderRecipient(recipient, f);
      if (refused) return refused;
      const useCase = typeof n.payload.useCase === "string" && /^[0-9a-f-]{36}$/i.test(n.payload.useCase) ? n.payload.useCase.toLowerCase() : null;
      if (!useCase) return cancel("use_case_assente");
      const ref = typeof n.payload.ref === "string" && /^T-[1-9][0-9]{0,3}$/.test(n.payload.ref) ? n.payload.ref : null;
      if (tpl !== "compiti_pronti" && !ref) return cancel("compito_assente");
      const link = `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/use-cases/${useCase}/progetto`;
      const responsabile = tpl === "compito_fermo" && n.payload.responsabile === true;
      return { action: "send", to, link: null, build: () => ({ ...base, template: tpl, ref, link, responsabile, external: externalBuilder(recipient) }), after: null };
    }
    case "pr_da_rivedere": {
      // Email interna, come quelle dei compiti. Repository e numero vengono dalla coda, controllati.
      const refused = builderRecipient(recipient, f);
      if (refused) return refused;
      const useCase = typeof n.payload.useCase === "string" && /^[0-9a-f-]{36}$/i.test(n.payload.useCase) ? n.payload.useCase.toLowerCase() : null;
      if (!useCase) return cancel("use_case_assente");
      const repo = typeof n.payload.repo === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(n.payload.repo) ? n.payload.repo : null;
      const pr = typeof n.payload.pr === "number" && Number.isInteger(n.payload.pr) && n.payload.pr >= 1 && n.payload.pr <= 999_999_999 ? n.payload.pr : null;
      if (!repo || !pr) return cancel("pr_assente");
      const ref = typeof n.payload.ref === "string" && /^T-[1-9][0-9]{0,3}$/.test(n.payload.ref) ? n.payload.ref : null;
      const link = `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/use-cases/${useCase}/progetto`;
      return { action: "send", to, link: null, build: () => ({ ...base, template: "pr_da_rivedere", ref, repo, pr, link, external: externalBuilder(recipient) }), after: null };
    }
    case "domanda_proposta": {
      // Email interna: una domanda proposta da un coding agent, al responsabile del caso, che la decide in «Cosa serve».
      if (recipient.kind !== "user" || !recipient.lateralSpace) return cancel("destinatario_non_lateral_space");
      const useCase = typeof n.payload.useCase === "string" && /^[0-9a-f-]{36}$/i.test(n.payload.useCase) ? n.payload.useCase.toLowerCase() : null;
      if (!useCase) return cancel("use_case_assente");
      const link = `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/use-cases/${useCase}/proposte`;
      return { action: "send", to, link: null, build: () => ({ ...base, template: "domanda_proposta", version: null, link }), after: null };
    }
    case "segnalazione_owner": {
      const r = f.request;
      if (!r || recipient.kind !== "contact") return cancel("richiesta_assente");
      if (r.purpose !== "raccolta" || !r.live) return cancel("richiesta_non_viva");
      if (!WAITING.has(r.status) || r.openItems <= 0) return cancel("richiesta_completata");
      if (r.reminderCount < 2) return cancel("promemoria_mancanti");
      if (r.escalatedAt) return cancel("gia_segnalata");
      if (recipient.id === r.contactId) return cancel("destinatario_cambiato");
      const owner = c.ownerContactId ?? c.designated.owner;
      if (owner !== recipient.id) return cancel("owner_cambiato");
      const domain = emailDomain(recipient.email);
      if (domain && o.lsDomains.includes(domain)) return cancel("destinatario_lateral_space");
      const items = f.openItemList ?? [];
      return {
        action: "send",
        to,
        link: null,
        build: () => ({ ...base, template: "segnalazione_owner", roleLabel: r.roleLabel, items }),
        after: { kind: "segnalazione" },
      };
    }
  }
  return cancel("modello_non_previsto");
}

/**
 * (8.0c) Chi riceve un'e-mail di chi costruisce: Lateral Space come prima; da fuori solo chi costruisce il caso adesso,
 * con l'ok ai sub-responsabili del cliente (altrimenti si annulla e resta la campanella). Se non si è riusciti a leggere
 * chi costruisce, l'e-mail aspetta il prossimo giro. null: si manda.
 */
function builderRecipient(recipient: NonNullable<DeliveryFacts["recipient"]>, f: DeliveryFacts): DeliveryPlan | null {
  if (recipient.kind !== "user") return cancel("destinatario_non_lateral_space");
  if (recipient.lateralSpace) return null;
  if (f.builder && !f.builder.ready) return hold(HOLD_BUILDERS_UNREAD);
  if (!f.builder?.buildsCase) return cancel("destinatario_non_lateral_space");
  if (!f.builder.workspaceAck) return cancel(SUBPROCESSORS_MISSING);
  return null;
}

/** (8.0c) Un'e-mail di chi costruisce che va a chi costruisce il caso da fuori Lateral Space: il piede non dice «interna». */
function externalBuilder(recipient: NonNullable<DeliveryFacts["recipient"]>): boolean {
  return recipient.kind === "user" && !recipient.lateralSpace;
}

/**
 * (8.0c) «Costruisci i casi d'uso di…» e «Non costruisci più…»: alla persona stessa, che non è di Lateral Space, senza
 * caso. Solo con l'ok ai sub-responsabili del cliente: «aggiunto» lo aspetta al massimo {@link TEAM_ADDED_WAIT_DAYS}
 * giorni e parte solo se la concessione c'è ancora; «tolto» parte solo se la persona non costruisce più. Con le
 * concessioni non lette tutte e due aspettano ({@link HOLD_BUILDERS_UNREAD}).
 */
function planTeamChange(
  tpl: "team_aggiunto" | "team_tolto",
  n: ClaimedNotification,
  f: DeliveryFacts,
  recipient: NonNullable<DeliveryFacts["recipient"]>,
  to: string,
  o: { origin: string; now: Date },
): DeliveryPlan {
  if (recipient.kind !== "user") return cancel("destinatario_non_utente");
  if (recipient.lateralSpace) return cancel("destinatario_lateral_space");
  const b = f.builder;
  // Non si è riusciti a leggere le concessioni: né «concessione tolta» né «non costruisci più», si riprova dopo.
  if (b && !b.ready) return hold(HOLD_BUILDERS_UNREAD);
  if (tpl === "team_tolto") {
    if (b?.grant) return cancel("concessione_ancora_presente");
    if (!b?.workspaceAck) return cancel(SUBPROCESSORS_MISSING);
    return { action: "send", to, link: null, build: () => ({ template: "team_tolto", clientName: f.clientName }), after: null };
  }
  if (!b?.grant) return cancel("concessione_tolta");
  if (!b.workspaceAck) {
    const queued = typeof n.payload.queuedAt === "string" ? new Date(n.payload.queuedAt) : null;
    const waited = queued && !Number.isNaN(queued.getTime()) ? (o.now.getTime() - queued.getTime()) / 86_400_000 : Number.POSITIVE_INFINITY;
    return waited < TEAM_ADDED_WAIT_DAYS ? hold(SUBPROCESSORS_MISSING) : cancel(SUBPROCESSORS_MISSING);
  }
  const cases = n.payload.tutti === true ? null : typeof n.payload.casi === "number" && Number.isInteger(n.payload.casi) && n.payload.casi > 0 ? n.payload.casi : null;
  if (n.payload.tutti !== true && cases === null) return cancel("concessione_assente");
  const link = `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/agent-factory`;
  return { action: "send", to, link: null, build: () => ({ template: "team_aggiunto", clientName: f.clientName, cases, link }), after: null };
}

/**
 * (8.0d-2) «{nome} ha accettato l'invito»: interna, senza caso, a chi ha invitato. Solo a una persona di Lateral Space
 * (l'e-mail verificata di un dominio di Lateral Space, riletta all'invio); parte solo se chi ha accettato ha ancora la
 * concessione per quel caso (tolta nel frattempo: niente da fare su GitHub). Nessun ok ai sub-responsabili: va a
 * Lateral Space, come le altre e-mail interne dell'Agent Factory. Il link porta all'Agent Factory.
 */
function planCaseOnlyAccepted(
  n: ClaimedNotification,
  f: DeliveryFacts,
  recipient: NonNullable<DeliveryFacts["recipient"]>,
  to: string,
  o: { origin: string },
): DeliveryPlan {
  if (recipient.kind !== "user" || !recipient.lateralSpace) return cancel("destinatario_non_lateral_space");
  const facts = f.caseOnlyAccepted;
  if (!facts) return cancel("caso_assente");
  if (!facts.granted) return cancel("concessione_tolta");
  const link = `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/agent-factory`;
  return {
    action: "send",
    to,
    link: null,
    build: () => ({ template: "invito_accettato", clientName: f.clientName, name: facts.name, code: facts.code, caseTitle: facts.title, repos: facts.repos, link }),
    after: null,
  };
}

function planWeekly(
  n: ClaimedNotification,
  f: DeliveryFacts,
  recipient: NonNullable<DeliveryFacts["recipient"]>,
  to: string,
  o: { origin: string; lsDomains: readonly string[]; now: Date },
): DeliveryPlan {
  const week = typeof n.payload.week === "string" && WEEK.test(n.payload.week) ? n.payload.week : isoWeekRome(o.now);
  const cases = f.weekly?.cases ?? [];
  const context = f.weekly?.context ?? null;
  if (recipient.kind === "contact") {
    if (recipient.digestOptOut) return cancel("riepilogo_disattivato");
    const domain = emailDomain(recipient.email);
    if (domain && o.lsDomains.includes(domain)) return cancel("destinatario_lateral_space");
    if (cases.length === 0) return cancel("nessun_caso");
    // All'Owner: barra, G1, voci mancanti e prossima tappa; nessun link interno. (9b) Del contesto solo quello che è
    // «Per tutti».
    const owned: WeeklyCaseSummary[] = cases.map((c) => ({ ...summaryCore(c), redItems: c.redItems ?? [], link: null }));
    const ownerContext = weeklyContextForOwner(context, o.now);
    return {
      action: "send",
      to,
      link: null,
      build: () => ({ template: "riepilogo_settimanale", audience: "owner", clientName: f.clientName, week, cases: owned, context: ownerContext }),
      after: null,
    };
  }
  if (!recipient.lateralSpace) return cancel("destinatario_non_lateral_space");
  if (cases.length === 0) return cancel("nessun_caso");
  // A Lateral Space: lo stato di tutti i suoi casi, con il link alla pagina del caso. (9b) Del contesto i numeri del
  // workspace, con il link alla pagina «Contesto».
  const internal: WeeklyCaseSummary[] = cases.map((c) => ({
    ...summaryCore(c),
    link: `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/casi-duso/${c.caseId.toLowerCase()}`,
  }));
  const lsContext = weeklyContextForLs(context, `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/contesto`);
  return {
    action: "send",
    to,
    link: null,
    build: () => ({ template: "riepilogo_settimanale", audience: "ls", clientName: f.clientName, week, cases: internal, context: lsContext }),
    after: null,
  };
}

/** (9b) Un numero della settimana: un intero positivo, altrimenti zero. */
function weeklyCount(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
}

const CIVIL_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * (9b) Il blocco «Contesto» per Lateral Space (RILASCIO-9b-COSTRUZIONE.md §2.9): i numeri del workspace, anche quello che
 * è «Solo Lateral Space», e il link alla pagina «Contesto». Nessun testo. Tutto a zero (o nessun contesto): niente blocco.
 */
function weeklyContextForLs(context: WeeklyContext | null, link: string): WeeklyContextLs | null {
  if (!context) return null;
  const block: WeeklyContextLs = {
    novelties: weeklyCount(context.novelties?.all),
    toConfirm: weeklyCount(context.toConfirm),
    toCheck: weeklyCount(context.toCheck),
    due: { ours: weeklyCount(context.due?.ours), theirs: weeklyCount(context.due?.theirs) },
    link,
  };
  return block.novelties + block.toConfirm + block.toCheck + block.due.ours + block.due.theirs > 0 ? block : null;
}

/**
 * (9b) Il blocco «Contesto» per l'Owner del cliente (§2.9): solo quello che è «Per tutti», cioè i fatti nuovi o
 * aggiornati e fino a tre impegni del cliente, e nessun link (come il resto della sua e-mail). Mai le proposte da
 * confermare, i fatti da verificare, i conti degli impegni (contano anche quelli «Solo Lateral Space»). Tutto a zero:
 * niente blocco.
 */
function weeklyContextForOwner(context: WeeklyContext | null, now: Date): WeeklyContextOwner | null {
  if (!context) return null;
  const commitments = (Array.isArray(context.theirsShared) ? context.theirsShared : [])
    .filter((c) => c && c.visibility === "tutti" && typeof c.statement === "string" && c.statement.trim() !== "" && typeof c.dueOn === "string" && CIVIL_DAY.test(c.dueOn))
    .slice(0, WEEKLY_CONTEXT_COMMITMENTS_MAX)
    .map((c) => ({ statement: c.statement, dueOn: c.dueOn }));
  const novelties = weeklyCount(context.novelties?.shared);
  return novelties > 0 || commitments.length > 0 ? { novelties, commitments, today: romeDate(now) } : null;
}

/**
 * «CLI collegata»: solo alla persona che possiede il token, a qualunque dominio (anche del cliente), senza caso. Parte
 * anche se il token è già revocato: chi lo ha preso potrebbe averlo chiuso dopo aver creato token di un caso solo, e
 * la persona deve saperlo. Nessuna etichetta della CLI nell'e-mail: la sceglie chi avvia il login. (Rilascio 10) Il
 * link porta a `/dashboard/<ws>/account`, che apre «Il tuo account» su «Claude e terminale».
 */
function planCliConnected(
  n: ClaimedNotification,
  f: DeliveryFacts,
  recipient: NonNullable<DeliveryFacts["recipient"]>,
  to: string,
  o: { origin: string },
): DeliveryPlan {
  if (recipient.kind !== "user") return cancel("destinatario_non_utente");
  const token = f.cliToken;
  if (!token) return cancel("collegamento_assente");
  const link = `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/account`;
  return {
    action: "send",
    to,
    link: null,
    build: () => ({ template: "cli_collegata", clientName: f.clientName, connectedAt: token.createdAt, expiresAt: token.expiresAt, link }),
    after: null,
  };
}

/** (8.2b) Che cosa fare di un'e-mail della chiave della CI: inviarla (già composta dai fatti), tenerla, annullarla. */
export type CiKeyDeliveryPlan = { action: "send"; to: string; email: CiKeyEmailInput } | { action: "hold"; reason: string } | { action: "cancel"; reason: string };

/**
 * (8.2b) Le e-mail della chiave della CI (`chiave_ci_creata`, `chiave_ci_scade`, `chiave_ci_bloccata`): solo a persone di
 * Lateral Space (e-mail verificata) che gestiscono ancora le chiavi del repository (D6, riletto all'invio), senza caso.
 * L'avviso di scadenza si annulla se la chiave è già stata revocata, ruotata (una più nuova è viva) o è scaduta: non c'è
 * più niente da fare. Il link porta all'Agent Factory del workspace. Funzione pura, come `planDelivery`.
 */
export function planCiKeyDelivery(n: ClaimedNotification, f: DeliveryFacts, o: { origin: string; now: Date }): CiKeyDeliveryPlan {
  const tpl = n.templateKey;
  if (!isCiKeyEmailTemplate(tpl)) return { action: "cancel", reason: "modello_non_previsto" };
  const recipient = f.recipient;
  if (!recipient || !recipient.reachable || !isPlainAddress(recipient.email)) return { action: "cancel", reason: "destinatario_non_raggiungibile" };
  if (recipient.kind !== "user") return { action: "cancel", reason: "destinatario_non_utente" };
  if (!recipient.lateralSpace) return { action: "cancel", reason: "destinatario_non_lateral_space" };
  const key = f.ciKey;
  if (!key) return { action: "cancel", reason: "chiave_assente" };
  if (!key.recipientManages) return { action: "cancel", reason: "non_gestisce_le_chiavi" };
  if (tpl === "chiave_ci_scade" && (key.revokedAt !== null || key.superseded || key.expiresAt.getTime() <= o.now.getTime())) return { action: "cancel", reason: "chiave_cambiata" };
  const base = { clientName: f.clientName, repo: key.repo, link: `${o.origin}/dashboard/${n.workspaceId.toLowerCase()}/agent-factory` };
  const email: CiKeyEmailInput =
    tpl === "chiave_ci_creata"
      ? { ...base, template: tpl, createdAt: key.createdAt }
      : tpl === "chiave_ci_scade"
        ? { ...base, template: tpl, expiresAt: key.expiresAt }
        : { ...base, template: tpl };
  return { action: "send", to: recipient.email.trim().toLowerCase(), email };
}

function summaryCore(c: WeeklyCaseSummary): WeeklyCaseSummary {
  return { code: c.code, title: c.title, total: c.total, counts: c.counts, greenPct: c.greenPct, g1: c.g1, nextMilestone: c.nextMilestone ?? null };
}

// ── Motore ────────────────────────────────────────────────────────────

export type IssuedLinkResult = { ok: true; token: string; tokenId: string } | { ok: false; code: string };

/** Parte della coda su cui lavora un giro: tutta, un workspace, un caso o una riga sola. */
export interface DispatchScope {
  caseId: string | null;
  workspaceId: string | null;
  /** Una riga sola (l'e-mail «CLI collegata» subito dopo il login). */
  notificationId?: string | null;
}

/** Accesso al database del motore (vedi `queries/uc-notifications-dispatch.ts`). */
export interface DispatchStore {
  /** Campanella: righe `in_app` in coda → `inviata`. */
  markInAppDelivered(i: DispatchScope): Promise<number>;
  /** Email senza servizio configurato: restano in coda con `email_non_configurata`. */
  holdUnconfigured(i: DispatchScope): Promise<number>;
  /** Righe email da inviare, prese in carico per `DISPATCH_LEASE_MINUTES`. */
  claimDue(i: DispatchScope & { limit: number; includeWindowed: boolean }): Promise<ClaimedNotification[]>;
  loadFacts(n: ClaimedNotification): Promise<DeliveryFacts>;
  issueToken(i: { workspaceId: string; caseId: string; requestId: string; issuedFor: "invio" | "promemoria" | "delega" }): Promise<IssuedLinkResult>;
  revokeToken(i: { caseId: string; tokenId: string }): Promise<void>;
  markSent(n: ClaimedNotification, after: AfterSent): Promise<void>;
  markFailed(n: ClaimedNotification, code: string): Promise<void>;
  markHeld(n: ClaimedNotification, reason: string): Promise<void>;
  markCancelled(n: ClaimedNotification, reason: string): Promise<void>;
}

export interface DispatchSummary {
  /** Notifiche della campanella consegnate. */
  bell: number;
  sent: number;
  failed: number;
  held: number;
  cancelled: number;
  /** Email ferme perché il servizio non è configurato (righe segnate in questo giro). */
  notConfigured: number;
}

export interface DispatchOptions {
  env: DispatchEnv;
  lsDomains: readonly string[];
  now?: Date;
  caseId?: string | null;
  /** Solo la coda di un workspace (cron per un workspace, test sul harness). */
  workspaceId?: string | null;
  /** Solo una riga della coda. */
  notificationId?: string | null;
  limit?: number;
  /** Trasporto: di default Resend con la chiave dell'ambiente. */
  mailer?: UcMailer;
  /** Pausa tra due invii (default `SEND_INTERVAL_MS`; 0 nei test). */
  sendIntervalMs?: number;
}

const RECIPIENT_CODE = /^[a-z0-9_]{1,60}$/;

function code(value: string): string {
  return RECIPIENT_CODE.test(value) ? value : "errore_invio";
}

/** Codice di Resend per il limite di richieste al secondo: il giro si ferma e riprende dopo il lease. */
export const RATE_LIMIT_CODE = "rate_limit_exceeded";

type Delivered = "sent" | "failed" | "held" | "cancelled" | "rate_limited";

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Un giro di invio: campanella consegnata, poi le email arrivate a scadenza.
 * Senza configurazione le email restano in coda con un motivo chiaro. Tra due
 * chiamate a Resend passa almeno `sendIntervalMs`; al primo «troppe richieste»
 * il giro si ferma e le righe già prese ripartono alla fine del lease.
 */
export async function runDispatch(store: DispatchStore, o: DispatchOptions): Promise<DispatchSummary> {
  const now = o.now ?? new Date();
  const scope: DispatchScope = { caseId: o.caseId ?? null, workspaceId: o.workspaceId ?? null, ...(o.notificationId ? { notificationId: o.notificationId } : {}) };
  const summary: DispatchSummary = { bell: 0, sent: 0, failed: 0, held: 0, cancelled: 0, notConfigured: 0 };
  summary.bell = await store.markInAppDelivered(scope);
  const configured = ucEmailConfig(o.env);
  if (!configured.ok) {
    summary.notConfigured = await store.holdUnconfigured(scope);
    return summary;
  }
  const { config } = configured;
  const mailer = o.mailer ?? createResendMailer(config.apiKey);
  const interval = Math.max(0, o.sendIntervalMs ?? SEND_INTERVAL_MS);
  const limit = Math.max(1, Math.min(o.limit ?? DISPATCH_BATCH_LIMIT, 200));
  const claimed = await store.claimDue({ ...scope, limit, includeWindowed: inRomeSendWindow(now) });
  let lastCall = 0;
  const paced: UcMailer = {
    async send(email, options) {
      const wait = lastCall + interval - Date.now();
      if (lastCall > 0 && wait > 0) await pause(wait);
      try {
        return await mailer.send(email, options);
      } finally {
        lastCall = Date.now();
      }
    },
  };
  for (const n of claimed) {
    let outcome: Delivered;
    try {
      outcome = await deliverOne(store, paced, config, n, { lsDomains: o.lsDomains, now });
    } catch {
      // La riga resta presa in carico fino alla fine del lease, poi si riprova.
      // Nessun dettaglio nel log: potrebbe contenere l'indirizzo o il link.
      summary.failed++;
      console.error("[uc] invio di una notifica non riuscito", n.templateKey);
      continue;
    }
    if (outcome === "rate_limited") {
      summary.failed++;
      break;
    }
    summary[outcome]++;
  }
  return summary;
}

async function deliverOne(
  store: DispatchStore,
  mailer: UcMailer,
  config: UcEmailConfig,
  n: ClaimedNotification,
  o: { lsDomains: readonly string[]; now: Date },
): Promise<Delivered> {
  let plan: DeliveryPlan | CiKeyDeliveryPlan | ExerciseDeliveryPlan;
  try {
    const facts = await store.loadFacts(n);
    // (8.2b) Le e-mail della chiave della CI hanno il loro piano e il loro modello (`renderCiKeyEmail`); (8.3a) così quelle
    // dell'esercizio (`renderExerciseEmail`).
    plan = isCiKeyEmailTemplate(n.templateKey)
      ? planCiKeyDelivery(n, facts, { origin: config.origin, now: o.now })
      : isExerciseEmailTemplate(n.templateKey)
        ? planExercise(n, facts, { origin: config.origin, now: o.now })
        : planDelivery(n, facts, { origin: config.origin, lsDomains: o.lsDomains, now: o.now });
  } catch {
    await store.markFailed(n, "dati_non_letti");
    return "failed";
  }
  if (plan.action === "cancel") {
    await store.markCancelled(n, code(plan.reason));
    return "cancelled";
  }
  if (plan.action === "hold") {
    await store.markHeld(n, code(plan.reason));
    return "held";
  }

  if ("email" in plan) {
    if (isExerciseEmailTemplate(n.templateKey)) return deliverExerciseMail(store, mailer, config, n, plan.to, plan.email as ExerciseEmailInput);
    return deliverCiKeyMail(store, mailer, config, n, plan as Extract<CiKeyDeliveryPlan, { action: "send" }>);
  }

  let issued: { token: string; tokenId: string } | null = null;
  if (plan.link) {
    if (!n.caseId) {
      await store.markCancelled(n, "caso_assente");
      return "cancelled";
    }
    const r = await store.issueToken({ workspaceId: n.workspaceId, caseId: n.caseId, requestId: plan.link.requestId, issuedFor: plan.link.issuedFor });
    if (!r.ok) {
      if (r.code === "richiesta_non_viva") {
        await store.markCancelled(n, "richiesta_non_viva");
        return "cancelled";
      }
      await store.markFailed(n, code(r.code));
      return "failed";
    }
    issued = { token: r.token, tokenId: r.tokenId };
  }

  let rendered: RenderedEmail;
  try {
    // (Rilascio 10, §3.12) Le email della realizzazione hanno l'intestazione come le altre; «Per un dubbio, rispondi qui.»
    // solo se una risposta arriva a qualcuno (il reply-to qui sotto).
    rendered = renderEmail(plan.build(issued ? `${config.origin}/r/${issued.token}` : null), emailBrand(config.origin), { replyKnown: Boolean(config.replyTo) });
  } catch {
    if (issued && n.caseId) await store.revokeToken({ caseId: n.caseId, tokenId: issued.tokenId });
    await store.markFailed(n, "testo_non_valido");
    return "failed";
  }

  const result = await mailer.send(
    { from: config.from, to: plan.to, subject: rendered.subject, text: rendered.text, html: rendered.html, ...(config.replyTo ? { replyTo: config.replyTo } : {}) },
    { idempotencyKey: idempotencyKeyFor(n.dedupeKey, n.attempts + 1) },
  );
  if (result.ok) {
    await store.markSent(n, plan.after);
    return "sent";
  }
  if (issued && n.caseId && !result.ambiguous) await store.revokeToken({ caseId: n.caseId, tokenId: issued.tokenId });
  await store.markFailed(n, code(result.code));
  return result.code === RATE_LIMIT_CODE ? "rate_limited" : "failed";
}

/**
 * (8.3a) Le e-mail dell'esercizio: il destinatario raggiungibile, poi il piano puro (`planExerciseDelivery`), con il caso e
 * i fatti riletti all'invio.
 */
export function planExercise(n: ClaimedNotification, f: DeliveryFacts, o: { origin: string; now: Date }): ExerciseDeliveryPlan {
  const tpl = n.templateKey;
  if (!isExerciseEmailTemplate(tpl)) return { action: "cancel", reason: "modello_non_previsto" };
  const r = f.recipient;
  if (!r || !r.reachable || !isPlainAddress(r.email)) return { action: "cancel", reason: "destinatario_non_raggiungibile" };
  return planExerciseDelivery({
    template: tpl,
    to: r.email.trim().toLowerCase(),
    recipientIsUser: r.kind === "user",
    workspaceId: n.workspaceId,
    c: f.case ? { clientName: f.clientName, title: f.case.title, status: f.case.status } : null,
    f: f.exercise,
    origin: o.origin,
    now: o.now,
  });
}

/** (8.3a) L'invio di un'e-mail dell'esercizio: già composta dai fatti, senza link dei referenti né passi dopo. */
async function deliverExerciseMail(store: DispatchStore, mailer: UcMailer, config: UcEmailConfig, n: ClaimedNotification, to: string, email: ExerciseEmailInput): Promise<Delivered> {
  let rendered: RenderedEmail;
  try {
    rendered = renderExerciseEmail(email, emailBrand(config.origin));
  } catch {
    await store.markFailed(n, "testo_non_valido");
    return "failed";
  }
  const result = await mailer.send(
    { from: config.from, to, subject: rendered.subject, text: rendered.text, html: rendered.html, ...(config.replyTo ? { replyTo: config.replyTo } : {}) },
    { idempotencyKey: idempotencyKeyFor(n.dedupeKey, n.attempts + 1) },
  );
  if (result.ok) {
    await store.markSent(n, null);
    return "sent";
  }
  await store.markFailed(n, code(result.code));
  return result.code === RATE_LIMIT_CODE ? "rate_limited" : "failed";
}

/** (8.2b) L'invio di un'e-mail della chiave della CI: già composta dai fatti, senza link dei referenti né passi dopo. */
async function deliverCiKeyMail(store: DispatchStore, mailer: UcMailer, config: UcEmailConfig, n: ClaimedNotification, plan: Extract<CiKeyDeliveryPlan, { action: "send" }>): Promise<Delivered> {
  let rendered: RenderedEmail;
  try {
    rendered = renderCiKeyEmail(plan.email, emailBrand(config.origin));
  } catch {
    await store.markFailed(n, "testo_non_valido");
    return "failed";
  }
  const result = await mailer.send(
    { from: config.from, to: plan.to, subject: rendered.subject, text: rendered.text, html: rendered.html, ...(config.replyTo ? { replyTo: config.replyTo } : {}) },
    { idempotencyKey: idempotencyKeyFor(n.dedupeKey, n.attempts + 1) },
  );
  if (result.ok) {
    await store.markSent(n, null);
    return "sent";
  }
  await store.markFailed(n, code(result.code));
  return result.code === RATE_LIMIT_CODE ? "rate_limited" : "failed";
}
