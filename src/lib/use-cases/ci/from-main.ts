/**
 * Il segno «da main» (impostazioni e prove G2 solo dalla CI di main, decisione del titolare): un invio della CI con un token
 * OIDC di GitHub verificato (`oidc.ts`: un push su `main` del repository della chiave, sul commit del corpo) si scrive con
 * il segno, i fatti dell'esecuzione di GitHub e l'istante della verifica; uno senza token (la CI del modello 1.8.0), o con
 * un token che non vale, resta senza.
 *
 * Il segno sta in un campo JSON che c'era già, sotto la chiave riservata `_da_main` (nessuna migrazione):
 * - le impostazioni di `agent.yaml` (`use_case_agent_settings.step_thresholds`, i cui altri tasti sono solo gradini): una
 *   riga senza il segno — ogni riga scritta prima di questo rilascio — non si legge, e l'agente lavora con le soglie del
 *   catalogo finché main non le manda di nuovo;
 * - le esecuzioni delle evals e del banco (`use_case_eval_runs.models`, i cui altri tasti sono ruoli con il loro modello in
 *   testo): «Qualità» dice «dalla CI, non verificate da main» per quelle senza; il G2 conta solo quelle con.
 * Nessun corpo può scrivere la chiave: i tasti dei gradini e dei ruoli cominciano con una lettera, e chi legge i modelli
 * tiene solo i valori di testo (il segno è un oggetto).
 *
 * Il segno dice anche la chiave della CI che l'ha scritto (`keyId`) e il `repository_id` del token: il primo segno di una
 * chiave la lega a quel repository (`ciKeyRepositoryPin`). La chiave della CI e i repository della famiglia non hanno un
 * campo JSON: il segno è il solo posto senza migrazione.
 *
 * Modulo puro: lo usano le rotte, le query e le prove.
 */
import type { VerifiedOidc } from "./oidc.ts";

/** La chiave riservata del segno, nei campi JSON. */
export const FROM_MAIN_KEY = "_da_main";

/**
 * Il segno: il commit, il repository e il suo id, il ramo, l'esecuzione di GitHub, la chiave della CI che l'ha mandato e
 * quando è stato verificato. Mai una persona.
 */
export interface FromMainStamp {
  commit: string;
  repository: string;
  repositoryId: string;
  ref: string;
  run: string | null;
  attempt: string | null;
  keyId: string;
  at: string;
}

export function fromMainStamp(c: VerifiedOidc, keyId: string, at: Date): FromMainStamp {
  return { commit: c.sha, repository: c.repository, repositoryId: c.repositoryId, ref: c.ref, run: c.runId, attempt: c.runAttempt, keyId: keyId.toLowerCase(), at: at.toISOString() };
}

/** Vero se il valore di un campo JSON ha il segno «da main». */
export function hasFromMainStamp(field: unknown): boolean {
  if (typeof field !== "object" || field === null || Array.isArray(field)) return false;
  const stamp = (field as Record<string, unknown>)[FROM_MAIN_KEY];
  return typeof stamp === "object" && stamp !== null && typeof (stamp as Record<string, unknown>).commit === "string";
}

const COLUMN = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

/** La condizione SQL «ha il segno», sul campo JSON `column` (un nome di colonna scritto qui, mai un valore). */
export function fromMainSql(column: string): string {
  if (!COLUMN.test(column)) throw new Error("fromMainSql: colonna non valida");
  return `(jsonb_typeof(${column} -> '${FROM_MAIN_KEY}') = 'object')`;
}

/** Un campo del segno come testo, sul campo JSON `column` (nomi scritti qui, mai valori). */
export function fromMainFieldSql(column: string, field: "repositoryId" | "repository" | "keyId" | "commit"): string {
  if (!COLUMN.test(column)) throw new Error("fromMainFieldSql: colonna non valida");
  return `(${column} -> '${FROM_MAIN_KEY}' ->> '${field}')`;
}
