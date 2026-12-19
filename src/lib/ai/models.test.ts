import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { generateObject, generateText, NoObjectGeneratedError, readUIMessageStream, stepCountIs, streamText, tool, type UIMessage } from "ai";
import { z } from "zod";
import { ev, fakeClaude, message, recordLogs, refusal, sse, THINKING, type Captured, type Reply } from "./claude-test-kit.ts";
import { progressItems, toolNameOf } from "../../components/agent/chat-view.ts";
import {
  CLAUDE_MODEL,
  CLAUDE_TASKS,
  ClaudeRefusalError,
  claudeCallSettings,
  CHAT_ANSWER_RESERVE_MS,
  CHAT_TOOLS_LEAD_MS,
  MIN_MODEL_CALL_MS,
  chatDeadline,
  chatToolsDeadline,
  claudeStopSummary,
  lastStepRefused,
  logClaudeStop,
  logClaudeTimeout,
  stopAtDeadline,
  stoppedByDeadline,
  throwIfRefused,
  timeUntil,
  WEB_SEARCH_TIMEOUT_MS,
  CONTEXT_ASK_TIMEOUT_MS,
  CONTEXT_BRIEF_TIMEOUT_MS,
  CONTEXT_NIGHTLY_READ_TIMEOUT_MS,
  CONTEXT_READ_TIMEOUT_MS,
  type ClaudeTask,
} from "./models.ts";
import { buildReadPrompt } from "../context/read/prompt.ts";
import { contextReadSchema } from "../context/read/schema.ts";

// (Migrazione a Claude Sonnet 5.5) Le richieste vere di @ai-sdk/anthropic, senza rete: il provider finto di
// claude-test-kit.ts (`createAnthropic({ apiKey: "test", fetch })`) registra indirizzo, intestazione beta e corpo, e
// risponde come l'API di Claude (JSON, o eventi SSE per lo streaming). Nessuna chiave vera, nessuna chiamata all'API.

/** Che cosa ogni richiesta a Claude Sonnet 5.5 deve avere, e che cosa non deve mai avere (un 400). */
function assertSonnet55Request(request: Captured, task: ClaudeTask) {
  const settings: { effort: string; maxOutputTokens: number; fallbacks: boolean; progressUpdates?: boolean } = CLAUDE_TASKS[task];
  const { body } = request;
  assert.equal(request.url.pathname, "/v1/messages");
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.equal(body.max_tokens, settings.maxOutputTokens, "il limite del compito, mai i 128000 dell'SDK");
  assert.equal((body.output_config as { effort?: string } | undefined)?.effort, settings.effort);
  for (const key of ["temperature", "top_p", "top_k"]) assert.equal(key in body, false, `${key} non si manda`);
  // Ragionamento adattivo: `thinking` assente, o adattivo con le sole note tra i tool (la chat); mai `disabled`,
  // mai un budget.
  if (settings.progressUpdates) {
    assert.deepEqual(body.thinking, { type: "adaptive", display: "updates" });
    assert.ok(request.betas.includes("thinking-display-updates-2026-08-18"), "la beta delle note tra i tool");
  } else {
    assert.equal("thinking" in body, false, `thinking: ${JSON.stringify(body.thinking)}`);
    assert.equal(request.betas.includes("thinking-display-updates-2026-08-18"), false);
  }
  const toolChoice = body.tool_choice as { type?: string } | undefined;
  assert.ok(toolChoice === undefined || toolChoice.type === "auto", `tool_choice forzato: ${JSON.stringify(toolChoice)}`);
  const messages = body.messages as Array<{ role: string }>;
  assert.equal(messages[0].role, "user", "il primo messaggio è dell'utente: uno dell'assistente è un 400 (src/lib/ai/chat-history.ts)");
  assert.equal(messages[messages.length - 1].role === "assistant", false, "nessun prefill");
  assert.equal(body.fallbacks, settings.fallbacks ? "default" : undefined);
  assert.equal(request.betas.includes("server-side-fallback-2026-07-01"), settings.fallbacks);
}

test("un solo modello, claude-sonnet-5-5; ogni chiamata ha sforzo, limite dei token e ripiego espliciti", () => {
  assert.equal(CLAUDE_MODEL, "claude-sonnet-5-5");
  for (const task of Object.keys(CLAUDE_TASKS) as ClaudeTask[]) {
    const { effort, maxOutputTokens, fallbacks, progressUpdates }: { effort: string; maxOutputTokens: number; fallbacks: boolean; progressUpdates?: boolean } =
      CLAUDE_TASKS[task];
    assert.ok(effort === "low" || effort === "medium", `${task}: sforzo ${effort}`);
    // Il ragionamento adattivo conta nel limite: mai sotto 16000; oltre 32000 nei 300 secondi non finirebbe.
    assert.ok(maxOutputTokens >= 16_000 && maxOutputTokens <= 32_000, `${task}: ${maxOutputTokens}`);
    const settings = claudeCallSettings(task);
    assert.equal(settings.maxOutputTokens, maxOutputTokens);
    // Sforzo, ripiego e note tra i tool: niente modalità dell'output strutturato (la sceglie l'SDK), mai
    // `thinking` diverso da adattivo.
    assert.deepEqual(settings.providerOptions, {
      anthropic: {
        effort,
        ...(fallbacks ? { fallbacks: "default" } : {}),
        ...(progressUpdates ? { thinking: { type: "adaptive", display: "updates" } } : {}),
      },
    });
  }
  assert.equal(CLAUDE_TASKS.chat.effort, "medium", "la chat chiama più tool che salvano in un turno");
  assert.equal(CLAUDE_TASKS.chat.fallbacks, false, "la chat a più passi: niente ripiego lato server");
  assert.deepEqual(
    (Object.keys(CLAUDE_TASKS) as ClaudeTask[]).filter((task) => "progressUpdates" in CLAUDE_TASKS[task]),
    ["chat"],
    "le note tra i tool solo dove un'interfaccia le mostra",
  );
  assert.ok(WEB_SEARCH_TIMEOUT_MS >= 15_000 && WEB_SEARCH_TIMEOUT_MS <= 60_000, "la ricerca sta dentro i 120 secondi della chat");
});

