import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// «Chiedi al referente» sul sorgente (SPEC §9.1): dove si nominano le tabelle nuove, cosa importano
// le rotte pubbliche, e che i log non stampino email, token o testi.

const root = fileURLToPath(new URL("../../../..", import.meta.url));

function sources(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      out.push(...sources(path));
    } else if (/\.(ts|tsx|mjs|cjs|js)$/.test(name) && !/\.test\.(ts|tsx|mjs)$/.test(name)) {
      out.push(relative(root, path));
    }
  }
  return out;
}

const files = [...sources(join(root, "src")), ...sources(join(root, "scripts")), ...sources(join(root, "mcp"))].sort();
const printer = ts.createPrinter({ removeComments: true });
const cache = new Map<string, string>();
/** Il sorgente senza commenti. */
function read(file: string): string {
  const hit = cache.get(file);
  if (hit !== undefined) return hit;
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const code = printer.printFile(ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, false, kind));
  cache.set(file, code);
  return code;
}

const NEW_TABLES =
  /\b(use_case_referent_\w+|use_case_need_answers|use_case_need_files|use_case_template_\w+|weekly_signal_reads|workspace_bell_state|use_case_notifications|use_case_info_state|use_case_requester_email\w*|use_case_ready_state|use_case_alert_email\w*|useCaseReferent\w*|useCaseNeedAnswers|useCaseNeedFiles|useCaseTemplate\w*|weeklySignalReads|workspaceBellState|useCaseNotifications|useCaseInfoState|useCaseRequesterEmail\w*|useCaseReadyState|useCaseAlertEmail\w*)\b/;

