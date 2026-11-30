/**
 * Il token OIDC di GitHub Actions (impostazioni e prove G2 solo dalla CI di main, decisione del titolare): la prova che un
 * invio della CI viene da un push su `main` del repository della chiave, e non da un ramo qualunque che legge il segreto
 * `UNBUNDLE_CI_TOKEN`. Il modello 1.9.0 lo manda nell'intestazione `X-Unbundle-Oidc`, chiesto con l'audience `unbundle`.
 *
 * Il token vale solo se:
 * - è un JWT RS256 firmato con una chiave di GitHub (`kid` nell'insieme di https://token.actions.githubusercontent.com/
 *   .well-known/jwks, letto con un tempo massimo e tenuto in memoria; un `kid` nuovo fa rileggere l'insieme, al più una volta
 *   al minuto);
 * - `iss` è https://token.actions.githubusercontent.com, `aud` è (o contiene) `unbundle`, non è scaduto (con un margine di
 *   un minuto sull'orologio) e non è di domani;
 * - `repository` è il repository della chiave della CI (senza badare alle maiuscole), con un `repository_id`; se la chiave è
 *   già legata a un `repository_id` (quello del suo primo token verificato), lo stesso: un repository cancellato e ricreato
 *   da altri con lo stesso nome ha un altro id; `ref` è `refs/heads/main` (Unbundle non conosce il ramo predefinito dei
 *   repository), `event_name` è `push` e `sha` è il commit del corpo.
 * Mai il token nei log o nelle risposte: solo il motivo, con un codice.
 *
 * Modulo puro: `node:crypto` e le dipendenze passate da fuori (l'insieme delle chiavi, l'orologio); gira con `node --test`.
 */
import { createPublicKey, verify as verifySignature, type KeyObject } from "node:crypto";

export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
export const GITHUB_OIDC_JWKS_URL = `${GITHUB_OIDC_ISSUER}/.well-known/jwks`;
/** L'audience che il modello chiede a GitHub (`core.getIDToken("unbundle")`). */
export const UNBUNDLE_OIDC_AUDIENCE = "unbundle";
/** L'intestazione con il token (mai nell'indirizzo, mai nel corpo). */
export const OIDC_HEADER = "x-unbundle-oidc";
/** Il margine sull'orologio, in secondi. */
export const OIDC_CLOCK_SKEW_SECONDS = 60;
/** Un token più lungo non è di GitHub (i suoi stanno sotto i 2 KB). */
export const OIDC_MAX_TOKEN_CHARS = 8192;
/** Il ramo di main: le impostazioni e le prove G2 arrivano solo da lì. */
export const OIDC_MAIN_REF = "refs/heads/main";

/** Perché un token non vale (il codice va nei log; la risposta dice solo «solo da main»). */
export type OidcFailure =
  | "assente"
  | "malformato"
  | "algoritmo"
  | "chiave_sconosciuta"
  | "firma"
  | "emittente"
  | "destinatario"
  | "scaduto"
  | "non_ancora_valido"
  | "repository"
  | "repository_id"
  | "ramo"
  | "evento"
  | "commit"
  | "jwks_non_disponibile";

/**
 * Che cosa deve dire il token: il repository della chiave, i rami ammessi, il commit del corpo e, se la chiave è già legata a
 * un repository, il suo `repository_id` (null o assente: una chiave nuova, che si lega al primo token verificato).
 */
export interface OidcExpectation {
  repository: string;
  repositoryId?: string | null;
  refs: readonly string[];
  sha: string;
}

/** I fatti di un token valido, da scrivere con l'invio (mai una persona: niente `actor`). */
export interface VerifiedOidc {
  repository: string;
  repositoryId: string;
  ref: string;
  sha: string;
  runId: string | null;
  runAttempt: string | null;
  workflowRef: string | null;
}

export type OidcVerdict = { ok: true; claims: VerifiedOidc } | { ok: false; reason: OidcFailure };

/** L'insieme delle chiavi di GitHub: la chiave di un `kid`, null se non c'è, «non_disponibile» se non si legge. */
export interface JwksSource {
  key(kid: string): Promise<KeyObject | null | "non_disponibile">;
}

const B64URL = /^[A-Za-z0-9_-]+$/;
const KID = /^[A-Za-z0-9._-]{1,200}$/;