test("generateObject: JSON in output_config.format, niente tool forzato; l'oggetto si legge dopo un blocco di ragionamento", async () => {
  const schema = z.object({
    useCases: z.array(
      z.object({
        title: z.string(),
        impactEconomic: z.number().min(1).max(5),
        leverType: z.enum(["revenue_growth", "cost_reduction"]),
        timeline: z.string().optional(),
      }),
    ),
  });
  const answer = { useCases: [{ title: "Verbali automatici", impactEconomic: 4, leverType: "cost_reduction" }] };
  const { provider, requests } = fakeClaude([message([THINKING, { type: "text", text: JSON.stringify(answer) }])]);
  const result = await generateObject({
    model: provider(CLAUDE_MODEL),
    ...claudeCallSettings("useCases"),
    schema,
    prompt: "Genera gli use case.",
  });
  assert.deepEqual(result.object, answer);
  assert.deepEqual(result.warnings ?? [], [], "nessun parametro riscritto o tolto dall'SDK");
  assert.equal(requests.length, 1);
  const [request] = requests;
  assertSonnet55Request(request, "useCases");
  assert.equal(request.body.max_tokens, 32_000);
  assert.equal(request.body.tools, undefined, "nessun tool `json`");
  assert.equal(request.body.tool_choice, undefined);
  const format = (request.body.output_config as { format?: { type: string; schema: unknown } }).format;
  assert.equal(format?.type, "json_schema");
  assert.equal(/"minimum"|"maximum"/.test(JSON.stringify(format?.schema)), false, "i limiti 1-5 vanno nelle descrizioni");
  // La rivalidazione con zod resta: un punteggio fuori scala non passa.
  assert.equal(schema.safeParse({ useCases: [{ ...answer.useCases[0], impactEconomic: 7 }] }).success, false);
});

test("generateObject: un rifiuto senza testo non diventa un oggetto (errore con finishReason «content-filter»)", async () => {
  const { provider } = fakeClaude([
    message([], "refusal", { stop_details: { type: "refusal", category: "general_harms", explanation: null } }),
  ]);
  await assert.rejects(
    generateObject({ model: provider(CLAUDE_MODEL), ...claudeCallSettings("report"), schema: z.object({ executiveSummary: z.string() }), prompt: "Genera il report." }),
    (error: { finishReason?: string }) => error.finishReason === "content-filter",
  );
});

test("generateObject: un rifiuto con il JSON completo torna come oggetto; throwIfRefused lo ferma, nel log solo motivo e categoria", async (t) => {
  const lines = recordLogs(t);
  const answer = { executiveSummary: "Sintesi riservata del cliente." };
  const { provider } = fakeClaude([refusal([THINKING, { type: "text", text: JSON.stringify(answer) }], "general_harms")]);
  const result = await generateObject({
    model: provider(CLAUDE_MODEL),
    schema: z.object({ executiveSummary: z.string() }),
    prompt: "Genera il report.",
    ...claudeCallSettings("report"),
  });
  assert.equal(result.finishReason, "content-filter");
  assert.deepEqual(result.object, answer, "l'SDK lo restituisce: senza il controllo si userebbe");
  await assert.rejects(
    throwIfRefused("ai/generate-report", Promise.resolve(result)),
    (error: unknown) =>
      error instanceof ClaudeRefusalError &&
      error.finishReason === "content-filter" &&
      error.category === "general_harms" &&
      error.message === "Claude ha rifiutato la richiesta (ai/generate-report).",
  );
  assert.deepEqual(lines, ['[ai/generate-report] risposta_rifiutata {"finishReason":"content-filter","category":"general_harms"}']);

  // Una risposta completa passa com'è, senza log.
  const { provider: ok } = fakeClaude([message([THINKING, { type: "text", text: JSON.stringify(answer) }])]);
  const done = await generateObject({ model: ok(CLAUDE_MODEL), schema: z.object({ executiveSummary: z.string() }), prompt: "Genera il report.", ...claudeCallSettings("report") });
  assert.equal(await throwIfRefused("ai/generate-report", Promise.resolve(done)), done);
  assert.equal(lines.length, 1);
});

