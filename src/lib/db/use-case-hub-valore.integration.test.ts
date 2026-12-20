import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";

// Schema della 0046 sul database di prova dell'hub («Valore e ricette», rilascio 8.3b, RILASCIO-8.3-SPEC.md §4.3 «Dati»,
// §5.2 «Database»): il file due volte e il self-heal due volte non cambiano niente; la sonda falsa, poi vera (in una
// transazione annullata); senza la 0045 si ferma; un self-heal fallito non ferma l'app e da un'anteprima non parte; i vincoli
// tengono quello che promettono (una misura per use case, mese e beneficio; le forme «ore» ed «euro»; la risposta con il suo
// istante; il valore di un mese confermato; una riga per PR, per workspace e per il modello; la ricetta solo sul modello); il
// codice di prima scrive il «Programma» senza il cambio; la campanella ha i due tipi nuovi; il ritorno indietro revoca solo le
// richieste vive con la sola misura, poi toglie la campanella; tutto se ne va con lo use case e con il workspace.
//
// - Con scripts/use-case-test/run-db-tests.mjs (HUB_TEST_ISOLATED=true, database hub_<id> su 127.0.0.1).
//   Dati sintetici, creati e cancellati qui.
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

type Row = Record<string, unknown>;
let q: (text: string, params?: unknown[]) => Promise<Row[]>;
let ddl: typeof import("./use-case-hub-valore-ddl.ts");
let ensure: typeof import("./ensure-schema.ts");

const migration = readFileSync(new URL("../../../drizzle/0046_valore_e_ricette.sql", import.meta.url), "utf8");
const suffix = randomBytes(3).toString("hex");
const ids = { org: randomUUID(), ws: randomUUID(), other: randomUUID(), useCase: randomUUID(), useCase2: randomUUID(), user: randomUUID() };
const HASH = (c: string) => c.repeat(64);

async function schemaSnapshot(): Promise<string> {
  const tables = [...ddl.VALORE_TABLES, "program_settings"];
  const list = tables.map((t) => `'${t}'`).join(", ");
  const columns = await q(
    `SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name IN (${list}) ORDER BY table_name, ordinal_position`,
  );
  const constraints = await q(
    `SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint
     WHERE conrelid IN (${[...tables, "use_case_notifications"].map((t) => `'public.${t}'::regclass`).join(", ")}) ORDER BY 1, 2`,
  );
  const indexes = await q(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename IN (${list}) ORDER BY 1`);
  return JSON.stringify({ columns, constraints, indexes });
}

async function probe(): Promise<boolean> {
  return (await q(`SELECT ${ddl.VALORE_PROBE_SQL} AS ok`))[0]?.ok === true;
}

async function rejects(sqlText: string, params: unknown[], constraint: string) {
  await assert.rejects(q(sqlText, params), (error: unknown) => {
    const text = String((error as { message?: unknown })?.message ?? error);
    assert.ok(text.includes(constraint), `atteso ${constraint}, ricevuto: ${text}`);
    return true;
  });
}

before(async () => {
  if (!enabled) return;
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(url!);
  q = (text, params = []) => sql.query(text, params) as Promise<Row[]>;
  ensure = await import("./ensure-schema.ts");
  await ensure.ensureDbSchema();
  ddl = await import("./use-case-hub-valore-ddl.ts");
  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova 0046', $2)`, [ids.org, `org-0046-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $3, 'Workspace di prova 0046'), ($2, $3, 'Altro workspace 0046')`, [ids.ws, ids.other, ids.org]);
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $3, 'Scheda di prova 0046', 'XX-0046'), ($2, $3, 'Altra scheda 0046', 'XX-0048')`, [ids.useCase, ids.useCase2, ids.ws]);
  await q(`INSERT INTO users (id, email, name) VALUES ($1, $2, 'Persona di prova 0046')`, [ids.user, `prova-0046-${suffix}@example.test`]);
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM factory_improvements WHERE workspace_id IS NULL AND repo = $1`, [`Prova-0046/modello-${suffix}`]);
  await q(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [[ids.ws, ids.other]]);
  await q(`DELETE FROM organizations WHERE id = $1`, [ids.org]);
  await q(`DELETE FROM users WHERE id = $1`, [ids.user]);
});

