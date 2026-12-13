import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import * as nodeModule from "node:module";
/** `module.registerHooks` di Node 24 (i tipi di @types/node del progetto non lo hanno ancora). */
type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: object, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

// «Proponi come compito» da Slack (rilascio 8.1b) sul database del pacchetto, con la rotta di interattività vera:
// - la firma e l'ora prima di leggere; la risposta subito (200 vuoto), il lavoro dopo (`after()`);
// - chi propone: l'e-mail di Slack di una persona del team di uno use case aperto del workspace dell'installazione; chi
//   non è nel team, chi non ha l'e-mail verificata, chi segue solo un corso, chi è di un altro workspace o di un'altra
//   azienda riceve la spiegazione effimera e niente si scrive;
// - la proposta: la stessa delle proposte da GitHub (campanella ed e-mail al team che costruisce, tranne chi propone; mai
//   il cliente), con il link al messaggio, senza la persona; una volta sola per messaggio; al massimo 50 da decidere;
// - lo smistatore: senza l'ok del workspace ai sub-responsabili il modello non si chiama; con l'ok, propone use case,
//   area e compito che c'è già, solo dagli elenchi; nel prompt solo il messaggio, mai e-mail o id di persone;
// - accettata, nasce il compito con l'origine «slack».
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1). Dati sintetici,
//   creati e cancellati qui. Slack e il modello sono finti: la fetch globale risponde solo a users.info e a hooks.slack.com
//   e rifiuta ogni altro indirizzo; nessuna chiave vera, nessuna e-mail vera (senza RESEND_API_KEY la coda resta in coda).
const url = process.env.DATABASE_URL;
const enabled = process.env.HUB_TEST_ISOLATED === "true" && Boolean(url);
if (enabled) {
  const parsed = new URL(url!);
  if (parsed.hostname !== "127.0.0.1" || process.env.UC_TEST_DATABASE_URL !== url) {
    throw new Error("Hub DB tests need a loopback DATABASE_URL equal to UC_TEST_DATABASE_URL");
  }
  if (!/^\/hub_[a-z0-9][a-z0-9_]{0,39}$/.test(parsed.pathname)) {
    throw new Error("Run this suite only on a package database hub_<id>");
  }
}
const opts = { skip: !enabled };

type Row = Record<string, unknown>;
type Handler = (request: Request) => Promise<Response>;
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let POST: Handler;
let flow: typeof import("../../slack/propose-task.ts");
let realDeps: typeof import("../../slack/propose-task-deps.ts");
let parse: typeof import("../../slack/propose-task-message.ts");
let props: typeof import("../../db/queries/use-case-task-proposals.ts");
let exec: import("../../db/uc-executor.ts").UcExecutor;

const SECRET = `segreto-${randomBytes(8).toString("hex")}`;
const suffix = randomBytes(3).toString("hex");
const S = suffix.toUpperCase();
const TEAM = `T0${S}A`;
const TEAM_OTHER = `T0${S}B`;
/** Un secondo workspace Slack collegato allo stesso workspace di Unbundle (per esempio un canale condiviso). */
const TEAM_TWO = `T0${S}C`;
const BOT = `xoxb-prova-${suffix}`;
const BOT_OTHER = `xoxb-altro-${suffix}`;
const BOT_TWO = `xoxb-secondo-${suffix}`;
const BOTS: Record<string, string> = { [TEAM]: BOT, [TEAM_OTHER]: BOT_OTHER, [TEAM_TWO]: BOT_TWO };
const CODE_A = "PX-0042";
const CODE_B = "PX-0043";
const ids = {
  org: randomUUID(),
  ws: randomUUID(),
  ws2: randomUUID(),
  template: randomUUID(),
  ucA: randomUUID(),
  ucB: randomUUID(),
  ucC: randomUUID(),
  ucD: randomUUID(),
  dossierA: randomUUID(),
  dossierB: randomUUID(),
  dossierC: randomUUID(),
  dossierD: randomUUID(),
  lead: randomUUID(),
  dev: randomUUID(),
  owner: randomUUID(),
  outsider: randomUUID(),
  unverified: randomUUID(),
  learner: randomUUID(),
  other: randomUUID(),
};
const t: Record<string, string> = {};
const email = {
  lead: `lead-${suffix}@ls.test`,
  dev: `dev-${suffix}@ls.test`,
  owner: `owner-${suffix}@cliente.test`,
  outsider: `fuori-${suffix}@cliente.test`,
  unverified: `nonverificata-${suffix}@ls.test`,
  learner: `corso-${suffix}@cliente.test`,
  other: `altro-${suffix}@ls.test`,
};
/** Le persone di Slack: l'id, il workspace Slack e l'e-mail che dà `users.info`. */
/** `confirmed`: `is_email_confirmed` di Slack; null = Slack non lo manda. */
const SLACK_PEOPLE: Record<string, { team: string; email: string | null; confirmed?: boolean | null }> = {
  U0LEAD: { team: TEAM, email: email.lead.toUpperCase() },
  U0DEV: { team: TEAM, email: email.dev },
  U0OWNER: { team: TEAM, email: email.owner },
  U0FUORI: { team: TEAM, email: email.outsider },
  U0NONVER: { team: TEAM, email: email.unverified },
  U0CORSO: { team: TEAM, email: email.learner },
  U0ALTRO: { team: TEAM, email: email.other },
  U0SENZA: { team: TEAM, email: `sconosciuta-${suffix}@cliente.test` },
  U0NONCONF: { team: TEAM, email: email.dev, confirmed: false },
  U0SENZACONF: { team: TEAM, email: email.dev, confirmed: null },
  U0LEADB: { team: TEAM_OTHER, email: email.lead },
  U0LEADC: { team: TEAM_TWO, email: email.lead },
};