test("generateObject: un rifiuto prima di scrivere o a metà JSON è un errore dell'SDK; throwIfRefused lo riconosce, con la categoria", async (t) => {
  const lines = recordLogs(t);
  const report = (reply: Reply) => {
    const { provider } = fakeClaude([reply]);
    return generateObject({ model: provider(CLAUDE_MODEL), schema: z.object({ executiveSummary: z.string() }), prompt: "Genera il report.", ...claudeCallSettings("report") });
  };
  const partial = [THINKING, { type: "text", text: '{"executiveSummary":"Sintesi riservata del cl' }];
  // Senza un JSON completo l'SDK lancia prima che si possa guardare il risultato: il rifiuto è nell'errore.
  await assert.rejects(report(refusal([], "bio")), (error: unknown) => NoObjectGeneratedError.isInstance(error) && error.finishReason === "content-filter");
  for (const [content, category] of [[[], "bio"], [partial, "cyber"]] as const) {
    await assert.rejects(
      throwIfRefused("ai/generate-report", report(refusal([...content], category))),
      (error: unknown) => error instanceof ClaudeRefusalError && error.category === category,
      category,
    );
  }
  // Senza `stop_details`, o con una categoria che non è un token breve: la categoria è null.
  for (const extra of [{ stop_details: null }, { stop_details: { type: "refusal", category: "testo con spazi", explanation: null } }]) {
    await assert.rejects(throwIfRefused("ai/generate-report", report(message([], "refusal", extra))), (error: unknown) => error instanceof ClaudeRefusalError && error.category === null);
  }
  assert.deepEqual(lines, [
    '[ai/generate-report] risposta_rifiutata {"finishReason":"content-filter","category":"bio"}',
    '[ai/generate-report] risposta_rifiutata {"finishReason":"content-filter","category":"cyber"}',
    '[ai/generate-report] risposta_rifiutata {"finishReason":"content-filter","category":null}',
    '[ai/generate-report] risposta_rifiutata {"finishReason":"content-filter","category":null}',
  ]);
  for (const line of lines) assert.doesNotMatch(line, /Sintesi|riservata|spazi/);

  // Gli altri errori passano come sono, senza log: il JSON troncato dal limite dei token, un errore dell'API.
  await assert.rejects(
    throwIfRefused("ai/generate-report", report(message(partial, "max_tokens"))),
    (error: unknown) => NoObjectGeneratedError.isInstance(error) && error.finishReason === "length",
  );
  const notFound: Reply = () => Response.json({ type: "error", error: { type: "not_found_error", message: "model" } }, { status: 404 });
  await assert.rejects(throwIfRefused("ai/generate-report", report(notFound)), (error: unknown) => (error as { statusCode?: number }).statusCode === 404);
  assert.equal(lines.length, 4);
});

test("«Contesto»: i tre compiti (lettura, «In breve», «Chiedi») e una richiesta contextRead vera, con il suo schema e il suo prompt", async () => {
  for (const task of ["contextRead", "contextBrief", "contextAsk"] as const) {
    assert.deepEqual(CLAUDE_TASKS[task], { effort: "low", maxOutputTokens: 16_000, fallbacks: true }, task);
  }
  // I tempi massimi stanno dentro il maxDuration delle rotte: 120 s la lettura, 60 s la domanda e la pagina di conferma.
  assert.ok(CONTEXT_READ_TIMEOUT_MS === 90_000 && CONTEXT_READ_TIMEOUT_MS < 120_000);
  assert.ok(CONTEXT_ASK_TIMEOUT_MS === 40_000 && CONTEXT_ASK_TIMEOUT_MS < 60_000);
  assert.ok(CONTEXT_BRIEF_TIMEOUT_MS === 40_000 && CONTEXT_BRIEF_TIMEOUT_MS < 60_000);
  assert.ok(CONTEXT_NIGHTLY_READ_TIMEOUT_MS === 60_000 && CONTEXT_NIGHTLY_READ_TIMEOUT_MS < 120_000);

  const { system, prompt } = buildReadPrompt({
    clientName: "Cliente di prova",
    today: "2026-11-16",
    occurredOn: "2026-11-14",
    title: "Call di avvio",
    text: "Il gestionale è SAP Business One.",
    part: { index: 1, total: 1 },
    facts: [{ ref: "F1", section: "sistemi", visibility: "tutti", statement: "Il gestionale è SAP." }],
    live: [],
    useCases: [],
    units: [],
    goals: [],
    questions: [],
    commitments: [],
    already: [],
    nonce: "abc123def456",
  });
  const answer = { proposte: [], nonRiportati: { persone: 0, sanitari: 0, altriClienti: 0, clientiDelCliente: 0 } };
  const { provider, requests } = fakeClaude([message([THINKING, { type: "text", text: JSON.stringify(answer) }])]);
  const result = await generateObject({ model: provider(CLAUDE_MODEL), schema: contextReadSchema, system, prompt, ...claudeCallSettings("contextRead") });
  assert.deepEqual(result.object, answer);
  assert.deepEqual(result.warnings ?? [], [], "nessun parametro riscritto o tolto dall'SDK");
  const [request] = requests;
  assertSonnet55Request(request, "contextRead");
  assert.equal(request.body.max_tokens, 16_000);
  assert.equal(request.body.tools, undefined, "nessun tool: il modello può solo proporre");
  assert.equal(request.body.tool_choice, undefined);
  assert.equal(request.body.fallbacks, "default");
  const format = (request.body.output_config as { format?: { type: string; schema: unknown } }).format;
  assert.equal(format?.type, "json_schema");
  const schemaJson = JSON.stringify(format?.schema);
  assert.equal(/"reasoning"/i.test(schemaJson), false, "nessun campo chiede al modello il suo ragionamento");
  assert.equal(/"minimum"|"maximum"|"minLength"|"maxLength"/.test(schemaJson), false, "i limiti stanno nelle descrizioni");
  assert.ok(schemaJson.includes('"proposte"') && schemaJson.includes('"nonRiportati"'));
});

