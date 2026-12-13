import test from "node:test";
import assert from "node:assert/strict";
import { handleProposeTaskAction, proposeTaskFromSlack, type ProposeTaskDeps } from "./propose-task.ts";
import { SLACK_PROPOSE_TASK_CALLBACK_ID, parseProposeTaskAction, type ProposeTaskAction } from "./propose-task-message.ts";
import type { SlackProposer } from "../db/queries/use-case-slack-proposals.ts";
import type { TriageCase } from "../use-cases/factory/slack-triage.ts";

// «Proponi come compito» (rilascio 8.1b), tutto il giro con dipendenze finte (niente database, niente Slack, niente
// modello): chi può proporre, il testo, le regole e lo smistatore (solo se l'AI è permessa), la proposta, la risposta.

const WS = "11111111-1111-4111-8111-111111111111";
const USER = "77777777-7777-4777-8777-777777777777";
const alfa = { caseId: "aaaaaaaa-0000-4000-8000-000000000001", useCaseId: "aaaaaaaa-1111-4111-8111-000000000001", code: "PX-0042", title: "Smistamento delle richieste" };
const beta = { caseId: "bbbbbbbb-0000-4000-8000-000000000002", useCaseId: "bbbbbbbb-1111-4111-8111-000000000002", code: "PX-0043", title: "Preventivi dei voli" };
const TRIAGE: Record<string, TriageCase> = {
  [alfa.useCaseId]: { useCaseId: alfa.useCaseId, code: alfa.code, title: alfa.title, tasks: [{ id: "task-a2", ref: "T-2", title: "Normalizzazione", areas: ["casi/px-0042/src/norme.ts"], status: "da_fare" }] },
  [beta.useCaseId]: { useCaseId: beta.useCaseId, code: beta.code, title: beta.title, tasks: [{ id: "task-b1", ref: "T-1", title: "Calcolo del prezzo", areas: ["casi/px-0043/src/prezzo.ts"], status: "in_corso" }] },
};

function action(text = "Gestire i voli dirottati", over: Partial<ProposeTaskAction> = {}): ProposeTaskAction {
  const parsed = parseProposeTaskAction({
    type: "message_action",
    callback_id: SLACK_PROPOSE_TASK_CALLBACK_ID,
    response_url: "https://hooks.slack.com/app/T0PROVA01/1/abc",
    team: { id: "T0PROVA01", domain: "rondine-prova" },
    user: { id: "U0PERSONA1", team_id: "T0PROVA01" },
    channel: { id: "C0CANALE1" },
    message: { ts: "1765612800.000100", text, user: "U0AUTORE01" },
  });
  assert.ok(parsed);
  return { ...parsed, ...over };
}

type Recorded = {
  replies: string[];
  records: Parameters<ProposeTaskDeps["record"]>[0][];
  prompts: string[];
  dispatched: string[];
  logs: string[];
  markers: string[];
  calls: string[];
};

type Options = Partial<ProposeTaskDeps> & { cases?: SlackProposer["cases"]; answer?: unknown; consent?: boolean };

function deps(options: Options = {}): { deps: ProposeTaskDeps; rec: Recorded } {
  const rec: Recorded = { replies: [], records: [], prompts: [], dispatched: [], logs: [], markers: [], calls: [] };
  const { cases = [alfa], answer, consent, ...over } = options;
  const base: ProposeTaskDeps = {
    installation: async (teamId) => (rec.calls.push("installation"), teamId === "T0PROVA01" ? { workspaceId: WS, botToken: "xoxb-finto" } : null),
    slackUser: async () => (rec.calls.push("slackUser"), { teamId: "T0PROVA01", email: "lead@ls.test", emailConfirmed: true, deleted: false, bot: false }),
    casesOn: () => true,
    proposalsReady: async () => true,
    proposer: async (workspaceId, email) => (rec.calls.push(`proposer:${email}`), workspaceId === WS ? { userId: USER, cases } : null),
    triageCases: async (_ws, list) => (rec.calls.push("triageCases"), list.map((c) => TRIAGE[c.useCaseId])),
    aiConsent: async () => consent ?? true,
    generate: async ({ prompt, model }) => {
      rec.prompts.push(prompt);
      assert.equal(model, "claude-haiku-5-5");
      return answer ?? { caso: null, area: null, compitoEsistente: null };
    },
    model: "claude-haiku-5-5",
    record: async (input) => (rec.records.push(input), { esito: "creata", proposalId: "pppppppp-0000-4000-8000-000000000001" }),
    linkFor: (workspaceId, useCaseId) => `https://app.unbundle.test/dashboard/${workspaceId}/use-cases/${useCaseId}/progetto#compiti`,
    reply: async (_url, text) => void rec.replies.push(text),
    dispatch: async (caseId) => void rec.dispatched.push(caseId),
    logError: (event, error) => void rec.logs.push(`${event} ${(error as Error)?.name ?? ""}`),
    logMarker: (event, extra) => void rec.markers.push(`${event} ${JSON.stringify(extra)}`),
  };
  return { deps: { ...base, ...over }, rec };
}

