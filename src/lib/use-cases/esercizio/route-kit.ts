import "server-only";
/**
 * Le difese delle rotte `/api/agente/*` (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §2): quelle della CLI e
 * della CI, con la chiave dell'agente al posto del token di una persona.
 *
 * - **Nessuna chiave nell'indirizzo**, a ogni metodo: una chiave dell'agente (o della CI) trovata lì si revoca subito
 *   (`esposta`), un token della CLI si segna esposto; 400 `chiave_nell_indirizzo`.
 * - **Niente browser** (`Origin`), **solo JSON**, **al massimo 64 KB**.
 * - **La 0045 pronta**, altrimenti 503 `non_disponibile` (durante il self-heal, o se è fallito).
 * - **La chiave** (`authenticateAgentKey`): né revocata né scaduta, altrimenti 401 `chiave`, senza dire perché.
 * - **I limiti per chiave**: 1.200 letture e 3.600 scritture l'ora (429, con `Retry-After`).
 * - **L'area accesa** per il workspace della chiave: spenta (o il workspace escluso), 503 `area_spenta` con `Retry-After`,
 *   che il modello 1.9.0 legge come «Unbundle non risponde» (il gradino di riserva); le tabelle dei dossier che non
 *   rispondono sono 503 `non_disponibile`. 404 `non_trovato` resta solo per un caso che non è quello della chiave (le rotte,
 *   con `sameCase`): con 401 `chiave` ferma l'agente.
 *
 * Nei log solo codici, nell'area `agente`: mai la chiave, mai il corpo. Mai una persona nelle risposte.
 */
import { appRateLimitExecutor } from "@/lib/connector/app-deps";
import { declaredBodyTooLarge, DEFAULT_TOKEN_PREFIXES, findTokenInUrl, hygieneJson, isJsonContentType } from "@/lib/connector/http-hygiene";
import { consumeRateLimits, rateLimitBucket } from "@/lib/connector/rate-limit";
import { ensureDbSchema } from "@/lib/db/ensure-schema";
import { ensureUcAvailable, UcAccessError } from "@/lib/db/queries/uc-access";
import { authenticateAgentKey, type AgentKeyPrincipal } from "@/lib/db/queries/use-case-agent-keys";
import { esercizioStoreReady } from "@/lib/db/queries/use-case-esercizio-ready";
import { markIntegrationTokenExposed } from "@/lib/db/queries/workspace-integrations";
import { getAppUcExecutor, type UcExecutor } from "@/lib/db/uc-executor";
import { logSafeError } from "@/lib/log/safe-error";
import { CLI_DEVICE_CODE_PREFIX, CLI_TOKEN_PREFIX, hashSecret } from "@/lib/use-cases/cli/codes";
import { readCliBody, revokeCiKeysInUrl } from "@/lib/use-cases/cli/route-kit";
import { isUseCaseHubWorkspace } from "@/lib/use-cases/rollout";
import { AGENT_AREA_OFF_RETRY_SECONDS, AGENT_ERRORS, AGENT_ROUTE_LIMITS, type AgentErrorCode } from "./api";

/** I prefissi dei segreti di Unbundle che le difese riconoscono in un indirizzo, chiave dell'agente compresa. */
const TOKEN_PREFIXES = [...DEFAULT_TOKEN_PREFIXES, CLI_TOKEN_PREFIX, CLI_DEVICE_CODE_PREFIX];

/** Un errore dell'API dell'agente, con lo stato e il messaggio di `AGENT_ERRORS`. */
export function agentError(code: AgentErrorCode, extra: Readonly<Record<string, string>> = {}): Response {
  const e = AGENT_ERRORS[code];
  return hygieneJson({ errore: { codice: code, messaggio: e.message } }, e.status, extra);
}

/** Un errore di un corpo: 400 `dati_non_validi` con il messaggio del controllo. */
export function agentBadRequest(message: string): Response {
  return hygieneJson({ errore: { codice: "dati_non_validi", messaggio: message } }, 400);
}

/** Una risposta dell'agente. */
export function agentJson(body: unknown, headers: Readonly<Record<string, string>> = {}): Response {
  return hygieneJson(body, 200, headers);
}

