/**
 * `use-case-admin doctor` (docs/use-case/DESIGN.md §10.5 e §12.2): i controlli prima di
 * accendere l'area. Sola lettura: niente `--apply`, e ogni lettura in una transazione di sola
 * lettura. Verde (uscita 0) solo se passano tutti; altrimenti rosso (uscita 1), con il comando
 * che sistema ogni controllo. I doppioni contano con la stessa condizione della 0020. Controlli
 * in `src/lib/use-cases/admin/doctor.ts`.
 *
 * (0025) In più, solo da leggere (non cambiano verde o rosso): `migrazione0025` (la sonda della
 * 0025), e per workspace `avvisiCliente` (`USE_CASE_CLIENT_NOTICES` acceso per il workspace, con
 * «Chiedi al referente», come lo vede l'app con le stesse variabili) e `chiPuòAutorizzare` (c'è
 * almeno una persona del cliente che può dare l'«ok sui sub-responsabili»: sì o no, mai quante).
 * (0026) `migrazione0026`: la sonda della 0026 («Referente in un tocco»), solo da leggere come la 0025.
 * (0027) `migrazione0027`: la sonda della 0027 (le risposte del referente per beneficio), come la 0026.
 * (0028) `migrazione0028`: la sonda della 0028 («Il filo con il referente»), come la 0027.
 * (0029) `migrazione0029`: la sonda della 0029 («Programma»), come la 0028.
 * (0030) `migrazione0030`: la sonda della 0030 («Agent Factory»: progetto, decisioni, pacchetto), come la 0029.
 * (0031) `migrazione0031`: la sonda della 0031 («La CLI e l'MCP»), come la 0030.
 * (0032) `migrazione0032`: la sonda della 0032 («Lavoro in parallelo»: compiti e repository della fabbrica), come la 0031.
 * (0033) `migrazione0033`: la sonda della 0033 («GitHub»: eventi ricevuti e pull request dei casi), come la 0032.
 * (0034) `migrazione0034`: la sonda della 0034 («Proposte di compito»), come la 0033.
 * (0035) `migrazione0035`: la sonda della 0035 («Il team di Lateral Space per cliente»), come la 0034.
 * (0036) `migrazione0036`: la sonda della 0036 («Banco di prova ed evals»), come la 0035.
 * (0037) `migrazione0037`: la sonda della 0037 («Esterni al 100%»: chi costruisce da fuori Lateral Space), come la 0036.
 * (0038) `migrazione0038`: la sonda della 0038 («Contesto»: appunti, proposte, memoria, Granola, tesi del valore per workspace), come la 0037.
 * (0040) `migrazione0040`: la sonda della 0040 («File da compilare»: i file che il team allega alle esigenze per il referente), come la 0038.
 * (0041) `migrazione0041`: la sonda della 0041 («Contesto nel lavoro»: i tre CHECK di «Contesto» allargati, i legami con «Cosa serve», i fatti
 * da verificare, `contesto_nuovo` e `dalla_call` in campanella), come la 0040.
 * (0042) `migrazione0042`: la sonda della 0042 («Le evals dalla CI»: le chiavi della CI e la fonte delle evals), come la 0041.
 * (0043) `migrazione0043`: la sonda della 0043 («Solo questo use case»: il valore `esterno_caso` dell'enum dei ruoli e il caso
 * degli inviti), come la 0042.
 * (0044) `migrazione0044`: la sonda della 0044 (le email dell'AI Readiness: la scelta della persona e la coda), come la 0043.
 * (0045) `migrazione0045`: la sonda della 0045 (rilascio 8.3a «Esercizio»: la chiave dell'agente, lo stato, lo storico, le
 * impostazioni, le sintesi, gli allarmi, i giudizi, la ricetta nel progetto e gli otto tipi della campanella), come la 0044.
 * (0046) `migrazione0046`: la sonda della 0046 (rilascio 8.3b «Valore e ricette»: la misura del mese, le proposte di
 * miglioramento, il cambio da USD a euro del «Programma» e i due tipi della campanella), come la 0045.
 */