const TABLE_FILES = new Set([
  "src/lib/db/schema.ts",
  "src/lib/db/use-case-hub-referents-ddl.ts",
  // (0025) «Pronto da avviare» e «Autorizza i fornitori»: il DDL, i costruttori SQL e la coda delle email.
  "src/lib/db/use-case-hub-alerts-ddl.ts",
  "src/lib/use-cases/case-alerts/sql.ts",
  "src/lib/db/queries/use-case-alerts.ts",
  // (0026) «Referente in un tocco»: il DDL della conferma, della stima e delle chiusure.
  "src/lib/db/use-case-hub-referent-check-ddl.ts",
  // (0027) Le risposte del referente per ogni voce di «Benefici e costi».
  "src/lib/db/use-case-hub-referent-benefits-ddl.ts",
  // (0028) «Il filo con il referente»: il DDL dei messaggi e delle proposte dell'AI.
  "src/lib/db/use-case-hub-referent-thread-ddl.ts",
  // (0040) «File da compilare»: il DDL dei file, dei legami con le esigenze e del primo download, e il modulo che li
  // scrive e li legge (la scheda, la pagina del referente, l'email, l'MCP e le pulizie passano da lì).
  "src/lib/db/use-case-hub-template-files-ddl.ts",
  "src/lib/db/queries/use-case-template-files.ts",
  "src/lib/use-cases/referent/template-sql.ts",
  // (0029, rilascio 7) «Programma»: il CHECK della campanella allargato con «da_rivedere» e la riga che il cron scrive.
  "src/lib/db/use-case-hub-program-ddl.ts",
  // (0030, rilascio 8.0a) «Agent Factory»: il CHECK della campanella allargato con i tre tipi nuovi.
  "src/lib/db/use-case-hub-factory-ddl.ts",
  "src/lib/db/queries/use-case-factory.ts",
  // (0031, rilascio 8.0b) «La CLI e l'MCP»: il CHECK della campanella allargato con `domanda_agente`.
  "src/lib/db/use-case-hub-cli-ddl.ts",
  // (0032, rilascio 8.1a) «Lavoro in parallelo»: il CHECK della campanella allargato con i tipi dei compiti.
  "src/lib/db/use-case-hub-tasks-ddl.ts",
  // (0033, rilascio 8.1b) «GitHub»: il CHECK della campanella allargato con `pr_da_rivedere`.
  "src/lib/db/use-case-hub-github-ddl.ts",
  // (0034, rilascio 8.1b) «Proposte di compito»: il CHECK della campanella allargato con `compito_proposto`.
  "src/lib/db/use-case-hub-proposals-ddl.ts",
  // (0036, rilascio 8.2a) «Banco di prova ed evals»: il CHECK della campanella allargato con `banco_consiglio` ed
  // `evals_in_calo`, e la pulizia del ritorno indietro.
  "src/lib/db/use-case-hub-evals-ddl.ts",
  // (Rilascio 8.1a) I compiti: le loro notifiche in campanella (chiesto, passato, fermo, da prendere) e il giro dei fermi.
  "src/lib/db/queries/use-case-tasks-notices.ts",
  "src/lib/db/queries/factory-improvements.ts",
  "src/lib/db/queries/use-case-program.ts",
  // (Rilascio 6) Il filo: le letture per la scheda, le scritture del team e del referente.
  "src/lib/db/queries/use-case-referent-thread.ts",
  // (Rilascio 6) L'aiuto dell'AI: la coda delle proposte e il loro calcolo.
  "src/lib/db/queries/use-case-referent-ai.ts",
  // Il servizio e le sue basi, la pagina pubblica, i file, l'invio delle email.
  "src/lib/db/queries/use-case-referents.ts",
  "src/lib/db/queries/use-case-referent-base.ts",
  "src/lib/db/queries/use-case-referent-public.ts",
  "src/lib/db/queries/use-case-referent-files.ts",
  "src/lib/db/queries/use-case-referent-dispatch.ts",
  "src/lib/db/queries/use-case-misura.ts",
  // (Rilascio 5) Quello che il team fa con la risposta del referente; gli stati sulle card e nelle righe.
  "src/lib/db/queries/use-case-referent-check.ts",
  "src/lib/db/queries/use-case-referent-states.ts",
  // La campanella e «Raccolta informazioni».
  "src/lib/db/queries/use-case-notifications.ts",
  "src/lib/db/queries/use-case-info-progress.ts",
  "src/lib/db/queries/bell-state.ts",
  "src/lib/db/queries/signals.ts",
  // (Rilascio 10, ondata 7b) Le righe dell'AI Readiness in campanella: aggiornate sul posto, tornano non lette per tutti.
  "src/lib/db/queries/ai-readiness-notify.ts",
  // I costruttori SQL condivisi, la cancellazione e il suo comando dell'operatore.
  "src/lib/use-cases/referent/sql.ts",
  "src/lib/use-cases/referent/erase.ts",
  "src/lib/use-cases/admin/erase-referent.ts",
  "scripts/use-case-admin/erase-referent.ts",
  // La cancellazione di un workspace raccoglie i percorsi dei file.
  "src/lib/db/queries/workspaces.ts",
  // La purge di un dossier non anonimizza un referente che gli use case usano ancora.
  "src/lib/db/queries/uc-retention.ts",
  // I controlli dello schema sul cluster locale di prova (0024 tolta e rimessa).
  "scripts/use-case-test/schema-check.mjs",
  // (0025) La prova nel browser delle due righe nuove, sul database usa e getta del harness.
  "scripts/use-case-test/case-alerts-acceptance.mjs",
  // (Rilascio 9a) «Chiedi al contesto»: le risposte inviate e non tolte dei referenti tra i brani, solo per i revisori.
  "src/lib/db/queries/context-ask.ts",
  // (0041, rilascio 9b) «Contesto nel lavoro»: il CHECK della campanella allargato con `contesto_nuovo` e `dalla_call`,
  // la sonda e la pulizia del ritorno indietro.
  "src/lib/db/context-work-ddl.ts",
  // (Rilascio 9b) Le due righe nuove della campanella: «Il contesto è cambiato» e «Una risposta per «Cosa serve»».
  "src/lib/db/queries/context-notices.ts",
  // (Rilascio 9b) Le risposte del referente come fonte di «Contesto»: la fonte nasce e torna da leggere nei batch del
  // referente, il testo si compone dal vivo dalle risposte inviate, la conservazione e la cancellazione la svuotano.
  "src/lib/db/queries/context-referent.ts",
  // (0044) Le email dell'AI Readiness: la scelta «Avvisami per email sull'AI Readiness» in `workspace_bell_state` (il DDL
  // della colonna e le istruzioni che la leggono e la scrivono, con la coda).
  "src/lib/db/ai-readiness-email-ddl.ts",
  "src/lib/ai-readiness/email-sql.ts",
  // (0045, rilascio 8.3a) «Esercizio»: il CHECK della campanella allargato con gli otto tipi dell'esercizio (la sonda e la
  // pulizia del ritorno indietro) e le loro righe in campanella, nella transazione dell'azione o del controllo.
  "src/lib/db/use-case-hub-esercizio-ddl.ts",
  "src/lib/db/queries/use-case-esercizio-notify.ts",
  // (0046, rilascio 8.3b) «Valore e ricette»: la misura del mese accanto alla richiesta al referente (la chiave esterna, la
  // revoca del ritorno indietro) e il CHECK della campanella allargato con `misura` e `miglioramento`.
  "src/lib/db/use-case-hub-valore-ddl.ts",
]);