function decodeJson(part: string): Record<string, unknown> | null {
  if (!B64URL.test(part)) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const numeric = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** `repository_id` e `run_id` arrivano come testo di cifre (a volte come numero): sempre testo. */
const digits = (v: unknown): string | null => (typeof v === "string" && /^[0-9]{1,20}$/.test(v) ? v : typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? String(v) : null);

/**
 * Verifica il token di GitHub Actions contro `expect`. `now`: millisecondi (l'orologio di chi chiama). Prima la forma e la
 * firma (con la chiave del suo `kid`), poi le affermazioni, in quest'ordine: emittente, destinatario, tempi, repository (il
 * nome, poi l'id), ramo, evento, commit. Un token senza `repository_id` non è di GitHub: malformato.
 */
export async function verifyGithubOidc(token: string | null | undefined, expect: OidcExpectation, deps: { jwks: JwksSource; now: () => number }): Promise<OidcVerdict> {
  const fail = (reason: OidcFailure): OidcVerdict => ({ ok: false, reason });
  if (typeof token !== "string" || token.trim() === "") return fail("assente");
  const raw = token.trim();
  if (raw.length > OIDC_MAX_TOKEN_CHARS) return fail("malformato");
  const parts = raw.split(".");
  if (parts.length !== 3 || !B64URL.test(parts[2])) return fail("malformato");
  const header = decodeJson(parts[0]);
  const claims = decodeJson(parts[1]);
  if (!header || !claims) return fail("malformato");
  if (header.alg !== "RS256") return fail("algoritmo");
  const kid = str(header.kid);
  if (!kid || !KID.test(kid)) return fail("malformato");
  const key = await deps.jwks.key(kid);
  if (key === "non_disponibile") return fail("jwks_non_disponibile");
  if (key === null) return fail("chiave_sconosciuta");
  let signed = false;
  try {
    signed = verifySignature("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"));
  } catch {
    signed = false;
  }
  if (!signed) return fail("firma");

  if (claims.iss !== GITHUB_OIDC_ISSUER) return fail("emittente");
  const aud = claims.aud;
  if (!(aud === UNBUNDLE_OIDC_AUDIENCE || (Array.isArray(aud) && aud.includes(UNBUNDLE_OIDC_AUDIENCE)))) return fail("destinatario");
  const nowSeconds = Math.floor(deps.now() / 1000);
  const exp = numeric(claims.exp);
  if (exp === null || nowSeconds > exp + OIDC_CLOCK_SKEW_SECONDS) return fail("scaduto");
  const nbf = numeric(claims.nbf);
  const iat = numeric(claims.iat);
  if ((nbf !== null && nbf > nowSeconds + OIDC_CLOCK_SKEW_SECONDS) || (iat !== null && iat > nowSeconds + OIDC_CLOCK_SKEW_SECONDS)) return fail("non_ancora_valido");

  const repository = str(claims.repository);
  if (!repository || repository.toLowerCase() !== expect.repository.toLowerCase()) return fail("repository");
  const repositoryId = digits(claims.repository_id);
  if (!repositoryId) return fail("malformato");
  if (expect.repositoryId && repositoryId !== expect.repositoryId) return fail("repository_id");
  const ref = str(claims.ref);
  if (!ref || !expect.refs.includes(ref)) return fail("ramo");
  if (claims.event_name !== "push") return fail("evento");
  const sha = str(claims.sha);
  if (!sha || sha.toLowerCase() !== expect.sha.toLowerCase()) return fail("commit");
  return {
    ok: true,
    claims: {
      repository,
      repositoryId,
      ref,
      sha: sha.toLowerCase(),
      runId: digits(claims.run_id),
      runAttempt: digits(claims.run_attempt),
      workflowRef: str(claims.workflow_ref),
    },
  };
}

// ─── L'insieme delle chiavi di GitHub, in memoria ─────────────────────

/**
 * Le chiavi lette restano buone un'ora; un `kid` sconosciuto fa rileggere, al più una volta al minuto. Con GitHub che non
 * risponde valgono le chiavi già lette, ma al più un giorno dall'ultima lettura riuscita: poi «non disponibile».
 */
