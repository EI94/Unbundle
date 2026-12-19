import test from "node:test";
import assert from "node:assert/strict";
import {
  SLACK_PROPOSAL_TITLE_MAX,
  SLACK_PROPOSE_TASK_CALLBACK_ID,
  parseProposeTaskAction,
  slackMessageText,
  slackPermalink,
  slackProposalKey,
  slackProposalTitle,
  type ProposeTaskAction,
} from "./propose-task-message.ts";
import { proposeReplyText, slackEscape, type ProposeOutcome } from "./propose-task-replies.ts";
import { SLACK_CALL_TIMEOUT_MS, postSlackEphemeral, slackUserInfo } from "./propose-task-slack.ts";
import { SLACK_SCOPES } from "./install-scopes.ts";
import { PROPOSAL_LIMITS } from "../db/use-case-hub-proposals-ddl.ts";

// «Proponi come compito» (rilascio 8.1b): il payload di Slack, il testo come lo legge una persona, il titolo, il link al
// messaggio, la chiave dell'origine, le risposte effimere e le due chiamate a Slack (con una fetch finta: nessuna prova
// chiama Slack).

const RESPONSE_URL = "https://hooks.slack.com/app/T0PROVA01/123456789/abcdefABCDEF";

function messageAction(over: Record<string, unknown> = {}, message: Record<string, unknown> = {}) {
  return {
    type: "message_action",
    callback_id: SLACK_PROPOSE_TASK_CALLBACK_ID,
    trigger_id: "1.2.3",
    response_url: RESPONSE_URL,
    team: { id: "T0PROVA01", domain: "rondine-prova" },
    user: { id: "U0PERSONA1", team_id: "T0PROVA01", name: "persona" },
    channel: { id: "C0CANALE1", name: "progetto" },
    message_ts: "1765612800.000100",
    message: { type: "message", user: "U0AUTORE01", ts: "1765612800.000100", text: "Gestire i voli dirottati", ...message },
    ...over,
  };
}

test("il payload: solo «Proponi come compito», con quello che serve e niente di chi ha scritto il messaggio", () => {
  const a = parseProposeTaskAction(messageAction());
  assert.deepEqual(a, {
    teamId: "T0PROVA01",
    teamDomain: "rondine-prova",
    userId: "U0PERSONA1",
    userTeamId: "T0PROVA01",
    channelId: "C0CANALE1",
    messageTs: "1765612800.000100",
    threadTs: null,
    text: "Gestire i voli dirottati",
    responseUrl: RESPONSE_URL,
  });
  assert.ok(!JSON.stringify(a).includes("U0AUTORE01"), "mai chi ha scritto il messaggio");
  assert.equal(parseProposeTaskAction(messageAction({ callback_id: "altra_scorciatoia" })), null);
  assert.equal(parseProposeTaskAction(messageAction({ type: "shortcut" })), null);
  assert.equal(parseProposeTaskAction({ ...messageAction(), team: undefined }), null);
  assert.equal(parseProposeTaskAction(messageAction({ user: { id: "u minuscolo" } })), null);
  assert.equal(parseProposeTaskAction(messageAction({ channel: {} })), null);
  assert.equal(parseProposeTaskAction(messageAction({ message_ts: "x" }, { ts: "non un ts" })), null);
  for (const url of ["http://hooks.slack.com/app/x", "https://hooks.slack.com.evil.test/app/x", "https://example.test/hooks.slack.com/x", "https://hooks.slack.com/app/<x>"]) {
    assert.equal(parseProposeTaskAction(messageAction({ response_url: url })), null, url);
  }
  // Il dominio sbagliato toglie solo il link; un user.team_id strano vale come un'altra azienda; senza, la stessa.
  assert.equal(parseProposeTaskAction(messageAction({ team: { id: "T0PROVA01", domain: "Dominio Strano" } }))?.teamDomain, null);
  assert.equal(parseProposeTaskAction(messageAction({ user: { id: "U0PERSONA1", team_id: "strano!" } }))?.userTeamId, "");
  assert.equal(parseProposeTaskAction(messageAction({ user: { id: "U0PERSONA1" } }))?.userTeamId, null);
  assert.equal(parseProposeTaskAction(messageAction({}, { thread_ts: "1765612700.000200" }))?.threadTs, "1765612700.000200");
  assert.equal(parseProposeTaskAction(messageAction({}, { text: undefined }))?.text, "", "un messaggio senza testo arriva vuoto");
});

