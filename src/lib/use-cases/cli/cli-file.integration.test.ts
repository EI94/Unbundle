import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import * as nodeModule from "node:module";
/** `module.registerHooks` di Node 24 (i tipi di @types/node del progetto non lo hanno ancora). */
type ResolveResult = { url: string; shortCircuit?: boolean };
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: { resolve?(specifier: string, context: object, nextResolve: (specifier: string, context: object) => ResolveResult): ResolveResult }): void;
};

// Le risposte con file arrivano a chi costruisce dalla CLI: il pacchetto elenca i file delle risposte (anche quelle senza
// testo, e le informazioni con solo file del team), `GET /api/cli/file` li elenca e li scarica con le regole del sito, lo
// strato `domande` dice quante risposte ci sono e quante con file.
//
// - Pacchetto: una risposta solo file entra con il suo file; un file rifiutato, cancellato, non inviato o in revisione no;
//   un nome di persona nel nome del file è coperto.
// - Rotta: chi costruisce scarica (anche chi costruisce solo questo caso); un Contributore o chi non è nel team riceve
//   «File non trovato.»; il PDF in revisione lo scarica solo un altro revisore; il token di un altro caso non apre il file.
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1). L'archivio è
//   una cartella temporanea (`UC_LOCAL_STORAGE_DIR`), mai Vercel Blob. Dati sintetici, creati e cancellati qui.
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
let exec: import("../../db/uc-executor.ts").UcExecutor;
let auth: typeof import("../../db/queries/use-case-cli-auth.ts");
let factory: typeof import("../../db/queries/use-case-factory.ts");
let files: typeof import("../../db/queries/use-case-referent-files.ts");
let pkg: typeof import("../factory/package.ts");
const routes: Record<string, { GET?: Handler; POST?: Handler }> = {};

const suffix = randomBytes(3).toString("hex");
const ids = {
  org: randomUUID(),
  ws: randomUUID(),
  template: randomUUID(),
  useCase: randomUUID(),
  other: randomUUID(),
  dossier: randomUUID(),
  otherDossier: randomUUID(),
  contact: randomUUID(),
  request: randomUUID(),
  lead: randomUUID(),
  analyst: randomUUID(),
  owner: randomUUID(),
  outsider: randomUUID(),
  ext: randomUUID(),
};
const need = { roster: randomUUID(), volumes: randomUUID(), suppliers: randomUUID(), contract: randomUUID(), otherCase: randomUUID() };
/** I file: l'id comincia con un prefisso diverso per ognuno, così il riferimento corto è sempre di 8 caratteri. */
const fileId = (prefix: string) => `${prefix}${randomUUID().slice(8)}`;
const file = {
  roster: fileId("a1a1a1a1"), // del referente, inviato, pulito: la risposta senza testo
  draft: fileId("a2a2a2a2"), // del referente, mai inviato
  suppliers: fileId("b1b1b1b1"), // del team, pulito, su un'informazione senza risposta
  review: fileId("c1c1c1c1"), // del team (caricato da lead), PDF in revisione
  rejected: fileId("c2c2c2c2"), // rifiutato
  deleted: fileId("c3c3c3c3"), // cancellato
  otherCase: fileId("d1d1d1d1"), // pulito, di un altro caso
};
type Person = "lead" | "analyst" | "owner" | "outsider" | "ext";
const EMAIL: Record<Person, string> = {
  lead: `lead-file-${suffix}@ls.test`,
  analyst: `analista-file-${suffix}@ls.test`,
  owner: `owner-file-${suffix}@cliente.test`,
  outsider: `estraneo-file-${suffix}@cliente.test`,
  ext: `esterno-file-${suffix}@fornitore.test`,
};
const NAME: Record<Person, string> = { lead: "Lucia Guida", analyst: "Andrea Analisi", owner: "Olga Cliente", outsider: "Ettore Esterno", ext: "Sandro Fornitore" };
const tokens: Partial<Record<Person | "caseToken" | "otherCaseToken", string>> = {};
const storageDir = mkdtempSync(join(tmpdir(), "cli-file-"));
const BYTES = (text: string) => new Uint8Array(Buffer.from(text, "utf8"));
const CONTENT: Record<string, Uint8Array> = {
  [file.roster]: BYTES("nome;turno\nprova;mattina\n"),
  [file.suppliers]: BYTES("fornitore;citta\nAlfa Prova;Roma\n"),
  [file.review]: BYTES("%PDF-1.4 prova\n"),
  [file.deleted]: BYTES("cancellato\n"),
  [file.otherCase]: BYTES("altro caso\n"),
};
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function call(path: string, token?: string): Promise<Response> {
  const [route, query] = path.split("?");
  const handler = routes[route]?.GET;
  assert.ok(handler, `rotta ${route}`);
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  return handler(new Request(`http://127.0.0.1:53110/api/cli/${route}${query ? `?${query}` : ""}`, { headers }));
}
const json = async (response: Response) => (await response.json()) as Row;