type SlackCall = { url: string; auth: string | null; body: string };
const slackCalls: SlackCall[] = [];
const replies: { url: string; body: Row }[] = [];
let realFetch: typeof fetch;
let tsCounter = 1765612800;
const nextTs = () => `${tsCounter++}.000100`;
const responseUrl = (n: string) => `https://hooks.slack.com/app/${TEAM}/${n}/prova${suffix}`;

/** La fetch finta: users.info e hooks.slack.com; ogni altro indirizzo è un errore (nessuna rete vera). */
async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const target = String(input instanceof Request ? input.url : input);
  const auth = new Headers(init?.headers).get("authorization");
  const body = typeof init?.body === "string" ? init.body : "";
  if (target === "https://slack.com/api/users.info") {
    slackCalls.push({ url: target, auth, body });
    const id = new URLSearchParams(body).get("user") ?? "";
    const person = SLACK_PEOPLE[id];
    const token = person ? BOTS[person.team] : undefined;
    if (!person || auth !== `Bearer ${token}`) return Response.json({ ok: false, error: "user_not_found" });
    const user: Row = { id, team_id: person.team, is_bot: false, deleted: false, profile: { email: person.email } };
    if (person.confirmed !== null) user.is_email_confirmed = person.confirmed ?? true;
    return Response.json({ ok: true, user });
  }
  if (target.startsWith("https://hooks.slack.com/")) {
    replies.push({ url: target, body: JSON.parse(body) as Row });
    return new Response("ok");
  }
  throw new Error(`rete vera vietata in questa prova: ${target}`);
}

function payloadFor(o: { user: string; text: string; ts?: string; team?: string; userTeam?: string | null; callback?: string; n?: string }) {
  const team = o.team ?? TEAM;
  const ts = o.ts ?? nextTs();
  return {
    type: "message_action",
    callback_id: o.callback ?? "proponi_compito",
    trigger_id: "1.2.3",
    response_url: responseUrl(o.n ?? "1"),
    team: { id: team, domain: `rondine-${suffix}` },
    user: { id: o.user, ...(o.userTeam === null ? {} : { team_id: o.userTeam ?? team }), name: "persona" },
    channel: { id: "C0PROGETTO", name: "progetto" },
    message_ts: ts,
    message: { type: "message", user: "U0AUTORE", ts, text: o.text },
  };
}

/** Una richiesta firmata come Slack, con l'ora di adesso (o quella data). */
function signedRequest(payload: unknown, o: { secret?: string; timestamp?: number } = {}): Request {
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const timestamp = String(o.timestamp ?? Math.floor(Date.now() / 1000));
  const signature = `v0=${createHmac("sha256", o.secret ?? SECRET).update(`v0:${timestamp}:${body}`).digest("hex")}`;
  return new Request("http://127.0.0.1:53111/api/slack/interactivity", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature },
    body,
  });
}

const pending = () => ((globalThis as { __slackAfter?: Array<() => unknown> }).__slackAfter ??= []);
/** La rotta vera: la risposta, poi il lavoro dopo la risposta. Restituisce lo stato, il corpo e la risposta effimera. */
async function propose(payload: ReturnType<typeof payloadFor>): Promise<{ status: number; body: string; reply: string | null }> {
  const before = replies.length;
  const response = await POST(signedRequest(payload));
  const body = await response.text();
  const tasks = pending().splice(0);
  for (const task of tasks) await task();
  const reply = replies.length > before ? String(replies[replies.length - 1].body.text) : null;
  return { status: response.status, body, reply };
}

const proposalsOf = async (useCaseId: string) =>
  q(`SELECT id, source, external_key, title, area, link, existing_task_id, status, task_id FROM use_case_task_proposals WHERE use_case_id = $1 ORDER BY created_at, id`, [useCaseId]);
