// I dati finti della 8.3b «Valore e ricette» su un database di prova dell'hub (B1; il contratto in
// docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §4): le misure del mese, le sintesi delle esecuzioni dei mesi, la ricetta e la
// stima dei progetti, le PR delle proposte e il cambio del «Programma», perché le pagine di B3 e B4 (e di B2 e B5) abbiano
// qualcosa da mostrare prima dei dati veri; poi (B6) i fatti dell'Agent Factory: il repository di famiglia di XX-0049, le
// firme del G3 e le modifiche unite con le sessioni, così il pannello «Ricette» ha le quattro misure e la coda dice «6,
// approvate 4». Gli statement sono quelli di src/lib/use-cases/valore/fixtures-sql.ts (`valueFixtureStatements`, poi
// `factoryFixtureStatements`; provati da src/lib/use-cases/valore/fixtures.integration.test.ts), con i mesi spostati verso oggi.
//
// Da una worktree con la 0046, senza file .env, sul cluster dell'hub (127.0.0.1:55479), solo su un database hub_<id>:
//
//   E=<harness>/deploy/e.sh   # il wrapper che toglie gli URL dei database e le chiavi
//   $E env UC_TEST_PG_PORT=55479 UC_TEST_PG_DB=hub_<id> node --no-warnings scripts/use-case-test/seed-valore.mjs \
//     --workspace <uuid> --use-cases <uuid>,<uuid>,... [--apply]
//
// - `--use-cases`: da 1 a 6 use case del workspace, nell'ordine dei casi finti (XX-0049 al lavoro con la ricetta
//   «rispondi» v2 e tre mesi confermati, XX-0012 con un beneficio in euro e il costo sopra la stima, XX-0013 senza referente,
//   XX-0014 senza risposta da due mesi, XX-0050 e XX-0052 con la ricetta). Quelli che mancano restano fuori.
// - Le firme del G3 vanno sui dossier che ci sono (XX-0049 e XX-0014, se hanno un dossier), già decise e senza persone,
//   senza cambiare lo stato del dossier: le pagine del dossier le mostrano firmate. Senza un dossier niente G3, e il pannello
//   non dice i giorni all'esercizio. Il repository di famiglia (Voltaen/esempio-famiglia) è registrato solo per XX-0049: per
//   chi gestisce le chiavi la famiglia senza CI può aggiungere «Collega la CI» in «Da fare per te».
// - Senza `--apply` dice solo che cosa scriverebbe. Con `--apply` scrive tutto in una transazione. Si può rilanciare: salta
//   quello che c'è già (misure, sintesi e PR per chiave); progetti e cambio tornano ai valori finti.
// - Le PR finte del repository modello non hanno workspace: valgono per tutto il database di prova.
// - Mai la campanella, mai un'e-mail, mai un'altra macchina. Il database deve avere la 0046 (avvia l'app una volta, o
//   applica drizzle/0046_valore_e_ricette.sql a mano su quel database).
import { createRequire } from "node:module";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { UC_TEST_DATABASE_URL, UC_TEST_DB, UC_TEST_PORT } from "../uc-test/config.mjs";