test("il testo come lo legge una persona: niente menzioni, link e canali come si vedono", () => {
  assert.equal(slackMessageText("<@U0PERSONA1> puoi gestire i voli dirottati?"), "puoi gestire i voli dirottati?");
  assert.equal(slackMessageText("<@U0PERSONA1|persona> e <!subteam^S0GRUPPO1|@squadra> <!here> serve il parser"), "e serve il parser");
  assert.equal(slackMessageText("vedi <#C0CANALE1|progetto> e <#C0CANALE2>"), "vedi #progetto e");
  assert.equal(slackMessageText("la specifica: <https://docs.example.test/a?b=1|qui> e <https://docs.example.test/c>"), "la specifica: qui e https://docs.example.test/c");
  assert.equal(slackMessageText("scrivi a <mailto:a@cliente.test|a@cliente.test>"), "scrivi a a@cliente.test", "il contatto resta: lo ferma il controllo");
  assert.equal(slackMessageText("entro <!date^1765612800^{date}|13 dicembre>"), "entro 13 dicembre");
  assert.equal(slackMessageText("se x &lt; 3 &amp;&amp; y &gt; 2"), "se x < 3 && y > 2");
  assert.equal(slackMessageText("  a\u200B capo\n\n e\u0007 spazi  "), "a capo e spazi");
  // Gli isolati bidirezionali (LRI, RLI, FSI, PDI), il segno di lettera araba e gli override si tolgono.
  assert.equal(slackMessageText("\u2066Sistemare\u2069 il \u2067calcolo\u2069 \u2068IVA\u2069\u061C ora \u202Eadesso\u202C"), "Sistemare il calcolo IVA ora adesso");
  for (const c of ["\u061C", "\u2066", "\u2067", "\u2068", "\u2069", "\u202A", "\u202E", "\u200E", "\u200F", "\u00AD", "\uFEFF"]) {
    assert.equal(slackMessageText(`a${c}b`), "ab", `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`);
  }
  assert.equal(slackMessageText("<@U0PERSONA1>"), "");
});

test("il titolo: il testo fino a 200 caratteri; più lungo si taglia a una parola, con «…»", () => {
  assert.equal(slackProposalTitle("Gestire i voli dirottati"), "Gestire i voli dirottati");
  const long = `${"parola ".repeat(40)}fine`;
  const title = slackProposalTitle(long);
  assert.ok(Array.from(title).length <= SLACK_PROPOSAL_TITLE_MAX && title.length <= PROPOSAL_LIMITS.title, title);
  assert.ok(title.endsWith("parola…"), title);
  // Un'emoji proprio al taglio (il 199° carattere): resta intera, mai mezza coppia UTF-16.
  const atCut = slackProposalTitle(`${"x".repeat(198)}🛫🛫🛫`);
  assert.equal(atCut, `${"x".repeat(198)}🛫…`);
  assert.ok(atCut.isWellFormed(), "nessun surrogato spaiato");
  assert.equal(Array.from(atCut).length, SLACK_PROPOSAL_TITLE_MAX);
  const emoji = slackProposalTitle("🛫".repeat(300));
  assert.ok(emoji.isWellFormed() && Array.from(emoji).length <= SLACK_PROPOSAL_TITLE_MAX);
  assert.equal(slackProposalTitle("x".repeat(200)), "x".repeat(200));
  // Il testo del messaggio si legge fino a 40.000 caratteri, tagliato per caratteri anche lui.
  const huge = parseProposeTaskAction(messageAction({}, { text: `${"x".repeat(39_999)}🛫🛫` }))!.text;
  assert.ok(huge.isWellFormed());
  assert.equal(Array.from(huge).length, 40_000);
});