test("un solo use case, l'AI permessa: la proposta va lì con area e compito che c'è già; risposta, link, e-mail in coda", async () => {
  const { deps: d, rec } = deps({ answer: { caso: "PX-0042", area: "casi/px-0042/src/norme.ts", compitoEsistente: "T-2" } });
  const result = await handleProposeTaskAction(action(), d);
  assert.equal(result.outcome.kind, "creata");
  assert.equal(result.caseId, alfa.caseId);
  assert.deepEqual(rec.records, [
    {
      target: { workspaceId: WS, useCaseId: alfa.useCaseId },
      externalKey: "slack:T0PROVA01:C0CANALE1:1765612800.000100",
      title: "Gestire i voli dirottati",
      area: "casi/px-0042/src/norme.ts",
      link: "https://rondine-prova.slack.com/archives/C0CANALE1/p1765612800000100",
      existingTaskId: "task-a2",
      actorUserId: USER,
    },
  ]);
  assert.equal(rec.replies.length, 1);
  assert.match(rec.replies[0], /^Proposta di compito registrata in \*PX-0042\*/);
  assert.match(rec.replies[0], /Area proposta: casi\/px-0042\/src\/norme\.ts\nForse c'è già: \*T-2\* · Normalizzazione/);
  assert.match(rec.replies[0], /progetto#compiti\|Apri i compiti in Unbundle>$/);
  assert.deepEqual(rec.dispatched, [alfa.caseId]);
  assert.deepEqual(rec.calls, ["installation", "slackUser", "proposer:lead@ls.test", "triageCases"]);
  // Il prompt: il messaggio e i compiti, mai l'e-mail, gli id di Slack o chi ha scritto.
  assert.equal(rec.prompts.length, 1);
  assert.match(rec.prompts[0], /<messaggio>Gestire i voli dirottati<\/messaggio>$/);
  for (const secret of ["lead@ls.test", "U0PERSONA1", "U0AUTORE01", "T0PROVA01", "C0CANALE1", USER]) assert.ok(!rec.prompts[0].includes(secret), secret);
});

test("senza l'ok ai sub-responsabili il modello non si chiama: la proposta nasce senza suggerimenti e la risposta lo dice", async () => {
  const { deps: d, rec } = deps({ consent: false });
  const result = await handleProposeTaskAction(action(), d);
  assert.equal(result.outcome.kind, "creata");
  assert.equal(rec.prompts.length, 0, "nessuna chiamata al modello");
  assert.ok(!rec.calls.includes("triageCases"), "senza modello non serve leggere i compiti");
  assert.deepEqual([rec.records[0].area, rec.records[0].existingTaskId], [null, null]);
  assert.match(rec.replies[0], /l'aiuto dell'AI non è attivo/);
  // Spento (USE_CASE_SLACK_TRIAGE_AI=off) o senza chiave: `generate` è null, lo stesso.
  const off = deps({ generate: null });
  assert.equal((await handleProposeTaskAction(action(), off.deps)).outcome.kind, "creata");
  assert.match(off.rec.replies[0], /l'aiuto dell'AI non è attivo/);
});

test("più use case: il codice nel testo decide; senza codice sceglie il modello, solo tra i suoi", async () => {
  const coded = deps({ cases: [alfa, beta], consent: false });
  await handleProposeTaskAction(action("Per PX-0043 manca il calcolo dell'IVA"), coded.deps);
  assert.equal(coded.rec.records[0].target.useCaseId, beta.useCaseId);
  const triaged = deps({ cases: [alfa, beta], answer: { caso: "PX-0043", area: "casi/px-0043/src/prezzo.ts", compitoEsistente: null } });
  const result = await handleProposeTaskAction(action("Manca il calcolo dell'IVA nei preventivi"), triaged.deps);
  assert.equal(result.outcome.kind, "creata");
  assert.equal(triaged.rec.records[0].target.useCaseId, beta.useCaseId);
  assert.equal(triaged.rec.records[0].area, "casi/px-0043/src/prezzo.ts");
  assert.match(triaged.rec.prompts[0], /PX-0042[\s\S]*PX-0043/);
  // Un codice inventato, un'area o un compito di un altro use case: non passano.
  const invented = deps({ cases: [alfa, beta], answer: { caso: "QX-0999", area: null, compitoEsistente: null } });
  const unclear = await handleProposeTaskAction(action("Manca il calcolo"), invented.deps);
  assert.deepEqual(unclear.outcome, { kind: "non_chiaro", example: "PX-0042" });
  assert.equal(invented.rec.records.length, 0);
  assert.match(invented.rec.replies[0], /con il codice dello use case \(per esempio PX-0042\)/);
  const crossed = deps({ cases: [alfa, beta], answer: { caso: "PX-0043", area: "casi/px-0042/src/norme.ts", compitoEsistente: "T-2" } });
  await handleProposeTaskAction(action("Manca il calcolo"), crossed.deps);
  assert.deepEqual([crossed.rec.records[0].target.useCaseId, crossed.rec.records[0].area, crossed.rec.records[0].existingTaskId], [beta.useCaseId, null, null]);
});

test("più use case senza AI e senza codice: «non è chiaro», niente scritto; il modello che non risponde, lo stesso", async () => {
  const noAi = deps({ cases: [alfa, beta], consent: false });
  assert.equal((await handleProposeTaskAction(action("Manca il calcolo"), noAi.deps)).outcome.kind, "non_chiaro");
  assert.equal(noAi.rec.records.length, 0);
  const failing = deps({
    cases: [alfa, beta],
    generate: async () => {
      throw Object.assign(new Error("testo del modello che non va nei log"), { name: "AI_APICallError" });
    },
  });
  assert.equal((await handleProposeTaskAction(action("Manca il calcolo"), failing.deps)).outcome.kind, "non_chiaro");
  assert.deepEqual(failing.rec.logs, ["smistamento_non_riuscito AI_APICallError"]);
  // Con un solo use case il modello che non risponde non ferma la proposta.
  const single = deps({
    generate: async () => {
      throw new Error("scaduto");
    },
  });
  const result = await handleProposeTaskAction(action(), single.deps);
  assert.equal(result.outcome.kind, "creata");
  assert.match(single.rec.replies[0], /Area e compiti simili non suggeriti, questa volta\./);
});

test("chi non può proporre: un'altra azienda, Slack non collegato, dossier spenti, fuori dal team; niente scritto", async () => {
  const cases: Array<[string, Partial<ProposeTaskDeps> & { cases?: SlackProposer["cases"] }, Partial<ProposeTaskAction>, string]> = [
    ["un'altra azienda nel payload", {}, { userTeamId: "T0ALTRA001" }, "esterno"],
    ["user.team_id strano", {}, { userTeamId: "" }, "esterno"],
    ["un'altra azienda per users.info", { slackUser: async () => ({ teamId: "T0ALTRA001", email: "lead@ls.test", emailConfirmed: true, deleted: false, bot: false }) }, {}, "esterno"],
    ["Slack non collegato", {}, { teamId: "T0NONCOLL1", userTeamId: "T0NONCOLL1" }, "non_collegato"],
    ["dossier spenti", { casesOn: () => false }, {}, "non_attive"],
    ["tabelle non pronte", { proposalsReady: async () => false }, {}, "non_disponibile"],
    ["users.info non risponde", { slackUser: async () => null }, {}, "non_nel_team"],
    ["senza e-mail", { slackUser: async () => ({ teamId: "T0PROVA01", email: null, emailConfirmed: null, deleted: false, bot: false }) }, {}, "non_nel_team"],
    ["e-mail non confermata", { slackUser: async () => ({ teamId: "T0PROVA01", email: "lead@ls.test", emailConfirmed: false, deleted: false, bot: false }) }, {}, "non_nel_team"],
    ["un bot", { slackUser: async () => ({ teamId: "T0PROVA01", email: "bot@ls.test", emailConfirmed: true, deleted: false, bot: true }) }, {}, "non_nel_team"],
    ["disattivata", { slackUser: async () => ({ teamId: "T0PROVA01", email: "lead@ls.test", emailConfirmed: true, deleted: true, bot: false }) }, {}, "non_nel_team"],
    ["fuori dal team", { proposer: async () => null }, {}, "non_nel_team"],
  ];
  const replies = new Set<string>();
  for (const [label, over, actionOver, kind] of cases) {
    const { deps: d, rec } = deps(over);
    const result = await handleProposeTaskAction(action("Gestire i voli dirottati", actionOver), d);
    assert.equal(result.outcome.kind, kind, label);
    assert.deepEqual([rec.records.length, rec.prompts.length, rec.dispatched.length], [0, 0, 0], label);
    assert.equal(rec.replies.length, 1, label);
    if (kind === "non_nel_team") replies.add(rec.replies[0]);
    if (label === "un'altra azienda nel payload") assert.deepEqual(rec.calls, [], "si ferma prima di leggere l'installazione");
  }
  assert.equal(replies.size, 1, "chi non può proporre riceve sempre la stessa spiegazione: non si scopre chi ha un account");
});

test("la stessa azienda solo con una prova: almeno un id del workspace Slack, e ognuno di quelli presenti uguale", async () => {
  const user = (teamId: string | null) => async () => ({ teamId, email: "lead@ls.test", emailConfirmed: true, deleted: false, bot: false });
  // Nessuno dei due: né `user.team_id` nel payload né `team_id` da users.info.
  const none = deps({ slackUser: user(null) });
  assert.equal((await handleProposeTaskAction(action("Gestire i voli dirottati", { userTeamId: null }), none.deps)).outcome.kind, "esterno");
  assert.deepEqual([none.rec.records.length, none.rec.calls.includes("proposer:lead@ls.test")], [0, false]);
  // Uno solo, uguale: basta.
  const fromInfo = deps({ consent: false, slackUser: user("T0PROVA01") });
  assert.equal((await handleProposeTaskAction(action("Gestire i voli dirottati", { userTeamId: null }), fromInfo.deps)).outcome.kind, "creata");
  const fromPayload = deps({ consent: false, slackUser: user(null) });
  assert.equal((await handleProposeTaskAction(action("Gestire i voli dirottati"), fromPayload.deps)).outcome.kind, "creata");
  // Uno diverso, anche se l'altro è uguale: no.
  const mixed = deps({ slackUser: user("T0ALTRA001") });
  assert.equal((await handleProposeTaskAction(action("Gestire i voli dirottati"), mixed.deps)).outcome.kind, "esterno");
});

test("l'e-mail di Slack: «non confermata» non vale; se Slack non lo dice vale, con un segno nel log senza dati personali", async () => {
  const user = (emailConfirmed: boolean | null) => async () => ({ teamId: "T0PROVA01", email: "lead@ls.test", emailConfirmed, deleted: false, bot: false });
  const refused = deps({ slackUser: user(false) });
  assert.equal((await handleProposeTaskAction(action(), refused.deps)).outcome.kind, "non_nel_team");
  assert.deepEqual([refused.rec.records.length, refused.rec.markers], [0, []]);
  const confirmed = deps({ consent: false, slackUser: user(true) });
  assert.equal((await handleProposeTaskAction(action(), confirmed.deps)).outcome.kind, "creata");
  assert.deepEqual(confirmed.rec.markers, [], "nessun segno quando Slack lo dice");
  const unknown = deps({ consent: false, slackUser: user(null) });
  assert.equal((await handleProposeTaskAction(action(), unknown.deps)).outcome.kind, "creata");
  assert.deepEqual(unknown.rec.markers, [`email_confermata_assente {"workspaceId":"${WS}"}`]);
  for (const secret of ["lead@ls.test", "U0PERSONA1", USER]) assert.ok(!unknown.rec.markers[0].includes(secret), secret);
});

test("il testo: vuoto, o con dati che le proposte non tengono, si ferma prima del modello e del database", async () => {
  for (const [text, kind] of [
    ["<@U0PERSONA1>", "testo_vuoto"],
    ["", "testo_vuoto"],
    ["Chiedere a Mario Rossi i turni di dicembre", "testo_non_ammesso"],
    ["Scrivere a <mailto:mario.rossi@cliente.test|mario.rossi@cliente.test> per il rimborso", "testo_non_ammesso"],
    ["Richiamare RSSMRA80A01H501U per il rimborso", "testo_non_ammesso"],
    ["Chiedere a @mrossi i turni", "testo_non_ammesso"],
    ["Il pilota ha la febbre e la visita medica scade", "testo_non_ammesso"],
  ] as const) {
    const { deps: d, rec } = deps();
    const result = await handleProposeTaskAction(action(text), d);
    assert.equal(result.outcome.kind, kind, text);
    assert.deepEqual([rec.records.length, rec.prompts.length], [0, 0], text);
  }
  // Una menzione si toglie: il resto del messaggio si propone.
  const { deps: d, rec } = deps({ consent: false });
  await handleProposeTaskAction(action("<@U0PERSONA1> puoi gestire i voli dirottati?"), d);
  assert.equal(rec.records[0].title, "puoi gestire i voli dirottati?");
});

test("un messaggio già proposto, o troppe proposte da decidere: niente di nuovo, e la risposta lo dice", async () => {
  const again = deps({ consent: false, record: async () => ({ esito: "gia_proposta", useCaseId: alfa.useCaseId }) });
  const result = await handleProposeTaskAction(action(), again.deps);
  assert.deepEqual(result, { outcome: { kind: "gia_proposta", code: "PX-0042", link: `https://app.unbundle.test/dashboard/${WS}/use-cases/${alfa.useCaseId}/progetto#compiti` }, caseId: null });
  assert.deepEqual(again.rec.dispatched, [], "nessuna e-mail per una proposta che c'era già");
  // Proposto in uno use case dove la persona non è nel team: non si dice quale.
  const elsewhere = deps({ consent: false, record: async () => ({ esito: "gia_proposta", useCaseId: "cccccccc-1111-4111-8111-000000000003" }) });
  assert.deepEqual((await handleProposeTaskAction(action(), elsewhere.deps)).outcome, { kind: "gia_proposta", code: null, link: null });
  const full = deps({ consent: false, record: async () => ({ esito: "troppe", max: 50 }) });
  assert.deepEqual((await handleProposeTaskAction(action(), full.deps)).outcome, { kind: "troppe", code: "PX-0042", max: 50 });
  assert.match(full.rec.replies[0], /ci sono già 50 proposte di compito da decidere/);
});

test("un guasto diventa «riprova»; la risposta che non parte e le e-mail che non partono restano nel log, senza testi", async () => {
  const broken = deps({
    proposer: async () => {
      throw Object.assign(new Error("dettaglio con lead@ls.test"), { name: "NeonDbError", code: "57014" });
    },
  });
  const result = await handleProposeTaskAction(action(), broken.deps);
  assert.deepEqual(result, { outcome: { kind: "non_disponibile" }, caseId: null });
  assert.match(broken.rec.replies[0], /riprova tra qualche minuto/);
  assert.deepEqual(broken.rec.logs, ["proposta_non_riuscita NeonDbError"]);
  const silent = deps({
    consent: false,
    reply: async () => {
      throw new Error("expired_url");
    },
    dispatch: async () => {
      throw new Error("resend");
    },
  });
  const done = await handleProposeTaskAction(action(), silent.deps);
  assert.equal(done.outcome.kind, "creata", "la proposta resta");
  assert.deepEqual(silent.rec.logs, ["risposta_non_riuscita Error", "email_non_riuscite Error"]);
  const direct = deps({ consent: false });
  assert.equal((await proposeTaskFromSlack(action(), direct.deps)).outcome.kind, "creata");
  assert.deepEqual(direct.rec.replies, [], "proposeTaskFromSlack non risponde a Slack");
});