async function expectNotFound(path: string, token: string, why: string): Promise<void> {
  const response = await call(path, token);
  assert.equal(response.status, 404, why);
  assert.deepEqual(await json(response), { errore: { codice: "file_non_trovato", messaggio: "File non trovato." } }, why);
}

async function tokenFor(person: Person): Promise<string> {
  const started = await auth.startCliLogin(exec, { clientLabel: `CLI di prova file ${suffix}` });
  const decided = await auth.decideCliLogin(exec, { userCode: started.userCode, userId: ids[person], workspaceId: ids.ws, confirm: true });
  assert.ok(decided.ok);
  const delivered = await auth.deliverCliLogin(exec, started.deviceCode);
  assert.equal(delivered.status, "consegnato");
  return (delivered as { token: string }).token;
}

before(async () => {
  if (!enabled) return;
  const stub = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`;
  const stubs: Record<string, string> = {
    "next/cache": stub("export function revalidatePath() {}\nexport function revalidateTag() {}\nexport function unstable_cache(fn) { return fn; }\nexport function unstable_noStore() {}"),
    "next/server": stub("export function after(task) { (globalThis.__cliAfter ??= []).push(task); }"),
    "@/lib/auth": stub("export async function auth() { return globalThis.__cliSession ?? null; }"),
  };
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(stubs, specifier)) return { url: stubs[specifier], shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  process.env.UC_ENABLED = "true";
  process.env.UC_WORKSPACE_IDS = ids.ws;
  process.env.UC_LS_EMAIL_DOMAINS = "ls.test";
  process.env.USE_CASE_HUB_WORKSPACES = ids.ws;
  process.env.UC_LOCAL_STORAGE_DIR = storageDir;
  delete process.env.VERCEL_ENV;
  delete process.env.VERCEL;

  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  const ensure = await import("../../db/ensure-schema.ts");
  await ensure.ensureDbSchema();
  exec = (await import("../../db/uc-executor.ts")).ucExecutorForUrl(url!);
  auth = await import("../../db/queries/use-case-cli-auth.ts");
  factory = await import("../../db/queries/use-case-factory.ts");
  files = await import("../../db/queries/use-case-referent-files.ts");
  pkg = await import("../factory/package.ts");
  for (const name of ["file", "context", "token-caso"]) routes[name] = await import(`../../../app/api/cli/${name}/route.ts`);

  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova file', $2)`, [ids.org, `org-cli-file-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Workspace di prova file')`, [ids.ws, ids.org]);
  const role: Record<Person, string> = { lead: "transformation_lead", analyst: "analyst", owner: "contributor", outsider: "contributor", ext: "esterno_caso" };
  for (const person of Object.keys(EMAIL) as Person[]) {
    await q(`INSERT INTO users (id, email, name, email_verified) VALUES ($1, $2, $3, now())`, [ids[person], EMAIL[person], NAME[person]]);
    await q(`INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ($1::uuid, $2::uuid, $3::member_role)`, [ids.ws, ids[person], role[person]]);
  }
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $3, 'Turni di prova', 'PX-0042'), ($2, $3, 'Altro caso di prova', 'PX-0044')`, [ids.useCase, ids.other, ids.ws]);
  await q(
    `INSERT INTO uc_templates (id, key, version, name, archetype, definition, definition_hash, restricted_to_workspace_id)
     VALUES ($1::uuid, $2, '1.0.0', 'Template di prova file', 'prova', '{"confidential": false}'::jsonb, $3, $4::uuid)`,
    [ids.template, `prova.file_${suffix}`, randomBytes(32).toString("hex"), ids.ws],
  );
  for (const [dossier, useCase, code] of [[ids.dossier, ids.useCase, "A"], [ids.otherDossier, ids.other, "B"]] as const) {
    await q(
      `INSERT INTO uc_cases (id, workspace_id, organization_id, portfolio_use_case_id, template_id, template_version, code, title, status, setup_completed_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '1.0.0', $6, 'Dossier di prova file', 'pronto_sviluppo', now())`,
      [dossier, ids.ws, ids.org, useCase, ids.template, `FL${code}-${suffix.toUpperCase()}`],
    );
    await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, 'ls_lead')`, [dossier, ids.lead]);
  }
  for (const [person, caseRole] of [["analyst", "ls_analista"], ["owner", "owner_cliente"], ["ext", "osservatore"]] as const) {
    await q(`INSERT INTO uc_case_members (case_id, user_id, role) VALUES ($1, $2, $3)`, [ids.dossier, ids[person], caseRole]);
  }
  // Chi costruisce solo questo caso, da un'altra azienda: la concessione per PX-0042.
  await q(`INSERT INTO use_case_external_builders (workspace_id, user_id, use_case_id, added_by_user_id) VALUES ($1, $2, $3, $4)`, [ids.ws, ids.ext, ids.useCase, ids.lead]);

  // «Cosa serve»: quattro informazioni di PX-0042 e una dell'altro caso.
  const needs: [string, string, string][] = [
    [need.roster, ids.useCase, "Il roster dei turni"],
    [need.volumes, ids.useCase, "I volumi mensili"],
    [need.suppliers, ids.useCase, "L'elenco dei fornitori"],
    [need.contract, ids.useCase, "Il contratto quadro"],
    [need.otherCase, ids.other, "Un documento dell'altro caso"],
  ];
  for (const [id, useCase, title] of needs) {
    await q(`INSERT INTO use_case_needs (id, workspace_id, type, title, status) VALUES ($1, $2, 'requisito', $3, 'in_verifica')`, [id, ids.ws, title]);
    await q(`INSERT INTO use_case_need_links (need_id, use_case_id) VALUES ($1, $2)`, [id, useCase]);
  }
  await q(`INSERT INTO uc_contacts (id, workspace_id, display_name, email) VALUES ($1::uuid, $2::uuid, 'Paolo Neri', $3)`, [ids.contact, ids.ws, `paolo.neri.${suffix}@rondine.test`]);
  await q(
    `INSERT INTO use_case_referent_requests (id, workspace_id, use_case_id, contact_id, requested_by_user_id, requester_name, sent_at, last_email_at, expires_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'Lucia Guida', now() - interval '3 days', now() - interval '3 days', now() + interval '27 days')`,
    [ids.request, ids.ws, ids.useCase, ids.contact, ids.lead],
  );
  // Le risposte inviate: il roster solo con un file (testo nullo), i volumi con un testo.
  await q(
    `INSERT INTO use_case_need_answers (workspace_id, use_case_id, need_id, request_id, source, body, status, submitted_at) VALUES
       ($1::uuid, $2::uuid, $3::uuid, $5::uuid, 'referente', NULL, 'inviata', now() - interval '2 days'),
       ($1::uuid, $2::uuid, $4::uuid, $5::uuid, 'referente', 'Circa 200 al mese', 'inviata', now() - interval '2 days' + interval '1 second')`,
    [ids.ws, ids.useCase, need.roster, need.volumes, ids.request],
  );

  const insertFile = async (i: {
    id: string;
    useCase?: string;
    needId: string;
    source: "referente" | "revisore";
    by?: string | null;
    name: string;
    kind: string;
    mime: string;
    status: "pulito" | "in_revisione" | "rifiutato";
    submitted?: boolean;
    deleted?: boolean;
  }) => {
    const useCase = i.useCase ?? ids.useCase;
    const blob = i.status === "rifiutato" ? null : `uc/s/${ids.ws}/${useCase}/${i.id}`;
    if (blob && CONTENT[i.id]) await files.storeOf(process.env)!.put(blob, CONTENT[i.id], { contentType: i.mime });
    await q(
      `INSERT INTO use_case_need_files (id, workspace_id, use_case_id, need_id, request_id, source, uploaded_by_user_id, file_name, kind, mime, size_bytes, max_bytes, sha256,
         upload_mode, scan_status, rejection_reason, blob_path, checked_at, submitted_at, deleted_at, deleted_reason)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7::uuid, $8, $9, $10, $11, 1048576, $12, 'server', $13, $14, $15, now(),
         CASE WHEN $16::boolean THEN now() - interval '2 days' END, CASE WHEN $17::boolean THEN now() END, CASE WHEN $17::boolean THEN 'revisore' END)`,
      [
        i.id,
        ids.ws,
        useCase,
        i.needId,
        i.source === "referente" ? ids.request : null,
        i.source,
        i.source === "revisore" ? (i.by ?? null) : null,
        i.name,
        i.kind,
        i.mime,
        CONTENT[i.id]?.byteLength ?? null,
        i.status === "rifiutato" ? null : randomBytes(32).toString("hex"),
        i.status,
        i.status === "rifiutato" ? "contenuto_non_ammesso" : null,
        blob,
        i.submitted === true,
        i.deleted === true,
      ],
    );
  };
  // Il nome del file porta il nome di chi ha chiesto (una persona del workspace): nel pacchetto si copre.
  await insertFile({ id: file.roster, needId: need.roster, source: "referente", name: "Roster_Lucia_Guida_novembre.xlsx", kind: "xlsx", mime: XLSX, status: "pulito", submitted: true });
  await insertFile({ id: file.draft, needId: need.roster, source: "referente", name: "bozza.xlsx", kind: "xlsx", mime: XLSX, status: "pulito", submitted: false });
  await insertFile({ id: file.suppliers, needId: need.suppliers, source: "revisore", by: ids.analyst, name: "fornitori.csv", kind: "csv", mime: "text/csv", status: "pulito" });
  await insertFile({ id: file.review, needId: need.contract, source: "revisore", by: ids.lead, name: "scansione.pdf", kind: "pdf", mime: "application/pdf", status: "in_revisione" });
  await insertFile({ id: file.rejected, needId: need.contract, source: "revisore", by: ids.lead, name: "rifiutato.pdf", kind: "pdf", mime: "application/pdf", status: "rifiutato" });
  await insertFile({ id: file.deleted, needId: need.contract, source: "revisore", by: ids.lead, name: "cancellato.txt", kind: "txt", mime: "text/plain", status: "pulito", deleted: true });
  await insertFile({ id: file.otherCase, useCase: ids.other, needId: need.otherCase, source: "revisore", by: ids.lead, name: "altro.txt", kind: "txt", mime: "text/plain", status: "pulito" });

  for (const person of ["lead", "analyst", "owner", "outsider", "ext"] as const) tokens[person] = await tokenFor(person);
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM use_case_cli_logins WHERE client_label LIKE $1`, [`%${suffix}%`]);
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
  await q(`DELETE FROM uc_templates WHERE id = $1`, [ids.template]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [[ids.lead, ids.analyst, ids.owner, ids.outsider, ids.ext]]);
  rmSync(storageDir, { recursive: true, force: true });
});

const target = () => ({ workspaceId: ids.ws, useCaseId: ids.useCase });
const card = { code: "PX-0042", title: "Turni di prova", kindLabel: null, origin: null, targetQuarter: null, texts: { oggi: null, comeCambia: "I turni partono dal roster.", persone: null, limiti: null, dati: null }, benefits: [], costText: null };

test("pacchetto: la risposta solo file entra con il suo file, l'informazione con solo file del team pure; rifiutati, cancellati, non inviati e in revisione no", opts, async () => {
  const source = await factory.packageSourceFor(exec, target(), card, { canSeeNeeds: true });
  assert.deepEqual(
    source.answers.map((a) => [a.question, a.answer, (a.files ?? []).map((f) => [f.ref, f.name, f.kind])]),
    [
      ["Il roster dei turni", null, [[file.roster.slice(0, 8), "Roster_Lucia_Guida_novembre.xlsx", "xlsx"]]],
      ["I volumi mensili", "Circa 200 al mese", []],
      ["L'elenco dei fornitori", null, [[file.suppliers.slice(0, 8), "fornitori.csv", "csv"]]],
    ],
  );
  const text = pkg.packageFiles(source, { version: 1, day: "2026-12-08" })["PACCHETTO.md"];
  assert.match(text, new RegExp(`\\n1\\. \\*\\*Il roster dei turni\\*\\* \\(\\d\\d/\\d\\d/\\d{4}, da verificare\\) risposta con file\\n {3}- \`Roster_una persona_una persona_novembre\\.xlsx\` \\(Excel, \\d+ byte\\): \`unbundle file PX-0042 ${file.roster.slice(0, 8)}\`\\n`));
  assert.match(text, /\n2\. \*\*I volumi mensili\*\* \(\d\d\/\d\d\/\d{4}, da verificare\) Circa 200 al mese\n/);
  assert.match(text, new RegExp(`\\n3\\. \\*\\*L'elenco dei fornitori\\*\\* \\(\\d\\d/\\d\\d/\\d{4}, da verificare\\) risposta con file\\n {3}- \`fornitori\\.csv\` \\(CSV, \\d+ byte\\): \`unbundle file PX-0042 ${file.suppliers.slice(0, 8)}\`\\n`));
  assert.doesNotMatch(text, /Lucia|Guida|bozza|scansione|rifiutato|cancellato|altro\.txt/);
  // Una versione nuova del pacchetto (k1 qui): con i file.
  const lead = { kind: "persona" as const, userId: ids.lead, roles: ["ls_lead" as const] };
  assert.deepEqual(await factory.savePackageVersion(exec, lead, target(), { generated: source }), { ok: true, value: { version: 1, created: true } });
  // Chi genera senza vedere «Cosa serve»: né risposte né file.
  assert.deepEqual((await factory.packageSourceFor(exec, target(), card, { canSeeNeeds: false })).answers, []);
});

