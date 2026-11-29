/**
 * La chiave dell'agente (rilascio 8.3a, A0; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §2): le regole, senza il database.
 * Le letture e le scritture della tabella stanno in un modulo solo, `src/lib/db/queries/use-case-agent-keys.ts`.
 *
 * - **La chiave** (`ub_run_…`, 32 byte casuali): del caso, non di una persona. Si vede una volta, alla creazione; in
 *   Unbundle restano l'impronta SHA-256 (la stessa dei token della CLI e della chiave della CI) e il prefisso da mostrare
 *   (`ub_run_ab12`). Prefisso e tabella suoi: un token della CLI o una chiave della CI non entrano in `/api/agente/*`, e la
 *   chiave dell'agente non entra in `/api/cli/*` né in `/api/ci/*`.
 * - **L'ambito:** un caso nel suo workspace. Legge solo lo stato dell'agente del caso, scrive solo sintesi, esiti, giudizi e
 *   battito del caso.
 * - **La durata, la rotazione, la revoca:** come la chiave della CI (8.2b): 180 giorni, l'avviso da 14 giorni prima, la
 *   vecchia al più 7 giorni dopo una rotazione e revocata al primo uso della nuova, al massimo due chiavi vive.
 * - **Chi la gestisce:** solo Lateral Space con l'e-mail verificata, il responsabile del caso o chi gestisce il workspace
 *   (la regola sta in SQL, riletta a ogni scrittura). Chi costruisce, anche da fuori, vede lo stato, mai la chiave.
 *
 * Mai la chiave in un log, in una risposta dopo la creazione o in un'e-mail. Modulo puro: import relativi `.ts`.
 */
import { randomBytes } from "node:crypto";
import { bearerTokenFromHeader } from "../../connector/auth.ts";
import { hashSecret } from "../cli/codes.ts";
import type { AgentKeyRevokedReason } from "./vocab.ts";

// ─── Costanti ────────────────────────────────────────────────────────

/** Il prefisso delle chiavi dell'agente: lo riconoscono le difese contro i token negli indirizzi (`DEFAULT_TOKEN_PREFIXES`). */
export const AGENT_KEY_PREFIX = "ub_run_";
/** Quanto vale una chiave. */
export const AGENT_KEY_DAYS = 180;
/** Da quanti giorni prima della fine «Da fare per te» dice di ruotarla. */
export const AGENT_KEY_REMINDER_DAYS = 14;
/** Dopo una rotazione la vecchia vale al massimo questi giorni (meno, se scadeva prima). */
export const AGENT_KEY_ROTATION_GRACE_DAYS = 7;
/** Le chiavi vive di un caso, al massimo: la vecchia e la nuova di una rotazione. */
export const AGENT_KEY_MAX_LIVE = 2;
/** Le chiavi finite da più di questi mesi si cancellano (il cron). */
export const AGENT_KEY_RETENTION_MONTHS = 12;
/** I byte casuali di una chiave. */
export const AGENT_KEY_BYTES = 32;
/** Le variabili del progetto Vercel dell'agente (i nomi di oggi del componente `telemetria` del modello). */
export const AGENT_KEY_ENV = "UNBUNDLE_RUNS_KEY";
export const AGENT_URL_ENV = "UNBUNDLE_RUNS_URL";
/** Il percorso delle sintesi: `UNBUNDLE_RUNS_URL` è l'origine di Unbundle più questo. */
export const AGENT_RUNS_PATH = "/api/agente/esecuzioni";

const DAY_MS = 86_400_000;
/** Il corpo di una chiave: 32 byte in base64url, senza riempimento. */
const KEY_BODY = /^[A-Za-z0-9_-]{43}$/;

// ─── La chiave ───────────────────────────────────────────────────────

/** Una chiave nuova: `ub_run_` e 32 byte casuali in base64url. Si mostra una volta sola. */
export function newAgentKey(): string {
  return `${AGENT_KEY_PREFIX}${randomBytes(AGENT_KEY_BYTES).toString("base64url")}`;
}

