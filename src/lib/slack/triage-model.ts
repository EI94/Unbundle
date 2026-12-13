import "server-only";
/**
 * Lo smistatore di «Proponi come compito» con il modello vero (rilascio 8.1b): `claude-haiku-5-5`, o
 * USE_CASE_SLACK_TRIAGE_MODEL. Output strutturato, lo sforzo e il limite dei token della riga «slackTriage» di
 * src/lib/ai/models.ts, niente ripiego e un tempo massimo (`slackTriageCallSettings`). Un rifiuto è un errore: chi chiama
 * fa nascere la proposta senza suggerimenti. Le prove usano il Claude finto di src/lib/ai/claude-test-kit.ts.
 */
import { anthropic } from "@ai-sdk/anthropic";
import { generateObject, jsonSchema } from "ai";
import { throwIfRefused } from "@/lib/ai/models";
import { TRIAGE_JSON_SCHEMA, slackTriageCallSettings, type SlackTriageGenerator } from "@/lib/use-cases/factory/slack-triage";

export const providerSlackTriageGenerator: SlackTriageGenerator = async ({ prompt, model }) => {
  const settings = slackTriageCallSettings(model);
  const result = await throwIfRefused("slack-triage", generateObject({
    model: anthropic(model),
    schema: jsonSchema<Record<string, unknown>>(TRIAGE_JSON_SCHEMA as never),
    prompt,
    providerOptions: settings.providerOptions,
    maxOutputTokens: settings.maxOutputTokens,
    abortSignal: AbortSignal.timeout(settings.timeoutMs),
  }));
  return result.object;
};
