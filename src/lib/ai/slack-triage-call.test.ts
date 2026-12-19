import test from "node:test";
import assert from "node:assert/strict";
import { installAppModules, message, recordLogs, refusal, THINKING, fakeAppClaude } from "./claude-test-kit.ts";
import { ClaudeRefusalError } from "./models.ts";

// (8.1b, Slack) La chiamata vera dello smistatore di «Proponi come compito» (providerSlackTriageGenerator): la richiesta
// che parte a Claude Haiku 5.5, con lo sforzo esplicito della sua riga, l'output strutturato, niente ripiego e un tempo
// massimo; un rifiuto è un errore. Il modello è il Claude finto di claude-test-kit.ts, senza rete e senza chiavi.

await installAppModules({});
const { providerSlackTriageGenerator } = await import("../slack/triage-model.ts");

const PROMPT = "Use case:\n- PX-0042 · Smistamento\n<messaggio>Gestire i voli dirottati</messaggio>";
const ANSWER = { caso: "PX-0042", area: null, compitoEsistente: null };

test("lo smistatore: claude-haiku-5-5, sforzo «low» esplicito, 16000 token, output strutturato, niente ripiego, un tempo massimo", async (t) => {
  recordLogs(t);
  const requests = fakeAppClaude([message([THINKING, { type: "text", text: JSON.stringify(ANSWER) }])]);
  assert.deepEqual(await providerSlackTriageGenerator({ prompt: PROMPT, model: "claude-haiku-5-5" }), ANSWER);
  const [request] = requests;
  assert.equal(request.url.pathname, "/v1/messages");
  assert.equal(request.body.model, "claude-haiku-5-5");
  assert.equal(request.body.max_tokens, 16000);
  const outputConfig = request.body.output_config as { effort?: string; format?: { type: string } };
  assert.equal(outputConfig.effort, "low", "Claude Haiku 5.5 ha «medium» come predefinito: lo sforzo si scrive");
  assert.equal(outputConfig.format?.type, "json_schema");
  for (const key of ["temperature", "top_p", "top_k", "thinking"]) assert.equal(key in request.body, false, `${key} non si manda`);
  assert.equal(request.body.fallbacks, undefined, "Claude Haiku 5.5 non ha il ripiego lato server");
  assert.equal(request.betas.includes("server-side-fallback-2026-07-01"), false);
  const toolChoice = request.body.tool_choice as { type?: string } | undefined;
  assert.ok(toolChoice === undefined || toolChoice.type === "auto", "nessun tool forzato");
  const messages = request.body.messages as Array<{ role: string }>;
  assert.equal(messages.at(-1)?.role, "user", "nessun prefill");
  assert.ok(request.signal, "la chiamata ha un tempo massimo");
});

test("lo smistatore: un modello 4.x da USE_CASE_SLACK_TRIAGE_MODEL resta senza sforzo (risponderebbe 400)", async (t) => {
  recordLogs(t);
  const requests = fakeAppClaude([message([{ type: "text", text: JSON.stringify(ANSWER) }])]);
  await providerSlackTriageGenerator({ prompt: PROMPT, model: "claude-haiku-4-5" });
  const outputConfig = (requests[0].body.output_config ?? {}) as { effort?: string };
  assert.equal(outputConfig.effort, undefined);
});

test("lo smistatore: un rifiuto, anche con il JSON completo, è un errore e va nel log senza testi", async (t) => {
  const lines = recordLogs(t);
  fakeAppClaude([refusal([{ type: "text", text: JSON.stringify(ANSWER) }], "general_harms")]);
  await assert.rejects(providerSlackTriageGenerator({ prompt: PROMPT, model: "claude-haiku-5-5" }), (error: unknown) => error instanceof ClaudeRefusalError);
  assert.deepEqual(lines, ['[slack-triage] risposta_rifiutata {"finishReason":"content-filter","category":"general_harms"}']);
  for (const line of lines) assert.doesNotMatch(line, /dirottati|PX-0042/);
});