export const JWKS_TTL_MS = 60 * 60_000;
export const JWKS_REFETCH_MIN_MS = 60_000;
export const JWKS_TIMEOUT_MS = 3_000;
export const JWKS_STALE_MAX_MS = 24 * 60 * 60_000;

/** Le chiavi RSA di firma di un insieme JWKS (`kty: RSA`, per la firma, RS256 o senza `alg`, da 2048 bit), per `kid`. */
export function parseJwks(body: unknown): Map<string, KeyObject> {
  const out = new Map<string, KeyObject>();
  const keys = typeof body === "object" && body !== null && Array.isArray((body as { keys?: unknown }).keys) ? (body as { keys: unknown[] }).keys : [];
  for (const raw of keys) {
    if (typeof raw !== "object" || raw === null) continue;
    const jwk = raw as Record<string, unknown>;
    const kid = str(jwk.kid);
    if (!kid || !KID.test(kid) || jwk.kty !== "RSA" || typeof jwk.n !== "string" || typeof jwk.e !== "string") continue;
    if (jwk.use !== undefined && jwk.use !== "sig") continue;
    if (jwk.alg !== undefined && jwk.alg !== "RS256") continue;
    try {
      const key = createPublicKey({ key: { kty: "RSA", n: jwk.n, e: jwk.e }, format: "jwk" });
      // Le chiavi di GitHub sono da 2048 bit in su: una più corta non è sua.
      if ((key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048) out.set(kid, key);
    } catch {
      // Una chiave che non si legge non c'è.
    }
  }
  return out;
}

/**
 * L'insieme delle chiavi di GitHub, letto da `url` con `fetch` (al più `timeoutMs`) e tenuto in memoria `ttlMs`. Se la
 * lettura non riesce si usano le chiavi già lette, anche vecchie ma al più `staleMaxMs` dall'ultima lettura riuscita; senza,
 * o più vecchie, «non_disponibile».
 */
export function cachedJwks(
  o: { fetch?: typeof fetch; now?: () => number; url?: string; timeoutMs?: number; ttlMs?: number; refetchMinMs?: number; staleMaxMs?: number } = {},
): JwksSource {
  const url = o.url ?? GITHUB_OIDC_JWKS_URL;
  // L'orologio letto a ogni chiamata (non la funzione di adesso): le prove con il database lo spostano avanti.
  const now = o.now ?? (() => Date.now());
  const ttl = o.ttlMs ?? JWKS_TTL_MS;
  const refetchMin = o.refetchMinMs ?? JWKS_REFETCH_MIN_MS;
  const staleMax = o.staleMaxMs ?? JWKS_STALE_MAX_MS;
  let keys = new Map<string, KeyObject>();
  let fetchedAt = -Infinity;
  let triedAt = -Infinity;
  /** L'ultima lettura è riuscita: un `kid` che manca allora è davvero sconosciuto. */
  let lastOk = false;
  const refresh = async (): Promise<void> => {
    triedAt = now();
    lastOk = false;
    try {
      const doFetch = o.fetch ?? globalThis.fetch;
      const response = await doFetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(o.timeoutMs ?? JWKS_TIMEOUT_MS), redirect: "error" });
      if (!response.ok) return;
      const parsed = parseJwks(await response.json());
      if (parsed.size === 0) return;
      keys = parsed;
      fetchedAt = now();
      lastOk = true;
    } catch {
      // GitHub non risponde: restano le chiavi di prima.
    }
  };
  return {
    async key(kid) {
      if (now() - fetchedAt < ttl && keys.has(kid)) return keys.get(kid) ?? null;
      // Vecchie, oppure un `kid` che non conosciamo (GitHub ruota le chiavi): si rilegge, ma al più una volta al minuto.
      if (now() - triedAt >= refetchMin) await refresh();
      // Anche vecchia: con GitHub che non risponde vale la chiave che avevamo, ma al più un giorno.
      if (keys.has(kid)) return now() - fetchedAt < staleMax ? (keys.get(kid) ?? null) : "non_disponibile";
      return lastOk ? null : "non_disponibile";
    },
  };
}

/** L'insieme di GitHub per tutta l'app: una sola copia in memoria per processo. */
let githubJwks: JwksSource | null = null;
export function githubJwksSource(): JwksSource {
  githubJwks ??= cachedJwks();
  return githubJwks;
}