test("throwIfRefused con un contesto: nella riga del rifiuto l'id, prima di motivo e categoria, che non sostituisce", async (t) => {
  const lines = recordLogs(t);
  const report = (reply: Reply) => {
    const { provider } = fakeClaude([reply]);
    return generateObject({ model: provider(CLAUDE_MODEL), schema: z.object({ executiveSummary: z.string() }), prompt: "Genera il report.", ...claudeCallSettings("report") });
  };
  // Le due forme del rifiuto: il JSON completo (un risultato) e il rifiuto prima di scrivere (un errore dell'SDK).
  const complete = refusal([THINKING, { type: "text", text: JSON.stringify({ executiveSummary: "Sintesi riservata." }) }], "general_harms");
  for (const reply of [complete, refusal([], "bio")]) {
    await assert.rejects(throwIfRefused("cron/weekly-pulse", report(reply), { workspaceId: "ws-1" }), ClaudeRefusalError);
  }
  await assert.rejects(
    throwIfRefused("cron/weekly-pulse", report(refusal([], "cyber")), { workspaceId: "ws-2", finishReason: "stop", category: "altro" }),
    (error: unknown) => error instanceof ClaudeRefusalError && error.category === "cyber",
  );
  assert.deepEqual(lines, [
    '[cron/weekly-pulse] risposta_rifiutata {"workspaceId":"ws-1","finishReason":"content-filter","category":"general_harms"}',
    '[cron/weekly-pulse] risposta_rifiutata {"workspaceId":"ws-1","finishReason":"content-filter","category":"bio"}',
    '[cron/weekly-pulse] risposta_rifiutata {"workspaceId":"ws-2","finishReason":"content-filter","category":"cyber"}',
  ]);
  // Una risposta completa passa com'è, senza log, anche con un contesto.
  const done = await report(message([THINKING, { type: "text", text: JSON.stringify({ executiveSummary: "Sintesi." }) }]));
  assert.equal(await throwIfRefused("cron/weekly-pulse", Promise.resolve(done), { workspaceId: "ws-3" }), done);
  assert.equal(lines.length, 3);
});

test("generateText (testo di un PDF): blocco documento, sforzo basso, 32000 token; il testo resta senza il ragionamento", async () => {
  const { provider, requests } = fakeClaude([message([THINKING, { type: "text", text: "Testo estratto dal PDF." }])]);
  const result = await generateText({
    model: provider(CLAUDE_MODEL),
    ...claudeCallSettings("pdfText"),
    messages: [
      {
        role: "user",
        content: [
          { type: "file", data: Buffer.from("%PDF-1.4 prova").toString("base64"), mediaType: "application/pdf" },
          { type: "text", text: "Estrai tutto il testo contenuto in questo documento PDF." },
        ],
      },
    ],
  });
  assert.equal(result.text, "Testo estratto dal PDF.");
  assert.deepEqual(result.warnings ?? [], []);
  assert.equal(result.finishReason, "stop");
  const [request] = requests;
  assertSonnet55Request(request, "pdfText");
  assert.equal(request.body.max_tokens, 32_000);
  assert.equal((request.body.output_config as { format?: unknown }).format, undefined, "testo libero, nessuno schema");
  assert.equal(request.body.tools, undefined);
  const [userMessage] = request.body.messages as Array<{ content: Array<{ type: string }> }>;
  assert.deepEqual(userMessage.content.map((block) => block.type), ["document", "text"]);
});

test("generateText: un rifiuto arriva come finishReason «content-filter»; nel log solo il motivo e la categoria", async () => {
  const partial = "Ecco il riassunto del documento riserv";
  const { provider, requests } = fakeClaude([
    message([{ type: "text", text: partial }], "refusal", {
      stop_details: { type: "refusal", category: "general_harms", explanation: "Spiegazione del rifiuto" },
    }),
  ]);
  const result = await generateText({
    model: provider(CLAUDE_MODEL),
    ...claudeCallSettings("documentSummary"),
    system: "Riassumi il documento in massimo 5 bullet point.",
    prompt: "Riassumi questo documento.",
  });
  assertSonnet55Request(requests[0], "documentSummary");
  assert.equal(result.finishReason, "content-filter", "le chiamate controllano questo prima di usare il testo");
  assert.equal(result.text, partial, "il testo parziale c'è: per questo non si usa");
  assert.deepEqual(claudeStopSummary(result), { finishReason: "content-filter", category: "general_harms" });
  const lines: string[] = [];
  logClaudeStop("prova", "sintesi_rifiutata", result, {}, { warn: (...args: unknown[]) => lines.push(args.join(" ")) });
  assert.deepEqual(lines, ['[prova] sintesi_rifiutata {"finishReason":"content-filter","category":"general_harms"}']);
  // Con un contesto (solo id), i suoi campi prima del riepilogo.
  logClaudeStop("prova", "sintesi_rifiutata", result, { workspaceId: "ws-prova" }, { warn: (...args: unknown[]) => lines.push(args.join(" ")) });
  assert.equal(lines[1], '[prova] sintesi_rifiutata {"workspaceId":"ws-prova","finishReason":"content-filter","category":"general_harms"}');
  // Una categoria che non è un token breve non finisce nei log; senza dettagli resta null.
  assert.equal(claudeStopSummary({ finishReason: "content-filter", providerMetadata: { anthropic: { stopDetails: { category: "testo con spazi" } } } }).category, null);
  assert.deepEqual(claudeStopSummary({ finishReason: "stop" }), { finishReason: "stop", category: null });
});