import { parseLsDomains } from "../../src/lib/uc/lateral-space.ts";
import { done, scopeQuery, stopped, type AdminCommand } from "../../src/lib/use-cases/admin/cli.ts";
import { evaluateDoctor, scoringVersionOf, type DoctorWorkspace } from "../../src/lib/use-cases/admin/doctor.ts";
import { DUPLICATE_CARDS_SQL } from "../../src/lib/use-cases/admin/dossier-dups.ts";
import { pendingOriginCount } from "../../src/lib/use-cases/admin/origin.ts";
import { SCHEMA_FACTS_SQL, schemaFactsFrom } from "../../src/lib/use-cases/admin/schema.ts";
import { readOriginCandidates } from "./origin.ts";
import { USE_CASE_ALERTS_PROBE_SQL } from "../../src/lib/db/use-case-hub-alerts-ddl.ts";
import { USE_CASE_REFERENT_CHECK_PROBE_SQL } from "../../src/lib/db/use-case-hub-referent-check-ddl.ts";
import { USE_CASE_REFERENT_BENEFITS_PROBE_SQL } from "../../src/lib/db/use-case-hub-referent-benefits-ddl.ts";
import { USE_CASE_REFERENT_THREAD_PROBE_SQL } from "../../src/lib/db/use-case-hub-referent-thread-ddl.ts";
import { PROGRAM_PROBE_SQL } from "../../src/lib/db/use-case-hub-program-ddl.ts";
import { FACTORY_PROBE_SQL } from "../../src/lib/db/use-case-hub-factory-ddl.ts";
import { CLI_PROBE_SQL } from "../../src/lib/db/use-case-hub-cli-ddl.ts";
import { TASKS_PROBE_SQL } from "../../src/lib/db/use-case-hub-tasks-ddl.ts";
import { GITHUB_PROBE_SQL } from "../../src/lib/db/use-case-hub-github-ddl.ts";
import { PROPOSALS_PROBE_SQL } from "../../src/lib/db/use-case-hub-proposals-ddl.ts";
import { WORKSPACE_TEAM_PROBE_SQL } from "../../src/lib/db/use-case-hub-team-ddl.ts";
import { EVALS_PROBE_SQL } from "../../src/lib/db/use-case-hub-evals-ddl.ts";
import { EXTERNAL_BUILDERS_PROBE_SQL } from "../../src/lib/db/use-case-hub-builders-ddl.ts";
import { CONTEXT_PROBE_SQL } from "../../src/lib/db/context-ddl.ts";
import { TEMPLATE_FILES_PROBE_SQL } from "../../src/lib/db/use-case-hub-template-files-ddl.ts";
import { CONTEXT_WORK_PROBE_SQL } from "../../src/lib/db/context-work-ddl.ts";
import { CI_KEYS_PROBE_SQL } from "../../src/lib/db/use-case-hub-ci-keys-ddl.ts";
import { CASE_ONLY_PROBE_SQL } from "../../src/lib/db/use-case-hub-case-only-ddl.ts";
import { AIR_EMAIL_PROBE_SQL } from "../../src/lib/db/ai-readiness-email-ddl.ts";
import { ESERCIZIO_PROBE_SQL } from "../../src/lib/db/use-case-hub-esercizio-ddl.ts";
import { VALORE_PROBE_SQL } from "../../src/lib/db/use-case-hub-valore-ddl.ts";
import { cast, toStatement, ucSql } from "../../src/lib/uc/sql/statement.ts";
import { declarerRecipientsSql } from "../../src/lib/use-cases/case-alerts/sql.ts";
import { clientNoticesEnabled } from "../../src/lib/use-cases/client-notices.ts";

const filter = (withWorkspace: boolean, column: string) => (withWorkspace ? ` AND ${column} = $1::uuid` : "");

