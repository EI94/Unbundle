import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";

// «Referente in un tocco» (rilascio 5, SPEC §9.2, §9.3, A6) sul database di prova: quello che il team fa con
// la risposta del referente. «Usa la stima di {Nome}» cambia solo i numeri dati della voce «ore» (per la
// strada di «Salva la valutazione»), con i suoi rifiuti (versione dello use case o della richiesta, stima
// cambiata, permessi) e il secondo clic sicuro; «Tieni la nostra» e «Fatto» chiudono senza toccare il
// modello; «Aggiungi alla stima» chiude la verifica quando il team salva una stima in ore.
//
// Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1).
// Nessuna email vera (mailer finto). Dati sintetici, creati e cancellati qui.
const url = process.env.DATABASE_URL;
const enabled = process.env.HUB_TEST_ISOLATED === "true" && Boolean(url);
if (enabled) {
  const parsed = new URL(url!);
  if (parsed.hostname !== "127.0.0.1" || process.env.UC_TEST_DATABASE_URL !== url) throw new Error("Hub DB tests need a loopback DATABASE_URL equal to UC_TEST_DATABASE_URL");
  if (!/^\/hub_[a-z0-9][a-z0-9_]{0,39}$/.test(parsed.pathname)) throw new Error("Run this suite only on a package database hub_<id>");
  if ((globalThis.fetch as { name?: string }).name !== "localNeonFetch") throw new Error("Preload scripts/uc-test/local-neon.cjs to reach the local test database");
}
const opts = { skip: !enabled };

type Mail = import("../../uc/notify/dispatch.ts").OutgoingEmail;
type Panel = import("./contract.ts").UseCaseReferentPanel;

