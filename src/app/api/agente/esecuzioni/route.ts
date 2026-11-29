import { recordRunSummary, sameCase } from "@/lib/db/queries/use-case-esercizio-agent";
import { checkAfterResponse } from "@/lib/use-cases/esercizio/after";
import { parseRunSummary } from "@/lib/use-cases/esercizio/inputs";
import { agentBadRequest, agentError, agentJson, agentMethodNotAllowed, openAgent, readAgentBody } from "@/lib/use-cases/esercizio/route-kit";

/**
 * `POST /api/agente/esecuzioni` (rilascio 8.3a, A0; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §3.1): la sintesi di
 * un'esecuzione (contratto 5), con la chiave dell'agente del caso (`Authorization: Bearer ub_run_…`).
 *
 * - Il corpo del modello di oggi (1.6.0) vale così com'è; quello del modello 1.N aggiunge `id`, `rilascio`, `gradino`,
 *   `riserva`, `regole`, `unita`, `braccio`, `prova`, `costo_usd`. Un campo fuori elenco si rifiuta: mai testi.
 * - Il caso è quello della chiave (un altro: 404). Con `id` la sintesi si riceve una volta sola (`ripetuta: true`).
 * - Dopo la risposta il controllo degli allarmi del caso, al massimo una volta al minuto.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const opened = await openAgent(request, { method: "POST", write: true });
  if (!opened.ok) return opened.response;
  const { principal, executor } = opened.value;
  const read = await readAgentBody(request);
  if (!read.ok) return read.response;
  const parsed = parseRunSummary(read.body, new Date());
  if (!parsed.ok) return agentBadRequest(parsed.message);
  if (!sameCase(principal, parsed.value.caseCode)) return agentError("non_trovato");
  const r = await recordRunSummary(executor, principal, parsed.value);
  checkAfterResponse(principal);
  return agentJson(r.repeated ? { ricevuta: true, ripetuta: true } : { ricevuta: true });
}

/** Solo scrittura: 405, dopo le difese (una chiave nell'indirizzo si revoca anche qui). */
export async function GET(request: Request): Promise<Response> {
  return agentMethodNotAllowed(request, "POST");
}
