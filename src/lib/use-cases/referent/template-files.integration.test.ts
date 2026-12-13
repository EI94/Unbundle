import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";

// «File da compilare» sul database di prova (RUNBOOK §10.21): la catena dei file da compilare caricati dalla scheda, con
// i loro controlli e le loro gare. Le regole SQL stanno in `template-sql.ts` (le prove sul testo in `template-files.test.ts`).
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1). L'archivio è
//   una cartella temporanea (`UC_LOCAL_STORAGE_DIR`), mai Vercel Blob.
// - Dati sintetici, creati e cancellati qui.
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
  if ((globalThis.fetch as { name?: string }).name !== "localNeonFetch") {
    throw new Error("Preload scripts/uc-test/local-neon.cjs to reach the local test database");
  }
}
const opts = { skip: !enabled };

type Referents = typeof import("../../db/queries/use-case-referents.ts");
type Templates = typeof import("../../db/queries/use-case-template-files.ts");
type Ctx = import("../service.ts").WriteContext;

let referents: Referents;
let templates: Templates;
let q: (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

const suffix = randomBytes(3).toString("hex");
const ids = { org: randomUUID(), ws: randomUUID(), builder: randomUUID(), analyst: randomUUID(), ls: randomUUID(), useCase: randomUUID() };
const emails = {
  builder: `builder.compilare.${suffix}@cliente.test`,
  analyst: `analyst.compilare.${suffix}@cliente.test`,
  ls: `ls.compilare.${suffix}@ls.test`,
};
type Person = keyof typeof emails;
const ROLE: Record<Person, string> = { builder: "function_lead", analyst: "analyst", ls: "transformation_lead" };
const storageDir = mkdtempSync(join(tmpdir(), "da-compilare-"));

const ENV = {
  USE_CASE_HUB_WORKSPACES: "",
  UC_LS_EMAIL_DOMAINS: "ls.test",
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  UC_LOCAL_STORAGE_DIR: storageDir,
} as Record<string, string | undefined>;
const ENV_KEYS = ["USE_CASE_HUB_WORKSPACES", "UC_LS_EMAIL_DOMAINS", "UC_ENABLED", "UC_WORKSPACE_IDS", "USE_CASE_REFERENTS"] as const;
const envBefore = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function as(person: Person): Ctx {
  return { workspaceId: ids.ws, actor: { userId: ids[person], role: ROLE[person], isLateralSpace: person === "ls", kind: "persona" }, channel: "pagina" };
}

function ok<T>(result: { ok: true; value: T } | { ok: false; error: string; message: string }, label = "esito"): T {
  if (!result.ok) assert.fail(`${label}: atteso ok, ricevuto ${result.error} (${result.message})`);
  return result.value;
}

const LINES = Array.from({ length: 6 }, (_, i) => `Regola ${i + 1}: il margine per tratta si calcola dal costo orario e dal prezzo proposto`);
const CLEAN = new Uint8Array(Buffer.from(`colonna;valore\n${LINES.join("\n")}\n`, "utf8"));
const needs: string[] = [];

async function fileRow(id: string) {
  return (await q(`SELECT * FROM use_case_template_files WHERE id = $1::uuid`, [id]))[0];
}
async function linksOf(id: string): Promise<string[]> {
  return (await q(`SELECT need_id::text AS need_id FROM use_case_template_links WHERE file_id = $1::uuid ORDER BY need_id`, [id])).map((r) => String(r.need_id));
}

before(async () => {
  if (!enabled) return;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Record<string, unknown>[]>;
  ENV.USE_CASE_HUB_WORKSPACES = ids.ws;
  process.env.USE_CASE_HUB_WORKSPACES = ids.ws;
  process.env.UC_LS_EMAIL_DOMAINS = "ls.test";
  delete process.env.UC_ENABLED;
  delete process.env.UC_WORKSPACE_IDS;
  delete process.env.USE_CASE_REFERENTS;
  referents = await import("../../db/queries/use-case-referents.ts");
  templates = await import("../../db/queries/use-case-template-files.ts");

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1::uuid, 'Organizzazione file da compilare', $2)`, [ids.org, `hub-compilare-${ids.org}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1::uuid, $2::uuid, 'Rondine compilare')`, [ids.ws, ids.org]);
  for (const person of Object.keys(emails) as Person[]) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1::uuid, $2, $3, now())`, [ids[person], emails[person], `Persona ${person}`]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, ids[person], ROLE[person]]);
  }
  await q(
    `INSERT INTO use_cases (id, workspace_id, title, description, status, portfolio_review_status, portfolio_kind, code, source)
     VALUES ($1::uuid, $2::uuid, 'Fatture fornitori', 'Problema di prova', 'accepted', 'scored', 'use_case_ai', $3, 'web_proposed')`,
    [ids.useCase, ids.ws, `TF-${String(1000 + Math.floor(Math.random() * 8000))}`],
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
  await q(`DELETE FROM workspaces WHERE id = $1::uuid`, [ids.ws]);
  await q(`DELETE FROM organizations WHERE id = $1::uuid`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [Object.keys(emails).map((p) => ids[p as Person])]);
});

