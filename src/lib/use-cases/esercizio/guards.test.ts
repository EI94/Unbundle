import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { DEFAULT_TOKEN_PREFIXES, findTokenInUrl } from "../../connector/http-hygiene.ts";
import { enqueueSql } from "../../db/queries/uc-notifications.ts";
import { AGENT_KEY_PREFIX, newAgentKey } from "./keys.ts";
import { AGENT_AREA_OFF_RETRY_SECONDS, AGENT_ERRORS } from "./api.ts";

// Le prove di guardia dell'esercizio (rilascio 8.3a, RILASCIO-8.3-SPEC.md §4.1, §4.2, §7; il contratto in
// docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §2):
// - `ub_run_` è tra i prefissi dei token che le difese riconoscono in un indirizzo, ogni difesa lo revoca e la coda delle
//   notifiche lo rifiuta come chiave di deduplica;
// - le rotte dell'agente passano tutte dalle difese, nell'ordine; il metodo che non hanno pure;
// - la tabella delle chiavi dell'agente la legge e la scrive un modulo solo, e mai l'impronta o chi esce verso la pagina;
// - nessuna lettura dell'esercizio raggruppa, ordina o conta per persona (art. 15.4): chi ha agito si scrive soltanto;
// - nei log solo codici: niente console nei moduli dell'agente, mai la chiave.
// Nessun database: si leggono i sorgenti; la chiave si genera qui e non si stampa mai.

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** I file di codice sotto `src/` e `scripts/` (niente prove, niente documenti). */
function codeFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx|mjs|cjs|js)$/.test(name) && !/\.test\.(ts|tsx|mjs)$/.test(name)) out.push(relative(root, path));
    }
  };
  walk(join(root, "src"));
  walk(join(root, "scripts"));
  return out;
}

/** I moduli dell'esercizio: letture, azioni, rotte, pagine. */
function exerciseFiles(): string[] {
  return codeFiles().filter(
    (path) =>
      /^src\/lib\/use-cases\/esercizio\//.test(path) ||
      /^src\/lib\/db\/queries\/use-case-(esercizio|agent-keys)[^/]*\.ts$/.test(path) ||
      /^src\/app\/api\/(agente|cli\/esercizio|cron\/esercizio|ci\/impostazioni)\//.test(path) ||
      /^src\/components\/agent-factory\/(esercizio|agent-key)[^/]*\.tsx?$/.test(path) ||
      path === "src/lib/actions/use-case-esercizio.ts" ||
      path === "src/lib/uc/notify/exercise-email.ts",
  );
}

/** Le colonne di una persona che l'esercizio scrive: chi ha agito, chi ha creato o revocato una chiave. */
const PERSON_COLUMNS = /\b(actor_user_id|created_by_user_id|revoked_by_user_id|proposed_by_user_id|recipient_user_id)\b/;

test("il prefisso della chiave dell'agente è tra i prefissi bloccati: si riconosce nella query, nel percorso, codificato", () => {
  assert.equal(AGENT_KEY_PREFIX, "ub_run_");
  assert.ok(DEFAULT_TOKEN_PREFIXES.includes(AGENT_KEY_PREFIX));
  for (const prefix of ["ub_mcp_", "ub_cli_", "ub_ci_"]) assert.ok(DEFAULT_TOKEN_PREFIXES.includes(prefix), `${prefix}: i prefissi di prima restano`);
  const key = newAgentKey();
  for (const url of [`https://app.test/api/agente/stato?caso=XX-0049&k=${key}`, `https://app.test/api/agente/${key}`, `https://app.test/api/cli/esercizio?q=${encodeURIComponent(`Bearer ${key}`)}`]) {
    assert.deepEqual(findTokenInUrl(url), { found: true, candidates: [key] }, url.slice(0, 40));
  }
});