test("rotta: chi costruisce elenca e scarica; il PDF in revisione solo l'altro revisore; il resto «File non trovato.»", opts, async () => {
  const list = await json(await call("file?caso=px-0042", tokens.lead));
  assert.deepEqual(
    (list.file as Row[]).map((f) => [f.ref, f.nome, f.tipo, f.stato, f.domanda, f.comando]),
    [
      [file.roster.slice(0, 8), "Roster_una persona_una persona_novembre.xlsx", "Excel", "pulito", "Il roster dei turni", `unbundle file PX-0042 ${file.roster.slice(0, 8)}`],
      [file.suppliers.slice(0, 8), "fornitori.csv", "CSV", "pulito", "L'elenco dei fornitori", `unbundle file PX-0042 ${file.suppliers.slice(0, 8)}`],
    ],
    "il PDF che ha caricato lui non c'è",
  );
  assert.match(String(list.testo), /^PX-0042 · file delle risposte \(2\)\n/);
  assert.doesNotMatch(JSON.stringify(list), /Lucia|Guida|@/);

  const got = await call(`file?caso=PX-0042&file=${file.roster.slice(0, 8)}`, tokens.lead);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("content-type"), XLSX);
  assert.match(String(got.headers.get("content-disposition")), /^attachment; filename="Roster_Lucia_Guida_novembre\.xlsx"/, "il file tiene il suo nome");
  assert.equal(got.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), CONTENT[file.roster]);
  assert.equal((await call(`file?caso=PX-0042&file=${file.suppliers}`, tokens.lead)).status, 200, "anche con l'id intero");

  // Il PDF in revisione: non per chi l'ha caricato, sì per l'altro revisore (che lo vede «da controllare»).
  await expectNotFound(`file?caso=PX-0042&file=${file.review}`, tokens.lead!, "chi l'ha caricato non lo apre");
  const analystList = await json(await call("file?caso=PX-0042", tokens.analyst));
  assert.deepEqual((analystList.file as Row[]).map((f) => [f.ref, f.stato]), [
    [file.roster.slice(0, 8), "pulito"],
    [file.suppliers.slice(0, 8), "pulito"],
    [file.review.slice(0, 8), "da_controllare"],
  ]);
  const review = await call(`file?caso=PX-0042&file=${file.review.slice(0, 8)}`, tokens.analyst);
  assert.equal(review.status, 200);
  assert.deepEqual(new Uint8Array(await review.arrayBuffer()), CONTENT[file.review]);

  // Rifiutato, cancellato, mai inviato, di un altro caso, un inizio troppo corto: tutti uguali.
  for (const [id, why] of [
    [file.rejected, "rifiutato"],
    [file.deleted, "cancellato"],
    [file.draft, "mai inviato"],
    [file.otherCase, "di un altro caso"],
    [file.roster.slice(0, 5), "troppo corto"],
    ["zzzzzzzz", "non è un id"],
  ] as const) {
    await expectNotFound(`file?caso=PX-0042&file=${id}`, tokens.analyst!, why);
  }
  assert.equal((await call(`file?caso=PX-0042&file=${file.roster}`)).status, 401, "senza token");
});