test("generateText con la ricerca web dell'API: tool non forzato, sforzo basso, il riassunto dopo i risultati", async () => {
  const { provider, requests } = fakeClaude([
    message([
      THINKING,
      { type: "server_tool_use", id: "srvtoolu_prova", name: "web_search", input: { query: "Acme" } },
      {
        type: "web_search_tool_result",
        tool_use_id: "srvtoolu_prova",
        content: [{ type: "web_search_result", url: "https://example.com", title: "Esempio", encrypted_content: "x", page_age: null }],
      },
      { type: "text", text: "Acme produce bulloni." },
    ]),
  ]);
  const result = await generateText({
    model: provider(CLAUDE_MODEL),
    ...claudeCallSettings("webSearch"),
    tools: { web_search: provider.tools.webSearch_20250305({ maxUses: 3 }) },
    stopWhen: stepCountIs(5),
    prompt: 'Cerca su internet: "Acme".',
  });
  assert.equal(result.text, "Acme produce bulloni.");
  assert.deepEqual(result.warnings ?? [], []);
  assert.equal(requests.length, 1, "la ricerca gira sull'API: un passo solo");
  const [request] = requests;
  assertSonnet55Request(request, "webSearch");
  assert.deepEqual((request.body.tools as Array<{ type: string }>).map((t) => t.type), ["web_search_20250305"]);
});

test("streamText con un tool (chat): sforzo medio, 16000 token per passo, niente ripiego; il passo dopo il tool rimanda il ragionamento firmato", async () => {
  const { provider, requests } = fakeClaude([
    sse([ev.start("msg_1"), ...ev.thinking(0, "firma-A"), ...ev.toolUse(1, "toolu_prova", "saveActivity", '{"title":"Fatture mensili"}'), ...ev.end("tool_use")]),
    sse([ev.start("msg_2"), ...ev.thinking(0, "firma-B"), ...ev.text(1, "Ho salvato l'attività."), ...ev.end("end_turn")]),
  ]);
  const saved: string[] = [];
  let finished: { text: string; finishReason: string } | undefined;
  const result = streamText({
    model: provider(CLAUDE_MODEL),
    ...claudeCallSettings("chat"),
    system: "Prompt di sistema della chat.",
    // La storia come la manda la rotta (chatHistory): senza il benvenuto dell'interfaccia in testa.
    messages: [{ role: "user", content: "Preparo le fatture ogni mese." }],
    tools: {
      saveActivity: tool({
        description: "Salva un'attività",
        inputSchema: z.object({ title: z.string() }),
        execute: async ({ title }) => {
          saved.push(title);
          return { success: true };
        },
      }),
    },
    stopWhen: stepCountIs(20),
    onFinish: ({ text, finishReason }) => {
      finished = { text, finishReason };
    },
  });
  await result.consumeStream();
  assert.equal(await result.finishReason, "stop");
  assert.deepEqual((await result.steps).flatMap((step) => step.warnings ?? []), []);
  assert.deepEqual(saved, ["Fatture mensili"]);
  assert.deepEqual(finished, { text: "Ho salvato l'attività.", finishReason: "stop" });
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assertSonnet55Request(request, "chat");
    assert.equal(request.body.max_tokens, 16_000);
    assert.equal(request.body.stream, true);
    assert.deepEqual((request.body.tools as Array<{ name: string }>).map((t) => t.name), ["saveActivity"]);
  }
  // Il secondo passo è il primo più due messaggi (solo aggiunte): il turno dell'assistente com'era, il
  // ragionamento con la sua firma e la chiamata al tool, poi il risultato del tool.
  const first = requests[0].body.messages as unknown[];
  const second = requests[1].body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  assert.deepEqual(second.slice(0, first.length), first);
  assert.equal(second.length, first.length + 2);
  const [replay, toolResult] = second.slice(first.length);
  assert.equal(replay.role, "assistant");
  assert.deepEqual(replay.content.map((block) => block.type), ["thinking", "tool_use"]);
  assert.equal(replay.content[0].signature, "firma-A");
  assert.equal(toolResult.role, "user");
  assert.equal(toolResult.content[0].type, "tool_result");
});

test("streamText (chat) con le note tra i tool: arrivano con il loro testo prima del tool, tornano uguali al passo dopo, non si salvano", async () => {
  const NOTE = "Salvo l'attività «Fatture mensili», poi ti chiedo le ore.";
  const { provider, requests } = fakeClaude([
    sse([
      ev.start("msg_1"),
      ...ev.thinking(0, "firma-ragionamento"),
      ...ev.thinking(1, "firma-nota", NOTE),
      ...ev.toolUse(2, "toolu_prova", "saveActivity", '{"title":"Fatture mensili"}'),
      ...ev.end("tool_use"),
    ]),
    sse([ev.start("msg_2"), ...ev.thinking(0, "firma-B"), ...ev.text(1, "Quante ore a settimana?"), ...ev.end("end_turn")]),
  ]);
  let saved: string | undefined;
  const result = streamText({
    model: provider(CLAUDE_MODEL),
    system: "Prompt di sistema della chat.",
    messages: [{ role: "user", content: "Preparo le fatture ogni mese." }],
    tools: {
      saveActivity: tool({ description: "Salva un'attività", inputSchema: z.object({ title: z.string() }), execute: async () => ({ success: true }) }),
    },
    stopWhen: stepCountIs(20),
    onFinish: ({ text }) => {
      saved = text;
    },
    ...claudeCallSettings("chat"),
  });
  let ui: UIMessage | undefined;
  for await (const message of readUIMessageStream({ stream: result.toUIMessageStream() })) ui = message;

  assert.equal(requests.length, 2);
  for (const request of requests) assertSonnet55Request(request, "chat");
  // Dentro il giro dei tool la storia si allunga e basta: stesso system, stessi tool, stessi messaggi, poi il turno
  // dell'assistente com'era (i due blocchi di ragionamento, testo e firma uguali, e il tool) e il risultato del tool.
  const [first, second] = requests.map((request) => request.body);
  assert.deepEqual(second.system, first.system);
  assert.deepEqual(second.tools, first.tools);
  const before = first.messages as unknown[];
  const after = second.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
  assert.deepEqual(after.slice(0, before.length), before);
  const replay = after[before.length];
  assert.deepEqual(
    replay.content.map((block) => [block.type, block.thinking ?? block.name, block.signature ?? null]),
    [
      ["thinking", "", "firma-ragionamento"],
      ["thinking", NOTE, "firma-nota"],
      ["tool_use", "saveActivity", null],
    ],
  );
  assert.equal(after[before.length + 1].content[0].type, "tool_result");

  assert.equal(saved, "Quante ore a settimana?", "la chat salva solo il testo: la nota resta fuori");
  // Nel browser la nota arriva come parte di ragionamento, prima del tool che introduce (chat-view.ts).
  assert.deepEqual(
    progressItems(ui?.parts ?? [], new Set()).map((item) => (item.kind === "note" ? item.text : `tool:${toolNameOf(item.part)}`)),
    [NOTE, "tool:saveActivity"],
  );
});