/** Vero se ha la forma di una chiave dell'agente (prima di toccare il database). */
export function isAgentKey(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(AGENT_KEY_PREFIX) && KEY_BODY.test(value.slice(AGENT_KEY_PREFIX.length));
}

/** L'impronta SHA-256 esadecimale della chiave: in tabella c'è solo questa. */
export function hashAgentKey(key: string): string {
  return hashSecret(key);
}

/** Le prime lettere della chiave, per riconoscerla senza mostrarla: `ub_run_ab12`. */
export function agentKeyDisplayPrefix(key: string): string {
  return key.slice(0, AGENT_KEY_PREFIX.length + 4);
}

/** La chiave da `Authorization: Bearer ub_run_…`, o null. Un token di un altro tipo: null. */
export function agentKeyFromAuthorization(header: string | null | undefined): string | null {
  const token = bearerTokenFromHeader(header ?? null, AGENT_KEY_PREFIX);
  return token && isAgentKey(token) ? token : null;
}

/** I token trovati in un indirizzo che sono chiavi dell'agente (da revocare come `esposta`). */
export function agentKeyCandidates(candidates: readonly string[]): string[] {
  return [...new Set(candidates.filter((c) => typeof c === "string" && c.startsWith(AGENT_KEY_PREFIX)))];
}