// 55439 Learning, 55449 Casi d'uso, 55469 connector: mai lì.
if ([55439, 55449, 55469].includes(UC_TEST_PORT)) throw new Error(`Port ${UC_TEST_PORT} is not the hub's cluster: set UC_TEST_PG_PORT (the hub uses 55479)`);
if (!/^hub_[a-z0-9][a-z0-9_]{0,39}$/.test(UC_TEST_DB)) throw new Error(`UC_TEST_PG_DB must be a hub test database hub_<id>, not «${UC_TEST_DB}»`);
if (readdirSync(process.cwd()).some((name) => /^\.env($|\.)/.test(name))) throw new Error("Run it in a checkout without .env files");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const args = process.argv.slice(2);
const value = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const known = new Set(["--workspace", "--use-cases", "--apply"]);
for (const a of args) if (a.startsWith("--") && !known.has(a)) throw new Error(`Unknown option ${a}`);
const workspaceId = value("--workspace") ?? "";
const useCaseIds = (value("--use-cases") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const apply = args.includes("--apply");
if (!UUID.test(workspaceId)) throw new Error("--workspace <uuid> is required");
if (useCaseIds.length < 1 || useCaseIds.length > 6 || !useCaseIds.every((id) => UUID.test(id))) throw new Error("--use-cases: from 1 to 6 uuids, comma separated");

// I moduli dell'app (TypeScript, `@/…`) con gli hook delle prove.
await import(pathToFileURL(resolve("scripts/use-case-test/test-hooks.mjs")).href);
const { factoryFixtureStatements, valueFixtureStatements } = await import(pathToFileURL(resolve("src/lib/use-cases/valore/fixtures-sql.ts")).href);
const { VALORE_PROBE_SQL } = await import(pathToFileURL(resolve("src/lib/db/use-case-hub-valore-ddl.ts")).href);
const { FIXTURE_CASES, FIXTURE_FAMILY_REPO } = await import(pathToFileURL(resolve("src/lib/use-cases/valore/fixtures.ts")).href);

const requireFromApp = createRequire(join(process.cwd(), "package.json"));
const { Client } = requireFromApp("pg");
const client = new Client({ connectionString: UC_TEST_DATABASE_URL });
await client.connect();
try {
  const probe = await client.query(`SELECT ${VALORE_PROBE_SQL} AS ok`);
  if (probe.rows[0]?.ok !== true) throw new Error(`${UC_TEST_DB} has no 0046: start the app once on it, or apply drizzle/0046_valore_e_ricette.sql by hand`);
  const found = await client.query(`SELECT id, code FROM use_cases WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, [workspaceId, useCaseIds]);
  if (found.rows.length !== useCaseIds.length) throw new Error("Every --use-cases id must be a use case of --workspace");
  const codeOf = new Map(found.rows.map((r) => [String(r.id).toLowerCase(), r.code ?? "senza codice"]));
  const target = { workspaceId, useCaseIds, now: new Date() };
  const statements = [...valueFixtureStatements(target), ...factoryFixtureStatements(target)];
  console.log(`${UC_TEST_DB}: ${statements.length} statements for workspace ${workspaceId}`);
  useCaseIds.forEach((id, i) => console.log(`  ${FIXTURE_CASES[i].code} (${FIXTURE_CASES[i].title}) → ${codeOf.get(id.toLowerCase())} ${id}`));
  if (!apply) {
    console.log("Dry run: nothing written. Add --apply to write.");
  } else {
    await client.query("BEGIN");
    try {
      for (const s of statements) await client.query(s.text, [...s.params]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    const counts = await client.query(
      `SELECT (SELECT count(*) FROM use_case_value_measures WHERE workspace_id = $1)::int AS misure,
              (SELECT count(*) FROM use_case_agent_runs WHERE workspace_id = $1 AND run_ref LIKE 'fx-%')::int AS sintesi,
              (SELECT count(*) FROM factory_improvements WHERE workspace_id = $1 OR workspace_id IS NULL)::int AS proposte,
              (SELECT count(*) FROM use_case_repos WHERE workspace_id = $1 AND repo = $2)::int AS famiglia,
              (SELECT count(*) FROM uc_gate_reviews g JOIN uc_cases c ON c.id = g.case_id WHERE c.workspace_id = $1 AND g.gate_key = 'G3' AND g.decision = 'approvato')::int AS g3,
              (SELECT count(*) FROM use_case_pull_requests WHERE workspace_id = $1 AND state = 'unita' AND branch LIKE 'fx-%')::int AS modifiche_unite,
              (SELECT count(*) FROM use_case_build_sessions WHERE workspace_id = $1 AND pr_url LIKE $3)::int AS sessioni`,
      [workspaceId, FIXTURE_FAMILY_REPO, `https://github.com/${FIXTURE_FAMILY_REPO}/pull/%`],
    );
    console.log("Written:", JSON.stringify(counts.rows[0]));
  }
} finally {
  await client.end();
}