test("rotta: un Contributore del caso e chi non è nel team ricevono «File non trovato.», anche per l'elenco", opts, async () => {
  for (const person of ["owner", "outsider"] as const) {
    await expectNotFound("file?caso=PX-0042", tokens[person]!, `${person}: l'elenco`);
    await expectNotFound(`file?caso=PX-0042&file=${file.roster}`, tokens[person]!, `${person}: il file`);
  }
});

test("rotta: chi costruisce solo questo caso scarica i file puliti come legge i testi; il PDF in revisione no", opts, async () => {
  const list = await json(await call("file?caso=PX-0042", tokens.ext));
  assert.deepEqual((list.file as Row[]).map((f) => f.ref), [file.roster.slice(0, 8), file.suppliers.slice(0, 8)]);
  const got = await call(`file?caso=PX-0042&file=${file.roster.slice(0, 8)}`, tokens.ext);
  assert.equal(got.status, 200);
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), CONTENT[file.roster]);
  await expectNotFound(`file?caso=PX-0042&file=${file.review}`, tokens.ext!, "non è un revisore");
  await expectNotFound("file?caso=PX-0044", tokens.ext!, "un caso che non costruisce");
});

test("rotta: il token di un caso solo (quello dell'MCP) apre solo i file del suo caso", opts, async () => {
  const mint = async (code: string) => {
    const response = await routes["token-caso"].POST!(
      new Request("http://127.0.0.1:53110/api/cli/token-caso", {
        method: "POST",
        headers: { authorization: `Bearer ${tokens.lead}`, "content-type": "application/json", "idempotency-key": `file-${suffix}-${code}` },
        body: JSON.stringify({ caso: code }),
      }),
    );
    assert.equal(response.status, 200, `token di ${code}`);
    return String((await json(response)).token);
  };
  tokens.caseToken = await mint("PX-0042");
  tokens.otherCaseToken = await mint("PX-0044");
  assert.equal((await call(`file?caso=PX-0042&file=${file.roster.slice(0, 8)}`, tokens.caseToken)).status, 200);
  await expectNotFound(`file?caso=PX-0042&file=${file.roster}`, tokens.otherCaseToken, "il token di un altro caso");
  await expectNotFound("file?caso=PX-0042", tokens.otherCaseToken, "nemmeno l'elenco");
  // Con il suo token, l'altro caso ha il suo file.
  assert.equal((await call(`file?caso=PX-0044&file=${file.otherCase.slice(0, 8)}`, tokens.otherCaseToken)).status, 200);
});