const RETRY = { "Retry-After": "60" } as const;

/** I controlli prima di leggere la chiave e il corpo. Null se la richiesta passa. */
export async function screenAgentRequest(request: Request, method: "GET" | "POST"): Promise<Response | null> {
  const finding = findTokenInUrl(request.url, { tokenPrefixes: TOKEN_PREFIXES });
  if (finding.found) {
    for (const candidate of finding.candidates) {
      if (!candidate.startsWith(CLI_TOKEN_PREFIX)) continue;
      try {
        await markIntegrationTokenExposed(hashSecret(candidate));
      } catch (error) {
        logSafeError("agente", "segna esposto", error);
      }
    }
    // Le chiavi della CI e (8.3a) dell'agente si revocano subito, come nelle rotte della CLI.
    await revokeCiKeysInUrl(finding.candidates);
    return agentError("chiave_nell_indirizzo");
  }
  if (request.method.toUpperCase() !== method) return agentError("metodo", { Allow: method });
  if (request.headers.get("origin")) return agentError("origine");
  if (method === "POST") {
    if (!isJsonContentType(request.headers.get("content-type"))) return agentError("json");
    if (declaredBodyTooLarge(request.headers, AGENT_ROUTE_LIMITS.bodyBytes)) return agentError("troppo_grande");
  }
  return null;
}

/** Un metodo che la rotta non ha: le stesse difese (una chiave nell'indirizzo si revoca anche qui), poi 405 con `Allow`. */
export async function agentMethodNotAllowed(request: Request, allowed: "GET" | "POST"): Promise<Response> {
  return (await screenAgentRequest(request, allowed)) ?? agentError("metodo", { Allow: allowed });
}

/** L'area per il workspace della chiave: accesa, spenta (o il workspace escluso), o le tabelle dei dossier che non rispondono. */
async function agentArea(workspaceId: string): Promise<"accesa" | "spenta" | "non_disponibile"> {
  if (!isUseCaseHubWorkspace(workspaceId)) return "spenta";
  try {
    await ensureUcAvailable(workspaceId);
    return "accesa";
  } catch (error) {
    if (error instanceof UcAccessError) return error.code === "non_disponibile" ? "non_disponibile" : "spenta";
    throw error;
  }
}

export interface OpenedAgent {
  principal: AgentKeyPrincipal;
  executor: UcExecutor;
}

/**
 * Apre una richiesta dell'agente: le difese, lo schema, la 0045, la chiave, il limite della chiave, l'area. Il caso del corpo
 * (o della query) lo controlla la rotta con `sameCase`.
 */
export async function openAgent(request: Request, input: { method: "GET" | "POST"; write: boolean }): Promise<{ ok: true; value: OpenedAgent } | { ok: false; response: Response }> {
  const screened = await screenAgentRequest(request, input.method);
  if (screened) return { ok: false, response: screened };
  await ensureDbSchema();
  const executor = await getAppUcExecutor();
  if (!(await esercizioStoreReady(executor))) return { ok: false, response: agentError("non_disponibile", RETRY) };
  const principal = await authenticateAgentKey(executor, request.headers.get("authorization"));
  if (!principal) return { ok: false, response: agentError("chiave") };
  const decision = await consumeRateLimits(appRateLimitExecutor, [
    {
      bucket: rateLimitBucket("agente", input.write ? "w" : "r", principal.keyId),
      window: "hour",
      limit: input.write ? AGENT_ROUTE_LIMITS.writesPerHour : AGENT_ROUTE_LIMITS.readsPerHour,
    },
  ]);
  if (!decision.ok) return { ok: false, response: agentError("troppe_richieste", { "Retry-After": String(decision.retryAfterSeconds) }) };
  const area = await agentArea(principal.workspaceId);
  if (area === "non_disponibile") return { ok: false, response: agentError("non_disponibile", RETRY) };
  if (area === "spenta") return { ok: false, response: agentError("area_spenta", { "Retry-After": String(AGENT_AREA_OFF_RETRY_SECONDS) }) };
  return { ok: true, value: { principal, executor } };
}

/** Il corpo JSON di una scrittura (64 KB), o la risposta d'errore: le stesse regole della CLI. */
export const readAgentBody = readCliBody;