test("preparazione: le domande del referente, esigenze che accettano un file da compilare", opts, async () => {
  ok(await referents.prepareReferentQuestions(as("builder"), ids.useCase));
  const rows = await q(
    `SELECT n.id::text AS id FROM use_case_needs n JOIN use_case_need_links l ON l.need_id = n.id
     WHERE l.use_case_id = $1::uuid AND n.type = 'requisito' ORDER BY n.sort_order, n.id`,
    [ids.useCase],
  );
  needs.push(...rows.map((r) => String(r.id)));
  assert.ok(needs.length >= 3, `esigenze: ${needs.length}`);
  const clean = await templates.uploadTemplateFileServer(as("builder"), ids.useCase, { target: { needIds: [needs[0]] }, fileName: "modulo.csv", bytes: CLEAN }, ENV);
  assert.ok(clean.ok && clean.value.status === "pulito", JSON.stringify(clean));
});

test("(PDF incompleti) un file da compilare tagliato è rifiutato subito con il suo messaggio, senza oggetto né legami; uno con poco testo resta da controllare", opts, async () => {
  const { appendPdfUpdate, buildPdf, pdfTextContent } = await import("../../uc/files/fixtures.ts");
  const { PDF_MESSAGES } = await import("../../uc/files/pdf-text.ts");
  const whole = buildPdf([{ content: pdfTextContent(LINES) }]);
  const filled = appendPdfUpdate(whole, [{ num: 4, stream: pdfTextContent(LINES.map((line) => `${line} (compilato)`)) }]);
  for (const [bytes, name] of [
    [whole.subarray(0, Math.floor(whole.length / 2)), "tagliato.pdf"],
    [filled.subarray(0, whole.length + 30), "compilato.pdf"],
  ] as const) {
    const up = await templates.uploadTemplateFileServer(as("builder"), ids.useCase, { target: { needIds: [needs[1]] }, fileName: name, bytes: new Uint8Array(bytes) }, ENV);
    assert.ok(up.ok, JSON.stringify(up));
    if (!up.ok) continue;
    assert.deepEqual([up.value.status, up.value.usable, up.value.message], ["rifiutato", false, PDF_MESSAGES.pdf_incompleto], name);
    const row = await fileRow(up.value.fileId);
    assert.deepEqual([row.scan_status, row.rejection_reason, row.blob_path, row.quarantine_path], ["rifiutato", "file_non_leggibile", null, null], name);
    assert.deepEqual(row.findings, { codice: "pdf_incompleto" }, name);
    assert.deepEqual(await linksOf(up.value.fileId), [], `${name}: nessun legame`);
  }
  // Un PDF intero con poco testo: da controllare, come prima.
  const scan = await templates.uploadTemplateFileServer(as("builder"), ids.useCase, { target: { needIds: [needs[1]] }, fileName: "scansione.pdf", bytes: new Uint8Array(buildPdf([{ content: pdfTextContent(["Poco"]) }])) }, ENV);
  assert.ok(scan.ok && scan.value.status === "in_revisione", JSON.stringify(scan));
});