let referents: typeof import("../../db/queries/use-case-referents.ts");
let check: typeof import("../../db/queries/use-case-referent-check.ts");
let pub: typeof import("../../db/queries/use-case-referent-public.ts");
let dispatch: typeof import("../../db/queries/use-case-referent-dispatch.ts");
let service: typeof import("../service.ts");
let needsMod: typeof import("../needs.ts");
let q: (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

const suffix = randomBytes(3).toString("hex");
const ids = { org: randomUUID(), ws: randomUUID(), builder: randomUUID(), contributor: randomUUID() };
const storageDir = mkdtempSync(join(tmpdir(), "referenti-verifica-"));
const ENV = {
  USE_CASE_HUB_WORKSPACES: "",
  UC_LS_EMAIL_DOMAINS: "ls.test",
  RESEND_API_KEY: "re_test_finto",
  UC_EMAIL_FROM: "Lateral Space via Unbundle <test@example.test>",
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  UC_LOCAL_STORAGE_DIR: storageDir,
} as Record<string, string | undefined>;
const ENV_KEYS = ["USE_CASE_HUB_WORKSPACES", "UC_LS_EMAIL_DOMAINS", "UC_ENABLED", "UC_WORKSPACE_IDS", "USE_CASE_REFERENTS"] as const;
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

const ctx = (who: "builder" | "contributor" = "builder") => ({
  workspaceId: ids.ws,
  actor: { userId: ids[who], role: who === "builder" ? "function_lead" : "contributor", isLateralSpace: false, kind: "persona" as const },
  channel: "pagina" as const,
});
function ok<T>(result: { ok: true; value: T } | { ok: false; error: string; message: string }, label = "esito"): T {
  if (!result.ok) assert.fail(`${label}: atteso ok, ricevuto ${result.error} (${result.message})`);
  return result.value;
}
function refused(result: { ok: boolean; error?: string }, error: string, label = "rifiuto") {
  assert.equal(result.ok, false, label);
  assert.equal(result.error, error, label);
}
const pok = <T>(r: { ok: true; value: T } | { ok: false; code: string; message: string }, label = "esito"): T => {
  if (!r.ok) assert.fail(`${label}: atteso ok, ricevuto ${r.code} (${r.message})`);
  return r.value;
};

/** Un modello valido di prova: 3.000 volte l'anno, 12 minuti, il 50% che si risparmia. */
const MODEL = {
  v: 1,
  primary: "tempo",
  components: [{ kind: "ore", key: "tempo-1", lever: "tempo", label: "Controllo delle fatture", confidence: "ipotesi", volumeYear: 3000, unit: "pratiche", minutesPerUnit: 12, automatablePct: 50, basis: "Dal team" }],
};

/** Il codice di ogni scheda di prova: un contatore nel workspace del file, che è nuovo a ogni esecuzione.
 * Prima era a caso fra 8.000 e, con molte schede, ogni tanto due codici uguali violavano l'indice unico
 * (workspace, codice). */
let cardSeq = 0;

async function newCard(model: unknown): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO use_cases (id, workspace_id, title, description, status, portfolio_review_status, portfolio_kind, code, source, value_model, target_quarter)
     VALUES ($1::uuid, $2::uuid, 'Fatture fornitori', 'Le fatture arrivano via PEC.', 'accepted', 'scored', 'use_case_ai', $3, 'web_proposed', $4::jsonb, '2027-Q1')`,
    [id, ids.ws, `RV-${1000 + cardSeq++}`, model === null ? null : JSON.stringify(model)],
  );
  return id;
}

let seq = 0;
/** Il link di ogni richiesta di `answered`, per inviare dopo una bozza lasciata a metà. */
const links = new Map<string, import("../../db/queries/use-case-referent-public.ts").ReferentLink>();
/**
 * Il referente risponde: «Sì, è così» o «Correggi», poi il passo 2 (senza modello i due numeri; con un
 * modello una riga per voce, `benefits`), poi «Invia» (senza `send: false`). Con `step2` null il passo 2
 * resta da fare (per `release5Answered`).
 */
async function answered(
  useCaseId: string,
  step1: { confirm: "si" | "correggi"; note: string | null },
  step2: Record<string, unknown> | Record<string, unknown>[] | null,
  o: { send?: boolean } = {},
): Promise<string> {
  const sent = ok(
    await referents.sendReferentRequest(
      ctx(),
      useCaseId,
      { kind: "referente", expectedReferentRequestId: null, contact: { kind: "nuovo", displayName: "Aldo Prova", email: `aldo.${seq++}.${suffix}@rondine.test` }, needIds: [] },
      { env: ENV, requester: { name: "Giulia Neri", emailVerified: true } },
    ),
    "invio",
  );
  const outbox: Mail[] = [];
  await dispatch.dispatchReferentEmails({ requestId: sent.requestId, env: ENV, mailer: { async send(m: Mail) { outbox.push(m); return { ok: true as const }; } }, sendIntervalMs: 0 });
  const token = /\/rispondi\/(ucq_[A-Za-z0-9_-]{32})/.exec(outbox[0]?.text ?? "")?.[1];
  assert.ok(token);
  const first = await pub.resolveReferentToken(token!, new Date());
  if (first.access !== "ok") assert.fail("link");
  pok(await pub.acceptReferentPrivacy(first.link, { version: "ucq-2026-11-3", shown: "ucq-2026-11-3" }, new Date()) as never, "informativa");
  const link = await pub.resolveReferentToken(token!, new Date());
  if (link.access !== "ok") assert.fail("link");
  pok(await pub.saveReferentCheck(link.link, { step: 1, ...step1 }, new Date()) as never, "passo 1");
  for (const body of step2 === null ? [] : Array.isArray(step2) ? step2.map((benefit) => ({ benefit })) : [step2]) {
    pok(await pub.saveReferentCheck(link.link, { step: 2, ...body }, new Date()) as never, "passo 2");
  }
  links.set(sent.requestId, link.link);
  if (o.send !== false) pok(await pub.submitReferentAnswers(link.link, {}, new Date()) as never, "invia");
  return sent.requestId;
}

/**
 * (Rilascio 5.1) Una risposta inviata con la stima del tempo del rilascio 5 sulla voce «ore» (l'istantanea,
 * la scelta, i numeri), che il codice nuovo non scrive più: la conferma dalla pagina, poi le colonne e
 * l'invio come li scriveva il rilascio 5 (la Storia dell'invio compresa). Così si prova che le righe di
 * allora si leggono e si adottano ancora.
 */
async function release5Answered(
  useCaseId: string,
  step1: { confirm: "si" | "correggi"; note: string | null },
  step2: { estimate: "si" | "meno" | "piu"; timesPerMonth: number | null; minutesEach: number | null; teamSeen: { key: string; volumeYear: number; minutes: number } },
): Promise<string> {
  const requestId = await answered(useCaseId, step1, null, { send: false });
  await q(
    `UPDATE use_case_referent_checks SET team_component_key = $2, team_volume_year = $3, team_minutes = $4, estimate = $5, times_per_month = $6, minutes_each = $7, submitted_at = now(), updated_at = now()
     WHERE request_id = $1::uuid`,
    [requestId, step2.teamSeen.key, step2.teamSeen.volumeYear, step2.teamSeen.minutes, step2.estimate, step2.timesPerMonth, step2.minutesEach],
  );
  await q(`UPDATE use_case_referent_requests SET status = 'completata', completed_at = now(), version = version + 1 WHERE id = $1::uuid`, [requestId]);
  const sqlMod = await import("./sql.ts");
  const codes: import("./history.ts").ReferentHistoryCode[] = [step1.confirm === "correggi" ? "correzione" : "conferma", ...(step2.estimate !== "si" ? (["stima_diversa"] as const) : []), "risposte", "completata"];
  for (const code of codes) {
    const st = sqlMod.referentEventSql({ workspaceId: ids.ws, useCaseId, code, actor: { kind: "referente" } });
    await q(st.text, st.params as unknown[]);
  }
  return requestId;
}

async function panelOf(useCaseId: string): Promise<Panel> {
  const all = await (await import("../../db/queries/use-case-needs.ts")).listWorkspaceNeeds(ids.ws, { userId: ids.builder, role: "function_lead", isLateralSpace: false, emailVerified: true, email: `builder.${suffix}@cliente.test` } as never);
  const lists = needsMod.needListsOfUseCase(all ?? [], useCaseId);
  const panel = await referents.loadUseCaseReferentPanel({
    workspaceId: ids.ws,
    useCaseId,
    viewer: { userId: ids.builder, role: "function_lead", isLateralSpace: false, emailVerified: true, email: `builder.${suffix}@cliente.test` } as never,
    session: { id: ids.builder, name: "Giulia Neri", email: `builder.${suffix}@cliente.test`, emailVerified: true },
    role: "function_lead",
    needs: lists,
    eligible: true,
    env: ENV,
  });
  assert.ok(panel?.available, "il pannello c'è");
  return panel!;
}
async function versionOf(useCaseId: string): Promise<number> {
  return Number((await q(`SELECT version FROM use_cases WHERE id = $1::uuid`, [useCaseId]))[0].version);
}
async function modelOf(useCaseId: string): Promise<{ components: Array<Record<string, unknown>> }> {
  const raw = (await q(`SELECT value_model FROM use_cases WHERE id = $1::uuid`, [useCaseId]))[0].value_model;
  return typeof raw === "string" ? JSON.parse(raw) : (raw as never);
}
async function checkOf(requestId: string) {
  return (await q(`SELECT estimate_outcome, estimate_outcome_at IS NOT NULL AS outcome_at, correction_done_at IS NOT NULL AS corrected FROM use_case_referent_checks WHERE request_id = $1::uuid`, [requestId]))[0];
}
async function story(useCaseId: string): Promise<string[]> {
  return (await q(`SELECT phase_after, action FROM use_case_events WHERE use_case_id = $1::uuid ORDER BY at, id`, [useCaseId])).map((r) => `${r.action}:${r.phase_after ?? ""}`);
}
const requestVersion = async (id: string) => Number((await q(`SELECT version FROM use_case_referent_requests WHERE id = $1::uuid`, [id]))[0].version);

before(async () => {
  if (!enabled) return;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Record<string, unknown>[]>;
  ENV.USE_CASE_HUB_WORKSPACES = ids.ws;
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.USE_CASE_HUB_WORKSPACES = ids.ws;
  process.env.UC_LS_EMAIL_DOMAINS = "ls.test";
  referents = await import("../../db/queries/use-case-referents.ts");
  check = await import("../../db/queries/use-case-referent-check.ts");
  pub = await import("../../db/queries/use-case-referent-public.ts");
  dispatch = await import("../../db/queries/use-case-referent-dispatch.ts");
  service = await import("../service.ts");
  needsMod = await import("../needs.ts");
  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'Organizzazione verifica', $2)`, [ids.org, `hub-verifica-${ids.org}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1::uuid, $2::uuid, 'Rondine prova')`, [ids.ws, ids.org]);
  for (const [id, role, email] of [[ids.builder, "function_lead", `builder.${suffix}@cliente.test`], [ids.contributor, "contributor", `contrib.${suffix}@cliente.test`]] as const) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1::uuid, $2, $3, now())`, [id, email, `Persona ${role}`]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, id, role]);
  }
  await q(
    `INSERT INTO uc_subprocessor_acks (workspace_id, list_version, statement_text, declared_by_user_id, declared_by_role) VALUES ($1::uuid, '2026-10', 'Autorizzazione di prova', $2::uuid, 'function_lead')`,
    [ids.ws, ids.builder],
  );
});

after(async () => {
  for (const key of ENV_KEYS) {
    const value = envBefore[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(storageDir, { recursive: true, force: true });
  if (!enabled) return;
  await q(`DELETE FROM uc_rate_limits WHERE bucket LIKE 'ucq:%'`);
  await q(`DELETE FROM workspaces WHERE id = $1::uuid`, [ids.ws]);
  await q(`DELETE FROM organizations WHERE id = $1::uuid`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ids.builder, ids.contributor]]);
});

const SEEN = { key: "tempo-1", volumeYear: 3000, minutes: 12 };

test("(una risposta del rilascio 5) «Usa la stima di {Nome}»: i rifiuti, poi solo i numeri dati nella voce, l'esito e la Storia; il secondo clic non riscrive", opts, async () => {
  const card = await newCard(MODEL);
  const requestId = await release5Answered(card, { confirm: "si", note: null }, { estimate: "meno", timesPerMonth: 200, minutesEach: null, teamSeen: SEEN });
  const before = await panelOf(card);
  assert.equal(before.referent?.state, "da_verificare");
  assert.equal(before.referent?.review, "stima");
  assert.equal(before.referent?.check?.team?.hours, 600);
  assert.equal(before.referent?.check?.referentHours, 480);
  const v = await versionOf(card);
  const rv = await requestVersion(requestId);
  refused(await check.adoptReferentEstimate(ctx("contributor"), card, requestId, { requestVersion: rv, useCaseVersion: v }, ENV), "permesso_mancante", "un contributore");
  refused(await check.adoptReferentEstimate(ctx(), card, requestId, { requestVersion: rv + 1, useCaseVersion: v }, ENV), "versione_superata", "la richiesta cambiata");
  refused(await check.adoptReferentEstimate(ctx(), card, requestId, { requestVersion: rv, useCaseVersion: v + 7 }, ENV), "versione_superata", "lo use case cambiato");
  // Il team cambia la stima dopo la risposta: rifiutata, niente scritto.
  await q(`UPDATE use_cases SET value_model = jsonb_set(value_model, '{components,0,volumeYear}', '4000') WHERE id = $1::uuid`, [card]);
  refused(await check.adoptReferentEstimate(ctx(), card, requestId, { requestVersion: rv, useCaseVersion: await versionOf(card) }, ENV), "stima_cambiata");
  assert.equal((await panelOf(card)).referent?.check?.teamChanged, true, "«La stima del team è cambiata dopo la risposta.»");
  await q(`UPDATE use_cases SET value_model = $2::jsonb WHERE id = $1::uuid`, [card, JSON.stringify(MODEL)]);
  assert.equal((await checkOf(requestId)).estimate_outcome, null);

  const adopted = ok(await check.adoptReferentEstimate(ctx(), card, requestId, { requestVersion: rv, useCaseVersion: await versionOf(card) }, ENV), "adozione");
  assert.deepEqual(adopted, { before: 600, after: 480 });
  const [component] = (await modelOf(card)).components;
  assert.deepEqual([component.volumeYear, component.minutesPerUnit, component.automatablePct, component.confidence, component.basis, component.label], [2400, 12, 50, "ipotesi", "Dal team", "Controllo delle fatture"], "solo i numeri dati (D10)");
  assert.equal((await checkOf(requestId)).estimate_outcome, "adottata");
  const codes = await story(card);
  assert.ok(codes.includes("modificato:stima_adottata"), JSON.stringify(codes));
  assert.ok(codes.some((c) => c.startsWith("valutato:")), "la Storia di «Benefici e costi»");
  const after = await panelOf(card);
  assert.equal(after.referent?.state, "fatto");
  assert.equal(after.referent?.check?.outcome, "adottata");
  // Il secondo clic (la stessa versione letta): rifiutato, niente si riscrive.
  const vAfter = await versionOf(card);
  refused(await check.adoptReferentEstimate(ctx(), card, requestId, { requestVersion: rv, useCaseVersion: vAfter }, ENV), "versione_superata");
  assert.equal(await versionOf(card), vAfter);
  // Un errore a metà (il modello scritto, l'esito no): un nuovo clic scrive solo l'esito.
  await q(`UPDATE use_case_referent_checks SET estimate_outcome = NULL, estimate_outcome_at = NULL WHERE request_id = $1::uuid`, [requestId]);
  ok(await check.adoptReferentEstimate(ctx(), card, requestId, { requestVersion: await requestVersion(requestId), useCaseVersion: vAfter }, ENV), "di nuovo");
  assert.equal(await versionOf(card), vAfter, "il modello non si riscrive");
  assert.equal((await checkOf(requestId)).estimate_outcome, "adottata");
});

test("(una risposta del rilascio 5) «Tieni la nostra», «Fatto» sulla stima senza numeri e sulla correzione: niente nel modello, la verifica si chiude", opts, async () => {
  const card = await newCard(MODEL);
  const keep = await release5Answered(card, { confirm: "correggi", note: "Arrivano anche via PEC." }, { estimate: "piu", timesPerMonth: null, minutesEach: null, teamSeen: SEEN });
  const panel = await panelOf(card);
  assert.equal(panel.referent?.review, "correzione", "prima la correzione");
  refused(await check.adoptReferentEstimate(ctx(), card, keep, { requestVersion: await requestVersion(keep), useCaseVersion: await versionOf(card) }, ENV), "dati_non_validi", "senza numeri non si adotta");
  const v = await versionOf(card);
  ok(await check.markCorrectionDone(ctx(), card, keep, await requestVersion(keep), ENV), "correzione fatta");
  assert.equal((await checkOf(keep)).corrected, true);
  assert.equal((await panelOf(card)).referent?.review, "stima", "poi la stima");
  ok(await check.keepTeamEstimate(ctx(), card, keep, await requestVersion(keep), ENV), "vista");
  assert.equal((await checkOf(keep)).estimate_outcome, "tenuta");
  assert.equal(await versionOf(card), v, "il modello non cambia");
  const done = await panelOf(card);
  assert.deepEqual([done.referent?.state, done.referent?.review], ["fatto", null]);
  const codes = await story(card);
  for (const code of ["correzione", "stima_diversa", "correzione_fatta", "stima_tenuta"]) assert.ok(codes.includes(`modificato:${code}`), code);
  // «Sì» non ha niente da tenere.
  const yes = await newCard(MODEL);
  const plain = await release5Answered(yes, { confirm: "si", note: null }, { estimate: "si", timesPerMonth: null, minutesEach: null, teamSeen: SEEN });
  refused(await check.keepTeamEstimate(ctx(), yes, plain, await requestVersion(plain), ENV), "dati_non_validi");
  refused(await check.markCorrectionDone(ctx(), yes, plain, await requestVersion(plain), ENV), "dati_non_validi");
});

test("senza una stima del team: «Non serve» chiude; «Aggiungi alla stima» chiude quando il team salva una stima in ore", opts, async () => {
  const none = await newCard(null);
  const a = await answered(none, { confirm: "si", note: null }, { estimate: null, timesPerMonth: 20, minutesEach: 30, teamSeen: null });
  const p = await panelOf(none);
  assert.deepEqual([p.referent?.state, p.referent?.review, p.referent?.check?.team, p.referent?.check?.referentHours], ["da_verificare", "stima", null, 120]);
  ok(await check.keepTeamEstimate(ctx(), none, a, await requestVersion(a), ENV), "non serve");
  assert.equal((await panelOf(none)).referent?.state, "fatto");

  const prefill = await newCard(null);
  await answered(prefill, { confirm: "si", note: null }, { estimate: null, timesPerMonth: 20, minutesEach: 30, teamSeen: null });
  assert.equal((await panelOf(prefill)).referent?.review, "stima");
  // Il modulo «Modifica valutazione» con la voce già scritta: il salvataggio di sempre.
  const model = { v: 1, primary: "tempo", components: [{ kind: "ore", key: "voce-1", lever: "tempo", label: "Lavoro di oggi", confidence: "fonte", volumeYear: 240, minutesPerUnit: 30, automatablePct: 40, basis: "Stima del referente del 3 nov." }] };
  const saved = await service.saveValuation(ctx(), prefill, await versionOf(prefill), { model } as never);
  assert.ok(saved.ok, JSON.stringify(saved));
  const closed = await panelOf(prefill);
  assert.deepEqual([closed.referent?.state, closed.referent?.review, closed.referent?.check?.teamNow], ["fatto", null, true], "la verifica si chiude da sola (D11)");
});

test("la bozza del referente resta sua fino a «Invia»: il pannello del team non ha la nota né i numeri", opts, async () => {
  const card = await newCard(null);
  const NOTE = "Bozza RK-NOTA-7781: le fatture le manda mario.rossi@acme.test";
  const draft = await answered(card, { confirm: "correggi", note: NOTE }, { estimate: null, timesPerMonth: "123,5", minutesEach: "7,25", teamSeen: null }, { send: false });
  const row = (await q(`SELECT confirm, confirm_note IS NOT NULL AS has_note, estimate, times_per_month::text AS t, submitted_at FROM use_case_referent_checks WHERE request_id = $1::uuid`, [draft]))[0];
  assert.deepEqual([row.confirm, row.has_note, row.estimate, row.t, row.submitted_at], ["correggi", true, null, "123.50", null], "la bozza è salvata");
  const before = await panelOf(card);
  assert.equal(before.referent?.state, "in_attesa");
  const c = before.referent?.check;
  assert.ok(c, "la richiesta al referente ha la sua conferma");
  assert.deepEqual(
    [c!.submittedAt, c!.confirm, c!.note, c!.estimate, c!.timesPerMonth, c!.minutesEach, c!.team, c!.referentHours, c!.teamChanged],
    [null, null, null, null, null, null, null, null, false],
    "prima di «Invia» al team arriva solo che la richiesta c'è",
  );
  // Niente della bozza in tutto il pannello, che la scheda passa a un componente client.
  const json = JSON.stringify(before);
  // Le date ISO non contano: «…:07.250Z» contiene «7.25» una volta ogni tanto. Si cercano i numeri della bozza.
  const values = json.replace(/"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z"/g, '""');
  for (const token of ["RK-NOTA-7781", "mario.rossi", "123.5", "7.25"]) assert.ok(!values.includes(token), token);
  // Il referente toglie l'email dalla nota e invia: il team vede la correzione e la stima.
  const CLEAN = "Arrivano anche via PEC.";
  pok(await pub.saveReferentCheck(links.get(draft)!, { step: 1, confirm: "correggi", note: CLEAN }, new Date()) as never, "nota corretta");
  pok(await pub.submitReferentAnswers(links.get(draft)!, {}, new Date()) as never, "invia");
  const after = (await panelOf(card)).referent?.check;
  assert.deepEqual([after?.confirm, after?.note, after?.estimate, after?.timesPerMonth, after?.minutesEach], ["correggi", CLEAN, null, 123.5, 7.25]);
  assert.ok(after?.submittedAt);
});

// ─── (Rilascio 5.1) Le risposte per beneficio ────────────────────────

/** Un modello valido con una voce di ogni forma: a ore, in euro, qualitativa, a ore senza i numeri del team. */
const MODEL_ALL = {
  v: 1,
  primary: "tempo",
  components: [
    { kind: "ore", key: "tempo-1", lever: "tempo", label: "Controllo delle fatture", confidence: "ipotesi", volumeYear: 3000, unit: "pratiche", minutesPerUnit: 12, automatablePct: 50, basis: "Dal team" },
    { kind: "euro", key: "costi-1", lever: "costi", label: "Meno solleciti", confidence: "ipotesi", eurYear: 4000 },
    { kind: "qualitativo", key: "qualita-1", lever: "qualita", label: "Meno errori", confidence: "da_misurare" },
    { kind: "ore", key: "tempo-2", lever: "output", label: "Archiviazione", confidence: "ipotesi", volumeYear: 0, minutesPerUnit: 0, automatablePct: 40 },
  ],
};
const SEEN_ALL = {
  "tempo-1": { kind: "ore", volumeYear: 3000, minutes: 12, eurYear: null },
  "costi-1": { kind: "euro", volumeYear: null, minutes: null, eurYear: 4000 },
  "qualita-1": { kind: "qualitativo", volumeYear: null, minutes: null, eurYear: null },
  "tempo-2": { kind: "ore", volumeYear: 0, minutes: 0, eurYear: null },
};
const DIFFERENT = [
  { key: "tempo-1", seen: SEEN_ALL["tempo-1"], answer: "piu", timesPerMonth: 300 },
  { key: "costi-1", seen: SEEN_ALL["costi-1"], answer: "meno", eurYear: "3.500" },
  { key: "qualita-1", seen: SEEN_ALL["qualita-1"], answer: "no", comment: "Solo a fine mese." },
  { key: "tempo-2", seen: SEEN_ALL["tempo-2"], answer: null, timesPerMonth: 20, minutesEach: 5 },
];
async function benefitOutcomes(requestId: string) {
  return Object.fromEntries((await q(`SELECT component_key, outcome FROM use_case_referent_check_benefits WHERE request_id = $1::uuid`, [requestId])).map((r) => [String(r.component_key), r.outcome ?? null]));
}

test("per beneficio: ogni voce con la sua risposta; «Usa la stima di {Nome}» cambia solo i numeri di quella voce, mai in silenzio", opts, async () => {
  const card = await newCard(MODEL_ALL);
  const requestId = await answered(card, { confirm: "si", note: null }, DIFFERENT);
  const before = await panelOf(card);
  assert.deepEqual([before.referent?.state, before.referent?.review], ["da_verificare", "stima"]);
  const benefits = before.referent?.check?.benefits;
  assert.deepEqual(
    benefits?.map((b) => [b.key, b.form, b.answer, b.needsReview, b.adoptable, b.changed]),
    [
      ["tempo-1", "ore", "piu", true, true, null],
      ["costi-1", "euro", "meno", true, true, null],
      ["qualita-1", "fatto", "no", true, false, null],
      ["tempo-2", "ore_numeri", null, true, true, null],
    ],
  );
  assert.equal(benefits?.[2].comment, "Solo a fine mese.");
  assert.equal(before.referent?.check?.team, null, "niente stima del tempo del rilascio 5");
  const rv = await requestVersion(requestId);
  const v = await versionOf(card);
  const versions = { requestVersion: rv, useCaseVersion: v };
  refused(await check.adoptReferentBenefit(ctx("contributor"), card, requestId, "tempo-1", versions, ENV), "permesso_mancante", "un contributore");
  refused(await check.adoptReferentBenefit(ctx(), card, requestId, "tempo-1", { requestVersion: rv + 1, useCaseVersion: v }, ENV), "versione_superata", "la richiesta cambiata");
  refused(await check.adoptReferentBenefit(ctx(), card, requestId, "tempo-1", { requestVersion: rv, useCaseVersion: v + 7 }, ENV), "versione_superata", "lo use case cambiato");
  refused(await check.adoptReferentBenefit(ctx(), card, requestId, "assente", versions, ENV), "non_trovato");
  refused(await check.adoptReferentBenefit(ctx(), card, requestId, "qualita-1", versions, ENV), "dati_non_validi", "una voce qualitativa non ha numeri");
  // Le azioni della stima del tempo del rilascio 5 non valgono su una risposta per beneficio.
  refused(await check.adoptReferentEstimate(ctx(), card, requestId, versions, ENV), "dati_non_validi");
  refused(await check.keepTeamEstimate(ctx(), card, requestId, rv, ENV), "dati_non_validi");
  // Il team cambia la voce dopo la risposta: rifiutata, niente scritto, e il blocco lo dice.
  await q(`UPDATE use_cases SET value_model = jsonb_set(value_model, '{components,0,minutesPerUnit}', '10') WHERE id = $1::uuid`, [card]);
  refused(await check.adoptReferentBenefit(ctx(), card, requestId, "tempo-1", { requestVersion: rv, useCaseVersion: await versionOf(card) }, ENV), "stima_cambiata");
  assert.equal((await panelOf(card)).referent?.check?.benefits?.[0].changed, "cambiata");
  await q(`UPDATE use_cases SET value_model = $2::jsonb WHERE id = $1::uuid`, [card, JSON.stringify(MODEL_ALL)]);

  // La voce a ore: solo le volte (i minuti non li ha dati), il resto della voce e le altre voci restano.
  const adopted = ok(await check.adoptReferentBenefit(ctx(), card, requestId, "tempo-1", { requestVersion: rv, useCaseVersion: await versionOf(card) }, ENV), "voce a ore");
  assert.deepEqual(adopted, { kind: "ore", before: 600, after: 720 });
  let model = await modelOf(card);
  assert.deepEqual(model.components[0], { ...MODEL_ALL.components[0], volumeYear: 3600 });
  assert.deepEqual(model.components.slice(1), MODEL_ALL.components.slice(1), "le altre voci non cambiano");
  assert.deepEqual(await benefitOutcomes(requestId), { "tempo-1": "adottata", "costi-1": null, "qualita-1": null, "tempo-2": null });
  const codes = await story(card);
  assert.ok(codes.includes("modificato:stima_adottata"), JSON.stringify(codes));
  assert.ok(codes.some((c) => c.startsWith("valutato:")), "la Storia di «Benefici e costi»");
  assert.equal((await panelOf(card)).referent?.check?.benefits?.[0].changed, null, "dopo l'adozione la cifra è quella del referente, non «cambiata»");
  // Il secondo clic con la versione letta prima: rifiutato, niente si riscrive.
  const vAfter = await versionOf(card);
  refused(await check.adoptReferentBenefit(ctx(), card, requestId, "tempo-1", { requestVersion: rv, useCaseVersion: vAfter }, ENV), "versione_superata");
  assert.equal(await versionOf(card), vAfter);
  // Un errore a metà (il modello scritto, l'esito no): un nuovo clic scrive solo l'esito.
  await q(`UPDATE use_case_referent_check_benefits SET outcome = NULL, outcome_at = NULL WHERE request_id = $1::uuid AND component_key = 'tempo-1'`, [requestId]);
  ok(await check.adoptReferentBenefit(ctx(), card, requestId, "tempo-1", { requestVersion: await requestVersion(requestId), useCaseVersion: vAfter }, ENV), "di nuovo");
  assert.equal(await versionOf(card), vAfter, "il modello non si riscrive");

  // La voce in euro, poi la voce a ore senza i numeri del team (tutti e due i numeri del referente).
  const euro = ok(await check.adoptReferentBenefit(ctx(), card, requestId, "costi-1", { requestVersion: await requestVersion(requestId), useCaseVersion: await versionOf(card) }, ENV), "voce in euro");
  assert.deepEqual(euro, { kind: "euro", before: 4000, after: 3500 });
  ok(await check.adoptReferentBenefit(ctx(), card, requestId, "tempo-2", { requestVersion: await requestVersion(requestId), useCaseVersion: await versionOf(card) }, ENV), "i due numeri");
  model = await modelOf(card);
  assert.deepEqual([model.components[1].eurYear, model.components[3].volumeYear, model.components[3].minutesPerUnit, model.components[3].automatablePct], [3500, 240, 5, 40]);
  assert.equal((await panelOf(card)).referent?.state, "da_verificare", "resta la voce qualitativa");
  // «Fatto» sulla voce qualitativa: l'esito «tenuta», il modello non cambia; poi non resta niente da vedere.
  const vKeep = await versionOf(card);
  ok(await check.keepReferentBenefit(ctx(), card, requestId, "qualita-1", await requestVersion(requestId), ENV), "fatto");
  assert.equal(await versionOf(card), vKeep);
  assert.deepEqual(await benefitOutcomes(requestId), { "tempo-1": "adottata", "costi-1": "adottata", "qualita-1": "tenuta", "tempo-2": "adottata" });
  const after = await panelOf(card);
  assert.deepEqual([after.referent?.state, after.referent?.review], ["fatto", null]);
  ok(await check.keepReferentBenefit(ctx(), card, requestId, "qualita-1", await requestVersion(requestId), ENV), "di nuovo: niente da fare");
  // Gli stati della lista dicono lo stesso.
  const states = await import("../../db/queries/use-case-referent-states.ts");
  const list = await states.listReferentStates(ids.ws, { userId: ids.builder, email: `builder.${suffix}@cliente.test`, emailVerified: true, role: "function_lead", isLateralSpace: false } as never, [{ id: card, phase: "approvato" }], { env: ENV });
  assert.deepEqual([list?.states[card], list?.review?.[card]], ["fatto", null]);
});

test("per beneficio: una voce tolta dal team dopo la risposta si chiude con «Fatto», e lo use case arriva a «Il referente ha risposto»", opts, async () => {
  const view = await import("../../../components/use-cases/detail/referent/referent-block-view.ts");
  const states = await import("../../db/queries/use-case-referent-states.ts");
  const viewer = { userId: ids.builder, email: `builder.${suffix}@cliente.test`, emailVerified: true, role: "function_lead", isLateralSpace: false } as never;
  const card = await newCard(MODEL_ALL);
  const requestId = await answered(card, { confirm: "si", note: null }, DIFFERENT);
  // Il referente ha detto «No» sulla voce qualitativa: il team la toglie da «Benefici e costi» invece di premere «Fatto».
  const without = (key: string) => ({ ...MODEL_ALL, components: MODEL_ALL.components.filter((c) => c.key !== key) });
  await q(`UPDATE use_cases SET value_model = $2::jsonb, version = version + 1 WHERE id = $1::uuid`, [card, JSON.stringify(without("qualita-1"))]);
  for (const key of ["tempo-1", "costi-1", "tempo-2"]) {
    ok(await check.adoptReferentBenefit(ctx(), card, requestId, key, { requestVersion: await requestVersion(requestId), useCaseVersion: await versionOf(card) }, ENV), key);
  }
  const waiting = await panelOf(card);
  assert.equal(waiting.referent?.state, "da_verificare");
  const gone = waiting.referent?.check?.benefits?.find((b) => b.key === "qualita-1");
  assert.deepEqual([gone?.changed, gone?.needsReview], ["tolta", true]);
  // Sotto la voce tolta c'è «Fatto», per chi può decidere (anche senza il permesso di cambiare la valutazione).
  for (const can of [true, false]) assert.deepEqual(view.benefitButtonsOf(gone as never, "Aldo Prova", can).map((b) => `${b.key}:${b.benefit}`), ["seen:qualita-1"]);
  ok(await check.keepReferentBenefit(ctx(), card, requestId, "qualita-1", await requestVersion(requestId), ENV), "«Fatto» sulla voce tolta");
  const after = await panelOf(card);
  assert.deepEqual([after.referent?.state, after.referent?.review], ["fatto", null]);
  const list = await states.listReferentStates(ids.ws, viewer, [{ id: card, phase: "approvato" }], { env: ENV });
  assert.deepEqual([list?.states[card], list?.review?.[card]], ["fatto", null]);

  // Una voce con numeri tolta (euro «È di meno»): niente «Usa la stima», solo «Fatto»; il modello non cambia.
  const card2 = await newCard(MODEL_ALL);
  const request2 = await answered(card2, { confirm: "si", note: null }, DIFFERENT);
  await q(`UPDATE use_cases SET value_model = $2::jsonb, version = version + 1 WHERE id = $1::uuid`, [card2, JSON.stringify(without("costi-1"))]);
  for (const key of ["tempo-1", "tempo-2"]) {
    ok(await check.adoptReferentBenefit(ctx(), card2, request2, key, { requestVersion: await requestVersion(request2), useCaseVersion: await versionOf(card2) }, ENV), key);
  }
  ok(await check.keepReferentBenefit(ctx(), card2, request2, "qualita-1", await requestVersion(request2), ENV), "«Fatto» sulla qualitativa");
  const euro = (await panelOf(card2)).referent?.check?.benefits?.find((b) => b.key === "costi-1");
  assert.deepEqual(view.benefitButtonsOf(euro as never, "Aldo Prova", true).map((b) => b.key), ["seen"]);
  assert.equal((await panelOf(card2)).referent?.state, "da_verificare");
  const v = await versionOf(card2);
  ok(await check.keepReferentBenefit(ctx(), card2, request2, "costi-1", await requestVersion(request2), ENV), "«Fatto» sulla voce in euro tolta");
  assert.equal(await versionOf(card2), v, "il modello non cambia");
  assert.deepEqual([(await panelOf(card2)).referent?.state, (await benefitOutcomes(request2))["costi-1"]], ["fatto", "tenuta"]);
  const list2 = await states.listReferentStates(ids.ws, viewer, [{ id: card2, phase: "approvato" }], { env: ENV });
  assert.equal(list2?.states[card2], "fatto");
});

test("per beneficio: «Non so» su ogni voce con una cifra (anche al posto dei due numeri) aspetta il team senza dire «diversa»; mai «Usa la stima», «Fatto» chiude", opts, async () => {
  const view = await import("../../../components/use-cases/detail/referent/referent-block-view.ts");
  const states = await import("../../db/queries/use-case-referent-states.ts");
  const viewer = { userId: ids.builder, email: `builder.${suffix}@cliente.test`, emailVerified: true, role: "function_lead", isLateralSpace: false } as never;
  const card = await newCard(MODEL_ALL);
  // La pagina manda anche dei numeri: il server li toglie (con «Non so» non ci sono mai).
  const DUNNO = [
    { key: "tempo-1", seen: SEEN_ALL["tempo-1"], answer: "non_so", timesPerMonth: 300, minutesEach: 5 },
    { key: "costi-1", seen: SEEN_ALL["costi-1"], answer: "non_so", eurYear: "3.500", comment: "Lo segue l'amministrazione." },
    { key: "qualita-1", seen: SEEN_ALL["qualita-1"], answer: "non_so" },
    { key: "tempo-2", seen: SEEN_ALL["tempo-2"], answer: "non_so", timesPerMonth: 20, minutesEach: 5 },
  ];
  const requestId = await answered(card, { confirm: "si", note: null }, DUNNO);
  const rows = await q(`SELECT component_key, answer, times_per_month, minutes_each, eur_year, comment FROM use_case_referent_check_benefits WHERE request_id = $1::uuid ORDER BY position`, [requestId]);
  assert.deepEqual(
    rows.map((r) => [r.component_key, r.answer, r.times_per_month, r.minutes_each, r.eur_year, r.comment]),
    [
      ["tempo-1", "non_so", null, null, null, null],
      ["costi-1", "non_so", null, null, null, "Lo segue l'amministrazione."],
      ["qualita-1", "non_so", null, null, null, null],
      ["tempo-2", "non_so", null, null, null, null],
    ],
  );
  const codes = await story(card);
  assert.ok(codes.some((c) => c.endsWith(":conferma")), JSON.stringify(codes));
  assert.ok(!codes.some((c) => c.endsWith(":stima_diversa")), "«Non so» non è una stima diversa");
  const before = await panelOf(card);
  assert.deepEqual([before.referent?.state, before.referent?.review], ["da_verificare", "non_sa"]);
  assert.deepEqual(
    before.referent?.check?.benefits?.map((b) => [b.key, b.form, b.answer, b.needsReview, b.adoptable]),
    [
      ["tempo-1", "ore", "non_so", true, false],
      ["costi-1", "euro", "non_so", true, false],
      ["qualita-1", "fatto", "non_so", false, false],
      ["tempo-2", "ore_numeri", "non_so", true, false],
    ],
  );
  const list = await states.listReferentStates(ids.ws, viewer, [{ id: card, phase: "approvato" }], { env: ENV });
  assert.deepEqual([list?.states[card], list?.review?.[card]], ["da_verificare", "non_sa"], "la lista dice lo stesso");
  // Sulla scheda: «non lo sa.», mai «Usa la stima di …»; «Rivedi la stima» e «Fatto».
  for (const b of before.referent!.check!.benefits!) {
    const lines = view.benefitLinesOf(b, "Aldo Prova", "2026-11-05", true);
    assert.equal(lines.says, "Aldo Prova: non lo sa.", b.key);
    const keys = view.benefitButtonsOf(b, "Aldo Prova", true).map((x) => x.key);
    assert.deepEqual(keys, b.form === "fatto" ? [] : ["review", "seen"], b.key);
  }
  const rv = await requestVersion(requestId);
  const v = await versionOf(card);
  for (const key of ["tempo-1", "costi-1", "tempo-2"]) {
    refused(await check.adoptReferentBenefit(ctx(), card, requestId, key, { requestVersion: rv, useCaseVersion: v }, ENV), "dati_non_validi", `${key}: niente da usare`);
  }
  refused(await check.keepReferentBenefit(ctx(), card, requestId, "qualita-1", rv, ENV), "dati_non_validi", "«Non so» senza cifra: niente da chiudere");
  // «Fatto» su ogni voce: l'esito «tenuta», il modello non cambia; poi «Il referente ha risposto».
  for (const key of ["tempo-1", "costi-1"]) ok(await check.keepReferentBenefit(ctx(), card, requestId, key, await requestVersion(requestId), ENV), key);
  assert.deepEqual([(await panelOf(card)).referent?.state, (await panelOf(card)).referent?.review], ["da_verificare", "non_sa"], "resta la voce senza i numeri del team");
  ok(await check.keepReferentBenefit(ctx(), card, requestId, "tempo-2", await requestVersion(requestId), ENV), "tempo-2");
  assert.equal(await versionOf(card), v, "il modello non cambia");
  assert.deepEqual((await modelOf(card)).components, MODEL_ALL.components);
  assert.deepEqual(await benefitOutcomes(requestId), { "tempo-1": "tenuta", "costi-1": "tenuta", "qualita-1": null, "tempo-2": "tenuta" });
  const after = await panelOf(card);
  assert.deepEqual([after.referent?.state, after.referent?.review], ["fatto", null]);
  for (const b of after.referent!.check!.benefits!.filter((x) => x.form !== "fatto")) {
    assert.match(view.benefitLinesOf(b, "Aldo Prova", "2026-11-05", true).notes.at(-1) ?? "", /^Vista il /, b.key);
  }
  const list2 = await states.listReferentStates(ids.ws, viewer, [{ id: card, phase: "approvato" }], { env: ENV });
  assert.deepEqual([list2?.states[card], list2?.review?.[card]], ["fatto", null]);

  // Una stima diversa e un «Non so» insieme: la riga del riquadro dice la stima diversa.
  const card2 = await newCard(MODEL_ALL);
  await answered(card2, { confirm: "si", note: null }, [DIFFERENT[0], DUNNO[1], DUNNO[2], DUNNO[3]]);
  assert.equal((await panelOf(card2)).referent?.review, "stima");
  const list3 = await states.listReferentStates(ids.ws, viewer, [{ id: card2, phase: "approvato" }], { env: ENV });
  assert.equal(list3?.review?.[card2], "stima");
  assert.ok((await story(card2)).some((c) => c.endsWith(":stima_diversa")));
});

test("ritorno indietro e avanti: la stima del rilascio 5 scritta sopra una bozza per beneficio si legge come rilascio 5, mai come le righe di prima", opts, async () => {
  const states = await import("../../db/queries/use-case-referent-states.ts");
  const viewer = { userId: ids.builder, email: `builder.${suffix}@cliente.test`, emailVerified: true, role: "function_lead", isLateralSpace: false } as never;
  // Il rilascio 5.1: la conferma e una sola riga, «Sì» sulla voce a ore (benefits diventa vero).
  const card = await newCard(MODEL_ALL);
  const requestId = await answered(card, { confirm: "si", note: null }, [{ key: "tempo-1", seen: SEEN_ALL["tempo-1"], answer: "si" }], { send: false });
  assert.equal((await q(`SELECT benefits FROM use_case_referent_checks WHERE request_id = $1::uuid`, [requestId]))[0].benefits, true);
  // Il ritorno al rilascio 5: il suo passo 2 «È di meno» (200 al mese, 10 minuti) sull'istantanea della voce «ore», senza toccare `benefits`.
  await q(`UPDATE use_case_referent_checks SET team_component_key = 'tempo-1', team_volume_year = 3000, team_minutes = 12, estimate = 'meno', times_per_month = 200, minutes_each = 10, updated_at = now() WHERE request_id = $1::uuid`, [requestId]);
  // Di nuovo il 5.1, prima di «Invia»: le righe di prima non valgono (l'ultima risposta è la stima del rilascio 5); si risponde di nuovo.
  const draftView = await pub.loadReferentAskView(links.get(requestId)!, { env: ENV, now: new Date() });
  assert.deepEqual(draftView.check?.benefits?.map((b) => [b.key, b.draft?.answer ?? null]), [["tempo-1", null], ["costi-1", null], ["qualita-1", null], ["tempo-2", null]]);
  const refused5 = await pub.submitReferentAnswers(links.get(requestId)!, {}, new Date());
  assert.equal(refused5.ok ? "ok" : refused5.code, "stima_mancante");
  // Il rilascio 5 invia (le sue scritture: `submitted_at`, la richiesta completata).
  await q(`UPDATE use_case_referent_checks SET submitted_at = now(), updated_at = now() WHERE request_id = $1::uuid`, [requestId]);
  await q(`UPDATE use_case_referent_requests SET status = 'completata', completed_at = now(), version = version + 1 WHERE id = $1::uuid`, [requestId]);
  assert.equal((await q(`SELECT benefits FROM use_case_referent_checks WHERE request_id = $1::uuid`, [requestId]))[0].benefits, true, "la colonna resta vera");
  // La scheda: la stima del rilascio 5 («È di meno», 400 ore), da verificare; nessuna riga per beneficio.
  const panel = await panelOf(card);
  assert.equal(panel.referent?.check?.benefits ?? null, null);
  assert.deepEqual([panel.referent?.check?.estimate, panel.referent?.check?.referentHours], ["meno", 400]);
  assert.deepEqual([panel.referent?.state, panel.referent?.review], ["da_verificare", "stima"]);
  const list = await states.listReferentStates(ids.ws, viewer, [{ id: card, phase: "approvato" }], { env: ENV });
  assert.deepEqual([list?.states[card], list?.review?.[card]], ["da_verificare", "stima"]);
  // La pagina del referente, dopo l'invio: la sua stima del tempo, non «Controllo delle fatture: sì».
  const sentView = await pub.loadReferentAskView(links.get(requestId)!, { env: ENV, now: new Date() });
  assert.equal(sentView.check?.benefits ?? null, null);
  // «Usa la stima di {Nome}» del rilascio 5 vale di nuovo; le azioni per beneficio no.
  refused(await check.keepReferentBenefit(ctx(), card, requestId, "tempo-1", await requestVersion(requestId), ENV), "non_trovato");
  ok(await check.adoptReferentEstimate(ctx(), card, requestId, { requestVersion: await requestVersion(requestId), useCaseVersion: await versionOf(card) }, ENV), "adotta");
  assert.equal((await panelOf(card)).referent?.state, "fatto");
});

test("per beneficio: «Tieni la nostra» su una voce, «Sì» non ha niente da tenere; la bozza resta del referente fino a «Invia»", opts, async () => {
  const card = await newCard(MODEL_ALL);
  const COMMENT = "Bozza RK-COMMENTO-4471";
  const draft = await answered(card, { confirm: "si", note: null }, [{ ...DIFFERENT[0], comment: COMMENT }, { key: "costi-1", seen: SEEN_ALL["costi-1"], answer: "si" }, DIFFERENT[2], DIFFERENT[3]], { send: false });
  const waiting = await panelOf(card);
  assert.equal(waiting.referent?.state, "in_attesa");
  assert.equal(waiting.referent?.check?.benefits ?? null, null, "prima di «Invia» al team arriva solo che la richiesta c'è");
  // Gli id e le date non contano: un uuid a caso contiene «3500» una volta ogni tanto. Si cercano i testi e i numeri della bozza.
  const json = JSON.stringify(waiting)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "")
    .replace(/"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z"/g, '""');
  for (const token of ["RK-COMMENTO-4471", "Solo a fine mese", "3.500", "3500"]) assert.ok(!json.includes(token), token);
  pok(await pub.submitReferentAnswers(links.get(draft)!, {}, new Date()) as never, "invia");
  const sent = await panelOf(card);
  assert.equal(sent.referent?.check?.benefits?.[0].comment, COMMENT);
  refused(await check.keepReferentBenefit(ctx(), card, draft, "costi-1", await requestVersion(draft), ENV), "dati_non_validi", "«Sì» non ha niente da tenere");
  ok(await check.keepReferentBenefit(ctx(), card, draft, "tempo-1", await requestVersion(draft), ENV), "tieni la nostra");
  const v = await versionOf(card);
  assert.deepEqual((await modelOf(card)).components, MODEL_ALL.components, "il modello non cambia");
  assert.equal(await versionOf(card), v);
  assert.equal((await benefitOutcomes(draft))["tempo-1"], "tenuta");
  assert.ok((await story(card)).includes("modificato:stima_tenuta"));
  assert.equal((await panelOf(card)).referent?.state, "da_verificare", "restano due voci da vedere");
});

test("per beneficio: la cancellazione dei dati e la conservazione tolgono i commenti; le scelte e i numeri restano", opts, async () => {
  const rows = async (id: string) => (await q(`SELECT component_key, answer, times_per_month::text AS t, comment FROM use_case_referent_check_benefits WHERE request_id = $1::uuid ORDER BY position`, [id])).map((r) => [r.component_key, r.answer, r.t, r.comment]);
  // La cancellazione dei dati di una persona.
  const card = await newCard(MODEL_ALL);
  const erased = await answered(card, { confirm: "si", note: null }, DIFFERENT);
  const contactId = String((await q(`SELECT contact_id FROM use_case_referent_requests WHERE id = $1::uuid`, [erased]))[0].contact_id);
  ok(await referents.eraseReferentData(ctx(), card, contactId, { env: ENV }), "cancellazione");
  assert.deepEqual(await rows(erased), [
    ["tempo-1", "piu", "300.00", null],
    ["costi-1", "meno", null, null],
    ["qualita-1", "no", null, null],
    ["tempo-2", null, "20.00", null],
  ]);
  // La conservazione di 12 mesi su una richiesta chiusa.
  const kept = await newCard(MODEL_ALL);
  const old = await answered(kept, { confirm: "si", note: null }, DIFFERENT);
  const executor = await (await import("../../db/uc-executor.ts")).getAppUcExecutor();
  await executor.batch((await import("./erase.ts")).referentPurgeStatements({ workspaceId: ids.ws, requestId: old }));
  assert.deepEqual((await rows(old)).map((r) => r[3]), [null, null, null, null]);
  assert.deepEqual((await rows(old)).map((r) => r[1]), ["piu", "meno", "no", null]);
});