test("streamText: un rifiuto a metà risposta arriva in onFinish come «content-filter», con la categoria", async () => {
  const { provider } = fakeClaude([
    sse([ev.start("msg_1"), ...ev.text(0, "Ecco una rispo"), ...ev.end("refusal", { stop_details: { type: "refusal", category: "cyber", explanation: null } })]),
  ]);
  let finished: { finishReason: string; providerMetadata: unknown } | undefined;
  const result = streamText({
    model: provider(CLAUDE_MODEL),
    ...claudeCallSettings("chat"),
    messages: [{ role: "user", content: "Domanda." }],
    onFinish: ({ finishReason, providerMetadata }) => {
      finished = { finishReason, providerMetadata };
    },
  });
  await result.consumeStream();
  assert.equal(finished?.finishReason, "content-filter", "la chat non salva il testo parziale");
  assert.deepEqual(claudeStopSummary(finished ?? {}), { finishReason: "content-filter", category: "cyber" });
});

test("lastStepRefused: vero solo quando l'ultimo passo del giro è un rifiuto", () => {
  assert.equal(lastStepRefused({ steps: [] }), false);
  assert.equal(lastStepRefused({ steps: [{ finishReason: "tool-calls" }, { finishReason: "content-filter" }] }), true);
  assert.equal(lastStepRefused({ steps: [{ finishReason: "content-filter" }, { finishReason: "stop" }] }), false);
  assert.equal(lastStepRefused({ steps: [{ finishReason: "tool-calls" }] }), false);
});

test("stopAtDeadline (orologio finto): dalla scadenza della chat nessun nuovo passo; nel log solo il numero dei passi", (t) => {
  const lines = recordLogs(t);
  const start = 1_000_000;
  let now = start;
  const stop = stopAtDeadline("chat/route", chatDeadline(start, 120), () => now);
  assert.equal(stop({ steps: [{}] }), false);
  now = start + 94_999;
  assert.equal(stop({ steps: [{}, {}] }), false, "un millisecondo prima della scadenza");
  assert.deepEqual(lines, []);
  now = start + 95_000;
  assert.equal(stop({ steps: [{}, {}, {}] }), true, "alla scadenza");
  now = start + 300_000;
  assert.equal(stop({ steps: [{}] }), true, "dopo");
  assert.deepEqual(lines, ['[chat/route] tempo_scaduto {"passi":3}', '[chat/route] tempo_scaduto {"passi":1}']);
});

test("le scadenze della chat: il giro a inizio più maxDuration meno la riserva, i tool 20 secondi prima; ogni chiamata il tempo che resta", () => {
  assert.equal(CHAT_ANSWER_RESERVE_MS, 25_000);
  assert.equal(CHAT_TOOLS_LEAD_MS, 20_000);
  const start = 1_000_000;
  assert.equal(chatToolsDeadline(start, 120), start + 75_000, "i tool: 20 secondi prima del giro");
  assert.ok(MIN_MODEL_CALL_MS < CHAT_TOOLS_LEAD_MS, "una chiamata partita alla scadenza dei tool finisce prima di quella del giro");
  const deadline = chatDeadline(start, 120);
  assert.equal(deadline, start + 95_000, "il giro");
  // Il tempo che resta, al più il tetto (la ricerca web: 45 secondi), almeno qualche secondo.
  assert.equal(timeUntil(deadline, Number.POSITIVE_INFINITY, start), 95_000);
  assert.equal(timeUntil(deadline, WEB_SEARCH_TIMEOUT_MS, start), 45_000);
  assert.equal(timeUntil(deadline, WEB_SEARCH_TIMEOUT_MS, start + 80_000), 15_000);
  assert.equal(timeUntil(deadline, Number.POSITIVE_INFINITY, start + 93_000), MIN_MODEL_CALL_MS);
  assert.equal(timeUntil(deadline, Number.POSITIVE_INFINITY, start + 200_000), MIN_MODEL_CALL_MS, "a scadenza passata, il minimo");
  assert.ok(MIN_MODEL_CALL_MS >= 2_000 && MIN_MODEL_CALL_MS <= 10_000);
  assert.ok(MIN_MODEL_CALL_MS < CHAT_ANSWER_RESERVE_MS, "il minimo sta dentro la riserva");
});

