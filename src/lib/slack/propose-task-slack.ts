/**
 * Le due chiamate a Slack di «Proponi come compito» (rilascio 8.1b): chi è la persona (`users.info`, con il token del bot
 * dell'installazione) e la risposta effimera (`response_url`, che vede solo chi ha usato l'azione).
 *
 * - `slackUserInfo`: solo quello che serve per riconoscere la persona in Unbundle: l'e-mail (lo scope `users:read.email`),
 *   se è confermata, il workspace Slack, se è un bot o è stata disattivata. Il nome non si legge.
 * - `postSlackEphemeral`: sempre `response_type: "ephemeral"` e `replace_original: false` (mai toccare il messaggio su
 *   cui si è usata l'azione); solo verso `https://hooks.slack.com/`.
 *
 * Ogni chiamata ha un tempo massimo. `fetchImpl`: la fetch vera, o (nei test) una finta: nessuna prova chiama Slack.
 * Modulo puro: niente database.
 */

/** Il tempo massimo di una chiamata a Slack. */
export const SLACK_CALL_TIMEOUT_MS = 5_000;

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** La persona di Slack, per riconoscerla in Unbundle. */
export interface SlackUserInfo {
  teamId: string | null;
  email: string | null;
  /**
   * `is_email_confirmed` di Slack; null se Slack non lo dice (l'oggetto della persona cambia con l'API e il contesto). Chi
   * chiama rifiuta `false` e accetta null con un segno nel log.
   */
  emailConfirmed: boolean | null;
  deleted: boolean;
  bot: boolean;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `users.info` con il token del bot; null se Slack non risponde o rifiuta (persona non trovata, scope mancante). */
export async function slackUserInfo(botToken: string, userId: string, fetchImpl: Fetch = fetch): Promise<SlackUserInfo | null> {
  const response = await fetchImpl("https://slack.com/api/users.info", {
    method: "POST",
    headers: { Authorization: `Bearer ${botToken}`, "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" },
    body: new URLSearchParams({ user: userId }).toString(),
    signal: AbortSignal.timeout(SLACK_CALL_TIMEOUT_MS),
  });
  if (!response.ok) return null;
  const json = (await response.json().catch(() => null)) as unknown;
  if (!isRecord(json) || json.ok !== true || !isRecord(json.user)) return null;
  const user = json.user;
  const profile = isRecord(user.profile) ? user.profile : {};
  const email = typeof profile.email === "string" && profile.email.trim() ? profile.email.trim() : null;
  return {
    teamId: typeof user.team_id === "string" ? user.team_id : null,
    email,
    emailConfirmed: typeof user.is_email_confirmed === "boolean" ? user.is_email_confirmed : null,
    deleted: user.deleted === true,
    bot: user.is_bot === true,
  };
}

/** Il messaggio effimero, a chi ha usato l'azione. Lancia se Slack non lo accetta. */
export async function postSlackEphemeral(responseUrl: string, text: string, fetchImpl: Fetch = fetch): Promise<void> {
  if (!/^https:\/\/hooks\.slack\.com\//.test(responseUrl)) throw new Error("response_url non di Slack");
  const response = await fetchImpl(responseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text }),
    signal: AbortSignal.timeout(SLACK_CALL_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Slack response_url: ${response.status}`);
}