export const command: AdminCommand = {
  name: "doctor",
  readOnly: true,
  async run(ctx) {
    const facts = schemaFactsFrom((await ctx.db.read(SCHEMA_FACTS_SQL))[0]);
    const scope = scopeQuery(ctx.scope);
    const w = scope.withWorkspace;
    const workspaces = await ctx.db.read(`SELECT id, name FROM workspaces WHERE true${filter(w, "id")} ORDER BY created_at, id`, scope.params);

    let duplicateCards = 0;
    const orphanWorkspaces = new Set<string>();
    if (facts.uc) {
      const [dups] = await ctx.db.read(
        `SELECT count(DISTINCT c.portfolio_use_case_id)::int AS n FROM uc_cases c WHERE c.portfolio_use_case_id IN (${DUPLICATE_CARDS_SQL})${filter(w, "c.workspace_id")}`,
        scope.params,
      );
      duplicateCards = Number(dups?.n ?? 0);
      const orphans = await ctx.db.read(
        `SELECT DISTINCT c.workspace_id FROM uc_cases c WHERE c.setup_completed_at IS NOT NULL AND c.portfolio_use_case_id IS NULL${filter(w, "c.workspace_id")}`,
        scope.params,
      );
      for (const row of orphans) orphanWorkspaces.add(String(row.workspace_id));
    }

    const configured = new Set<string>();
    const missingCodes = new Map<string, number>();
    if (facts.m0019) {
      for (const row of await ctx.db.read(`SELECT workspace_id FROM workspace_connector_configs WHERE true${filter(w, "workspace_id")}`, scope.params)) {
        configured.add(String(row.workspace_id));
      }
      const counts = await ctx.db.read(
        `SELECT workspace_id, count(*)::int AS n FROM use_cases WHERE code IS NULL${filter(w, "workspace_id")} GROUP BY workspace_id`,
        scope.params,
      );
      for (const row of counts) missingCodes.set(String(row.workspace_id), Number(row.n));
    }

    const originPending = new Map<string, number>();
    if (facts.m0020) {
      const candidates = await readOriginCandidates(ctx.db, ctx.scope, parseLsDomains(ctx.lsEmailDomains), ctx.hubWorkspaces);
      const byWorkspace = new Map<string, typeof candidates>();
      for (const row of candidates) byWorkspace.set(row.workspaceId, [...(byWorkspace.get(row.workspaceId) ?? []), row]);
      for (const [workspaceId, rows] of byWorkspace) originPending.set(workspaceId, pendingOriginCount(rows));
    }

    const versions = new Map<string, number>();
    if (facts.scoringModels) {
      for (const row of await ctx.db.read(
        `SELECT workspace_id, config -> 'scoringVersion' AS version FROM workspace_scoring_models WHERE true${filter(w, "workspace_id")}`,
        scope.params,
      )) {
        versions.set(String(row.workspace_id), scoringVersionOf(row.version));
      }
    }

    const perWorkspace: DoctorWorkspace[] = workspaces.map((row) => {
      const id = String(row.id);
      return {
        id,
        name: String(row.name),
        config: facts.m0019 ? configured.has(id) : null,
        missingCodes: facts.m0019 ? (missingCodes.get(id) ?? 0) : null,
        originPending: facts.m0020 ? (originPending.get(id) ?? 0) : null,
        dossierLinksReady: facts.uc ? facts.dossierUniqueIndex && !orphanWorkspaces.has(id) : null,
        scoringVersion: versions.get(id) ?? 1,
      };
    });
    // (0025) Solo da leggere: la migrazione, gli avvisi al cliente, chi può dare l'ok (sì o no).
    const m0025 = (await ctx.db.read(`SELECT ${USE_CASE_ALERTS_PROBE_SQL} AS ok`))[0]?.ok === true;
    // (0026) Solo da leggere, come la 0025.
    const m0026 = (await ctx.db.read(`SELECT ${USE_CASE_REFERENT_CHECK_PROBE_SQL} AS ok`))[0]?.ok === true;
    // (0027) Solo da leggere, come la 0026.
    const m0027 = (await ctx.db.read(`SELECT ${USE_CASE_REFERENT_BENEFITS_PROBE_SQL} AS ok`))[0]?.ok === true;
    // (0028) Solo da leggere, come la 0027.
    const m0028 = (await ctx.db.read(`SELECT ${USE_CASE_REFERENT_THREAD_PROBE_SQL} AS ok`))[0]?.ok === true;
    // (0029) Solo da leggere, come la 0028.
    const m0029 = (await ctx.db.read(`SELECT ${PROGRAM_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0030 = (await ctx.db.read(`SELECT ${FACTORY_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0031 = (await ctx.db.read(`SELECT ${CLI_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0032 = (await ctx.db.read(`SELECT ${TASKS_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0033 = (await ctx.db.read(`SELECT ${GITHUB_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0034 = (await ctx.db.read(`SELECT ${PROPOSALS_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0035 = (await ctx.db.read(`SELECT ${WORKSPACE_TEAM_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0036 = (await ctx.db.read(`SELECT ${EVALS_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0037 = (await ctx.db.read(`SELECT ${EXTERNAL_BUILDERS_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0038 = (await ctx.db.read(`SELECT ${CONTEXT_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0040 = (await ctx.db.read(`SELECT ${TEMPLATE_FILES_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0041 = (await ctx.db.read(`SELECT ${CONTEXT_WORK_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0042 = (await ctx.db.read(`SELECT ${CI_KEYS_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0043 = (await ctx.db.read(`SELECT ${CASE_ONLY_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0044 = (await ctx.db.read(`SELECT ${AIR_EMAIL_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0045 = (await ctx.db.read(`SELECT ${ESERCIZIO_PROBE_SQL} AS ok`))[0]?.ok === true;
    const m0046 = (await ctx.db.read(`SELECT ${VALORE_PROBE_SQL} AS ok`))[0]?.ok === true;
    const lsDomains = parseLsDomains(ctx.lsEmailDomains);
    const declarers = new Map<string, boolean>();
    for (const ws of perWorkspace) {
      if (lsDomains.length === 0) {
        declarers.set(ws.id, false);
        continue;
      }
      const statement = toStatement(ucSql`SELECT EXISTS (${declarerRecipientsSql(cast(ws.id, "uuid"), lsDomains)}) AS ok`);
      declarers.set(ws.id, (await ctx.db.read(statement.text, statement.params))[0]?.ok === true);
    }

    const result = evaluateDoctor({
      m0019: facts.m0019,
      m0020: facts.m0020,
      uc: facts.uc,
      duplicateCards,
      lsDomainsSet: parseLsDomains(ctx.lsEmailDomains).length > 0,
      workspaces: perWorkspace,
    });
    const output = {
      status: result.green ? ("GREEN" as const) : ("RED" as const),
      message: result.green ? "Tutti i controlli passano." : "Alcuni controlli non passano: vedi «controlli».",
      controlli: result.checks,
      workspaces: perWorkspace.map((ws) => ({
        workspace: ws.id,
        nome: ws.name,
        rigaConfig: ws.config,
        senzaCodice: ws.missingCodes,
        origineDaDecidere: ws.originPending,
        dossierLinksReady: ws.dossierLinksReady,
        scoringVersion: ws.scoringVersion,
        // Come la vede l'app con le stesse variabili (`*` = ogni workspace, meno USE_CASE_HUB_EXCLUDE).
        areaAccesa: ctx.hubWorkspaces.has(ws.id.toLowerCase()),
        avvisiCliente: clientNoticesEnabled(ws.id, ctx.featureEnv ?? {}),
        chiPuòAutorizzare: declarers.get(ws.id) === true,
      })),
      migrazione0025: m0025,
      migrazione0026: m0026,
      migrazione0027: m0027,
      migrazione0028: m0028,
      migrazione0029: m0029,
      migrazione0030: m0030,
      migrazione0031: m0031,
      migrazione0032: m0032,
      migrazione0033: m0033,
      migrazione0034: m0034,
      migrazione0035: m0035,
      migrazione0036: m0036,
      migrazione0037: m0037,
      migrazione0038: m0038,
      migrazione0040: m0040,
      migrazione0041: m0041,
      migrazione0042: m0042,
      migrazione0043: m0043,
      migrazione0044: m0044,
      migrazione0045: m0045,
      migrazione0046: m0046,
    };
    return result.green ? done(output) : stopped(output);
  },
};