const allProposals = async () => Number((await q(`SELECT count(*) AS n FROM use_case_task_proposals WHERE workspace_id = ANY($1::uuid[])`, [[ids.ws, ids.ws2]]))[0].n);

before(async () => {
  if (!enabled) return;
  const stub = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const stubs: Record<string, string> = {
    "next/server": stub("export function after(task) { (globalThis.__slackAfter ??= []).push(task); }"),
    "next/cache": stub("export function revalidatePath() {}\nexport function revalidateTag() {}\nexport function unstable_cache(fn) { return fn; }\nexport function unstable_noStore() {}"),
  };
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(stubs, specifier)) return { url: stubs[specifier], shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  process.env.UC_ENABLED = "true";
  process.env.UC_WORKSPACE_IDS = `${ids.ws},${ids.ws2}`;
  process.env.UC_LS_EMAIL_DOMAINS = "ls.test";
  process.env.SLACK_SIGNING_SECRET = SECRET;
  process.env.NEXT_PUBLIC_APP_URL = "https://app.unbundle.test";
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.RESEND_API_KEY;
  realFetch = globalThis.fetch;

  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  const ensure = await import("../../db/ensure-schema.ts");
  await ensure.ensureDbSchema();
  exec = (await import("../../db/uc-executor.ts")).ucExecutorForUrl(url!);
  ({ POST } = (await import("../../../app/api/slack/interactivity/route.ts")) as { POST: Handler });
  flow = await import("../../slack/propose-task.ts");
  realDeps = await import("../../slack/propose-task-deps.ts");
  parse = await import("../../slack/propose-task-message.ts");
  props = await import("../../db/queries/use-case-task-proposals.ts");
  // La rete finta, dopo il caricamento dei moduli (la fetch di Neon locale resta quella vera del trasporto di prova).
  globalThis.fetch = fakeFetch as typeof fetch;

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova Slack', $2)`, [ids.org, `org-slack-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $3, 'Workspace di prova Slack'), ($2, $3, 'Altro workspace di prova Slack')`, [ids.ws, ids.ws2, ids.org]);
  const people: [keyof typeof ids, string, string, string, boolean][] = [
    ["lead", email.lead, "transformation_lead", ids.ws, true],
    ["dev", email.dev, "analyst", ids.ws, true],
    ["owner", email.owner, "contributor", ids.ws, true],
    ["outsider", email.outsider, "contributor", ids.ws, true],
    ["unverified", email.unverified, "analyst", ids.ws, false],
    ["learner", email.learner, "learner", ids.ws, true],
    ["other", email.other, "analyst", ids.ws2, true],
  ];
  for (const [person, mail, role, workspace, verified] of people) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, ${verified ? "now()" : "NULL"})`, [ids[person], mail, `Prova ${person}`]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [workspace, ids[person], role]);
  }
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $5, 'Smistamento delle richieste', $6), ($2, $5, 'Preventivi dei voli', $7), ($3, $8, 'Caso di un altro workspace', 'QX-0042'), ($4, $5, 'Caso chiuso', 'PX-0044')`, [
    ids.ucA,
    ids.ucB,
    ids.ucC,
    ids.ucD,
    ids.ws,
    CODE_A,
    CODE_B,
    ids.ws2,
  ]);
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash, restricted_to_workspace_id)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova Slack', 'prova', '{"confidential": false}'::jsonb, $3, $4::uuid)`,
    [ids.template, `prova.slack_${suffix}`, randomBytes(32).toString("hex"), ids.ws],
  );
  const dossiers: [string, string, string, string, string][] = [
    [ids.dossierA, ids.ws, ids.ucA, `SA-${S}`, "pronto_sviluppo"],
    [ids.dossierB, ids.ws, ids.ucB, `SB-${S}`, "in_sviluppo"],
    [ids.dossierC, ids.ws2, ids.ucC, `SC-${S}`, "in_sviluppo"],
    [ids.dossierD, ids.ws, ids.ucD, `SD-${S}`, "chiuso"],
  ];
  for (const [id, ws, uc, code, status] of dossiers) {
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova Slack', $7, now())`,
      [id, ws, ids.org, uc, ids.template, code, status],
    );
  }
  const members: [string, keyof typeof ids, string][] = [
    [ids.dossierA, "lead", "ls_lead"],
    [ids.dossierA, "dev", "ls_sviluppatore"],
    [ids.dossierA, "owner", "owner_cliente"],
    [ids.dossierA, "unverified", "osservatore"],
    [ids.dossierA, "learner", "osservatore"],
    [ids.dossierB, "lead", "ls_lead"],
    [ids.dossierC, "other", "ls_lead"],
    [ids.dossierD, "dev", "ls_sviluppatore"],
  ];
  for (const [dossier, person, role] of members) await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, $3)`, [dossier, ids[person], role]);
  const rows = await q(
    `INSERT INTO use_case_tasks (use_case_id, workspace_id, ref, title, areas, status, source)
     VALUES ($1, $2, 'T-1', 'Ingresso delle richieste', '["casi/px-0042/src/ingresso.ts"]'::jsonb, 'fatto', 'progetto'),
            ($1, $2, 'T-2', 'Normalizzazione dei voli', '["casi/px-0042/src/norme.ts"]'::jsonb, 'da_fare', 'progetto'),
            ($1, $2, 'T-3', 'Annullato', '[]'::jsonb, 'annullato', 'progetto')
     RETURNING id, ref`,
    [ids.ucA, ids.ws],
  );
  for (const r of rows) t[String(r.ref)] = String(r.id);
  const [b1] = await q(`INSERT INTO use_case_tasks (use_case_id, workspace_id, ref, title, areas, status, source) VALUES ($1, $2, 'T-1', 'Calcolo del prezzo', '["casi/px-0043/src/prezzo.ts"]'::jsonb, 'in_corso', 'progetto') RETURNING id`, [ids.ucB, ids.ws]);
  t["B-T-1"] = String(b1.id);
  await q(`INSERT INTO slack_installations (workspace_id, slack_team_id, slack_team_name, bot_token) VALUES ($1, $2, 'Slack di prova', $3), ($4, $5, 'Altro Slack di prova', $6), ($1, $7, 'Secondo Slack di prova', $8)`, [
    ids.ws,
    TEAM,
    BOT,
    ids.ws2,
    TEAM_OTHER,
    BOT_OTHER,
    TEAM_TWO,
    BOT_TWO,
  ]);
});

after(async () => {
  if (!enabled) return;
  globalThis.fetch = realFetch;
  await q(`DELETE FROM slack_installations WHERE slack_team_id = ANY($1::text[])`, [[TEAM, TEAM_OTHER, TEAM_TWO]]);
  await q(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [[ids.ws, ids.ws2]]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ids.lead, ids.dev, ids.owner, ids.outsider, ids.unverified, ids.learner, ids.other]]);
});

test("la firma e l'ora prima di leggere; un'altra scorciatoia non fa niente; niente si scrive prima della risposta", opts, async () => {
  const payload = payloadFor({ user: "U0DEV", text: "Gestire i voli dirottati" });
  assert.equal((await POST(signedRequest(payload, { secret: "altro" }))).status, 401);
  assert.equal((await POST(signedRequest(payload, { timestamp: Math.floor(Date.now() / 1000) - 600 }))).status, 401, "una richiesta vecchia di 10 minuti");
  const other = await POST(signedRequest(payloadFor({ user: "U0DEV", text: "x", callback: "altra_scorciatoia" })));
  assert.equal(other.status, 200);
  assert.equal(pending().length, 0, "niente da fare dopo la risposta");
  // La risposta arriva subito (Slack vuole il 200 entro 3 secondi): la proposta nasce dopo.
  const started = Date.now();
  const response = await POST(signedRequest(payload));
  assert.deepEqual([response.status, await response.text()], [200, ""]);
  assert.ok(Date.now() - started < 3000);
  assert.equal(pending().length, 1, "il lavoro è in after()");
  assert.equal(await allProposals(), 0, "prima della risposta niente è scritto");
  pending().splice(0);
  assert.deepEqual(slackCalls, [], "prima della risposta nessuna chiamata a Slack");
});

test("una persona del team propone: la proposta nel suo use case, l'avviso al team (non a lei, non al cliente), la risposta con il link", opts, async () => {
  const r = await propose(payloadFor({ user: "U0DEV", text: "<@U0LEAD> gestire i voli dirottati, per favore", n: "dev" }));
  assert.equal(r.status, 200);
  assert.ok(r.reply);
  assert.match(r.reply!, new RegExp(`^Proposta di compito registrata in \\*${CODE_A}\\* · Smistamento delle richieste\\.`));
  assert.match(r.reply!, /l'aiuto dell'AI non è attivo/, "senza chiave del fornitore e senza l'ok, niente modello");
  assert.ok(r.reply!.includes(`<https://app.unbundle.test/dashboard/${ids.ws}/use-cases/${ids.ucA}/progetto#compiti|Apri i compiti in Unbundle>`));
  assert.deepEqual(replies.at(-1), { url: responseUrl("dev"), body: { response_type: "ephemeral", replace_original: false, text: r.reply } });
  // users.info con il token del bot dell'installazione, l'id nel corpo.
  assert.deepEqual(slackCalls.at(-1), { url: "https://slack.com/api/users.info", auth: `Bearer ${BOT}`, body: "user=U0DEV" });
  const [p] = await proposalsOf(ids.ucA);
  assert.deepEqual(
    { source: p.source, title: p.title, area: p.area, existing: p.existing_task_id, status: p.status },
    { source: "slack", title: "gestire i voli dirottati, per favore", area: null, existing: null, status: "proposta" },
  );
  assert.match(String(p.link), new RegExp(`^https://rondine-${suffix}\\.slack\\.com/archives/C0PROGETTO/p\\d+$`));
  assert.match(String(p.external_key), /^slack:C0PROGETTO:\d+\.000100$/, "canale e ts, senza il workspace Slack");
  const row = JSON.stringify(await q(`SELECT * FROM use_case_task_proposals WHERE id = $1`, [p.id]));
  for (const who of [ids.dev, email.dev, "U0DEV", "U0AUTORE", "U0LEAD"]) assert.ok(!row.includes(who), `mai chi propone o chi ha scritto: ${who}`);
  const bell = await q(`SELECT recipient_user_id FROM use_case_notifications WHERE use_case_id = $1 AND kind = 'compito_proposto'`, [ids.ucA]);
  assert.deepEqual(bell.map((b) => b.recipient_user_id), [ids.lead], "al team che costruisce, non a chi propone, non al cliente");
  const mail = await q(`SELECT recipient_user_id, payload, status FROM uc_notifications WHERE case_id = $1 AND template_key = 'compito_proposto'`, [ids.dossierA]);
  assert.deepEqual(mail.map((m) => [m.recipient_user_id, (m.payload as Row).from, (m.payload as Row).useCase]), [[ids.lead, "slack", ids.ucA]], "l'e-mail dice «da Slack»");
  assert.ok(!JSON.stringify(mail).includes("voli dirottati"), "l'e-mail non porta il testo");
  // La pagina: la proposta tra quelle da decidere, «Da Slack».
  const open = await props.listOpenProposals(exec, { workspaceId: ids.ws, useCaseId: ids.ucA });
  assert.deepEqual(open.map((x) => [x.source, x.title]), [["slack", "gestire i voli dirottati, per favore"]]);
});