test("lo schema della 0046 c'è; il file due volte e il self-heal due volte non cambiano niente", opts, async () => {
  const [row] = await q(`SELECT current_database() AS db`);
  assert.equal(row.db, process.env.UC_TEST_PG_DB);
  assert.equal(await probe(), true);
  const first = await schemaSnapshot();
  await q(migration);
  await q(migration);
  assert.equal(await schemaSnapshot(), first, "il file due volte");
  await ensure.runValoreDdl();
  await ensure.runValoreDdl();
  assert.equal(await schemaSnapshot(), first, "il self-heal due volte");
  // La campanella: i due tipi nuovi, e quelli di prima restano (mai restringere).
  const [check] = await q(`SELECT pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint WHERE conname = 'use_case_notifications_kind_check'`);
  for (const kind of [...ddl.VALORE_NOTICE_KINDS, "risposte", "pronto", "contesto_nuovo", "allarme", "prova_finita"]) assert.ok(String(check.def).includes(`'${kind}'`), kind);
  assert.equal(check.convalidated, true);
});

test("su un database senza la 0046 la sonda è falsa, il DDL la rende vera (in una transazione annullata); senza la 0045 si ferma", opts, async () => {
  const marker = `prova-0046-annullata-${suffix}`;
  const text = [
    `DROP TABLE factory_improvements, use_case_value_measures CASCADE;`,
    `ALTER TABLE program_settings DROP CONSTRAINT program_settings_usd_eur_rate_check;`,
    `ALTER TABLE program_settings DROP COLUMN usd_eur_rate;`,
    `DO $$ BEGIN IF ${ddl.VALORE_PROBE_SQL} THEN RAISE EXCEPTION 'sonda ancora vera'; END IF; END $$;`,
    ...ddl.VALORE_DDL,
    `DO $$ BEGIN IF NOT ${ddl.VALORE_PROBE_SQL} THEN RAISE EXCEPTION 'sonda ancora falsa'; END IF; END $$;`,
    `DO $$ BEGIN RAISE EXCEPTION '${marker}'; END $$;`,
  ].join("\n");
  await assert.rejects(q(text), (error: unknown) => String((error as { message?: unknown })?.message ?? error).includes(marker));
  assert.equal(await probe(), true, "annullata: tutto come prima");
  // Senza la 0045 (le sintesi delle esecuzioni) la 0046 si ferma con il suo messaggio, prima di creare qualcosa.
  const missing = [`ALTER TABLE use_case_agent_runs RENAME TO use_case_agent_runs_x;`, ...ddl.VALORE_DDL].join("\n");
  await assert.rejects(q(missing), (error: unknown) => String((error as { message?: unknown })?.message ?? error).includes(ddl.MISSING_FOR_VALORE_MESSAGE));
  assert.equal(await probe(), true);
  assert.equal((await q(`SELECT to_regclass('public.use_case_agent_runs') IS NOT NULL AS ok`))[0].ok, true, "il rinomina è stato annullato");
});

test("(B6b) una riga per PR su lower(repo); un database con gli indici di prova (su `repo`): sonda falsa, il DDL la rende vera (annullata)", opts, async () => {
  const defs = await q(
    `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'factory_improvements' AND indexdef LIKE 'CREATE UNIQUE INDEX%' AND indexname <> 'factory_improvements_pkey' ORDER BY 1`,
  );
  assert.deepEqual(
    defs.map((d) => [d.indexname, /\(workspace_id, lower\(\(repo\)::text\), number\) WHERE \(workspace_id IS NOT NULL\)|\(lower\(\(repo\)::text\), number\) WHERE \(workspace_id IS NULL\)/.test(String(d.indexdef))]),
    [
      ["factory_improvements_client_pr_unique", true],
      ["factory_improvements_model_pr_unique", true],
    ],
  );
  // Gli indici della 0046 di prova, mai uscita: su `repo`, con i nomi di prima. La sonda non li prende per quelli giusti.
  const marker = `prova-0046-indici-${suffix}`;
  const text = [
    `DROP INDEX factory_improvements_client_pr_unique, factory_improvements_model_pr_unique;`,
    `CREATE UNIQUE INDEX factory_improvements_client_unique ON factory_improvements (workspace_id, repo, number) WHERE workspace_id IS NOT NULL;`,
    `CREATE UNIQUE INDEX factory_improvements_model_unique ON factory_improvements (repo, number) WHERE workspace_id IS NULL;`,
    `DO $$ BEGIN IF ${ddl.VALORE_PROBE_SQL} THEN RAISE EXCEPTION 'sonda vera con gli indici su repo'; END IF; END $$;`,
    ...ddl.VALORE_DDL,
    `DO $$ BEGIN IF NOT ${ddl.VALORE_PROBE_SQL} THEN RAISE EXCEPTION 'sonda ancora falsa'; END IF; END $$;`,
    `DO $$ BEGIN RAISE EXCEPTION '${marker}'; END $$;`,
  ].join("\n");
  await assert.rejects(q(text), (error: unknown) => String((error as { message?: unknown })?.message ?? error).includes(marker));
  assert.equal(await probe(), true, "annullata: tutto come prima");
});

