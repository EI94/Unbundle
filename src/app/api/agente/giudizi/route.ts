import { recordJudgments, sameCase } from "@/lib/db/queries/use-case-esercizio-agent";
import { parseJudgments } from "@/lib/use-cases/esercizio/inputs";
import { agentBadRequest, agentError, agentJson, agentMethodNotAllowed, openAgent, readAgentBody } from "@/lib/use-cases/esercizio/route-kit";

/**
 * `POST /api/agente/giudizi` (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §3.4): i giudizi a campione di
 * un'esecuzione, al massimo 10: il giudice, se passa, il criterio, il modello e il costo. Mai il testo del giudizio. Un
 * giudizio per esecuzione e giudice: ripetuto non cambia niente.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const opened = await openAgent(request, { method: "POST", write: true });
  if (!opened.ok) return opened.response;
  const { principal, executor } = opened.value;
  const read = await readAgentBody(request);
  if (!read.ok) return read.response;
  const parsed = parseJudgments(read.body);
  if (!parsed.ok) return agentBadRequest(parsed.message);
  if (!sameCase(principal, parsed.value.caseCode)) return agentError("non_trovato");
  const r = await recordJudgments(executor, principal, parsed.value);
  return agentJson({ registrati: r.registered, ripetuti: r.repeated });
}

export async function GET(request: Request): Promise<Response> {
  return agentMethodNotAllowed(request, "POST");
}