test("Slack non dice se l'e-mail è confermata: la proposta parte, con il segno nel log (solo il workspace)", opts, async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  const r = await propose(payloadFor({ user: "U0SENZACONF", text: "Controllare i turni di notte" }));
  assert.match(r.reply!, /^Proposta di compito registrata/);
  const markers = lines.filter((line) => line.includes("email_confermata_assente"));
  assert.deepEqual(markers, [`[slack/proponi-compito] email_confermata_assente {"workspaceId":"${ids.ws}"}`]);
  // «Non confermata» invece non vale (U0NONCONF, più sotto); confermata non lascia segni.
  const before = lines.length;
  await propose(payloadFor({ user: "U0DEV", text: "Controllare i turni del mattino" }));
  assert.equal(lines.slice(before).filter((line) => line.includes("email_confermata_assente")).length, 0);
});

test("lo stesso messaggio una volta sola in tutto il workspace, anche da un'altra persona, per un altro use case o con due clic insieme", opts, async () => {
  const ts = nextTs();
  const first = await propose(payloadFor({ user: "U0DEV", text: "Coprire i fusi orari", ts }));
  assert.match(first.reply!, /^Proposta di compito registrata/);
  // Lo stesso messaggio, da chi è anche nel team di B e con il codice di B: resta la proposta di A.
  const again = await propose(payloadFor({ user: "U0LEAD", text: `${CODE_B}: coprire i fusi orari`, ts }));
  assert.match(again.reply!, new RegExp(`^Questo messaggio è già tra le proposte di compito di \\*${CODE_A}\\*\\.`));
  assert.equal((await q(`SELECT count(*) AS n FROM use_case_task_proposals WHERE external_key LIKE $1`, [`%:${ts}`]))[0].n, "1");
  // Due clic insieme sullo stesso use case: una proposta (qui basta la chiave unica per use case).
  const ts2 = nextTs();
  for (const n of ["a", "b"]) await POST(signedRequest(payloadFor({ user: "U0DEV", text: "Rifare il calcolo dei turni", ts: ts2, n })));
  await Promise.all(pending().splice(0).map((task) => task()));
  const rows = await q(`SELECT count(*) AS n FROM use_case_task_proposals WHERE external_key LIKE $1`, [`%:${ts2}`]);
  assert.equal(rows[0].n, "1");
  const texts = replies.slice(-2).map((x) => String(x.body.text));
  assert.equal(texts.filter((x) => x.startsWith("Proposta di compito registrata")).length, 1);
  assert.equal(texts.filter((x) => x.startsWith("Questo messaggio è già")).length, 1);
});