const viewerOf = (person: Person) => ({ userId: ids[person], email: emails[person], emailVerified: true, role: ROLE[person], isLateralSpace: person === "ls" });
/** Il file si scarica dalla scheda (chi lo controlla, o chiunque se è pulito): l'oggetto c'è. */
async function downloadable(fileId: string, person: Person = "analyst"): Promise<boolean> {
  const file = await templates.openTeamTemplateDownload({ workspaceId: ids.ws, useCaseId: ids.useCase, fileId, viewer: viewerOf(person), userId: ids[person] }, ENV);
  if (file.ok) await file.value.body?.cancel();
  return file.ok;
}
async function scanPdf(target: { needIds: string[] } | { replacesId: string }, name = "scansione.pdf") {
  const { buildPdf, pdfTextContent } = await import("../../uc/files/fixtures.ts");
  const up = await templates.uploadTemplateFileServer(as("builder"), ids.useCase, { target, fileName: name, bytes: new Uint8Array(buildPdf([{ content: pdfTextContent([`Poco ${randomUUID()}`]) }])) }, ENV);
  assert.ok(up.ok && up.value.status === "in_revisione", JSON.stringify(up));
  return up.ok ? up.value.fileId : "";
}

test("(gara) «Accetta il file» e «Rifiuta il file» insieme: o pulito con il suo oggetto, o rifiutato senza; mai pulito senza oggetto", opts, async () => {
  const files: string[] = [];
  for (const need of [needs[2], needs[2], needs[3], needs[3]]) files.push(await scanPdf({ needIds: [need] }));
  for (const fileId of files) assert.equal(await downloadable(fileId), true, "da controllare, l'oggetto c'è");
  // Due persone del team, insieme, sullo stesso PDF.
  const outcomes = await Promise.all(
    files.map((fileId) => Promise.all([templates.reviewTemplateFile(as("analyst"), ids.useCase, fileId, "accetta", ENV), templates.reviewTemplateFile(as("ls"), ids.useCase, fileId, "rifiuta", ENV)])),
  );
  for (const [index, fileId] of files.entries()) {
    const row = await fileRow(fileId);
    const [accepted, rejected] = outcomes[index];
    assert.equal([accepted.ok, rejected.ok].filter(Boolean).length, 1, `una sola decisione vince: ${JSON.stringify(outcomes[index])}`);
    // Chi perde lo legge: «conflitto», o (un'accettazione mentre il rifiuto è segnato e non ancora finito) il rifiuto in corso.
    if (!rejected.ok) assert.equal(rejected.error, "conflitto");
    if (!accepted.ok) assert.ok(["conflitto", "rifiuto_in_corso"].includes(accepted.error), accepted.error);
    if (row.scan_status === "pulito") {
      assert.equal(await downloadable(fileId), true, "pulito: il referente lo scarica, l'oggetto c'è");
      assert.ok(row.blob_path);
    } else {
      assert.deepEqual([row.scan_status, row.rejection_reason, row.blob_path], ["rifiutato", "revisione_rifiutata", null]);
      assert.deepEqual(await linksOf(fileId), []);
    }
  }
});