/** L'indirizzo delle sintesi da mettere in `UNBUNDLE_RUNS_URL`: l'origine pubblica di Unbundle più il percorso. */
export function agentRunsUrl(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${AGENT_RUNS_PATH}`;
}

// ─── Le chiavi di un caso: vive, rotazione, stato ────────────────────

/** Una chiave come la leggono le regole e la pagina: mai l'impronta, mai chi l'ha creata o revocata. */
export interface AgentKeyRow {
  id: string;
  /** `ub_run_ab12`. */
  prefix: string;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  revokedReason: AgentKeyRevokedReason | null;
  replacesKeyId: string | null;
}

type KeyFacts = Pick<AgentKeyRow, "id" | "createdAt" | "expiresAt" | "lastUsedAt" | "revokedAt" | "replacesKeyId">;

/** Viva: né revocata né scaduta. */
export function isLiveAgentKey(k: Pick<AgentKeyRow, "revokedAt" | "expiresAt">, now: Date): boolean {
  return k.revokedAt === null && k.expiresAt.getTime() > now.getTime();
}

const newestFirst = <T extends Pick<AgentKeyRow, "createdAt" | "id">>(a: T, b: T) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

/** Le chiavi vive, dalla più nuova. */
export function liveAgentKeys<T extends KeyFacts>(keys: readonly T[], now: Date): T[] {
  return keys.filter((k) => isLiveAgentKey(k, now)).sort(newestFirst);
}

/** Una rotazione è in corso: una chiave viva, mai usata, che sostituisce una chiave ancora viva (la regola della CI). */
export function agentRotationPending(keys: readonly KeyFacts[], now: Date): boolean {
  const live = new Set(keys.filter((k) => isLiveAgentKey(k, now)).map((k) => k.id));
  return keys.some((k) => live.has(k.id) && k.replacesKeyId !== null && k.lastUsedAt === null && live.has(k.replacesKeyId));
}

/** Vero se la chiave scade entro 14 giorni (ed è ancora viva). */
export function agentKeyExpiringSoon(k: Pick<AgentKeyRow, "revokedAt" | "expiresAt">, now: Date): boolean {
  return isLiveAgentKey(k, now) && k.expiresAt.getTime() - now.getTime() <= AGENT_KEY_REMINDER_DAYS * DAY_MS;
}

/**
 * Lo stato della chiave di un caso, per la riga «Chiave dell'agente» di «Esercizio» e per «Da fare per te»:
 * - `non_disponibile`: la 0046 non è pronta;
 * - `non_collegata`: nessuna chiave viva, e l'ultima non è scaduta né bloccata;
 * - `mai_usata` / `usata`: una chiave viva;
 * - `in_scadenza`: una chiave viva che scade entro 14 giorni;
 * - `rotazione`: la vecchia e la nuova vive, la nuova da mettere nel progetto dell'agente;
 * - `scaduta`: nessuna chiave viva e l'ultima è scaduta;
 * - `bloccata`: nessuna chiave viva e l'ultima è stata vista in un indirizzo (`esposta`).
 */
export type AgentKeyState =
  | { kind: "non_disponibile" }
  | { kind: "non_collegata" }
  | { kind: "mai_usata"; key: AgentKeyRow }
  | { kind: "usata"; key: AgentKeyRow }
  | { kind: "in_scadenza"; key: AgentKeyRow }
  | { kind: "rotazione"; old: AgentKeyRow; fresh: AgentKeyRow }
  | { kind: "scaduta"; key: AgentKeyRow }
  | { kind: "bloccata"; key: AgentKeyRow };

export function agentKeyState(keys: readonly AgentKeyRow[], now: Date, ready = true): AgentKeyState {
  if (!ready) return { kind: "non_disponibile" };
  const live = liveAgentKeys(keys, now);
  if (live.length >= 2) return { kind: "rotazione", fresh: live[0], old: live[1] };
  if (live.length === 1) {
    const key = live[0];
    if (agentKeyExpiringSoon(key, now)) return { kind: "in_scadenza", key };
    return key.lastUsedAt ? { kind: "usata", key } : { kind: "mai_usata", key };
  }
  const latest = [...keys].sort(newestFirst)[0];
  if (!latest) return { kind: "non_collegata" };
  if (latest.revokedReason === "esposta") return { kind: "bloccata", key: latest };
  return latest.revokedAt === null ? { kind: "scaduta", key: latest } : { kind: "non_collegata" };
}

/** Perché «Ruota la chiave» non si può (lo stesso no dell'SQL): nessuna chiave viva, o una rotazione già in corso. */
export function agentRotateRefusal(keys: readonly KeyFacts[], now: Date): "nessuna_chiave" | "rotazione_in_corso" | null {
  const live = liveAgentKeys(keys, now);
  if (live.length === 0) return "nessuna_chiave";
  if (live.length >= AGENT_KEY_MAX_LIVE || agentRotationPending(keys, now)) return "rotazione_in_corso";
  return null;
}

/**
 * «Da fare per te» della chiave, solo a chi la gestisce: `collega` (nessuna chiave e l'agente è in collaudo o oltre),
 * `ruota` (scade entro 14 giorni), `rinnova` (scaduta o bloccata: le sintesi non arrivano più).
 */
export type AgentKeyTodoKind = "collega" | "ruota" | "rinnova";

export function agentKeyTodo(state: AgentKeyState, input: { inTrial: boolean }): AgentKeyTodoKind | null {
  switch (state.kind) {
    case "non_collegata":
      return input.inTrial ? "collega" : null;
    case "in_scadenza":
      return "ruota";
    case "scaduta":
    case "bloccata":
      return "rinnova";
    default:
      return null;
  }
}

// ─── I testi delle azioni ────────────────────────────────────────────

/** I rifiuti e gli esiti di «Collega l'agente», «Ruota» e «Revoca»: il codice per i test, il messaggio per la persona. */
export const AGENT_KEY_ACTION_TEXT = Object.freeze({
  permesso_negato: "La chiave dell'agente la gestisce Lateral Space: il responsabile del caso, o chi gestisce il workspace.",
  gia_collegata: "Questo caso ha già una chiave: per cambiarla, «Ruota la chiave».",
  rotazione_in_corso: "C'è già una chiave nuova da mettere nel progetto dell'agente: mettila, oppure revoca e ricomincia.",
  senza_dossier: "Il caso non ha ancora una realizzazione.",
  non_disponibile: "Non ancora disponibile: riprova tra qualche minuto.",
  nessuna_chiave: "Questo caso non ha una chiave dell'agente: «Collega l'agente».",
  dati_non_validi: "Il caso non è valido.",
  non_riuscito: "Non è stato possibile: riprova tra poco.",
  creata: "Chiave nuova creata: mettila nel progetto dell'agente.",
  revocata: "Chiave revocata.",
});
export type AgentKeyActionRefusal = Exclude<keyof typeof AGENT_KEY_ACTION_TEXT, "creata" | "revocata">;