test("ogni difesa contro un token nell'indirizzo revoca anche la chiave dell'agente (`esposta`), prima di rispondere", () => {
  const cli = read("src/lib/use-cases/cli/route-kit.ts");
  const revokeCi = cli.slice(cli.indexOf("export async function revokeCiKeysInUrl("), cli.indexOf("export async function revokeAgentKeysInUrl("));
  assert.match(revokeCi, /^export async function revokeCiKeysInUrl\(candidates: readonly string\[\]\): Promise<void> \{\n[^\n]*\n {2}await revokeAgentKeysInUrl\(candidates\);/, "per prima cosa");
  const revokeAgent = cli.slice(cli.indexOf("export async function revokeAgentKeysInUrl("), cli.indexOf("/**", cli.indexOf("export async function revokeAgentKeysInUrl(")));
  assert.match(revokeAgent, /revokeExposedAgentKeys\(await getAppUcExecutor\(\), candidates\)/);
  assert.match(revokeAgent, /logSafeError\("agente", "revoca chiave esposta", error\)/);
  assert.ok(!/console\./.test(revokeAgent));
  // Le rotte dell'agente, della CLI e della CI passano da `revokeCiKeysInUrl`; i due MCP da `revokeCiKeysFoundInUrl`.
  for (const path of ["src/lib/use-cases/esercizio/route-kit.ts", "src/lib/use-cases/cli/route-kit.ts", "src/lib/use-cases/ci/route-kit.ts"]) {
    assert.match(read(path), /await revokeCiKeysInUrl\(finding\.candidates\);/, path);
  }
  const deps = read("src/lib/connector/app-deps.ts");
  assert.match(deps, /if \(ciKeyCandidates\(candidates\)\.length === 0 && agentKeyCandidates\(candidates\)\.length === 0\) return;/);
  // La revoca vera: solo le chiavi vive, con il motivo `esposta`, dall'impronta.
  const store = read("src/lib/db/queries/use-case-agent-keys.ts");
  const exposed = store.slice(store.indexOf("export async function revokeExposedAgentKeys("), store.indexOf("// ─── Le letture per la pagina"));
  assert.match(exposed, /SET revoked_at = now\(\), revoked_reason = 'esposta'/);
  assert.match(exposed, /k\.token_hash = ANY\(\$\{cast\(keys\.map\(hashAgentKey\), "text\[\]"\)\}\)/);
});

test("la coda delle notifiche rifiuta una chiave dell'agente come chiave di deduplica", () => {
  const spec = { workspaceId: "11111111-1111-4111-8111-111111111111", recipient: { userId: "22222222-2222-4222-8222-222222222222" }, channel: "email" as const, templateKey: "allarme_esercizio" as const };
  assert.doesNotThrow(() => enqueueSql({ ...spec, dedupeKey: "allarme_esercizio:11111111-1111-4111-8111-111111111111" }));
  assert.throws(() => enqueueSql({ ...spec, dedupeKey: newAgentKey() }), /deduplica/);
});

test("le rotte dell'agente: ogni metodo passa dalle difese; `openAgent` nell'ordine difese, 0045, chiave, limiti, area", () => {
  const kit = read("src/lib/use-cases/esercizio/route-kit.ts");
  assert.match(kit, /const TOKEN_PREFIXES = \[\.\.\.DEFAULT_TOKEN_PREFIXES, CLI_TOKEN_PREFIX, CLI_DEVICE_CODE_PREFIX\];/);
  const screen = kit.slice(kit.indexOf("export async function screenAgentRequest("), kit.indexOf("export async function agentMethodNotAllowed("));
  const revoke = screen.indexOf("await revokeCiKeysInUrl(finding.candidates);");
  assert.ok(revoke > 0 && revoke < screen.indexOf('return agentError("chiave_nell_indirizzo");'), "la revoca prima del 400");
  assert.ok(screen.indexOf("findTokenInUrl(") < screen.indexOf("request.method"), "l'indirizzo prima del metodo");
  const open = kit.slice(kit.indexOf("export async function openAgent("), kit.indexOf("export const readAgentBody"));
  const order = ["screenAgentRequest(", "esercizioStoreReady(", "authenticateAgentKey(", "consumeRateLimits(", "agentArea("].map((s) => open.indexOf(s));
  assert.ok(order.every((at) => at > 0), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "nell'ordine");
  assert.match(open, /request\.headers\.get\("authorization"\)/, "la chiave solo dall'intestazione");
  // (Revisione del modello 1.9.0) L'area spenta: 503 `area_spenta` con Retry-After («Unbundle non risponde» per il modello),
  // mai 404: 404 `non_trovato` resta per un caso che non è della chiave, nelle rotte, e con 401 ferma l'agente.
  assert.match(open, /if \(area === "spenta"\) return \{ ok: false, response: agentError\("area_spenta", \{ "Retry-After": String\(AGENT_AREA_OFF_RETRY_SECONDS\) \}\) \};/);
  assert.ok(!open.includes('agentError("non_trovato")'), "openAgent non risponde mai 404");
  assert.deepEqual([AGENT_ERRORS.area_spenta.status, AGENT_ERRORS.non_trovato.status, AGENT_ERRORS.chiave.status, AGENT_AREA_OFF_RETRY_SECONDS], [503, 404, 401, 300]);

  const routes = readdirSync(join(root, "src/app/api/agente")).sort();
  assert.deepEqual(routes, ["battito", "esecuzioni", "esiti", "giudizi", "mcp", "stato"]);
  for (const name of routes) {
    const text = read(`src/app/api/agente/${name}/route.ts`);
    const [main, other] = name === "stato" ? ["GET", "POST"] : ["POST", "GET"];
    const opens =
      name === "mcp"
        ? new RegExp(`export async function ${main}\\(request: Request\\): Promise<Response> \\{\\n {2}return handleAgentMcpRequest\\(request\\);`)
        : new RegExp(`export async function ${main}\\(request: Request\\): Promise<Response> \\{\\n {2}const opened = await openAgent\\(request, \\{ method: "${main}", write: ${main === "POST"} \\}\\);`);
    assert.match(text, opens, `${name}: ${main}`);
    assert.match(text, new RegExp(`export async function ${other}\\(request: Request\\): Promise<Response> \\{\\n {2}return agentMethodNotAllowed\\(request, "${main}"\\);`), `${name}: ${other}`);
    // Mai una sessione di una persona: l'agente ha solo la sua chiave.
    assert.ok(!/\b(auth|getSession|requireSession|requireWorkspaceAccess)\(/.test(text), `${name}: nessuna sessione`);
    // Il caso del corpo (o della query) è quello della chiave: un altro risponde 404.
    if (name !== "mcp") assert.match(text, /if \(!sameCase\(principal, [^)]+\)\) return agentError\("non_trovato"\);/, `${name}: sameCase`);
  }
  const mcp = read("src/lib/use-cases/esercizio/mcp.ts");
  assert.match(mcp, /const opened = await openAgent\(request, \{ method: "POST", write: true \}\);/);
  assert.match(mcp, /parseOutcome\(args, \{ caseFromKey: principal\.code \}\)/, "Cowork: il caso è quello della chiave");
  assert.match(mcp, /parseRunSummary\(args, new Date\(\), \{ caseFromKey: principal\.code \}\)/);
});

test("la tabella delle chiavi dell'agente la legge e la scrive un modulo solo (più il DDL)", () => {
  const allowed = new Set(["src/lib/db/use-case-hub-esercizio-ddl.ts", "src/lib/db/queries/use-case-agent-keys.ts"]);
  const readers = codeFiles().filter((path) => /\buse_case_agent_keys\b/.test(read(path)));
  assert.deepEqual(readers.filter((path) => !allowed.has(path)), [], "fuori dal modulo delle chiavi");
  assert.ok(readers.includes("src/lib/db/queries/use-case-agent-keys.ts"));
});

test("le chiavi dell'agente: chi le crea o le revoca si scrive soltanto; la pagina legge date e prefissi, mai l'impronta", () => {
  const store = read("src/lib/db/queries/use-case-agent-keys.ts");
  for (const line of store.split("\n").filter((l) => /created_by_user_id/.test(l))) assert.match(line, /INSERT INTO use_case_agent_keys \(/, line.trim());
  for (const line of store.split("\n").filter((l) => /revoked_by_user_id/.test(l))) assert.match(line, /SET revoked_at = now\(\), revoked_reason = 'a_mano', revoked_by_user_id = /, line.trim());
  const columns = store.match(/const KEY_COLUMNS = raw\("([^"]+)"\)/)?.[1] ?? "";
  assert.ok(columns.includes("k.created_at") && !PERSON_COLUMNS.test(columns) && !/token_hash/.test(columns), columns);
  assert.ok(!/SELECT k\.\*|SELECT \*/.test(store), "mai tutte le colonne");
  // L'impronta serve solo a cercare la chiave (WHERE) e a scriverla (INSERT): mai letta in un SELECT.
  for (const sql of store.match(/ucSql`[^`]*`/g) ?? []) {
    for (const select of sql.match(/SELECT\b[\s\S]*?\bFROM\b/g) ?? []) assert.ok(!/\btoken_hash\b/.test(select), select.slice(0, 80));
  }
});

test("(art. 15.4) nessuna lettura dell'esercizio raggruppa, ordina o conta per persona; chi ha agito si scrive soltanto", () => {
  const files = exerciseFiles();
  for (const must of [
    "src/lib/db/queries/use-case-esercizio.ts",
    "src/lib/db/queries/use-case-esercizio-check.ts",
    "src/lib/db/queries/use-case-esercizio-factory.ts",
    "src/lib/db/queries/use-case-esercizio-notify.ts",
    "src/lib/db/queries/use-case-agent-keys.ts",
    "src/lib/use-cases/esercizio/view.ts",
    "src/app/api/agente/stato/route.ts",
    "src/app/api/cli/esercizio/route.ts",
    "src/components/agent-factory/esercizio-section.tsx",
  ]) {
    assert.ok(files.includes(must), `${must} è coperto`);
  }
  const PER_PERSON = [
    // La clausola fino alla fine della riga o della sottoquery: la riga dopo è un'altra istruzione.
    /\b(ORDER|GROUP|PARTITION)\s+BY\b[^;`\n)]{0,200}?\b(actor_user_id|created_by_user_id|revoked_by_user_id|proposed_by_user_id)\b/i,
    /\bDISTINCT\s+ON\s*\([^)]*\b(actor_user_id|created_by_user_id|revoked_by_user_id)\b/i,
    /\bcount\s*\([^)]*\b(actor_user_id|created_by_user_id|revoked_by_user_id)\b/i,
  ];
  for (const path of files) {
    const text = read(path);
    for (const rule of PER_PERSON) {
      const match = rule.exec(text);
      assert.equal(match, null, `${path}: ${match?.[0].slice(0, 120)}`);
    }
    // Chi ha agito nello storico: solo nell'INSERT dell'evento, mai letto.
    for (const line of text.split("\n").filter((l) => /\bactor_user_id\b/.test(l))) {
      assert.match(line, /INSERT INTO use_case_agent_events \(/, `${path}: ${line.trim().slice(0, 100)}`);
    }
  }
  // I moduli che l'agente raggiunge non nominano mai una persona.
  for (const path of files.filter((p) => /^src\/app\/api\/agente\//.test(p) || /use-case-esercizio-agent\.ts$|esercizio\/mcp(-contract)?\.ts$/.test(p))) {
    const text = read(path);
    assert.ok(!PERSON_COLUMNS.test(text) && !/\bemail\b|\buser_id\b|\bdisplay_name\b/.test(text), path);
  }
  // Le regole prendono quello per cui ci sono.
  assert.ok(PER_PERSON[0].test("ORDER BY e.created_at, e.actor_user_id"));
  assert.ok(PER_PERSON[0].test("GROUP BY k.created_by_user_id"));
  assert.ok(PER_PERSON[1].test("DISTINCT ON (e.actor_user_id)"));
  assert.ok(PER_PERSON[2].test("count(DISTINCT e.actor_user_id)"));
  assert.ok(!PER_PERSON[0].test("ORDER BY e.created_at DESC, e.id DESC"));
  assert.ok(!PER_PERSON[0].test("ORDER BY k.created_at DESC LIMIT 1\n), created AS (\n  INSERT INTO use_case_agent_keys (created_by_user_id)"), "la riga dopo è un'altra istruzione");
});

test("nei log dei moduli dell'agente solo codici: mai la console, mai la chiave o il corpo", () => {
  const agentModules = [
    "src/lib/use-cases/esercizio/keys.ts",
    "src/lib/use-cases/esercizio/route-kit.ts",
    "src/lib/use-cases/esercizio/api.ts",
    "src/lib/use-cases/esercizio/inputs.ts",
    "src/lib/use-cases/esercizio/mcp.ts",
    "src/lib/use-cases/esercizio/after.ts",
    "src/lib/db/queries/use-case-agent-keys.ts",
    "src/lib/db/queries/use-case-esercizio-agent.ts",
    "src/lib/actions/use-case-esercizio.ts",
    ...readdirSync(join(root, "src/app/api/agente")).map((name) => `src/app/api/agente/${name}/route.ts`),
    "src/app/api/ci/impostazioni/route.ts",
    "src/app/api/cli/esercizio/route.ts",
  ];
  for (const path of agentModules) {
    const text = read(path);
    assert.ok(!/console\.(log|info|warn|error|debug)\(/.test(text), `${path}: solo codici, con logSafeError`);
    for (const call of text.match(/logSafeError\([^)]*\)/g) ?? []) {
      assert.match(call, /^logSafeError\((?:"(?:agente|esercizio|ci|cli)"|AGENT_MCP_LOG_AREA), "[a-z ]+", error(?:, \{ tool: name \})?\)$/, `${path}: ${call}`);
    }
  }
  // Nessun file di codice scrive il prefisso della chiave in un log.
  for (const path of codeFiles()) assert.ok(!/console\.\w+\([^)]*ub_run_/.test(read(path)), path);
});

test("(revisione) ogni indirizzo di /api: il proxy revoca la chiave dell'agente o della CI e rifiuta, anche tagliata o codificata", async () => {
  const { leakedKeysInUrl, SELF_REVOKING_PREFIXES } = await import("../../connector/url-key-guard.ts");
  const { newCiKey } = await import("../ci/keys.ts");
  assert.deepEqual([...SELF_REVOKING_PREFIXES], ["ub_run_", "ub_ci_"]);
  const key = newAgentKey();
  const ci = newCiKey();
  assert.deepEqual(leakedKeysInUrl(`https://app.test/api/mcp/casi/cases?x=${key}`), [key]);
  assert.deepEqual(leakedKeysInUrl(`https://app.test/api/rispondi/${encodeURIComponent(ci)}`), [ci]);
  // Seguita da altri caratteri ammessi: c'è anche il candidato tagliato alla lunghezza della chiave (50 caratteri).
  const glued = leakedKeysInUrl(`https://app.test/api/learning?k=${key}abcXYZ`);
  assert.ok(glued.includes(key) && key.length === 50, glued.join(","));
  assert.deepEqual(leakedKeysInUrl(`https://app.test/api/learning?k=${key.replace(/_/g, "%5F")}`), [key]);
  for (const url of ["https://app.test/api/rispondi/ucr_abcdefghijklmnop", "https://app.test/api/cli/login?code=ub_dev_abcdefghijklmnopqrstuv", "https://app.test/api/learning?page=2"]) {
    assert.deepEqual(leakedKeysInUrl(url), [], url);
  }
  const proxy = read("src/proxy.ts");
  // Il matcher compilato con la funzione di Next, come lo legge la build: ogni /api, tranne i percorsi OAuth della fase 2 del
  // connettore (OAUTH-FASE2.md §17), dove le chiavi le revoca il connettore stesso.
  const found = /export const config = \{\s*matcher:\s*(\[[\s\S]*?\])\s*,?\s*\}/.exec(proxy);
  assert.ok(found, "il matcher del proxy");
  const { getMiddlewareMatchers } = createRequire(join(root, "package.json"))("next/dist/build/analysis/get-page-static-info.js") as {
    getMiddlewareMatchers: (matchers: unknown, nextConfig: Record<string, unknown>) => { regexp: string }[];
  };
  const compiled = getMiddlewareMatchers(JSON.parse(found[1]), {});
  const matches = (path: string) => compiled.some((m) => new RegExp(m.regexp).test(path));
  for (const path of ["/api/mcp/casi/cases", "/api/mcp/use-case", "/api/agente/esecuzioni", "/api/cli/esercizio", "/api/ci/impostazioni", "/api/rispondi/abc", "/api/learning"]) {
    assert.equal(matches(path), true, path);
  }
  for (const path of ["/api/oauth/authorize", "/api/oauth/token", "/api/mcp/connettore/alfa-beta"]) assert.equal(matches(path), false, path);
  assert.match(read("src/lib/connector/app-deps.ts"), /agentKeyCandidates\(candidates\)/, "il connettore revoca anche le chiavi dell'agente");
  assert.match(proxy, /if \(pathname\.startsWith\("\/api\/"\)\) return apiUrlGuard\(req\);/, "prima di ogni altra regola");
  assert.match(proxy, /await revokeCiKeysInUrl\(leaked\);/);
  // Una revoca che non riesce: una riga di log con un codice (`logSafeError` non scrive il messaggio), mai la chiave o l'indirizzo.
  assert.match(proxy, /\} catch \(error\) \{\n\s+\/\/[^\n]*\n\s+logSafeError\("proxy", "url_key_revoke_failed", error\);\n\s+\}/);
  assert.ok(!/catch \{/.test(proxy.slice(proxy.indexOf("function apiUrlGuard"), proxy.indexOf("export function proxy"))), "nessun catch muto");
  assert.match(proxy, /status: 400/);
});

test("(revisione) le impostazioni solo dalla CI; il giudizio senza chi nel registro; l'MCP dell'agente senza batch", () => {
  const route = read("src/app/api/cli/esercizio/route.ts");
  assert.match(route, /if \(action === "impostazioni"\) return cliError\(403, "solo_ci", EXERCISE_REFUSALS\.solo_ci\);/);
  assert.ok(!/saveAgentSettings|parseAgentSettings/.test(route), "la CLI non scrive più le impostazioni");
  assert.match(route, /principalKey: `esercizio-giudica:\$\{t\.useCaseId\.toLowerCase\(\)\}`/, "nel registro il caso, mai la persona");
  const settingsWriters = codeFiles().filter((path) => /saveAgentSettings\(/.test(read(path)) && !path.endsWith("use-case-esercizio.ts"));
  assert.deepEqual(settingsWriters, ["src/app/api/ci/impostazioni/route.ts"], "una sola porta: la CI");
  const mcp = read("src/lib/use-cases/esercizio/mcp.ts");
  assert.match(mcp, /if \(Array\.isArray\(body\.value\)\) \{/);
  assert.ok(mcp.indexOf("Array.isArray(body.value)") < mcp.indexOf("serveStatelessMcp("), "prima di servire");
});

test("(8.3a con la 8.0d-2) i token degli inviti «Solo questo use case» non sono mai chiavi: nessuna revoca, nessun accesso dell'agente", async () => {
  const { createInviteToken } = await import("../../workspace-invite-token.ts");
  const { leakedKeysInUrl } = await import("../../connector/url-key-guard.ts");
  const { agentKeyCandidates } = await import("./keys.ts");
  const { ciKeyCandidates } = await import("../ci/keys.ts");
  for (let i = 0; i < 200; i++) {
    const token = createInviteToken();
    // Il token dell'invito non ha prefisso: il proxy non lo prende per una chiave, nemmeno dentro un indirizzo di /api.
    assert.ok(!token.startsWith("ub_"), token.slice(0, 3));
    assert.deepEqual(leakedKeysInUrl(`https://app.test/api/auth/session?next=/invite/${token}`), []);
    assert.deepEqual([...agentKeyCandidates([token]), ...ciKeyCandidates([token])], [], "mai tra le chiavi da revocare");
  }
  // La pagina dell'invito non passa dal proxy, e l'agente entra solo con `ub_run_` (`authenticateAgentKey`).
  const proxy = read("src/proxy.ts");
  assert.ok(!/"\/invite/.test(proxy.slice(proxy.indexOf("export const config"))), "il matcher non tocca /invite");
  const { agentKeyFromAuthorization } = await import("./keys.ts");
  assert.equal(agentKeyFromAuthorization(`Bearer ${createInviteToken()}`), null, "un token d'invito non apre l'API dell'agente");
  assert.match(read("src/lib/db/queries/use-case-agent-keys.ts"), /const key = agentKeyFromAuthorization\(authorization\);\n\s+if \(!key\) return null;/);
});