test("un self-heal della 0046 che fallisce non ferma l'app; da un'anteprima non parte", opts, async () => {
  // Un'istanza nuova del modulo per ogni prova: quella di `before()` ha già fatto il suo giro e non lo rifà.
  const fresh = async (tag: string) => (await import(new URL(`./ensure-schema.ts?valore=${tag}-${suffix}`, import.meta.url).href)) as typeof import("./ensure-schema.ts");
  const errors: string[] = [];
  const original = console.error;
  const env = process.env.VERCEL_ENV;
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
  try {
    await q(`DROP INDEX use_case_value_measures_request_idx`);
    assert.equal(await probe(), false);
    process.env.VERCEL_ENV = "preview";
    await (await fresh("anteprima")).ensureDbSchema();
    assert.equal(await probe(), false, "da un'anteprima la 0046 non parte");
    delete process.env.VERCEL_ENV;
    // Il self-heal non riesce (la colonna dell'indice ha un altro nome): l'errore resta nel log, l'app va avanti.
    await q(`ALTER TABLE use_case_value_measures RENAME COLUMN request_id TO request_id_prova`);
    await (await fresh("guasto")).ensureDbSchema();
    assert.equal(await probe(), false);
    assert.ok(errors.some((line) => line.includes("0046 self-heal failed")), "l'errore nel log");
  } finally {
    console.error = original;
    if (env === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = env;
    const [renamed] = await q(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'use_case_value_measures' AND column_name = 'request_id_prova'`);
    if (renamed.n === 1) await q(`ALTER TABLE use_case_value_measures RENAME COLUMN request_id_prova TO request_id`);
  }
  await ensure.runValoreDdl();
  assert.equal(await probe(), true, "il giro dopo la rimette a posto");
});

test("la misura del mese: una per use case, mese e beneficio; le forme «ore» ed «euro»; la risposta con il suo istante; il valore di un mese confermato", opts, async () => {
  const MEASURE = `INSERT INTO use_case_value_measures (workspace_id, use_case_id, month, benefit_key, kind`;
  await rejects(`${MEASURE}) VALUES ($1, $2, '2027-3', 'preparare_risposta', 'ore')`, [ids.ws, ids.useCase], "use_case_value_measures_month_check");
  await rejects(`${MEASURE}) VALUES ($1, $2, '2027-13', 'preparare_risposta', 'ore')`, [ids.ws, ids.useCase], "use_case_value_measures_month_check");
  await rejects(`${MEASURE}) VALUES ($1, $2, '2027-03', '-risposta', 'ore')`, [ids.ws, ids.useCase], "use_case_value_measures_benefit_check");
  // I qualitativi non si misurano: solo «ore» ed «euro» (la colonna è lunga 4).
  await rejects(`${MEASURE}) VALUES ($1, $2, '2027-03', 'qualita', 'ora')`, [ids.ws, ids.useCase], "use_case_value_measures_kind_check");
  await rejects(`${MEASURE}, status) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore', 'chiusa')`, [ids.ws, ids.useCase], "use_case_value_measures_status_check");
  // Le forme: un beneficio «euro» non ha né lavoro né minuti; uno «ore» non ha la cifra in euro.
  await rejects(`${MEASURE}, work_alone) VALUES ($1, $2, '2027-03', 'ricavi', 'euro', 10)`, [ids.ws, ids.useCase], "use_case_value_measures_shape_check");
  await rejects(`${MEASURE}, answer_eur, status, answered_at, value_eur) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore', 10, 'confermata', now(), 10)`, [ids.ws, ids.useCase], "use_case_value_measures_shape_check");
  await rejects(`${MEASURE}, minutes_before_on) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore', '2027-01-12')`, [ids.ws, ids.useCase], "use_case_value_measures_before_on_check");
  // La risposta: solo con il suo istante; le cifre del referente solo con «Sì» o con i numeri corretti.
  await rejects(`${MEASURE}, status) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore', 'non_so')`, [ids.ws, ids.useCase], "use_case_value_measures_answered_check");
  await rejects(`${MEASURE}, answered_at) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore', now())`, [ids.ws, ids.useCase], "use_case_value_measures_answered_check");
  await rejects(`${MEASURE}, answer_work) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore', 3000)`, [ids.ws, ids.useCase], "use_case_value_measures_answers_check");
  await rejects(`${MEASURE}, status, answered_at, value_eur) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore', 'corretta', now(), 100)`, [ids.ws, ids.useCase], "use_case_value_measures_corrected_check");
  await rejects(`${MEASURE}, status, answered_at) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore', 'confermata', now())`, [ids.ws, ids.useCase], "use_case_value_measures_confirmed_check");
  await rejects(`${MEASURE}, status, answered_at, value_eur) VALUES ($1, $2, '2027-03', 'ricavi', 'euro', 'confermata', now(), 500)`, [ids.ws, ids.useCase], "use_case_value_measures_confirmed_check");
  await rejects(`${MEASURE}, work_checked) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore', 100000001)`, [ids.ws, ids.useCase], "use_case_value_measures_work_checked_check");
  // La misura di marzo come la prepara B2 (§4.3, «La misura di marzo»): 3.100 richieste controllate, 42 minuti prima, 6 adesso.
  const [proposed] = await q(
    `${MEASURE}, work_alone, work_checked, minutes_before, minutes_before_on, minutes_now, hourly_cost_eur, value_eur)
     VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore', 0, 3100, 42, '2027-01-12', 6, 35, 65100) RETURNING id, status, answered_at, request_id`,
    [ids.ws, ids.useCase],
  );
  assert.deepEqual({ status: proposed.status, answered_at: proposed.answered_at, request_id: proposed.request_id }, { status: "proposta", answered_at: null, request_id: null });
  await rejects(`${MEASURE}) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore')`, [ids.ws, ids.useCase], "use_case_value_measures_unique");
  // Lo stesso mese e beneficio in un altro use case va; un altro beneficio nello stesso mese anche.
  await q(`${MEASURE}) VALUES ($1, $2, '2027-03', 'preparare_risposta', 'ore')`, [ids.ws, ids.useCase2]);
  await q(`${MEASURE}) VALUES ($1, $2, '2027-03', 'ricavi', 'euro')`, [ids.ws, ids.useCase]);
  // «Sì»: confermata, con il suo istante e il valore; «Di meno»: corretta, con il numero giusto; «euro»: la cifra.
  await q(`UPDATE use_case_value_measures SET status = 'confermata', answered_at = now() WHERE id = $1`, [proposed.id]);
  await q(`UPDATE use_case_value_measures SET status = 'corretta', answered_at = now(), answer_work = 2800, value_eur = 58800 WHERE id = $1`, [proposed.id]);
  await q(`UPDATE use_case_value_measures SET status = 'confermata', answered_at = now(), answer_eur = 1200, value_eur = 1200 WHERE use_case_id = $1 AND benefit_key = 'ricavi'`, [ids.useCase]);
  await q(`UPDATE use_case_value_measures SET status = 'non_so', answered_at = now() WHERE use_case_id = $1`, [ids.useCase2]);
  // «Chiedi di nuovo»: torna proposta, senza risposta e senza le cifre del referente.
  await q(`UPDATE use_case_value_measures SET status = 'proposta', answered_at = NULL WHERE use_case_id = $1`, [ids.useCase2]);
  const rows = await q(`SELECT benefit_key, status, value_eur::float8 AS value FROM use_case_value_measures WHERE use_case_id = $1 ORDER BY benefit_key`, [ids.useCase]);
  assert.deepEqual(rows, [
    { benefit_key: "preparare_risposta", status: "corretta", value: 58800 },
    { benefit_key: "ricavi", status: "confermata", value: 1200 },
  ]);
  // Una richiesta cancellata lascia la misura senza richiesta (ON DELETE SET NULL).
  const [request] = await q(
    `INSERT INTO use_case_referent_requests (workspace_id, use_case_id, contact_id, requester_name, expires_at) VALUES ($1, $2, $3, 'Il team di prova', now() + interval '14 days') RETURNING id`,
    [ids.ws, ids.useCase, randomUUID()],
  );
  await q(`UPDATE use_case_value_measures SET request_id = $2, asked_at = now() WHERE id = $1`, [proposed.id, request.id]);
  await q(`DELETE FROM use_case_referent_requests WHERE id = $1`, [request.id]);
  const [kept] = await q(`SELECT request_id, asked_at IS NOT NULL AS asked FROM use_case_value_measures WHERE id = $1`, [proposed.id]);
  assert.deepEqual(kept, { request_id: null, asked: true });
  // Lo use case cancellato porta via le sue misure.
  await q(`DELETE FROM use_cases WHERE id = $1`, [ids.useCase2]);
  assert.equal((await q(`SELECT count(*)::int AS n FROM use_case_value_measures WHERE use_case_id = $1`, [ids.useCase2]))[0].n, 0);
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, 'Altra scheda 0046', 'XX-0048')`, [ids.useCase2, ids.ws]);
  await q(`DELETE FROM use_case_value_measures WHERE use_case_id = $1`, [ids.useCase]);
});

test("le proposte: dove toccano, la ricetta solo sul modello, unita con la sua data; una riga per PR, per workspace e per il modello", opts, async () => {
  const MODEL_REPO = `Prova-0046/modello-${suffix}`;
  const FAMILY_REPO = `Prova-0046/famiglia-${suffix}`;
  const P = `INSERT INTO factory_improvements (kind, scope, workspace_id, use_case_id, repo, number, recipe_key, opened_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now())`;
  await rejects(P, ["miglioramento", "modello", ids.ws, null, MODEL_REPO, 41, null], "factory_improvements_where_check");
  await rejects(P, ["miglioramento", "caso", ids.ws, null, FAMILY_REPO, 7, null], "factory_improvements_where_check");
  await rejects(P, ["miglioramento", "famiglia", ids.ws, ids.useCase, FAMILY_REPO, 7, null], "factory_improvements_where_check");
  await rejects(P, ["ricetta", "famiglia", ids.ws, null, FAMILY_REPO, 8, "cerca-e-scrivi"], "factory_improvements_recipe_check");
  await rejects(P, ["ricetta", "modello", null, null, MODEL_REPO, 43, null], "factory_improvements_recipe_check");
  await rejects(P, ["miglioramento", "modello", null, null, MODEL_REPO, 41, "rispondi"], "factory_improvements_recipe_check");
  await rejects(P, ["miglioramento", "modello", null, null, "non un repository", 41, null], "factory_improvements_repo_check");
  await rejects(P, ["idea", "modello", null, null, MODEL_REPO, 41, null], "factory_improvements_kind_check");
  await rejects(P, ["miglioramento", "modello", null, null, MODEL_REPO, 0, null], "factory_improvements_number_check");
  await q(P, ["miglioramento", "modello", null, null, MODEL_REPO, 41, null]);
  await q(P, ["ricetta", "modello", null, null, MODEL_REPO, 43, "cerca-e-scrivi"]);
  await q(P, ["miglioramento", "caso", ids.ws, ids.useCase, FAMILY_REPO, 7, null]);
  await q(P, ["miglioramento", "famiglia", ids.ws, null, FAMILY_REPO, 9, null]);
  // Una riga per PR: nel workspace, e per il modello; lo stesso numero di un altro workspace va.
  await rejects(P, ["miglioramento", "modello", null, null, MODEL_REPO, 41, null], "factory_improvements_model_pr_unique");
  await rejects(P, ["miglioramento", "famiglia", ids.ws, null, FAMILY_REPO, 7, null], "factory_improvements_client_pr_unique");
  // (B6b) Lo stesso repository con altre maiuscole è la stessa PR, come la cercano le letture e `ON CONFLICT`.
  await rejects(P, ["miglioramento", "modello", null, null, MODEL_REPO.toLowerCase(), 41, null], "factory_improvements_model_pr_unique");
  await rejects(P, ["miglioramento", "famiglia", ids.ws, null, FAMILY_REPO.toUpperCase(), 7, null], "factory_improvements_client_pr_unique");
  await q(P, ["miglioramento", "famiglia", ids.other, null, FAMILY_REPO, 7, null]);
  // Unita solo con la sua data; chiusa senza.
  await rejects(`UPDATE factory_improvements SET state = 'unita' WHERE workspace_id = $1 AND number = 9`, [ids.ws], "factory_improvements_merged_check");
  await q(`UPDATE factory_improvements SET state = 'unita', merged_at = now(), closed_at = now() WHERE workspace_id = $1 AND number = 9`, [ids.ws]);
  await q(`UPDATE factory_improvements SET state = 'chiusa', closed_at = now() WHERE workspace_id IS NULL AND repo = $1 AND number = 43`, [MODEL_REPO]);
  const [defaults] = await q(`SELECT kind, state, draft, reminded_at FROM factory_improvements WHERE workspace_id IS NULL AND repo = $1 AND number = 41`, [MODEL_REPO]);
  assert.deepEqual(defaults, { kind: "miglioramento", state: "aperta", draft: false, reminded_at: null });
  // Lo use case cancellato porta via la proposta del caso, non quella della famiglia; il workspace le altre; il modello resta.
  await q(`DELETE FROM use_cases WHERE id = $1`, [ids.useCase]);
  assert.deepEqual(
    (await q(`SELECT scope, number FROM factory_improvements WHERE workspace_id = $1 ORDER BY number`, [ids.ws])).map((r) => `${r.scope}#${r.number}`),
    ["famiglia#9"],
  );
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, 'Scheda di prova 0046', 'XX-0046')`, [ids.useCase, ids.ws]);
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.other]);
  assert.equal((await q(`SELECT count(*)::int AS n FROM factory_improvements WHERE workspace_id = $1`, [ids.other]))[0].n, 0);
  assert.equal((await q(`SELECT count(*)::int AS n FROM factory_improvements WHERE workspace_id IS NULL AND repo = $1`, [MODEL_REPO]))[0].n, 2);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Altro workspace 0046')`, [ids.other, ids.org]);
});