test("il link al messaggio e la chiave dell'origine: fatti dai campi, dentro i limiti e il CHECK della colonna", () => {
  const a = parseProposeTaskAction(messageAction())!;
  const link = slackPermalink(a);
  assert.equal(link, "https://rondine-prova.slack.com/archives/C0CANALE1/p1765612800000100");
  assert.match(link!, /^https:\/\/(github\.com|[a-z0-9-]+\.slack\.com)\//, "il CHECK use_case_task_proposals_link_check");
  const reply = parseProposeTaskAction(messageAction({}, { ts: "1765612900.000300", thread_ts: "1765612800.000100" }))!;
  assert.equal(slackPermalink(reply), "https://rondine-prova.slack.com/archives/C0CANALE1/p1765612900000300?thread_ts=1765612800.000100&cid=C0CANALE1");
  assert.ok(slackPermalink(reply)!.length <= PROPOSAL_LIMITS.link);
  assert.equal(slackPermalink({ ...a, teamDomain: null }), null);
  const key = slackProposalKey(a);
  assert.equal(key, "slack:C0CANALE1:1765612800.000100");
  const fromOtherTeam: ProposeTaskAction = { ...a, teamId: "T0ALTRO001" };
  assert.equal(slackProposalKey(fromOtherTeam), key, "lo stesso messaggio da un altro workspace Slack (un canale condiviso)");
  assert.ok(key.length <= PROPOSAL_LIMITS.externalKey);
  assert.notEqual(slackProposalKey(reply), key, "una risposta in un thread è un altro messaggio");
});

test("le risposte effimere: ogni esito ha la sua, in italiano, con «use case»; i testi dal database non aprono il markup", () => {
  const outcomes: ProposeOutcome[] = [
    { kind: "creata", code: "PX-0042", caseTitle: "Smistamento <b>", area: "casi/px-0042/src/norme.ts", existing: { ref: "T-2", title: "Normalizzazione & co" }, ai: "usata", link: "https://app.unbundle.test/dashboard/ws/use-cases/uc/progetto#compiti" },
    { kind: "creata", code: "PX-0042", caseTitle: "Smistamento", area: null, existing: null, ai: "spenta", link: null },
    { kind: "creata", code: "PX-0042", caseTitle: "Smistamento", area: null, existing: null, ai: "non_riuscita", link: null },
    { kind: "gia_proposta", code: "PX-0042", link: "https://app.unbundle.test/x#compiti" },
    { kind: "gia_proposta", code: null, link: null },
    { kind: "troppe", code: "PX-0042", max: 50 },
    { kind: "non_collegato" },
    { kind: "esterno" },
    { kind: "non_nel_team" },
    { kind: "testo_vuoto" },
    { kind: "testo_non_ammesso" },
    { kind: "non_chiaro", example: "PX-0042" },
    { kind: "non_attive" },
    { kind: "non_disponibile" },
  ];
  for (const o of outcomes) {
    const text = proposeReplyText(o);
    assert.ok(text.length > 20 && text.length < 600, `${o.kind}: ${text}`);
    assert.doesNotMatch(text, /caso d'uso|casi d'uso/, `${o.kind}: nella dashboard e su Slack si dice «use case»`);
    assert.doesNotMatch(text, /\b(benvenut|sicur[oa]\b|riuscit[oa]\b)/i, `${o.kind}: parole neutre`);
  }
  const created = proposeReplyText(outcomes[0]);
  assert.match(created, /^Proposta di compito registrata in \*PX-0042\* · Smistamento &lt;b&gt;\./);
  assert.match(created, /chi costruisce lo use case: da sola non diventa un compito/);
  assert.match(created, /Area proposta: casi\/px-0042\/src\/norme\.ts/);
  assert.match(created, /Forse c'è già: \*T-2\* · Normalizzazione &amp; co/);
  assert.match(created, /<https:\/\/app\.unbundle\.test\/dashboard\/ws\/use-cases\/uc\/progetto#compiti\|Apri i compiti in Unbundle>$/);
  assert.match(proposeReplyText(outcomes[1]), /l'aiuto dell'AI non è attivo/);
  assert.doesNotMatch(proposeReplyText(outcomes[1]), /<http/, "senza l'indirizzo dell'app, niente link");
  assert.match(proposeReplyText(outcomes[11]), /per esempio PX-0042/);
  assert.equal(slackEscape("a < b > c & d"), "a &lt; b &gt; c &amp; d");
  // I testi lunghi si tagliano per caratteri: un'emoji al taglio resta intera.
  const cut = proposeReplyText({
    kind: "creata",
    code: "PX-0042",
    caseTitle: `${"x".repeat(118)}🛫🛫🛫`,
    area: `${"a".repeat(158)}🛫🛫🛫`,
    existing: { ref: "T-2", title: `${"y".repeat(118)}🛫🛫🛫` },
    ai: "usata",
    link: null,
  });
  assert.ok(cut.isWellFormed(), "nessun surrogato spaiato");
  for (const part of [`${"x".repeat(118)}🛫…`, `${"a".repeat(158)}🛫…`, `${"y".repeat(118)}🛫…`]) assert.ok(cut.includes(part), part);
  // Un link che non è https, o con il markup dentro, non diventa un link.
  assert.doesNotMatch(proposeReplyText({ ...outcomes[3], link: "javascript:alert(1)" } as ProposeOutcome), /<javascript/);
  assert.doesNotMatch(proposeReplyText({ ...outcomes[3], link: "https://x.test/a|b>" } as ProposeOutcome), /<https/);
});

test("gli scope dell'installazione: «commands» per la scorciatoia, e l'e-mail per riconoscere chi la usa", () => {
  for (const scope of ["commands", "users:read", "users:read.email", "chat:write"]) assert.ok(SLACK_SCOPES.includes(scope), scope);
  assert.equal(new Set(SLACK_SCOPES).size, SLACK_SCOPES.length);
});

type Call = { url: string; init: RequestInit };
function fakeFetch(reply: (url: string) => Response) {
  const calls: Call[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return reply(String(input));
  };
  return { calls, fetchImpl };
}

test("users.info: POST con il token del bot, l'id nel corpo (mai nell'indirizzo); solo e-mail, conferma, workspace", async () => {
  const { calls, fetchImpl } = fakeFetch(() =>
    Response.json({ ok: true, user: { id: "U0PERSONA1", team_id: "T0PROVA01", name: "persona", real_name: "Nome Cognome", is_email_confirmed: true, profile: { email: " Lead@LS.test ", phone: "123" } } }),
  );
  const info = await slackUserInfo("xoxb-finto", "U0PERSONA1", fetchImpl);
  assert.deepEqual(info, { teamId: "T0PROVA01", email: "Lead@LS.test", emailConfirmed: true, deleted: false, bot: false });
  assert.equal(calls[0].url, "https://slack.com/api/users.info");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(new Headers(calls[0].init.headers).get("authorization"), "Bearer xoxb-finto");
  assert.equal(String(calls[0].init.body), "user=U0PERSONA1");
  assert.ok(calls[0].init.signal, `un tempo massimo (${SLACK_CALL_TIMEOUT_MS} ms)`);
  const refused = fakeFetch(() => Response.json({ ok: false, error: "missing_scope" }));
  assert.equal(await slackUserInfo("xoxb-finto", "U0PERSONA1", refused.fetchImpl), null);
  const down = fakeFetch(() => new Response("errore", { status: 500 }));
  assert.equal(await slackUserInfo("xoxb-finto", "U0PERSONA1", down.fetchImpl), null);
  const bot = fakeFetch(() => Response.json({ ok: true, user: { is_bot: true, deleted: true, profile: {} } }));
  assert.deepEqual(await slackUserInfo("xoxb-finto", "U0BOT", bot.fetchImpl), { teamId: null, email: null, emailConfirmed: null, deleted: true, bot: true });
});

test("la risposta effimera: solo a chi ha usato l'azione, mai al posto del messaggio, solo verso hooks.slack.com", async () => {
  const { calls, fetchImpl } = fakeFetch(() => new Response("ok"));
  await postSlackEphemeral(RESPONSE_URL, "Proposta di compito registrata.", fetchImpl);
  assert.equal(calls[0].url, RESPONSE_URL);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { response_type: "ephemeral", replace_original: false, text: "Proposta di compito registrata." });
  assert.ok(calls[0].init.signal);
  await assert.rejects(postSlackEphemeral("https://example.test/x", "x", fetchImpl));
  assert.equal(calls.length, 1, "nessuna chiamata fuori da Slack");
  const failing = fakeFetch(() => new Response("expired_url", { status: 404 }));
  await assert.rejects(postSlackEphemeral(RESPONSE_URL, "x", failing.fetchImpl));
});
