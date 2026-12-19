/**
 * Gli scope dell'installazione di Slack (OAuth v2, `/api/slack/install`).
 *
 * (8.1b) `commands` serve alla scorciatoia sul messaggio «Proponi come compito»: Slack la mostra solo alle app con questo
 * scope. `users:read` e `users:read.email` servono anche a lei, per riconoscere chi la usa. Le installazioni fatte prima
 * di `commands` vanno rifatte da «Impostazioni» › «Collegamenti» › «Slack» (RUNBOOK §10.31).
 *
 * Modulo puro.
 */
export const SLACK_SCOPES: readonly string[] = Object.freeze([
  "app_mentions:read",
  "channels:history",
  "channels:read",
  "chat:write",
  "commands",
  "groups:history",
  "groups:read",
  "im:history",
  "im:read",
  "im:write",
  "mpim:history",
  "mpim:read",
  "reactions:read",
  "users:read",
  "users:read.email",
]);
