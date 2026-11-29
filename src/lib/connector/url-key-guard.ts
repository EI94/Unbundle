/**
 * (Rilascio 8.3a, revisione di sicurezza) Le chiavi che si revocano da sole quando si vedono dentro un indirizzo: la chiave
 * dell'agente (`ub_run_…`) e quella della CI (`ub_ci_…`). Il proxy le cerca in ogni indirizzo di `/api/*`, anche nelle
 * rotte che non le usano (i MCP dei casi, le pagine pubbliche): una chiave finita in un indirizzo è nei log di qualcuno.
 *
 * Solo il riconoscimento, senza database: la revoca la fa chi chiama (`revokeCiKeysInUrl`, che revoca anche le chiavi
 * dell'agente). Modulo puro: lo usano il proxy e le prove.
 */
import { findTokenInUrl } from "./http-hygiene.ts";

/** I prefissi delle chiavi che si revocano da sole, viste in un indirizzo. */
export const SELF_REVOKING_PREFIXES: readonly string[] = Object.freeze(["ub_run_", "ub_ci_"]);

/** Il messaggio della risposta 400, lo stesso dell'API dell'agente. */
export const URL_KEY_REFUSAL = "La chiave non va mai nell'indirizzo: è stata bloccata. Serve una chiave nuova.";

/**
 * Le chiavi dell'agente o della CI dentro un indirizzo (nel percorso o nella query, anche codificate), con i candidati
 * tagliati alla lunghezza della chiave. Vuoto per un indirizzo qualunque: il controllo veloce viene prima.
 */
export function leakedKeysInUrl(url: string): string[] {
  if (!/ub(?:_|%5f)(?:run|ci)(?:_|%5f)/i.test(url)) return [];
  return findTokenInUrl(url, { tokenPrefixes: SELF_REVOKING_PREFIXES, paramNames: [] }).candidates;
}