test("lo strato domande dice quante risposte ci sono nel pacchetto e quante con file", opts, async () => {
  for (const person of ["lead", "ext"] as const) {
    const layer = String((await json(await call("context?caso=PX-0042&strato=domande", tokens[person]))).testo);
    assert.equal(layer.split("\n").at(-1), "Risposte già date: 3, nel pacchetto (2 con file: «unbundle file PX-0042»).", person);
  }
  // Il sito: lo stesso download di prima, con le sue regole (un Contributore no, chi l'ha caricato no).
  const viewer = (person: Person, role: string) => ({ userId: ids[person], email: EMAIL[person], emailVerified: true, role, isLateralSpace: EMAIL[person].endsWith("@ls.test") });
  const site = (person: Person, role: string, id: string) => files.openReviewerFileDownload({ workspaceId: ids.ws, useCaseId: ids.useCase, fileId: id, viewer: viewer(person, role), userId: ids[person] }, process.env);
  assert.equal((await site("lead", "transformation_lead", file.roster)).ok, true);
  assert.equal((await site("owner", "contributor", file.roster)).ok, false);
  assert.equal((await site("lead", "transformation_lead", file.review)).ok, false);
  assert.equal((await site("analyst", "analyst", file.review)).ok, true);
  assert.equal((await site("ext", "esterno_caso", file.roster)).ok, false, "sul sito la scheda resta chiusa a chi costruisce solo questo caso");
});
