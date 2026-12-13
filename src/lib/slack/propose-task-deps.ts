import "server-only";
/**
 * Le dipendenze vere di «Proponi come compito» (`propose-task.ts`): l'installazione di Slack, `users.info`, il database
 * dei dossier e delle proposte, l'ok ai sub-responsabili, lo smistatore con il modello vero (`triage-model.ts`), la
 * risposta effimera e le e-mail in coda. Le prove sostituiscono Slack e il modello; nell'app lo usa solo la rotta di
 * interattività.
 */
import { ensureDbSchema } from "@/lib/db/ensure-schema";
import { contextAiConsentNow } from "@/lib/db/queries/context-consent";
import { getSlackInstallationByTeamId } from "@/lib/db/queries/slack";
import { isUcEnabledFor, ucLsDomains } from "@/lib/db/queries/uc-access";
import { dispatchDue } from "@/lib/db/queries/uc-notifications-dispatch";
import { loadSlackProposer, loadTriageCases, recordSlackProposal } from "@/lib/db/queries/use-case-slack-proposals";
import { proposalsStoreReady } from "@/lib/db/queries/use-case-task-proposals";
import { getAppUcExecutor } from "@/lib/db/uc-executor";
import { logSafeError } from "@/lib/log/safe-error";
import { emailOrigin } from "@/lib/uc/notify/dispatch";
import { resolveSlackTriageModel, slackTriageOn, slackTriageProviderReady } from "@/lib/use-cases/factory/slack-triage";
import type { ProposeTaskDeps } from "./propose-task";
import { postSlackEphemeral, slackUserInfo } from "./propose-task-slack";
import { providerSlackTriageGenerator } from "./triage-model";

const LOG_SCOPE = "slack/proponi-compito";

/** Le dipendenze dell'app. `env`: le variabili (lo smistatore acceso, la chiave del fornitore, il modello). */
export function proposeTaskDeps(env: Readonly<Record<string, string | undefined>> = process.env): ProposeTaskDeps {
  const executor = async () => {
    await ensureDbSchema();
    return getAppUcExecutor();
  };
  const origin = emailOrigin(env);
  return {
    async installation(teamId) {
      const row = await getSlackInstallationByTeamId(teamId);
      return row?.botToken ? { workspaceId: row.workspaceId, botToken: row.botToken } : null;
    },
    slackUser: (botToken, userId) => slackUserInfo(botToken, userId),
    casesOn: (workspaceId) => isUcEnabledFor(workspaceId),
    proposalsReady: async () => proposalsStoreReady(await executor()),
    proposer: async (workspaceId, email) => loadSlackProposer(await executor(), { workspaceId, email, lsDomains: ucLsDomains() }),
    triageCases: async (workspaceId, cases) => loadTriageCases(await executor(), workspaceId, cases),
    aiConsent: (workspaceId) => contextAiConsentNow(workspaceId),
    generate: slackTriageOn(env) && slackTriageProviderReady(env) ? providerSlackTriageGenerator : null,
    model: resolveSlackTriageModel(env),
    record: async (input) => recordSlackProposal(await executor(), { ...input, lsDomains: ucLsDomains() }),
    linkFor: (workspaceId, useCaseId) => (origin ? `${origin}/dashboard/${workspaceId.toLowerCase()}/use-cases/${useCaseId.toLowerCase()}/progetto#compiti` : null),
    reply: (responseUrl, text) => postSlackEphemeral(responseUrl, text),
    async dispatch(caseId) {
      await dispatchDue({ caseId });
    },
    logError: (event, error, extra = {}) => logSafeError(LOG_SCOPE, event, error, extra),
    logMarker: (event, extra) => console.warn(`[${LOG_SCOPE}] ${event}`, JSON.stringify(extra)),
  };
}
