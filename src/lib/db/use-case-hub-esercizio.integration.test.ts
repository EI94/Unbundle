import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";

// Schema della 0046 sul database di prova dell'hub («Esercizio», rilascio 8.3a, RILASCIO-8.3-SPEC.md §4.2 «Migrazione»): il
// file due volte e il self-heal due volte non cambiano niente; la sonda falsa, poi vera (in una transazione annullata); un
// self-heal fallito non ferma l'app e da un'anteprima non parte; i vincoli tengono quello che promettono (un allarme aperto
// per caso, tipo e giudice; un esito per esecuzione; un giudizio per esecuzione e giudice; una richiesta alla volta; chi ha
// agito mai per Unbundle); il codice di prima scrive i progetti senza la ricetta; la campanella ha gli otto tipi nuovi e il
// ritorno indietro li toglie; tutto se ne va con lo use case.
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
let ddl: typeof import("./use-case-hub-esercizio-ddl.ts");
let ensure: typeof import("./ensure-schema.ts");

const migration = readFileSync(new URL("../../../drizzle/0046_esercizio.sql", import.meta.url), "utf8");
const suffix = randomBytes(3).toString("hex");
const ids = { org: randomUUID(), ws: randomUUID(), useCase: randomUUID(), other: randomUUID(), user: randomUUID() };
const HASH = (c: string) => c.repeat(64);

async function schemaSnapshot(): Promise<string> {
  const tables = [...ddl.ESERCIZIO_TABLES, "use_case_projects"];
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
  return (await q(`SELECT ${ddl.ESERCIZIO_PROBE_SQL} AS ok`))[0]?.ok === true;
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
  ddl = await import("./use-case-hub-esercizio-ddl.ts");
  await q(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'Organizzazione di prova 0046', $2)`, [ids.org, `org-0046-${suffix}`]);
  await q(`INSERT INTO workspaces (id, organization_id, name) VALUES ($1, $2, 'Workspace di prova 0046')`, [ids.ws, ids.org]);
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $3, 'Scheda di prova 0046', 'XX-0046'), ($2, $3, 'Altra scheda 0046', 'XX-0047')`, [ids.useCase, ids.other, ids.ws]);
  await q(`INSERT INTO users (id, email, name) VALUES ($1, $2, 'Persona di prova 0046')`, [ids.user, `prova-0046-${suffix}@example.test`]);
});

after(async () => {
  if (!enabled) return;
  await q(`DELETE FROM workspaces WHERE id = $1`, [ids.ws]);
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
  await ensure.runEsercizioDdl();
  await ensure.runEsercizioDdl();
  assert.equal(await schemaSnapshot(), first, "il self-heal due volte");
  // La campanella: gli otto tipi nuovi, e quelli di prima restano (mai restringere).
  const [check] = await q(`SELECT pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint WHERE conname = 'use_case_notifications_kind_check'`);
  for (const kind of [...ddl.ESERCIZIO_NOTICE_KINDS, "risposte", "pronto", "contesto_nuovo", "evals_in_calo"]) assert.ok(String(check.def).includes(`'${kind}'`), kind);
  assert.equal(check.convalidated, true);
});

