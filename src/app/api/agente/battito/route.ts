import { recordHeartbeat, sameCase } from "@/lib/db/queries/use-case-esercizio-agent";
import { checkAfterResponse } from "@/lib/use-cases/esercizio/after";
import { parseHeartbeat } from "@/lib/use-cases/esercizio/inputs";
import { agentBadRequest, agentError, agentJson, agentMethodNotAllowed, openAgent, readAgentBody } from "@/lib/use-cases/esercizio/route-kit";

/**
 * `POST /api/agente/battito` (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §3.5): «sono vivo», ogni 15 minuti,
 * solo caso e rilascio. Il primo battito accende l'allarme «L'agente non dà segni»; dopo la risposta il controllo degli
 * allarmi del caso, al massimo una volta al minuto.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const opened = await openAgent(request, { method: "POST", write: true });
  if (!opened.ok) return opened.response;
  const { principal, executor } = opened.value;
  const read = await readAgentBody(request);
  if (!read.ok) return read.response;
  const parsed = parseHeartbeat(read.body);
  if (!parsed.ok) return agentBadRequest(parsed.message);
  if (!sameCase(principal, parsed.value.caseCode)) return agentError("non_trovato");
  await recordHeartbeat(executor, principal, parsed.value.release);
  checkAfterResponse(principal);
  return agentJson({ ricevuto: true });
}

export async function GET(request: Request): Promise<Response> {
  return agentMethodNotAllowed(request, "POST");
}
