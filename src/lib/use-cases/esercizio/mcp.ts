import "server-only";
/**
 * L'MCP dell'agente (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §3.6): `POST /api/agente/mcp`, Streamable
 * HTTP senza stato, risposte JSON, con `serveStatelessMcp` come gli altri MCP di Unbundle.
 *
 * 1. Ingresso come le rotte dell'agente (`openAgent`): nessuna chiave nell'indirizzo, solo POST, niente `Origin`, JSON,
 *    64 KB, la chiave dell'agente, il limite della chiave (una scrittura per richiesta), l'area accesa.
 * 2. I tre strumenti (`mcp-contract.ts`), sul caso della chiave: `stato`, `esito`, `report_run`.
 * 3. Nei log solo codici (area `agente-mcp`): lo strumento, l'esito, la durata. Mai la chiave, gli argomenti o i testi.
 */
import { logMcpCall } from "@/lib/connector/call-log";
import { readJsonBodyLimited, withHygieneHeaders } from "@/lib/connector/http-hygiene";
import { serveStatelessMcp } from "@/lib/connector/mcp-server";
import { readAgentState, recordOutcome, recordRunSummary } from "@/lib/db/queries/use-case-esercizio-agent";
import { logSafeError } from "@/lib/log/safe-error";
import { AGENT_ERRORS, AGENT_ROUTE_LIMITS } from "./api";
import { checkAfterResponse } from "./after";
import { parseOutcome, parseRunSummary } from "./inputs";
import {
  AGENT_MCP_SERVER_INFO,
  AGENT_MCP_TOOL_NAMES,
  agentMcpError,
  agentMcpInstructions,
  agentMcpResult,
  agentMcpToolDefinitions,
  isAgentMcpToolName,
  type AgentMcpToolResult,
} from "./mcp-contract";
import { agentError, openAgent, type OpenedAgent } from "./route-kit";

export const AGENT_MCP_LOG_AREA = "agente-mcp";

async function callTool(name: string, args: unknown, opened: OpenedAgent): Promise<AgentMcpToolResult> {
  const { principal, executor } = opened;
  if (name === "stato") return agentMcpResult({ ...(await readAgentState(executor, principal)) });
  if (name === "esito") {
    const parsed = parseOutcome(args, { caseFromKey: principal.code });
    if (!parsed.ok) return agentMcpError("dati_non_validi", parsed.message);
    const r = await recordOutcome(executor, principal, parsed.value);
    if (r === "unknown") return agentMcpError("esecuzione_sconosciuta", AGENT_ERRORS.esecuzione_sconosciuta.message);
    return agentMcpResult(r === "registered" ? { registrato: true } : { registrato: false, ripetuto: true });
  }
  const parsed = parseRunSummary(args, new Date(), { caseFromKey: principal.code });
  if (!parsed.ok) return agentMcpError("dati_non_validi", parsed.message);
  const r = await recordRunSummary(executor, principal, parsed.value);
  checkAfterResponse(principal);
  return agentMcpResult(r.repeated ? { ricevuta: true, ripetuta: true } : { ricevuta: true });
}

export async function handleAgentMcpRequest(request: Request): Promise<Response> {
  const started = performance.now();
  const opened = await openAgent(request, { method: "POST", write: true });
  if (!opened.ok) {
    logMcpCall({ area: AGENT_MCP_LOG_AREA, tool: null, knownTools: AGENT_MCP_TOOL_NAMES, outcome: `http_${opened.response.status}`, durationMs: performance.now() - started, tokenId: null });
    return opened.response;
  }
  const body = await readJsonBodyLimited(request, AGENT_ROUTE_LIMITS.bodyBytes);
  if (!body.ok) return agentError(body.code === "payload_too_large" ? "troppo_grande" : "json");
  // (Revisione, sicurezza) Niente batch JSON-RPC: il limite della chiave conta una richiesta, una sola chiamata.
  if (Array.isArray(body.value)) {
    logMcpCall({ area: AGENT_MCP_LOG_AREA, tool: null, knownTools: AGENT_MCP_TOOL_NAMES, outcome: "batch", durationMs: performance.now() - started, tokenId: opened.value.principal.keyId });
    return agentError("batch");
  }
  const keyId = opened.value.principal.keyId;
  let response: Response;
  try {
    response = await serveStatelessMcp(request, {
      serverInfo: AGENT_MCP_SERVER_INFO,
      instructions: agentMcpInstructions(opened.value.principal.code),
      tools: agentMcpToolDefinitions(),
      parsedBody: body.value,
      async callTool(name, args) {
        const t0 = performance.now();
        if (!isAgentMcpToolName(name)) return null;
        let result: AgentMcpToolResult;
        try {
          result = await callTool(name, args, opened.value);
        } catch (error) {
          logSafeError(AGENT_MCP_LOG_AREA, "strumento", error, { tool: name });
          result = agentMcpError("errore", "Qualcosa non ha funzionato: riprova.");
        }
        logMcpCall({ area: AGENT_MCP_LOG_AREA, tool: name, knownTools: AGENT_MCP_TOOL_NAMES, outcome: result.isError ? String(result.structuredContent.error) : "ok", durationMs: performance.now() - t0, tokenId: keyId });
        return result;
      },
    });
  } catch (error) {
    logSafeError(AGENT_MCP_LOG_AREA, "server", error);
    return agentError("non_disponibile");
  }
  return withHygieneHeaders(response);
}