test("su un database senza la 0046 la sonda è falsa, il DDL la rende vera (in una transazione annullata); senza la fabbrica si ferma", opts, async () => {
  const marker = `prova-0046-annullata-${suffix}`;
  const text = [
    `DROP TABLE use_case_judgments, use_case_alerts, use_case_agent_events, use_case_agent_runs, use_case_agent_settings, use_case_agent_state, use_case_agent_keys CASCADE;`,
    `ALTER TABLE use_case_projects DROP CONSTRAINT use_case_projects_recipe_check;`,
    `ALTER TABLE use_case_projects DROP COLUMN recipe_key, DROP COLUMN recipe_version, DROP COLUMN recipe_name, DROP COLUMN recipe_steps;`,
    `DO $$ BEGIN IF ${ddl.ESERCIZIO_PROBE_SQL} THEN RAISE EXCEPTION 'sonda ancora vera'; END IF; END $$;`,
    ...ddl.ESERCIZIO_DDL,
    `DO $$ BEGIN IF NOT ${ddl.ESERCIZIO_PROBE_SQL} THEN RAISE EXCEPTION 'sonda ancora falsa'; END IF; END $$;`,
    `DO $$ BEGIN RAISE EXCEPTION '${marker}'; END $$;`,
  ].join("\n");
  await assert.rejects(q(text), (error: unknown) => String((error as { message?: unknown })?.message ?? error).includes(marker));
  assert.equal(await probe(), true, "annullata: tutto come prima");
  // Senza la fabbrica (0030) la 0046 si ferma con il suo messaggio, prima di creare qualcosa.
  const missing = [`ALTER TABLE use_case_projects RENAME TO use_case_projects_x;`, ...ddl.ESERCIZIO_DDL].join("\n");
  await assert.rejects(q(missing), (error: unknown) => String((error as { message?: unknown })?.message ?? error).includes(ddl.MISSING_FACTORY_FOR_ESERCIZIO_MESSAGE));
  assert.equal(await probe(), true);
});

test("(revisione) un database con la prima stesura della 0046 (lo storico senza unread_by_agent): la sonda è falsa; il file e il self-heal aggiungono la colonna", opts, async () => {
  const column = async () =>
    (await q(`SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'use_case_agent_events' AND column_name = 'unread_by_agent'`))[0];
  const expected = { data_type: "boolean", is_nullable: "NO", column_default: "false" };
  assert.deepEqual(await column(), expected);
  // Una riga di prima resta, e prende il valore predefinito.
  const [kept] = await q(`INSERT INTO use_case_agent_events (workspace_id, use_case_id, kind, side, note) VALUES ($1, $2, 'fermato', 'unbundle', 'Prima stesura') RETURNING id`, [ids.ws, ids.useCase]);
  await q(`ALTER TABLE use_case_agent_events DROP COLUMN unread_by_agent`);
  assert.equal(await probe(), false, "senza la colonna la sonda non passa: «Non ancora disponibile», mai una scrittura che fallisce");
  await q(migration);
  assert.equal(await probe(), true, "il file la aggiunge");
  assert.deepEqual(await column(), expected);
  assert.equal((await q(`SELECT unread_by_agent FROM use_case_agent_events WHERE id = $1`, [kept.id]))[0].unread_by_agent, false);
  await q(`ALTER TABLE use_case_agent_events DROP COLUMN unread_by_agent`);
  assert.equal(await probe(), false);
  await ensure.runEsercizioDdl();
  assert.equal(await probe(), true, "il self-heal la aggiunge");
  assert.deepEqual(await column(), expected);
  await q(`DELETE FROM use_case_agent_events WHERE id = $1`, [kept.id]);
});