test("stoppedByDeadline: solo l'interruzione del segnale scaduto, non un errore del modello", () => {
  const expired = AbortSignal.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  assert.equal(stoppedByDeadline(expired.reason, expired), true);
  assert.equal(stoppedByDeadline(Object.assign(new Error("interrotta"), { name: "AbortError" }), expired), true);
  assert.equal(stoppedByDeadline(new Error("Bad request"), expired), false);
  assert.equal(stoppedByDeadline(expired.reason, new AbortController().signal), false, "segnale non scaduto");
  assert.equal(stoppedByDeadline(expired.reason, undefined), false);
  const lines: string[] = [];
  logClaudeTimeout("prova", { classificate: 2, rimaste: 1 }, { warn: (...args: unknown[]) => lines.push(args.join(" ")) });
  assert.deepEqual(lines, ['[prova] tempo_scaduto {"classificate":2,"rimaste":1}']);
});

/** Le chiamate al modello dell'app e i loro compiti (src/lib/ai/models.ts). */
const CALL_SITES: Readonly<Record<string, readonly ClaudeTask[]>> = {
  "src/app/api/ai/chat/route.ts": ["chat"],
  "src/lib/ai/tools/web-search-tool.ts": ["webSearch"],
  "src/app/api/documents/upload/route.ts": ["pdfText", "documentSummary"],
  "src/app/api/cron/weekly-pulse/route.ts": ["weeklySignals"],
  "src/lib/ai/classify.ts": ["classifyActivity"],
  "src/lib/ai/onet-matching.ts": ["onetMatch"],
  "src/lib/actions/value-map.ts": ["valueMap"],
  "src/lib/actions/pre-generate-activities.ts": ["preGenerateActivities"],
  "src/lib/ai/generate-report.ts": ["report"],
  "src/lib/ai/generate-simulation.ts": ["simulation"],
  "src/lib/ai/generate-use-cases.ts": ["useCases"],
  "src/lib/ai/generate-blueprints.ts": ["blueprints"],
  "src/lib/actions/intelligence.ts": ["competitiveAnalysis"],
  "src/lib/actions/strategy.ts": ["okrSuggestions"],
  // «Contesto» (rilascio 9a): la lettura di un appunto, «In breve», «Chiedi al contesto».
  "src/lib/context/read/generate.ts": ["contextRead"],
  "src/lib/context/brief/generate.ts": ["contextBrief"],
  "src/lib/context/ask/generate.ts": ["contextAsk"],
};

/**
 * Le chiamate con un modello che si cambia da una variabile d'ambiente: le impostazioni della loro riga arrivano
 * dalla funzione del modulo (che dà lo sforzo solo ai modelli recenti), e la chiamata usa quella funzione.
 */
const CONFIGURABLE_CALLS: Readonly<Record<string, { settings: string; uses: string; call: string }>> = {
  portfolioRanking: {
    settings: "src/lib/portfolio/ai-ranking-contract.ts",
    uses: 'claudeCallSettings(task)',
    call: "src/lib/portfolio/ai-ranking.ts",
  },
  referentFollowUp: {
    settings: "src/lib/use-cases/referent/ai-followup.ts",
    uses: 'portfolioRankingCallSettings(modelId, "referentFollowUp")',
    call: "src/lib/db/queries/use-case-referent-ai.ts",
  },
  // (8.1b) Lo smistatore di «Proponi come compito» da Slack: claude-haiku-5-5 o USE_CASE_SLACK_TRIAGE_MODEL.
  slackTriage: {
    settings: "src/lib/use-cases/factory/slack-triage.ts",
    uses: 'portfolioRankingCallSettings(modelId, "slackTriage")',
    call: "src/lib/slack/triage-model.ts",
  },
};

const ROOT = new URL("../../../", import.meta.url);

/**
 * Dopo lo spread delle impostazioni di un compito (`...claudeCallSettings("…")`, `...portfolioRankingCallSettings(…)`)
 * viene solo la chiusura dell'oggetto, al più con virgola, spazi e commenti: una chiave scritta dopo (un
 * `maxOutputTokens`, un `providerOptions`) sostituirebbe in silenzio le impostazioni della riga.
 */
function settingsSpreadIsLast(source: string, afterSpread: number): boolean {
  return /^,?(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*\}/.test(source.slice(afterSpread));
}

const SETTINGS_SPREAD = /\.\.\.(?:claudeCallSettings\("[A-Za-z]+"\)|portfolioRankingCallSettings\([A-Za-z]+\))/g;

test("il controllo dello spread: rifiuta una chiave dopo le impostazioni, accetta virgola, spazi e commenti", () => {
  const last = (source: string) => [...source.matchAll(SETTINGS_SPREAD)].every((m) => settingsSpreadIsLast(source, m.index + m[0].length));
  assert.equal(last(`generateObject({ model, schema, ...claudeCallSettings("report") })`), true);
  assert.equal(last(`generateObject({\n  model,\n  ...claudeCallSettings("report"),\n  // per ultime\n})`), true);
  assert.equal(last(`generateObject({ model, ...claudeCallSettings("report"), /* nota */ })`), true);
  assert.equal(last(`generateObject({ model, ...claudeCallSettings("report"), maxOutputTokens: 1000 })`), false);
  assert.equal(last(`generateObject({\n  ...claudeCallSettings("report"),\n  // dopo\n  providerOptions: {},\n})`), false);
  assert.equal(last(`generateObject({ ...portfolioRankingCallSettings(modelId), prompt })`), false);
});
// Composto, così questo file non contiene l'id che cerca.
const RETIRED_MODEL = ["claude", "sonnet", "4", "20250514"].join("-");
/** Dove l'id ritirato può restare: la storia nei commenti e le prove della scelta dell'output strutturato. */
const RETIRED_MODEL_ALLOWED = new Set(["src/lib/ai/models.ts", "src/lib/portfolio/ai-ranking-contract.ts", "src/lib/portfolio/ai-ranking-safety.test.ts"]);