test("(gara) «Sostituisci» con una versione nuova ancora in quarantena: di un'altra persona e di pochi minuti fa blocca con un messaggio chiaro; abbandonata (oltre 15 minuti) o di chi sostituisce adesso, lascia il posto; una da controllare blocca", opts, async () => {
  const first = await templates.uploadTemplateFileServer(as("builder"), ids.useCase, { target: { needIds: [needs[4]] }, fileName: "modulo.csv", bytes: CLEAN }, ENV);
  assert.ok(first.ok && first.value.status === "pulito", JSON.stringify(first));
  if (!first.ok) return;
  /** Una riga in quarantena di un caricamento diretto cominciato `minutes` minuti fa e non ancora finito. */
  const pendingUpload = async (replacesId: string, person: Person, minutes: number) => {
    const fileId = randomUUID();
    await q(
      `INSERT INTO use_case_template_files (id, workspace_id, use_case_id, replaces_id, uploaded_by_user_id, file_name, kind, max_bytes, upload_mode, quarantine_path, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'modulo-nuovo.csv', 'csv', 4194304, 'client', $6, now() - make_interval(mins => $7::int))`,
      [fileId, ids.ws, ids.useCase, replacesId, ids[person], `uc/q/${ids.ws}/${ids.useCase}/${fileId}`, minutes],
    );
    return fileId;
  };
  // Il builder ha cominciato due minuti fa (il suo caricamento può essere ancora in corso): l'analista aspetta, e lo legge.
  const inProgress = await pendingUpload(first.value.fileId, "builder", 2);
  const waiting = await templates.uploadTemplateFileServer(as("analyst"), ids.useCase, { target: { replacesId: first.value.fileId }, fileName: "modulo-v2.csv", bytes: CLEAN }, ENV);
  assert.deepEqual(waiting.ok ? "ok" : [waiting.code, waiting.message], ["versione_in_caricamento", "Un'altra versione di questo file è in caricamento: riprova fra qualche minuto."]);
  assert.deepEqual([(await fileRow(inProgress)).deleted_at, (await fileRow(first.value.fileId)).deleted_at], [null, null], "niente cancellato");
  // Oltre i 15 minuti il token del caricamento diretto (10 minuti) è scaduto: abbandonata, lascia il posto.
  await q(`UPDATE use_case_template_files SET created_at = now() - interval '20 minutes' WHERE id = $1::uuid`, [inProgress]);
  const next = await templates.uploadTemplateFileServer(as("analyst"), ids.useCase, { target: { replacesId: first.value.fileId }, fileName: "modulo-v2.csv", bytes: CLEAN }, ENV);
  assert.ok(next.ok && next.value.status === "pulito", JSON.stringify(next));
  if (!next.ok) return;
  assert.deepEqual(await linksOf(next.value.fileId), [needs[4]], "la versione nuova prende i legami");
  assert.deepEqual([(await fileRow(first.value.fileId)).deleted_reason, (await fileRow(inProgress)).deleted_reason], ["sostituito", "sostituito"]);
  // Chi aveva cominciato quel caricamento, se lo finisce adesso, legge che un'altra versione l'ha superato.
  const late = await templates.completeTemplateClientUpload(as("builder"), ids.useCase, { fileId: inProgress }, ENV);
  assert.deepEqual(late.ok ? "ok" : [late.code, late.message], ["versione_superata", "Nel frattempo è stata caricata un'altra versione di questo file: questa non si usa. Se serve, caricala di nuovo."]);
  // Chi ricomincia il suo caricamento (un minuto fa, poi di nuovo): il suo di prima lascia il posto subito.
  const mine = await pendingUpload(next.value.fileId, "analyst", 1);
  const again = await templates.uploadTemplateFileServer(as("analyst"), ids.useCase, { target: { replacesId: next.value.fileId }, fileName: "modulo-v3.csv", bytes: CLEAN }, ENV);
  assert.ok(again.ok && again.value.status === "pulito", JSON.stringify(again));
  if (!again.ok) return;
  assert.equal((await fileRow(mine)).deleted_reason, "sostituito");
  // Una versione nuova già caricata e da controllare blocca un'altra «Sostituisci», e lo dice.
  const pending = await scanPdf({ replacesId: again.value.fileId });
  const blocked = await templates.uploadTemplateFileServer(as("builder"), ids.useCase, { target: { replacesId: again.value.fileId }, fileName: "modulo-v4.csv", bytes: CLEAN }, ENV);
  assert.deepEqual(blocked.ok ? "ok" : [blocked.code, blocked.message], ["versione_in_controllo", "C'è già una versione nuova di questo file da controllare: prima va accettata o rifiutata."]);
  assert.equal((await fileRow(pending)).scan_status, "in_revisione", "quella da controllare resta");
});

test("(gara) la versione vecchia rifiutata mentre la nuova aspetta il controllo: la nuova prende i suoi legami e si accetta", opts, async () => {
  // V1, un PDF da controllare su un'esigenza; V2 la sostituisce ed è da controllare anche lei.
  const v1 = await scanPdf({ needIds: [needs[5] ?? needs[0]] }, "modulo.pdf");
  const v2 = await scanPdf({ replacesId: v1 }, "modulo-compilabile.pdf");
  const need = (await linksOf(v1))[0];
  assert.ok(need);
  assert.deepEqual(await linksOf(v2), [], "finché V1 c'è, i legami sono suoi");
  // V1 si rifiuta: prima V2 restava senza legami e «Accetta il file» su V2 rispondeva «conflitto» per sempre.
  assert.ok((await templates.reviewTemplateFile(as("analyst"), ids.useCase, v1, "rifiuta", ENV)).ok);
  assert.deepEqual(await linksOf(v2), [need], "i legami di V1 passano a V2");
  const accepted = await templates.reviewTemplateFile(as("ls"), ids.useCase, v2, "accetta", ENV);
  assert.ok(accepted.ok, JSON.stringify(accepted));
  assert.equal((await fileRow(v2)).scan_status, "pulito");
  assert.deepEqual(await linksOf(v2), [need]);
  assert.equal(await downloadable(v2, "builder"), true);
  const facts = await templates.readUseCaseTemplates(await (await import("../../db/uc-executor.ts")).getAppUcExecutor(), ids.ws, ids.useCase);
  assert.deepEqual(facts.find((f) => f.id === v2)?.needIds, [need], "sulla scheda, V2 sull'esigenza");
  assert.equal(facts.some((f) => f.id === v1), false);
});

