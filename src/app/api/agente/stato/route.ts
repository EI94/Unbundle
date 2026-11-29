import { readAgentState, sameCase } from "@/lib/db/queries/use-case-esercizio-agent";
import { AGENT_STATE_MAX_AGE_SECONDS } from "@/lib/use-cases/esercizio/api";
import { checkAfterResponse } from "@/lib/use-cases/esercizio/after";
import { agentError, agentJson, agentMethodNotAllowed, openAgent } from "@/lib/use-cases/esercizio/route-kit";

/**
 * `GET /api/agente/stato?caso=XX-0049` (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §3.2): acceso o fermo, il
 * gradino, i giudici, con la chiave dell'agente del caso. `Cache-Control: private, max-age=30`: l'agente lo rilegge al più
 * ogni 30 secondi (D4). Un'altra chiave, o un altro caso: 404. Un caso sospeso o chiuso risponde «fermo», con il motivo.
 * Dopo la risposta il controllo degli allarmi del caso, al massimo una volta al minuto.
 */
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const opened = await openAgent(request, { method: "GET", write: false });
  if (!opened.ok) return opened.response;
  const { principal, executor } = opened.value;
  const code = new URL(request.url).searchParams.get("caso") ?? "";
  if (!sameCase(principal, code)) return agentError("non_trovato");
  const state = await readAgentState(executor, principal);
  checkAfterResponse(principal);
  return agentJson(state, { "Cache-Control": `private, max-age=${AGENT_STATE_MAX_AGE_SECONDS}` });
}

/** Solo lettura: 405, dopo le difese. */
export async function POST(request: Request): Promise<Response> {
  return agentMethodNotAllowed(request, "GET");
}