test("un self-heal della 0046 che fallisce non ferma l'app; da un'anteprima non parte", opts, async () => {
  // Un'istanza nuova del modulo per ogni prova: quella di `before()` ha già fatto il suo giro e non lo rifà.
  const fresh = async (tag: string) => (await import(new URL(`./ensure-schema.ts?esercizio=${tag}-${suffix}`, import.meta.url).href)) as typeof import("./ensure-schema.ts");
  const errors: string[] = [];
  const original = console.error;
  const env = process.env.VERCEL_ENV;
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
  try {
    await q(`DROP INDEX use_case_agent_runs_case_idx`);
    assert.equal(await probe(), false);
    process.env.VERCEL_ENV = "preview";
    await (await fresh("anteprima")).ensureDbSchema();
    assert.equal(await probe(), false, "da un'anteprima la 0046 non parte");
    delete process.env.VERCEL_ENV;
    // Il self-heal non riesce (la colonna dell'indice ha un altro nome): l'errore resta nel log, l'app va avanti.
    await q(`ALTER TABLE use_case_agent_runs RENAME COLUMN occurred_at TO occurred_at_prova`);
    await (await fresh("guasto")).ensureDbSchema();
    assert.equal(await probe(), false);
    assert.ok(errors.some((line) => line.includes("0046 self-heal failed")), "l'errore nel log");
  } finally {
    console.error = original;
    if (env === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = env;
    const [renamed] = await q(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'use_case_agent_runs' AND column_name = 'occurred_at_prova'`);
    if (renamed.n === 1) await q(`ALTER TABLE use_case_agent_runs RENAME COLUMN occurred_at_prova TO occurred_at`);
  }
  await ensure.runEsercizioDdl();
  assert.equal(await probe(), true, "il giro dopo la rimette a posto");
});

test("i vincoli: chiavi, stato, esecuzioni, storico, allarmi, giudizi; uno per caso dove deve; tutto se ne va con lo use case", opts, async () => {
  const KEY = `INSERT INTO use_case_agent_keys (workspace_id, use_case_id, token_hash, token_prefix, expires_at) VALUES ($1, $2, $3, $4, now() + interval '180 days')`;
  await rejects(KEY, [ids.ws, ids.useCase, "non-una-impronta", "ub_run_ab12"], "use_case_agent_keys_hash_check");
  await rejects(KEY, [ids.ws, ids.useCase, HASH("b"), "ub_ci_ab12"], "use_case_agent_keys_prefix_check");
  const [key] = await q(`${KEY} RETURNING id`, [ids.ws, ids.useCase, HASH("c"), "ub_run_ab12"]);
  await rejects(KEY, [ids.ws, ids.useCase, HASH("c"), "ub_run_cd34"], "use_case_agent_keys_hash_unique");
  await rejects(`UPDATE use_case_agent_keys SET revoked_at = now() WHERE id = $1`, [key.id], "use_case_agent_keys_revoked_check");
  await rejects(`UPDATE use_case_agent_keys SET revoked_at = now(), revoked_reason = 'persa' WHERE id = $1`, [key.id], "use_case_agent_keys_reason_check");
  await rejects(`UPDATE use_case_agent_keys SET revoked_by_user_id = $2 WHERE id = $1`, [key.id, ids.user], "use_case_agent_keys_revoked_by_check");
  // Lo stato: fermo con il lato e l'istante; una richiesta con il suo istante; i giudici accesi solo con il tetto.
  const STATE = `INSERT INTO use_case_agent_state (use_case_id, workspace_id`;
  await rejects(`${STATE}, active) VALUES ($1, $2, false)`, [ids.useCase, ids.ws], "use_case_agent_state_stopped_check");
  await rejects(`${STATE}, requested_step) VALUES ($1, $2, '1_propone')`, [ids.useCase, ids.ws], "use_case_agent_state_request_check");
  await rejects(`${STATE}, judges_on) VALUES ($1, $2, true)`, [ids.useCase, ids.ws], "use_case_agent_state_judges_check");
  await rejects(`${STATE}, step) VALUES ($1, $2, '5_tutto')`, [ids.useCase, ids.ws], "use_case_agent_state_step_check");
  await q(`${STATE}) VALUES ($1, $2)`, [ids.useCase, ids.ws]);
  await rejects(`${STATE}) VALUES ($1, $2)`, [ids.useCase, ids.ws], "use_case_agent_state_pkey");
  const [defaults] = await q(`SELECT active, step, version, judges_on, judges_sample::float8 AS sample FROM use_case_agent_state WHERE use_case_id = $1`, [ids.useCase]);
  assert.deepEqual(defaults, { active: true, step: "0_ombra", version: 1, judges_on: false, sample: 0.05 }, "acceso, in ombra, giudici spenti");
  // Le esecuzioni: un id una volta per caso (lo stesso id in un altro caso va); l'esito della persona con il suo istante.
  const RUN = `INSERT INTO use_case_agent_runs (workspace_id, use_case_id, run_ref, outcome, duration_ms, occurred_at, key_id) VALUES ($1, $2, $3, $4, 100, now(), $5)`;
  await q(RUN, [ids.ws, ids.useCase, "run_00000001", "fatto", key.id]);
  await rejects(RUN, [ids.ws, ids.useCase, "run_00000001", "fatto", null], "use_case_agent_runs_ref_unique");
  await q(RUN, [ids.ws, ids.other, "run_00000001", "fatto", null]);
  await q(RUN, [ids.ws, ids.useCase, null, "errore", null]);
  await q(RUN, [ids.ws, ids.useCase, null, "errore", null]);
  await rejects(RUN, [ids.ws, ids.useCase, "run_00000002", "bene", null], "use_case_agent_runs_outcome_check");
  await rejects(`UPDATE use_case_agent_runs SET human_outcome = 'accettata' WHERE run_ref = 'run_00000001' AND use_case_id = $1`, [ids.useCase], "use_case_agent_runs_human_at_check");
  await rejects(`UPDATE use_case_agent_runs SET arm = 'prova' WHERE run_ref = 'run_00000001' AND use_case_id = $1`, [ids.useCase], "use_case_agent_runs_trial_check");
  // Una chiave cancellata lascia le esecuzioni (ON DELETE SET NULL).
  await q(`DELETE FROM use_case_agent_keys WHERE id = $1`, [key.id]);
  assert.equal((await q(`SELECT key_id FROM use_case_agent_runs WHERE run_ref = 'run_00000001' AND use_case_id = $1`, [ids.useCase]))[0].key_id, null);
  // Lo storico: Unbundle da solo non ha una persona.
  await rejects(`INSERT INTO use_case_agent_events (workspace_id, use_case_id, kind, side, actor_user_id) VALUES ($1, $2, 'fermato', 'unbundle', $3)`, [ids.ws, ids.useCase, ids.user], "use_case_agent_events_actor_check");
  await rejects(`INSERT INTO use_case_agent_events (workspace_id, use_case_id, kind, side) VALUES ($1, $2, 'cancellato', 'team')`, [ids.ws, ids.useCase], "use_case_agent_events_kind_check");
  await q(`INSERT INTO use_case_agent_events (workspace_id, use_case_id, kind, side, actor_user_id) VALUES ($1, $2, 'fermato', 'cliente', $3)`, [ids.ws, ids.useCase, ids.user]);
  // Gli allarmi: uno aperto per caso, tipo e giudice; i giudici con il giudice; chiuso a mano con la nota.
  const ALERT = `INSERT INTO use_case_alerts (workspace_id, use_case_id, kind, severity, judge) VALUES ($1, $2, $3, $4, $5)`;
  const [alert] = await q(`${ALERT} RETURNING id`, [ids.ws, ids.useCase, "errori", "critico", null]);
  await rejects(ALERT, [ids.ws, ids.useCase, "errori", "da_guardare", null], "use_case_alerts_open_unique");
  await q(ALERT, [ids.ws, ids.useCase, "giudice", "da_guardare", "fonte_prezzo"]);
  await q(ALERT, [ids.ws, ids.useCase, "giudice", "da_guardare", "tono"]);
  await rejects(ALERT, [ids.ws, ids.useCase, "giudice", "da_guardare", "fonte_prezzo"], "use_case_alerts_open_unique");
  await rejects(ALERT, [ids.ws, ids.useCase, "giudice", "da_guardare", null], "use_case_alerts_judge_check");
  await rejects(ALERT, [ids.ws, ids.useCase, "costo", "da_guardare", "fonte_prezzo"], "use_case_alerts_judge_check");
  await rejects(`UPDATE use_case_alerts SET status = 'chiuso', closed_at = now(), closed_how = 'a_mano' WHERE id = $1`, [alert.id], "use_case_alerts_note_check");
  await q(`UPDATE use_case_alerts SET status = 'chiuso', closed_at = now(), closed_how = 'a_mano', close_note = 'Era il deploy' WHERE id = $1`, [alert.id]);
  await q(ALERT, [ids.ws, ids.useCase, "errori", "critico", null]);
  // I giudizi: uno per esecuzione e giudice; l'accordo con la sua fonte e il suo istante.
  const JUDGMENT = `INSERT INTO use_case_judgments (workspace_id, use_case_id, run_ref, judge, passed, model) VALUES ($1, $2, 'run_00000001', $3, true, 'anthropic/claude-haiku-5-5')`;
  await q(JUDGMENT, [ids.ws, ids.useCase, "fonte_prezzo"]);
  await rejects(JUDGMENT, [ids.ws, ids.useCase, "fonte_prezzo"], "use_case_judgments_run_judge_unique");
  await rejects(`UPDATE use_case_judgments SET agrees = true WHERE use_case_id = $1`, [ids.useCase], "use_case_judgments_agreement_check");
  // Le impostazioni: il commit intero e le tracce solo https.
  await rejects(`INSERT INTO use_case_agent_settings (use_case_id, workspace_id, commit_sha, source) VALUES ($1, $2, 'abc', 'ci')`, [ids.useCase, ids.ws], "use_case_agent_settings_commit_check");
  await rejects(`INSERT INTO use_case_agent_settings (use_case_id, workspace_id, commit_sha, source, trace_base) VALUES ($1, $2, $3, 'ci', 'http://x.test')`, [ids.useCase, ids.ws, "a".repeat(40)], "use_case_agent_settings_trace_check");
  await q(`INSERT INTO use_case_agent_settings (use_case_id, workspace_id, commit_sha, source) VALUES ($1, $2, $3, 'cli')`, [ids.useCase, ids.ws, "a".repeat(40)]);
  // Lo use case cancellato porta via tutto.
  await q(`DELETE FROM use_cases WHERE id = $1`, [ids.useCase]);
  for (const table of ddl.ESERCIZIO_TABLES) {
    assert.equal((await q(`SELECT count(*)::int AS n FROM ${table} WHERE use_case_id = $1`, [ids.useCase]))[0].n, 0, table);
  }
  await q(`INSERT INTO use_cases (id, workspace_id, title, code) VALUES ($1, $2, 'Scheda di prova 0046', 'XX-0046')`, [ids.useCase, ids.ws]);
});

test("la ricetta nel progetto: il codice di prima scrive senza; con la ricetta tutte e quattro insieme; la campanella e il ritorno indietro", opts, async () => {
  // Le colonne di prima della 0046, come le scrive `startProject` del codice di prima.
  const [project] = await q(`INSERT INTO use_case_projects (use_case_id, workspace_id, version) VALUES ($1, $2, 1) RETURNING recipe_key, recipe_version, recipe_name, recipe_steps`, [ids.useCase, ids.ws]);
  assert.deepEqual(project, { recipe_key: null, recipe_version: null, recipe_name: null, recipe_steps: null }, "il codice di prima non scrive la ricetta");
  await rejects(`UPDATE use_case_projects SET recipe_key = 'rispondi' WHERE use_case_id = $1`, [ids.useCase], "use_case_projects_recipe_check");
  await rejects(
    `UPDATE use_case_projects SET recipe_key = 'Rispondi!', recipe_version = 2, recipe_name = 'Rispondi', recipe_steps = '[]'::jsonb WHERE use_case_id = $1`,
    [ids.useCase],
    "use_case_projects_recipe_check",
  );
  await q(`UPDATE use_case_projects SET recipe_key = 'rispondi', recipe_version = 2, recipe_name = 'Rispondi', recipe_steps = '[{"titolo":"Leggi","fisso":true}]'::jsonb WHERE use_case_id = $1`, [ids.useCase]);
  // La campanella con un tipo nuovo, poi il ritorno indietro la toglie (e solo quei tipi).
  await q(`INSERT INTO use_case_notifications (workspace_id, use_case_id, recipient_user_id, kind, rome_day) VALUES ($1, $2, $3, 'agente_fermo', current_date), ($1, $2, $3, 'risposte', current_date)`, [
    ids.ws,
    ids.useCase,
    ids.user,
  ]);
  await rejects(`INSERT INTO use_case_notifications (workspace_id, use_case_id, recipient_user_id, kind, rome_day) VALUES ($1, $2, $3, 'agente_spento', current_date)`, [ids.ws, ids.useCase, ids.user], "use_case_notifications_kind_check");
  await q(ddl.ESERCIZIO_ROLLBACK_SWEEP_SQL);
  assert.deepEqual((await q(`SELECT kind FROM use_case_notifications WHERE use_case_id = $1`, [ids.useCase])).map((r) => r.kind), ["risposte"]);
});