test("il cambio nel «Programma»: il codice di prima scrive le impostazioni senza; solo un cambio vero", opts, async () => {
  // Le colonne di prima della 0046, come le scrive `upsertSettings` del codice di prima.
  const [settings] = await q(`INSERT INTO program_settings (workspace_id, employees, employees_source) VALUES ($1, 120, 'manuale') RETURNING usd_eur_rate`, [ids.ws]);
  assert.deepEqual(settings, { usd_eur_rate: null }, "il codice di prima non scrive il cambio: vale quello predefinito");
  await rejects(`UPDATE program_settings SET usd_eur_rate = 0 WHERE workspace_id = $1`, [ids.ws], "program_settings_usd_eur_rate_check");
  await rejects(`UPDATE program_settings SET usd_eur_rate = 10.5 WHERE workspace_id = $1`, [ids.ws], "program_settings_usd_eur_rate_check");
  await q(`UPDATE program_settings SET usd_eur_rate = 0.923456 WHERE workspace_id = $1`, [ids.ws]);
  assert.equal((await q(`SELECT usd_eur_rate::float8 AS r FROM program_settings WHERE workspace_id = $1`, [ids.ws]))[0].r, 0.923456);
  await q(`DELETE FROM program_settings WHERE workspace_id = $1`, [ids.ws]);
});