/** Quante sessioni di questo database aspettano un lock per un'istruzione che comincia con `prefix` (o un advisory lock). */
async function waiting(what: { prefix: string } | "advisory"): Promise<number> {
  const rows =
    what === "advisory"
      ? await q(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory'`)
      : await q(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1`, [`${what.prefix}%`]);
  return Number(rows[0].n);
}
async function waitFor(check: () => Promise<boolean>, label: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`${label}: non è successo in ${ms} ms`);
}
/** L'esigenza con meno file da compilare vivi (al massimo 5 per esigenza). */
async function roomyNeed(): Promise<string> {
  const [row] = await q(
    `SELECT n.id::text AS id FROM unnest($1::uuid[]) AS n(id)
     ORDER BY (SELECT count(*) FROM use_case_template_links l JOIN use_case_template_files f ON f.id = l.file_id
               WHERE l.need_id = n.id AND f.deleted_at IS NULL AND f.scan_status <> 'rifiutato'), n.id LIMIT 1`,
    [needs],
  );
  return String(row.id);
}
/** Una versione nuova di `replacesId` caricata dal builder con un caricamento diretto appena finito, più grande del suo limite: il controllo la rifiuta. */
async function oversizedReplacement(replacesId: string): Promise<string> {
  const { ucStore } = await import("../../uc/storage.ts");
  const fileId = randomUUID();
  const path = `uc/q/${ids.ws}/${ids.useCase}/${fileId}`;
  await q(
    `INSERT INTO use_case_template_files (id, workspace_id, use_case_id, replaces_id, uploaded_by_user_id, file_name, kind, max_bytes, upload_mode, quarantine_path)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'modulo-v2.csv', 'csv', 16, 'client', $6)`,
    [fileId, ids.ws, ids.useCase, replacesId, ids.builder, path],
  );
  await ucStore("standard", ENV)!.put(path, new Uint8Array(Buffer.from("colonna;valore\n".repeat(8))), { contentType: "text/csv" });
  return fileId;
}

test("(gara) la vecchia rifiutata mentre la nuova è rifiutata al controllo: i legami non restano mai su un file rifiutato", opts, async () => {
  const { Client } = await import("pg");
  // V1 da controllare con il suo legame; V2 la sostituisce con un caricamento diretto appena arrivato, che il controllo
  // rifiuta (troppo grande).
  const v1 = await scanPdf({ needIds: [await roomyNeed()] }, "modulo.pdf");
  const [need] = await linksOf(v1);
  const v2 = await oversizedReplacement(v1);
  // Un'altra connessione tiene ferma la riga di V2 per un aggiornamento (non per la sua chiave: i legami possono ancora
  // puntarle): il suo rifiuto al controllo parte e aspetta lì. Intanto V1 si rifiuta, e i suoi legami cercano la versione
  // nuova in attesa.
  const held = new Client({ connectionString: url });
  await held.connect();
  let rejectingNew: ReturnType<typeof templates.completeTemplateClientUpload> | null = null;
  let rejectingOld: ReturnType<typeof templates.reviewTemplateFile> | null = null;
  try {
    await held.query("BEGIN");
    await held.query("SELECT id FROM use_case_template_files WHERE id = $1 FOR NO KEY UPDATE", [v2]);
    rejectingNew = templates.completeTemplateClientUpload(as("builder"), ids.useCase, { fileId: v2 }, ENV);
    await waitFor(async () => (await waiting({ prefix: "WITH rejected AS" })) > 0, "il rifiuto di V2 aspetta la sua riga");
    let settled = false;
    rejectingOld = templates.reviewTemplateFile(as("analyst"), ids.useCase, v1, "rifiuta", ENV).finally(() => {
      settled = true;
    });
    // Senza il lock dello use case nel rifiuto di V2, il rifiuto di V1 finisce adesso; con il lock, si mette in fila.
    await waitFor(async () => settled || (await waiting("advisory")) > 0, "il rifiuto di V1 finisce o si mette in fila");
  } finally {
    await held.query("ROLLBACK");
    await held.end();
  }
  const [second, first] = await Promise.all([rejectingNew!, rejectingOld!]);
  assert.ok(second.ok && second.value.status === "rifiutato", JSON.stringify(second));
  assert.ok(first.ok, JSON.stringify(first));
  const dangling = await q(
    `SELECT l.file_id::text AS file_id FROM use_case_template_links l JOIN use_case_template_files f ON f.id = l.file_id WHERE l.need_id = $1::uuid AND f.scan_status = 'rifiutato'`,
    [need],
  );
  assert.deepEqual(dangling, [], "nessun legame su un file rifiutato");
  assert.deepEqual([await linksOf(v1), await linksOf(v2)], [[], []], "le due versioni sono rifiutate: l'esigenza non ha più quel file");
});

test("(gara) la scadenza di una quarantena si mette in fila con le altre scritture dei file da compilare dello use case", opts, async () => {
  const { Client } = await import("pg");
  // Una versione nuova in quarantena da due ore (mai finita), di un file da compilare pulito.
  const base = await templates.uploadTemplateFileServer(as("builder"), ids.useCase, { target: { needIds: [await roomyNeed()] }, fileName: "modulo-scaduto.csv", bytes: CLEAN }, ENV);
  assert.ok(base.ok, JSON.stringify(base));
  if (!base.ok) return;
  const stale = await oversizedReplacement(base.value.fileId);
  await q(`UPDATE use_case_template_files SET created_at = now() - interval '2 hours' WHERE id = $1::uuid`, [stale]);
  // Un'altra connessione tiene il lock dello use case (come «Rifiuta il file» a metà): la scadenza aspetta.
  const held = new Client({ connectionString: url });
  await held.connect();
  let waited = false;
  let expiring: Promise<number> | null = null;
  try {
    await held.query("BEGIN");
    await held.query("SELECT pg_advisory_xact_lock(hashtext('use_case_template_files'), hashtext($1))", [ids.useCase]);
    let settled = false;
    expiring = templates.cleanupPendingTemplateFiles(ENV, new Date()).finally(() => {
      settled = true;
    });
    await waitFor(async () => settled || (await waiting("advisory")) > 0, "la scadenza finisce o si mette in fila");
    waited = !settled;
  } finally {
    await held.query("ROLLBACK");
    await held.end();
  }
  await expiring;
  assert.equal(waited, true, "la scadenza prende il lock dello use case");
  assert.deepEqual([(await fileRow(stale)).scan_status, (await fileRow(stale)).rejection_reason], ["rifiutato", "quarantena_scaduta"]);
  assert.deepEqual(await linksOf(base.value.fileId), [(await linksOf(base.value.fileId))[0]], "la versione di adesso resta con il suo legame");
});

test("(gara) un rifiuto rimasto a metà (l'oggetto non si è cancellato): «Accetta il file» lo dice, e «Rifiuta il file» lo finisce", opts, async () => {
  const fileId = await scanPdf({ needIds: [await roomyNeed()] }, "modulo-a-meta.pdf");
  // La decisione segnata, l'oggetto ancora lì: come dopo un «riprova» di «Rifiuta il file».
  await q(`UPDATE use_case_template_files SET reviewed_at = now(), reviewed_by_user_id = $2::uuid WHERE id = $1::uuid`, [fileId, ids.analyst]);
  const accepted = await templates.reviewTemplateFile(as("ls"), ids.useCase, fileId, "accetta", ENV);
  assert.deepEqual(accepted.ok ? "ok" : [accepted.error, accepted.message], ["rifiuto_in_corso", "Qualcuno ha già scelto di rifiutare questo file: premi «Rifiuta il file» per finire."]);
  assert.equal((await fileRow(fileId)).scan_status, "in_revisione", "niente accettato");
  const rejected = await templates.reviewTemplateFile(as("ls"), ids.useCase, fileId, "rifiuta", ENV);
  assert.ok(rejected.ok, JSON.stringify(rejected));
  assert.deepEqual([(await fileRow(fileId)).scan_status, (await fileRow(fileId)).blob_path], ["rifiutato", null]);
  assert.equal(await downloadable(fileId), false);
});