/** I sorgenti .ts, .tsx e .mts sotto src/, test compresi. */
function sourceFiles(): string[] {
  return (readdirSync(new URL("src/", ROOT), { recursive: true }) as string[])
    .map((file) => `src/${file.split("\\").join("/")}`)
    .filter((file) => /\.(ts|tsx|mts)$/.test(file));
}

test("ogni chiamata usa il modello e le impostazioni del suo compito, per ultime; nessun id scritto a mano, nessun modello ritirato", () => {
  const tasks = new Set<ClaudeTask>();
  for (const [path, expected] of Object.entries(CALL_SITES)) {
    const source = readFileSync(new URL(path, ROOT), "utf8");
    assert.equal(source.split("anthropic(CLAUDE_MODEL)").length - 1, expected.length, `${path}: una chiamata per compito`);
    for (const task of expected) {
      assert.ok(source.includes(`...claudeCallSettings("${task}")`), `${path}: impostazioni di «${task}»`);
      tasks.add(task);
    }
  }
  // Nessuna chiamata dell'app scrive una chiave dopo le impostazioni del suo compito.
  const spreads: string[] = [];
  // models.ts definisce claudeCallSettings e ne mostra l'uso in un commento.
  for (const file of sourceFiles().filter((file) => !file.endsWith(".test.ts") && file !== "src/lib/ai/models.ts")) {
    const source = readFileSync(new URL(file, ROOT), "utf8");
    for (const match of source.matchAll(SETTINGS_SPREAD)) {
      assert.ok(settingsSpreadIsLast(source, match.index + match[0].length), `${file}: una chiave dopo ${match[0]}`);
      spreads.push(`${file} ${match[0]}`);
    }
  }
  // Le diciotto chiamate con CLAUDE_MODEL (le tre di «Contesto» comprese), più l'auto-ranking del portfolio.
  assert.equal(spreads.length, 19, spreads.join("\n"));
  for (const [task, { settings, uses, call }] of Object.entries(CONFIGURABLE_CALLS)) {
    assert.ok(readFileSync(new URL(settings, ROOT), "utf8").includes(uses), `${settings}: impostazioni di «${task}»`);
    assert.match(readFileSync(new URL(call, ROOT), "utf8"), /(\.\.\.portfolioRankingCallSettings\(modelId\)|referentAiCallSettings\(model\)|slackTriageCallSettings\(model\))/, call);
    tasks.add(task as ClaudeTask);
  }
  assert.deepEqual([...tasks].sort(), Object.keys(CLAUDE_TASKS).sort(), "ogni compito ha la sua chiamata");

  const files = sourceFiles();
  assert.ok(files.length > 100, "i sorgenti ci sono");
  for (const file of files) {
    const source = readFileSync(new URL(file, ROOT), "utf8");
    if (!file.endsWith(".test.ts")) {
      assert.equal(/anthropic\(\s*["'`]claude-/.test(source), false, `${file}: il modello viene da src/lib/ai/models.ts`);
    }
    if (source.includes(RETIRED_MODEL)) assert.ok(RETIRED_MODEL_ALLOWED.has(file), `${file}: ${RETIRED_MODEL} è ritirato`);
  }
});

test("ogni generateObject dell'app passa subito da throwIfRefused, prima di usare o scrivere l'oggetto", () => {
  const files = (readdirSync(new URL("src/", ROOT), { recursive: true }) as string[])
    .map((file) => `src/${file.split("\\").join("/")}`)
    // models.ts definisce throwIfRefused e ne mostra l'uso in un commento.
    .filter((file) => /\.(ts|tsx)$/.test(file) && !file.endsWith(".test.ts") && file !== "src/lib/ai/models.ts");
  const sites: string[] = [];
  for (const file of files) {
    const source = readFileSync(new URL(file, ROOT), "utf8");
    const calls = source.match(/\bgenerateObject\(/g)?.length ?? 0;
    // La chiamata, non il suo risultato: un rifiuto senza JSON completo è un errore di generateObject.
    const guarded = [...source.matchAll(/await throwIfRefused\("([a-z0-9/-]+)", generateObject\(/g)];
    assert.equal(guarded.length, calls, `${file}: ${calls} generateObject, ${guarded.length} dentro await throwIfRefused("scope", generateObject(...))`);
    sites.push(...guarded.map((match) => `${file} ${match[1]}`));
  }
  // Le quattordici chiamate con CLAUDE_MODEL (le tre di «Contesto» comprese), più l'auto-ranking del portfolio, la
  // proposta del filo con il referente e (8.1b) lo smistatore di Slack.
  assert.equal(sites.length, 17, sites.join("\n"));
  assert.ok(sites.includes("src/lib/slack/triage-model.ts slack-triage"), "lo smistatore di Slack passa da throwIfRefused");
  for (const scope of ["context/read", "context/brief", "context/ask"]) {
    assert.ok(sites.some((site) => site.endsWith(` ${scope}`)), `manca la chiamata protetta di ${scope}`);
  }
});
