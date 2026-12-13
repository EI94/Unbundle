/**
 * «Proponi come compito», l'azione di Slack su un messaggio (rilascio 8.1b, docs/rilascio-8/RILASCIO-8.1-COSTRUZIONE.md
 * §2, 8.1b punto 2): il payload `message_action` e il messaggio scelto, come li tiene Unbundle.
 *
 * - `parseProposeTaskAction`: dal payload firmato solo quello che serve, controllato. Il workspace Slack (`team.id`, il
 *   dominio per il link), chi agisce (`user.id`, `user.team_id`), il canale, il messaggio (`ts`, `thread_ts`, il testo) e
 *   l'indirizzo per la risposta effimera (`response_url`, solo `https://hooks.slack.com/`). Tutto il resto si scarta: mai
 *   chi ha scritto il messaggio, i blocchi, gli allegati.
 * - `slackMessageText`: il testo come lo legge una persona, senza menzioni (`<@U…>`, gruppi, `@here`), con i link e i
 *   canali come si vedono. È il testo che passa il controllo delle proposte e, se l'AI è permessa, va allo smistatore.
 * - `slackProposalTitle`: il titolo della proposta, il testo scelto fino a 200 caratteri (con «…» se è più lungo).
 * - `slackPermalink`: il link al messaggio, fatto da dominio, canale e `ts` (mai quello del corpo).
 * - `slackProposalKey`: la chiave dell'origine della proposta, una per messaggio (canale e `ts`, senza il workspace
 *   Slack): lo stesso messaggio non si propone due volte, nemmeno da due workspace Slack che condividono il canale.
 *
 * Modulo puro: niente database, niente rete.
 */
import { cutText } from "../use-cases/factory/github.ts";

/** Il callback id della scorciatoia sul messaggio, come va registrato nell'app di Slack. */
export const SLACK_PROPOSE_TASK_CALLBACK_ID = "proponi_compito";

/** Il nome della scorciatoia, come va registrato nell'app di Slack. */
export const SLACK_PROPOSE_TASK_NAME = "Proponi come compito";

/** Il titolo più lungo di una proposta (la colonna `use_case_task_proposals.title`). */
export const SLACK_PROPOSAL_TITLE_MAX = 200;

/** Il testo più lungo che si legge di un messaggio (Slack ne tiene al massimo 40.000 caratteri). */
const MESSAGE_TEXT_MAX = 40_000;

const SLACK_ID = /^[A-Z0-9]{2,32}$/;
const SLACK_TS = /^\d{1,12}\.\d{1,9}$/;
const SLACK_DOMAIN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const RESPONSE_URL = /^https:\/\/hooks\.slack\.com\/[A-Za-z0-9/_.%-]{1,480}$/;

/** L'azione «Proponi come compito», controllata. */
export interface ProposeTaskAction {
  /** Il workspace Slack dove si usa l'azione: quello dell'installazione. */
  teamId: string;
  /** Il dominio del workspace Slack (`acme` per `acme.slack.com`), per il link; null se manca o non è valido. */
  teamDomain: string | null;
  /** Chi usa l'azione. */
  userId: string;
  /** Il workspace Slack di chi usa l'azione (diverso da `teamId` in un canale condiviso con un'altra azienda). */
  userTeamId: string | null;
  channelId: string;
  messageTs: string;
  /** Il `thread_ts` del messaggio, se è in un thread. */
  threadTs: string | null;
  /** Il testo del messaggio così come arriva (con il markup di Slack). */
  text: string;
  /** Dove si risponde, con un messaggio effimero. */
  responseUrl: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : null);
const id = (v: unknown) => {
  const s = str(v)?.trim() ?? "";
  return SLACK_ID.test(s) ? s : null;
};

