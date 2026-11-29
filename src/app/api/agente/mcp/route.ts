import { handleAgentMcpRequest } from "@/lib/use-cases/esercizio/mcp";
import { agentMethodNotAllowed } from "@/lib/use-cases/esercizio/route-kit";

/**
 * `POST /api/agente/mcp` (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §3.6): l'MCP dell'agente per Claude
 * Cowork, con la chiave dell'agente del caso: `stato`, `esito`, `report_run`.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  return handleAgentMcpRequest(request);
}

/** Solo POST: 405, dopo le difese (una chiave nell'indirizzo si revoca anche qui). */
export async function GET(request: Request): Promise<Response> {
  return agentMethodNotAllowed(request, "POST");
}