test("le tabelle nuove si nominano solo nei moduli della funzione", () => {
  const found = files.filter((file) => NEW_TABLES.test(read(file)));
  assert.deepEqual(found.filter((file) => !TABLE_FILES.has(file)), []);
  for (const file of TABLE_FILES) assert.ok(found.includes(file), `${file} non nomina più le tabelle: aggiorna l'elenco`);
});

const PUBLIC_DIR = "src/app/api/rispondi/";
const PUBLIC_IMPORTS = new Set([
  "@/lib/use-cases/referent/contract",
  "@/lib/use-cases/referent/tokens",
  "@/lib/db/queries/use-case-referent-public",
  "@/lib/uc/http",
  "@/lib/uc/files/multipart",
  "@/lib/db/queries/uc-public",
  "@/lib/db/uc-executor",
]);

function importsOf(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) out.push(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) out.push(node.arguments[0].text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

test("le rotte pubbliche importano solo i moduli ammessi", () => {
  const routes = files.filter((file) => file.startsWith(PUBLIC_DIR));
  if (routes.length === 0) {
    // La pagina pubblica arriva con il suo pacchetto (chiedi-p): la regola vale appena c'è.
    const owned = JSON.parse(readFileSync(join(root, "scripts/use-case-test/ownership.json"), "utf8")) as { packages: Record<string, { files: string[] }> };
    assert.ok(owned.packages["chiedi-p"].files.includes(`${PUBLIC_DIR}**`));
    return;
  }
  const bad: string[] = [];
  for (const file of routes) {
    for (const spec of importsOf(file)) {
      if (spec.startsWith(".") || !spec.startsWith("@/")) continue;
      if (!PUBLIC_IMPORTS.has(spec)) bad.push(`${file}: ${spec}`);
    }
  }
  assert.deepEqual(bad, []);
});

const LOG_FILES = files.filter(
  (file) =>
    file.startsWith("src/lib/use-cases/referent/") ||
    /^src\/lib\/db\/queries\/(use-case-referent|use-case-template-files|use-case-notifications|use-case-info-progress|use-case-alerts|bell-state)/.test(file) ||
    file.startsWith("src/lib/use-cases/case-alerts/") ||
    file.startsWith("src/lib/notifications/bell") ||
    file === "src/lib/actions/use-case-referents.ts" ||
    file === "src/lib/actions/notifications.ts" ||
    file.startsWith("src/app/api/rispondi/") ||
    file.startsWith("src/app/api/cron/use-case-referents/") ||
    file.startsWith("src/app/api/workspaces/[workspaceId]/bell/") ||
    file.includes("/use-cases/[useCaseId]/allegati/") ||
    // («File da compilare») Le rotte del team dei file da compilare.
    file.includes("/use-cases/[useCaseId]/da-compilare/"),
);
const SENSITIVE = /\b(email|token|replyTo|recipient|body|answer|text|draft|message|fileName|link)\w*\b/i;

/** Gli argomenti delle chiamate a console.*, senza le stringhe letterali. */
function consoleArgs(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(join(root, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const strip = (node: ts.Node): string => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return "''";
    if (ts.isTemplateExpression(node)) return node.templateSpans.map((s) => strip(s.expression)).join(" ");
    let text = "";
    ts.forEachChild(node, (child) => {
      text += ` ${strip(child)}`;
    });
    return node.getChildCount(source) === 0 ? node.getText(source) : text;
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "console") {
      out.push(node.arguments.map(strip).join(", "));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

test("nessun console.* della funzione stampa email, token o testi", () => {
  assert.ok(LOG_FILES.length > 15, String(LOG_FILES.length));
  const bad: string[] = [];
  for (const file of LOG_FILES) for (const args of consoleArgs(file)) if (SENSITIVE.test(args)) bad.push(`${file}: console(${args})`);
  assert.deepEqual(bad, []);
});

test("prova del controllo dei log", () => {
  // Il controllo vede le chiamate: i moduli della funzione ne hanno qualcuna (con soli codici).
  assert.ok(LOG_FILES.flatMap((file) => consoleArgs(file)).length > 0);
  assert.ok(SENSITIVE.test("to.email"));
  assert.ok(SENSITIVE.test("input.token"));
  assert.equal(SENSITIVE.test("'' , error instanceof Error ? error.name : ''"), false);
});