/**
 * Due giri davvero insieme fino alla scrittura: una connessione a parte tiene la tabella delle proposte (SHARE ROW
 * EXCLUSIVE: le letture passano, le scritture aspettano) finché tutti e due i giri non aspettano un lock, poi la lascia.
 * Così, senza il lock della chiave, le due scritture ripartono insieme e passano tutte e due.
 */
async function bothAtTheWrite(run: () => Promise<unknown>): Promise<void> {
  type Client = { connect(): Promise<void>; query(text: string): Promise<unknown>; end(): Promise<void> };
  const { default: pg } = (await import("pg")) as unknown as { default: { Client: new (config: { connectionString: string }) => Client } };
  const blocker = new pg.Client({ connectionString: url! });
  await blocker.connect();
  try {
    await blocker.query("BEGIN");
    await blocker.query("LOCK TABLE use_case_task_proposals IN SHARE ROW EXCLUSIVE MODE");
    const running = run();
    running.catch(() => undefined);
    const deadline = Date.now() + 20_000;
    for (;;) {
      const [row] = await q(`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
      if (Number(row.n) >= 2) break;
      assert.ok(Date.now() < deadline, "i due giri non sono arrivati insieme alla scrittura");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await blocker.query("COMMIT");
    await running;
  } finally {
    await blocker.end();
  }
}

test("lo stesso messaggio verso due use case diversi, nello stesso istante: una proposta sola (il lock della chiave)", opts, async () => {
  const ts = nextTs();
  // U0DEV è solo in A; U0LEAD, con il codice di B, va in B: chiavi uguali, use case diversi.
  await POST(signedRequest(payloadFor({ user: "U0DEV", text: "Rivedere le soglie dei ritardi", ts, n: "insieme-a" })));
  await POST(signedRequest(payloadFor({ user: "U0LEAD", text: `${CODE_B}: rivedere le soglie dei ritardi`, ts, n: "insieme-b" })));
  const tasks = pending().splice(0);
  assert.equal(tasks.length, 2);
  await bothAtTheWrite(() => Promise.all(tasks.map((task) => task())));
  const rows = await q(`SELECT use_case_id FROM use_case_task_proposals WHERE workspace_id = $1 AND external_key = $2`, [ids.ws, `slack:C0PROGETTO:${ts}`]);
  assert.equal(rows.length, 1, `una proposta sola, non una per use case: ${JSON.stringify(rows)}`);
  const texts = replies.slice(-2).map((x) => String(x.body.text));
  assert.equal(texts.filter((x) => x.startsWith("Proposta di compito registrata")).length, 1);
  assert.equal(texts.filter((x) => x.startsWith("Questo messaggio è già")).length, 1);
});

test("lo stesso messaggio da due workspace Slack collegati allo stesso workspace (un canale condiviso): una proposta sola", opts, async () => {
  const ts = nextTs();
  const first = await propose(payloadFor({ user: "U0DEV", text: "Rifare l'elenco degli aeroporti", ts }));
  assert.match(first.reply!, new RegExp(`^Proposta di compito registrata in \\*${CODE_A}\\*`));
  const second = await propose(payloadFor({ user: "U0LEADC", text: `${CODE_A}: rifare l'elenco degli aeroporti`, ts, team: TEAM_TWO }));
  assert.deepEqual(slackCalls.at(-1), { url: "https://slack.com/api/users.info", auth: `Bearer ${BOT_TWO}`, body: "user=U0LEADC" }, "il token del secondo workspace Slack");
  assert.match(second.reply!, new RegExp(`^Questo messaggio è già tra le proposte di compito di \\*${CODE_A}\\*\\.`));
  const rows = await q(`SELECT use_case_id FROM use_case_task_proposals WHERE workspace_id = $1 AND external_key = $2`, [ids.ws, `slack:C0PROGETTO:${ts}`]);
  assert.deepEqual(rows.map((r) => r.use_case_id), [ids.ucA]);
});

test("chi non può proporre riceve la spiegazione e niente si scrive: fuori dal team, non verificata, corso, altro workspace, altra azienda", opts, async () => {
  const count = await allProposals();
  const notInTeam = new Set<string>();
  for (const user of ["U0FUORI", "U0NONVER", "U0CORSO", "U0ALTRO", "U0SENZA", "U0NONCONF"]) {
    const r = await propose(payloadFor({ user, text: "Gestire i voli dirottati" }));
    assert.match(r.reply!, /^Puoi proporre un compito se fai parte del team di uno use case aperto/, user);
    notInTeam.add(r.reply!);
  }
  assert.equal(notInTeam.size, 1, "sempre la stessa spiegazione");
  // Il cliente nel team (owner_cliente) propone: è nel team, ma non costruisce; la proposta va al team che costruisce.
  const owner = await propose(payloadFor({ user: "U0OWNER", text: "Aggiungere il riepilogo mensile" }));
  assert.match(owner.reply!, /^Proposta di compito registrata/);
  // Mai un altro workspace: dallo Slack dell'altro workspace la stessa persona non è nel team di nessuno use case lì.
  const otherWs = await propose(payloadFor({ user: "U0LEADB", text: `${CODE_A}: gestire i voli dirottati`, team: TEAM_OTHER }));
  assert.match(otherWs.reply!, /^Puoi proporre un compito/);
  assert.deepEqual(slackCalls.at(-1), { url: "https://slack.com/api/users.info", auth: `Bearer ${BOT_OTHER}`, body: "user=U0LEADB" }, "il token dell'installazione di quel workspace");
  // Un'altra azienda in un canale condiviso: ci si ferma prima di chiedere a Slack.
  const calls = slackCalls.length;
  const external = await propose(payloadFor({ user: "U0LEAD", text: "Gestire i voli dirottati", userTeam: "T0ESTERNA" }));
  assert.match(external.reply!, /^Questo canale è condiviso con un'altra azienda/);
  assert.equal(slackCalls.length, calls);
  // Un workspace Slack non collegato.
  const unknown = await propose(payloadFor({ user: "U0LEAD", text: "Gestire i voli dirottati", team: "T0NONCOLL" }));
  assert.match(unknown.reply!, /^Questo workspace Slack non è collegato a Unbundle/);
  assert.equal(await allProposals(), count + 1, "solo quella del cliente");
});

test("il testo con dati che le proposte non tengono si ferma; più use case senza AI e senza codice: «non è chiaro»", opts, async () => {
  const count = await allProposals();
  for (const text of ["Chiedere a Mario Rossi i turni", `Scrivere a <mailto:a.b@cliente.test|a.b@cliente.test>`, "Chiedere a @mrossi i turni", "<@U0DEV>"]) {
    const r = await propose(payloadFor({ user: "U0DEV", text }));
    assert.match(r.reply!, /^(Il messaggio contiene dati che le proposte di compito non tengono|Questo messaggio non ha testo)/, text);
  }
  const unclear = await propose(payloadFor({ user: "U0LEAD", text: "Manca il calcolo dell'IVA" }));
  assert.match(unclear.reply!, /^Non è chiaro di quale use case sia questo compito/);
  assert.match(unclear.reply!, /per esempio PX-004[23]/);
  // Con il codice nel testo, la regola decide anche senza AI.
  const coded = await propose(payloadFor({ user: "U0LEAD", text: `Per ${CODE_B} manca il calcolo dell'IVA` }));
  assert.match(coded.reply!, new RegExp(`^Proposta di compito registrata in \\*${CODE_B}\\*`));
  assert.equal(await allProposals(), count + 1);
  // Lo use case chiuso non c'è tra quelli che si possono scegliere.
  const closed = await propose(payloadFor({ user: "U0LEAD", text: "PX-0044: riaprire il caso" }));
  assert.match(closed.reply!, /^Non è chiaro di quale use case sia questo compito/);
});

test("lo smistatore: senza l'ok ai sub-responsabili niente modello; con l'ok propone use case, area e compito, solo dagli elenchi", opts, async () => {
  const prompts: string[] = [];
  let answer: unknown = { caso: CODE_A, area: "casi/px-0042/src/norme.ts", compitoEsistente: "T-2" };
  const withModel = () => ({
    ...realDeps.proposeTaskDeps(process.env),
    generate: async (i: { prompt: string; model: string }) => {
      prompts.push(i.prompt);
      assert.equal(i.model, "claude-haiku-5-5");
      return answer;
    },
  });
  const action = (text: string) => parse.parseProposeTaskAction(payloadFor({ user: "U0LEAD", text }))!;
  const noAck = await flow.handleProposeTaskAction(action("Normalizzare gli aeroporti dei voli"), withModel());
  assert.deepEqual([noAck.outcome.kind, prompts.length], ["non_chiaro", 0], "senza l'ok del workspace il modello non si chiama");
  await q(
    `INSERT INTO uc_subprocessor_acks (workspace_id, list_version, statement_text, declared_by_user_id, declared_by_role) VALUES ($1::uuid, '2026-10', 'Autorizzazione di prova', $2::uuid, 'function_lead')`,
    [ids.ws, ids.lead],
  );
  const triaged = await flow.handleProposeTaskAction(action("Normalizzare gli aeroporti dei voli"), withModel());
  assert.equal(triaged.outcome.kind, "creata");
  assert.equal(prompts.length, 1);
  for (const secret of [email.lead, email.dev, ids.lead, "U0LEAD", "U0AUTORE", TEAM, "C0PROGETTO", "Prova lead"]) assert.ok(!prompts[0].includes(secret), `niente persone nel prompt: ${secret}`);
  assert.match(prompts[0], /PX-0042 · Smistamento delle richieste[\s\S]*T-2 · Normalizzazione dei voli[\s\S]*PX-0043 · Preventivi dei voli/);
  assert.doesNotMatch(prompts[0], /T-3 · Annullato/, "i compiti annullati non contano");
  assert.match(prompts[0], /<messaggio>Normalizzare gli aeroporti dei voli<\/messaggio>$/);
  const [p] = (await proposalsOf(ids.ucA)).filter((x) => x.title === "Normalizzare gli aeroporti dei voli");
  assert.deepEqual([p.area, p.existing_task_id], ["casi/px-0042/src/norme.ts", t["T-2"]]);
  assert.match(String(replies.at(-1)!.body.text), /Area proposta: casi\/px-0042\/src\/norme\.ts\nForse c'è già: \*T-2\* · Normalizzazione dei voli/);
  const page = await props.listOpenProposals(exec, { workspaceId: ids.ws, useCaseId: ids.ucA });
  assert.equal(page.find((x) => x.id === p.id)?.existingRef, "T-2", "la pagina dice «forse c'è già: T-2»");
  // Un compito o un'area di un altro use case non passano; un codice inventato: «non è chiaro».
  answer = { caso: CODE_B, area: "casi/px-0042/src/norme.ts", compitoEsistente: "T-2" };
  await flow.handleProposeTaskAction(action("Rivedere il prezzo dei voli brevi"), withModel());
  const [b] = (await proposalsOf(ids.ucB)).filter((x) => x.title === "Rivedere il prezzo dei voli brevi");
  assert.deepEqual([b.area, b.existing_task_id], [null, null]);
  answer = { caso: "QX-0042", area: null, compitoEsistente: null };
  assert.equal((await flow.handleProposeTaskAction(action("Un compito di un altro workspace"), withModel())).outcome.kind, "non_chiaro");
  // L'ok resta (la tabella è solo in aggiunta): va via con il workspace, alla fine.
});

test("la scrittura: un compito «che c'è già» di un altro use case non si lega mai; il link e la chiave come arrivano", opts, async () => {
  const sp = await import("../../db/queries/use-case-slack-proposals.ts");
  const key = `slack:C0PROGETTO:${nextTs()}`;
  const result = await sp.recordSlackProposal(exec, {
    target: { workspaceId: ids.ws, useCaseId: ids.ucB },
    externalKey: key,
    title: "Un compito di prova diretto",
    area: null,
    link: null,
    existingTaskId: t["T-2"],
    actorUserId: ids.lead,
    lsDomains: ["ls.test"],
  });
  assert.equal(result.esito, "creata");
  const [row] = await q(`SELECT use_case_id, existing_task_id, link, source FROM use_case_task_proposals WHERE external_key = $1`, [key]);
  assert.deepEqual(row, { use_case_id: ids.ucB, existing_task_id: null, link: null, source: "slack" }, "T-2 è di A: su B resta vuoto");
  const same = await sp.recordSlackProposal(exec, {
    target: { workspaceId: ids.ws, useCaseId: ids.ucA },
    externalKey: key,
    title: "Un compito di prova diretto",
    area: null,
    link: null,
    existingTaskId: t["T-2"],
    actorUserId: ids.lead,
    lsDomains: ["ls.test"],
  });
  assert.deepEqual(same, { esito: "gia_proposta", useCaseId: ids.ucB });
});

test("accettata, nasce il compito con l'origine «slack»; al massimo 50 proposte da decidere per use case", opts, async () => {
  const target = { workspaceId: ids.ws, useCaseId: ids.ucA };
  await q(`INSERT INTO use_case_projects (use_case_id, workspace_id, version, status, approved_at) VALUES ($1, $2, 1, 'approvato', now())`, [ids.ucA, ids.ws]);
  const [first] = await props.listOpenProposals(exec, target);
  const accepted = await props.decideProposal(exec, target, { id: first.id, decision: "accetta", actorId: ids.lead });
  assert.ok(accepted.ok);
  const [made] = await q(`SELECT title, status, source, holder_user_id FROM use_case_tasks WHERE use_case_id = $1 AND ref = $2`, [ids.ucA, accepted.ok ? accepted.value.ref : ""]);
  assert.deepEqual(made, { title: first.title, status: "da_fare", source: "slack", holder_user_id: null });
  const open = (await props.listOpenProposals(exec, target)).length;
  const filler = props.OPEN_PROPOSALS_MAX - open;
  for (let n = 0; n < filler; n++) {
    await q(`INSERT INTO use_case_task_proposals (use_case_id, workspace_id, source, external_key, title) VALUES ($1, $2, 'github', $3, 'Proposta di riempimento')`, [ids.ucA, ids.ws, `gh:prova/riempimento-${suffix}#${n}`]);
  }
  const before = await allProposals();
  const full = await propose(payloadFor({ user: "U0DEV", text: "Un compito di troppo" }));
  assert.match(full.reply!, new RegExp(`^In \\*${CODE_A}\\* ci sono già 50 proposte di compito da decidere`));
  assert.equal(await allProposals(), before);
});