test("il ritorno indietro: si revocano solo le richieste vive con la sola misura (link, coda, promemoria, misure); poi la campanella", opts, async () => {
  const contacts = { only: randomUUID(), questions: randomUUID(), check: randomUUID() };
  const REQUEST = `INSERT INTO use_case_referent_requests (workspace_id, use_case_id, contact_id, requester_name, expires_at) VALUES ($1, $2, $3, 'Il team di prova', now() + interval '14 days') RETURNING id, version`;
  const [only] = await q(REQUEST, [ids.ws, ids.useCase, contacts.only]);
  const [withQuestions] = await q(REQUEST, [ids.ws, ids.useCase, contacts.questions]);
  const [withCheck] = await q(REQUEST, [ids.ws, ids.useCase, contacts.check]);
  // Le misure del mese: una per richiesta.
  const MEASURE = `INSERT INTO use_case_value_measures (workspace_id, use_case_id, month, benefit_key, kind, request_id, asked_at) VALUES ($1, $2, '2027-03', $3, 'ore', $4, now())`;
  await q(MEASURE, [ids.ws, ids.useCase, "preparare_risposta", only.id]);
  await q(MEASURE, [ids.ws, ids.useCase, "controllare_risposta", withQuestions.id]);
  await q(MEASURE, [ids.ws, ids.useCase, "archiviare", withCheck.id]);
  // La seconda ha una domanda, la terza la conferma del referente: restano vive.
  const need = randomUUID();
  await q(`INSERT INTO use_case_needs (id, workspace_id, type, title, status) VALUES ($1, $2, 'requisito', 'Come arrivano le richieste', 'chiesta')`, [need, ids.ws]);
  await q(`INSERT INTO use_case_referent_request_items (request_id, need_id, workspace_id, position, question) VALUES ($1, $2, $3, 1, 'Come arrivano le richieste')`, [withQuestions.id, need, ids.ws]);
  await q(`INSERT INTO use_case_referent_checks (request_id, workspace_id, use_case_id) VALUES ($1, $2, $3)`, [withCheck.id, ids.ws, ids.useCase]);
  // Della prima: il link, l'e-mail della richiesta in coda e un promemoria con una voce sola (la sua).
  await q(
    `INSERT INTO use_case_referent_tokens (request_id, workspace_id, token_hash, recipient_hash, issued_for, expires_at) VALUES ($1, $2, $3, $4, 'richiesta', now() + interval '14 days')`,
    [only.id, ids.ws, HASH("a"), HASH("b")],
  );
  await q(`INSERT INTO use_case_referent_emails (workspace_id, contact_id, request_id, template, dedupe_key) VALUES ($1, $2, $3, 'richiesta', $4)`, [ids.ws, contacts.only, only.id, `ric:${only.id}:1`]);
  const [reminder] = await q(`INSERT INTO use_case_referent_emails (workspace_id, contact_id, request_id, template, dedupe_key) VALUES ($1, $2, NULL, 'promemoria', $3) RETURNING id`, [
    ids.ws,
    contacts.only,
    `pro:${contacts.only}:${suffix}`,
  ]);
  await q(`INSERT INTO use_case_referent_email_items (email_id, request_id, workspace_id, kind) VALUES ($1, $2, $3, 'primo')`, [reminder.id, only.id, ids.ws]);
  // Una e-mail della seconda in coda: resta.
  await q(`INSERT INTO use_case_referent_emails (workspace_id, contact_id, request_id, template, dedupe_key) VALUES ($1, $2, $3, 'richiesta', $4)`, [ids.ws, contacts.questions, withQuestions.id, `ric:${withQuestions.id}:1`]);
  // La campanella con un tipo nuovo, e un tipo fuori elenco rifiutato.
  await q(`INSERT INTO use_case_notifications (workspace_id, use_case_id, recipient_user_id, kind, rome_day) VALUES ($1, $2, $3, 'misura', current_date), ($1, $2, $3, 'miglioramento', current_date), ($1, $2, $3, 'risposte', current_date)`, [
    ids.ws,
    ids.useCase,
    ids.user,
  ]);
  await rejects(`INSERT INTO use_case_notifications (workspace_id, use_case_id, recipient_user_id, kind, rome_day) VALUES ($1, $2, $3, 'misurato', current_date)`, [ids.ws, ids.useCase, ids.user], "use_case_notifications_kind_check");

  await q(ddl.VALORE_ROLLBACK_REVOKE_SQL);
  const requests = await q(`SELECT id, status, revoked_reason, version FROM use_case_referent_requests WHERE id = ANY($1::uuid[])`, [[only.id, withQuestions.id, withCheck.id]]);
  const byId = new Map(requests.map((r) => [String(r.id), r]));
  assert.deepEqual(
    { status: byId.get(String(only.id))?.status, reason: byId.get(String(only.id))?.revoked_reason, version: byId.get(String(only.id))?.version },
    { status: "revocata", reason: "revisore", version: Number(only.version) + 1 },
  );
  assert.equal(byId.get(String(withQuestions.id))?.status, "inviata", "con le domande resta viva");
  assert.equal(byId.get(String(withCheck.id))?.status, "inviata", "con la conferma resta viva");
  assert.equal((await q(`SELECT revoked_at IS NOT NULL AS revoked FROM use_case_referent_tokens WHERE request_id = $1`, [only.id]))[0].revoked, true);
  assert.deepEqual(
    (await q(`SELECT template, status, cancel_reason FROM use_case_referent_emails WHERE contact_id = $1 ORDER BY template`, [contacts.only])).map((r) => `${r.template}:${r.status}:${r.cancel_reason}`),
    ["promemoria:annullata:nessuna_voce", "richiesta:annullata:revocata"],
  );
  assert.deepEqual((await q(`SELECT state, drop_reason FROM use_case_referent_email_items WHERE email_id = $1`, [reminder.id]))[0], { state: "tolta", drop_reason: "revocata" });
  assert.equal((await q(`SELECT status FROM use_case_referent_emails WHERE contact_id = $1`, [contacts.questions]))[0].status, "in_coda", "l'e-mail della richiesta con le domande resta");
  assert.deepEqual(
    (await q(`SELECT benefit_key, status FROM use_case_value_measures WHERE use_case_id = $1 ORDER BY benefit_key`, [ids.useCase])).map((r) => `${r.benefit_key}:${r.status}`),
    ["archiviare:proposta", "controllare_risposta:proposta", "preparare_risposta:senza_risposta"],
  );
  // Si può rilanciare: la seconda volta non trova niente.
  await q(ddl.VALORE_ROLLBACK_REVOKE_SQL);
  assert.equal((await q(`SELECT version FROM use_case_referent_requests WHERE id = $1`, [only.id]))[0].version, Number(only.version) + 1);
  // Poi la campanella: solo i due tipi nuovi.
  await q(ddl.VALORE_ROLLBACK_SWEEP_SQL);
  assert.deepEqual((await q(`SELECT kind FROM use_case_notifications WHERE use_case_id = $1`, [ids.useCase])).map((r) => r.kind), ["risposte"]);
});

