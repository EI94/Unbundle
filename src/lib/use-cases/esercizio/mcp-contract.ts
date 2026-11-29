/**
 * Il contratto dell'MCP dell'agente (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §3.6): i tre strumenti per
 * Claude Cowork, che non ha un processo suo da cui mandare le sintesi. Il caso lo dà la chiave dell'agente: nessun argomento
 * `caso`. Le stesse regole delle rotte: `stato` come `GET /api/agente/stato`, `esito` come `POST /api/agente/esiti`,
 * `report_run` come `POST /api/agente/esecuzioni`. Mai testi, mai dati personali, mai chi ha dato un esito.
 *
 * I risultati come gli altri MCP di Unbundle: in `structuredContent` i dati, nel testo la loro forma da leggere; gli errori
 * con `isError: true` e `{ error, message }`.
 *
 * Modulo puro: import relativi `.ts`.
 */
import { HUMAN_OUTCOMES, RUN_OUTCOMES, STEPS, TRIAL_ARMS } from "./vocab.ts";

export const AGENT_MCP_SERVER_INFO = Object.freeze({ name: "unbundle-agente", title: "Unbundle · l'agente del caso", version: "1.0.0" });

export const AGENT_MCP_TOOL_NAMES = ["stato", "esito", "report_run"] as const;
export type AgentMcpToolName = (typeof AGENT_MCP_TOOL_NAMES)[number];

export function isAgentMcpToolName(name: unknown): name is AgentMcpToolName {
  return typeof name === "string" && (AGENT_MCP_TOOL_NAMES as readonly string[]).includes(name);
}

/** Le istruzioni del server: brevi, per Cowork. */
export function agentMcpInstructions(code: string): string {
  return [
    `MCP dell'agente del caso ${code} in Unbundle.`,
    "Prima di agire leggi «stato»: se acceso è false, non agire e passa il lavoro a una persona. Cowork lavora solo fino al gradino 2.",
    "Alla fine di ogni esecuzione chiama «report_run» con i soli numeri e codici (mai testi né dati personali).",
    "Quando la persona decide sull'uscita, chiama «esito»: accettata, corretta o rifiutata (in ombra: uguale o diversa).",
  ].join("\n");
}

const runRef = { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$", description: "L'id dell'esecuzione: lo stesso per report_run ed esito." };

/** Le definizioni per `tools/list`, senza `outputSchema`. */
export function agentMcpToolDefinitions() {
  return [
    {
      name: "stato",
      title: "Lo stato dell'agente",
      description: "Acceso o fermo, il gradino di autonomia, i giudici. Rileggilo al più ogni 30 secondi.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    {
      name: "esito",
      title: "L'esito della persona",
      description: "L'esito della persona su un'uscita dell'agente. Il primo vale. Mai chi l'ha dato, mai il testo.",
      inputSchema: {
        type: "object",
        properties: { esecuzione: runRef, esito: { type: "string", enum: [...HUMAN_OUTCOMES] } },
        required: ["esecuzione", "esito"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: "report_run",
      title: "La sintesi di un'esecuzione",
      description: "La sintesi di un'esecuzione: solo numeri e codici, mai testi né dati personali (contratto 5).",
      inputSchema: {
        type: "object",
        properties: {
          id: runRef,
          versione: { type: "string", maxLength: 20 },
          esito: { type: "string", enum: [...RUN_OUTCOMES] },
          durata_ms: { type: "number", minimum: 0 },
          costo_eur: { type: ["number", "null"], minimum: 0 },
          costo_usd: { type: ["number", "null"], minimum: 0 },
          modelli: { type: "object", additionalProperties: { type: "string" } },
          token: { type: "object", properties: { ingresso: { type: "integer", minimum: 0 }, uscita: { type: "integer", minimum: 0 } }, additionalProperties: false },
          traccia: { type: ["string", "null"], maxLength: 64 },
          quando: { type: "string", description: "L'istante ISO dell'esecuzione." },
          rilascio: { type: ["string", "null"], pattern: "^[0-9a-f]{7,40}$" },
          gradino: { type: ["string", "null"], enum: [...STEPS, null] },
          riserva: { type: ["boolean", "null"] },
          regole: { type: ["integer", "null"], minimum: 0, maximum: 100 },
          unita: { type: ["integer", "null"], minimum: 0 },
          braccio: { type: ["string", "null"], enum: [...TRIAL_ARMS, null] },
          prova: { type: ["object", "null"], properties: { ruolo: { type: "string" }, modello: { type: "string" } }, additionalProperties: false },
        },
        required: ["esito", "durata_ms", "quando"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
  ];
}

export type AgentMcpToolResult = { content: { type: "text"; text: string }[]; structuredContent: Record<string, unknown>; isError?: boolean };

export function agentMcpResult(data: Record<string, unknown>): AgentMcpToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

export function agentMcpError(code: string, message: string): AgentMcpToolResult {
  return { content: [{ type: "text", text: message }], structuredContent: { error: code, message }, isError: true };
}