/** L'azione dal payload di Slack, o null se non è «Proponi come compito» o manca qualcosa che serve. */
export function parseProposeTaskAction(payload: unknown): ProposeTaskAction | null {
  if (!isRecord(payload) || payload.type !== "message_action" || payload.callback_id !== SLACK_PROPOSE_TASK_CALLBACK_ID) return null;
  const team = isRecord(payload.team) ? payload.team : null;
  const user = isRecord(payload.user) ? payload.user : null;
  const channel = isRecord(payload.channel) ? payload.channel : null;
  const message = isRecord(payload.message) ? payload.message : null;
  const teamId = id(team?.id);
  const userId = id(user?.id);
  const channelId = id(channel?.id);
  const ts = str(message?.ts) ?? str(payload.message_ts);
  const responseUrl = str(payload.response_url);
  if (!teamId || !userId || !channelId || !ts || !SLACK_TS.test(ts) || !responseUrl || !RESPONSE_URL.test(responseUrl)) return null;
  const domain = str(team?.domain)?.trim().toLowerCase() ?? "";
  const thread = str(message?.thread_ts);
  const userTeam = str(user?.team_id);
  return {
    teamId,
    teamDomain: SLACK_DOMAIN.test(domain) ? domain : null,
    userId,
    userTeamId: userTeam === null ? null : id(userTeam) ?? "",
    channelId,
    messageTs: ts,
    threadTs: thread && SLACK_TS.test(thread) ? thread : null,
    text: cutText(str(message?.text) ?? "", MESSAGE_TEXT_MAX),
    responseUrl,
  };
}

/**
 * I caratteri che non si vedono si tolgono: i controlli, il trattino morbido, la larghezza zero, i segni e gli override
 * della direzione del testo (U+200E-U+200F, U+202A-U+202E), gli isolati bidirezionali (U+2066-U+2069) e il segno di
 * lettera araba (U+061C), che possono far leggere un testo diverso da quello che si salva. Nel sorgente solo come
 * sequenze `\u`, mai i caratteri veri.
 */
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/**
 * Il testo come lo legge una persona: le menzioni di persone e di gruppi (`<@U…>`, `<!subteam^…>`, `<!here>`) si tolgono;
 * un canale resta come `#nome`; un link come il suo testo (o l'indirizzo); una data come il testo di riserva. Poi
 * `&lt;`, `&gt;` e `&amp;`, gli spazi uniti e i caratteri che non si vedono tolti.
 */
export function slackMessageText(raw: string): string {
  const replaced = raw.replace(/<([^<>\n]{1,2000})>/g, (_, inner: string) => {
    const [head, label] = inner.split("|", 2);
    if (head.startsWith("@")) return " ";
    if (head.startsWith("#")) return label?.trim() ? `#${label.trim()}` : " ";
    if (head.startsWith("!")) return head.startsWith("!date^") && label?.trim() ? label.trim() : " ";
    return label?.trim() ? label.trim() : head;
  });
  return replaced
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(INVISIBLE, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Il titolo della proposta: il testo, fino a 200 caratteri; se è più lungo si taglia a una parola, con «…». */
export function slackProposalTitle(text: string): string {
  if (Array.from(text).length <= SLACK_PROPOSAL_TITLE_MAX) return text;
  let cut = cutText(text, SLACK_PROPOSAL_TITLE_MAX - 1);
  const space = cut.lastIndexOf(" ");
  if (space >= SLACK_PROPOSAL_TITLE_MAX - 60) cut = cut.slice(0, space);
  return `${cut.trimEnd()}…`;
}

/**
 * Il link al messaggio: `https://<dominio>.slack.com/archives/<canale>/p<ts senza punto>`, con il thread se il messaggio
 * è una risposta. Null senza il dominio.
 */
export function slackPermalink(a: Pick<ProposeTaskAction, "teamDomain" | "channelId" | "messageTs" | "threadTs">): string | null {
  if (!a.teamDomain) return null;
  const base = `https://${a.teamDomain}.slack.com/archives/${a.channelId}/p${a.messageTs.replace(".", "")}`;
  return a.threadTs && a.threadTs !== a.messageTs ? `${base}?thread_ts=${a.threadTs}&cid=${a.channelId}` : base;
}

/**
 * La chiave dell'origine: canale e `ts` del messaggio, senza il workspace Slack. Un canale condiviso fra due workspace
 * Slack collegati allo stesso workspace di Unbundle ha lo stesso id e lo stesso messaggio da tutte e due le parti: con il
 * workspace nella chiave sarebbero due proposte. L'unicità per workspace di Unbundle la tiene chi scrive (`fresh` in
 * `use-case-slack-proposals.ts`).
 */
export function slackProposalKey(a: Pick<ProposeTaskAction, "channelId" | "messageTs">): string {
  return `slack:${a.channelId}:${a.messageTs}`;
}