test("(B6b, B2-2) il ritorno indietro: nelle richieste che restano vive le novità in coda non contano più la misura come una domanda", opts, async () => {
  // Il codice di prima manderebbe la voce «nuove» come «… ha aggiunto N domande»: restano le domande aggiunte e il filo.
  const contacts = { mixed: randomUUID(), only: randomUUID(), thread: randomUUID() };
  const REQUEST = `INSERT INTO use_case_referent_requests (workspace_id, use_case_id, contact_id, requester_name, expires_at, sent_at, last_email_at)
    VALUES ($1, $2, $3, 'Il team di prova', now() + interval '14 days', now() - interval '5 days', now() - interval '5 days') RETURNING id`;
  const [mixed] = await q(REQUEST, [ids.ws, ids.useCase2, contacts.mixed]);
  const [only] = await q(REQUEST, [ids.ws, ids.useCase2, contacts.only]);
  const [thread] = await q(REQUEST, [ids.ws, ids.useCase2, contacts.thread]);
  // Ogni richiesta ha una domanda della prima e-mail (prima dell'invio): non è una novità.
  const needs = { old: randomUUID(), fresh: randomUUID() };
  await q(`INSERT INTO use_case_needs (id, workspace_id, type, title, status) VALUES ($1, $3, 'requisito', 'Come arrivano gli ordini', 'chiesta'), ($2, $3, 'requisito', 'Quanti ordini al giorno', 'chiesta')`, [
    needs.old,
    needs.fresh,
    ids.ws,
  ]);
  for (const r of [mixed, only, thread]) {
    await q(`INSERT INTO use_case_referent_request_items (request_id, need_id, workspace_id, position, question, added_at) VALUES ($1, $2, $3, 1, 'Come arrivano gli ordini', now() - interval '6 days')`, [
      r.id,
      needs.old,
      ids.ws,
    ]);
  }
  // Le novità in coda, un promemoria per persona (nato adesso); poi la domanda nuova e la misura entrate nella richiesta.
  const email = async (contact: string, request: string, item: { newQuestions: number; clarifications: number }) => {
    const [e] = await q(`INSERT INTO use_case_referent_emails (workspace_id, contact_id, request_id, template, dedupe_key) VALUES ($1, $2, NULL, 'promemoria', $3) RETURNING id`, [
      ids.ws,
      contact,
      `pm:${request}:${suffix}`,
    ]);
    await q(`INSERT INTO use_case_referent_email_items (email_id, request_id, workspace_id, kind, new_questions, clarifications) VALUES ($1, $2, $3, 'nuove', $4, $5)`, [
      e.id,
      request,
      ids.ws,
      item.newQuestions,
      item.clarifications,
    ]);
    return String(e.id);
  };
  const emails = {
    mixed: await email(contacts.mixed, String(mixed.id), { newQuestions: 2, clarifications: 0 }),
    only: await email(contacts.only, String(only.id), { newQuestions: 1, clarifications: 0 }),
    thread: await email(contacts.thread, String(thread.id), { newQuestions: 2, clarifications: 1 }),
  };
  await q(`INSERT INTO use_case_referent_request_items (request_id, need_id, workspace_id, position, question) VALUES ($1, $2, $3, 2, 'Quanti ordini al giorno')`, [mixed.id, needs.fresh, ids.ws]);
  const MEASURE = `INSERT INTO use_case_value_measures (workspace_id, use_case_id, month, benefit_key, kind, request_id, asked_at) VALUES ($1, $2, '2027-04', $3, 'ore', $4, now())`;
  await q(MEASURE, [ids.ws, ids.useCase2, "ordini_misti", mixed.id]);
  await q(MEASURE, [ids.ws, ids.useCase2, "ordini_soli", only.id]);
  await q(MEASURE, [ids.ws, ids.useCase2, "ordini_filo", thread.id]);
  const items = async () =>
    (await q(`SELECT it.request_id, it.state, it.drop_reason, it.new_questions, e.status, e.cancel_reason FROM use_case_referent_email_items it JOIN use_case_referent_emails e ON e.id = it.email_id
      WHERE it.email_id = ANY($1::uuid[]) ORDER BY it.new_questions DESC, it.request_id`, [Object.values(emails)])).map((r) => ({
      request: r.request_id === mixed.id ? "mixed" : r.request_id === only.id ? "only" : "thread",
      item: `${r.state}:${r.drop_reason}:${r.new_questions}`,
      email: `${r.status}:${r.cancel_reason}`,
    }));
  await q(ddl.VALORE_ROLLBACK_REVOKE_SQL);
  const done = await items();
  assert.deepEqual(
    Object.fromEntries(done.map((r) => [r.request, [r.item, r.email]])),
    {
      // La domanda nuova resta, la misura no.
      mixed: ["in_coda:null:1", "in_coda:null"],
      // Solo la misura: la voce si toglie, e il promemoria rimasto senza voci si annulla.
      only: ["tolta:solo_misura:1", "annullata:nessuna_voce"],
      // Il chiarimento resta, la misura no.
      thread: ["in_coda:null:1", "in_coda:null"],
    },
  );
  // Le richieste restano vive, le misure restano da rispondere (dopo il ritorno in avanti).
  assert.deepEqual((await q(`SELECT DISTINCT status FROM use_case_referent_requests WHERE id = ANY($1::uuid[])`, [[mixed.id, only.id, thread.id]])).map((r) => r.status), ["inviata"]);
  assert.deepEqual((await q(`SELECT DISTINCT status FROM use_case_value_measures WHERE request_id = ANY($1::uuid[])`, [[mixed.id, only.id, thread.id]])).map((r) => r.status), ["proposta"]);
  // Si può rilanciare: la seconda volta non cambia niente.
  await q(ddl.VALORE_ROLLBACK_REVOKE_SQL);
  assert.deepEqual(await items(), done);
});
