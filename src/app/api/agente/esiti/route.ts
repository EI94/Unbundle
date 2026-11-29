import { recordOutcome, sameCase } from "@/lib/db/queries/use-case-esercizio-agent";
import { parseOutcome } from "@/lib/use-cases/esercizio/inputs";
import { agentBadRequest, agentError, agentJson, agentMethodNotAllowed, openAgent, readAgentBody } from "@/lib/use-cases/esercizio/route-kit";

/**
 * `POST /api/agente/esiti` (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §3.3): l'esito della persona su
 * un'esecuzione già arrivata con la sua sintesi. Il primo vale: ripetuto risponde `ripetuto: true`. Mai chi l'ha dato, mai
 * il testo. Un'esecuzione che non è ancora arrivata: 409 `esecuzione_sconosciuta`, da riprovare.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const opened = await openAgent(request, { method: "POST", write: true });
  if (!opened.ok) return opened.response;
  const { principal, executor } = opened.value;
  const read = await readAgentBody(request);
  if (!read.ok) return read.response;
  const parsed = parseOutcome(read.body);
  if (!parsed.ok) return agentBadRequest(parsed.message);
  if (!sameCase(principal, parsed.value.caseCode)) return agentError("non_trovato");
  const r = await recordOutcome(executor, principal, parsed.value);
  if (r === "unknown") return agentError("esecuzione_sconosciuta");
  return agentJson(r === "registered" ? { registrato: true } : { registrato: false, ripetuto: true });
}

export async function GET(request: Request): Promise<Response> {
  return agentMethodNotAllowed(request, "POST");
}
