import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { CONNECTOR_TOKEN_PREFIX, hashIntegrationToken } from "../auth.ts";
import type { TokenScreenDeps } from "../gate.ts";
import { oauthPlaceholderResponse, screenOauthRequest } from "./gate.ts";

// (8.3a, revisione di sicurezza) I percorsi OAuth della fase 2 restano fuori dal proxy (OAUTH-FASE2.md §17): i token
// nell'indirizzo li cerca il loro ingresso, con lo stesso controllo del connettore. Modulo puro, nessun database.

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const ORIGIN = "https://www.theunbundle.com";
const agentKey = () => `ub_run_${randomBytes(32).toString("base64url")}`;
const ciKey = () => `ub_ci_${randomBytes(32).toString("base64url")}`;
const orgToken = () => `${CONNECTOR_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;

function deps() {
  const exposed: string[] = [];
  const revoked: string[] = [];
  const logs: string[] = [];
  const d: TokenScreenDeps = {
    async markTokenExposed(hash) {
      exposed.push(hash);
    },
    async revokeCiKeys(candidates) {
      revoked.push(...candidates);
    },
    log: { error: (...args: unknown[]) => logs.push(args.map(String).join(" ")) },
  };
  return { d, exposed, revoked, logs };
}

test("la rotta segnaposto di /api/oauth/*: le chiavi nell'indirizzo si revocano, i token si segnano, poi 404 come prima", async () => {
  const agent = agentKey();
  const ci = ciKey();
  const token = orgToken();
  const { d, exposed, revoked } = deps();
  for (const url of [`${ORIGIN}/api/oauth/authorize?client_id=x&k=${agent}`, `${ORIGIN}/api/oauth/token/${ci}`, `${ORIGIN}/api/oauth/register?access_token=${token}`]) {
    for (const method of ["GET", "POST"]) {
      const response = await oauthPlaceholderResponse(new Request(url, { method }), d);
      assert.equal(response.status, 404);
      assert.equal(await response.text(), JSON.stringify({ error: "not_found" }));
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
  }
  assert.deepEqual([...new Set(revoked)], [agent, ci, token]);
  assert.deepEqual([...new Set(exposed)], [agent, ci, token].map(hashIntegrationToken), "solo per hash");
  // Un indirizzo pulito: 404 e niente da fare.
  const clean = deps();
  assert.equal((await oauthPlaceholderResponse(new Request(`${ORIGIN}/api/oauth/authorize?client_id=x&state=y`), clean.d)).status, 404);
  assert.deepEqual([clean.exposed, clean.revoked], [[], []]);
});

test("le rotte vere della fase 2: con un token nell'indirizzo 400 `token_in_url` dopo la revoca, se no avanti", async () => {
  const agent = agentKey();
  const { d, revoked, logs } = deps();
  const refused = await screenOauthRequest(new Request(`${ORIGIN}/api/oauth/token?k=${agent}`, { method: "POST" }), d);
  assert.equal(refused?.status, 400);
  assert.equal(await refused?.text(), JSON.stringify({ error: "token_in_url" }));
  assert.deepEqual(revoked, [agent]);
  assert.equal(await screenOauthRequest(new Request(`${ORIGIN}/api/oauth/token`, { method: "POST" }), d), null);
  // Una revoca che non riesce: la risposta non cambia, il log ha un codice e mai la chiave.
  const failing: TokenScreenDeps = { ...d, revokeCiKeys: async () => Promise.reject(new Error(`errore con ${agent}`)) };
  assert.equal((await screenOauthRequest(new Request(`${ORIGIN}/api/oauth/token?k=${agent}`), failing))?.status, 400);
  assert.ok(logs.some((line) => line.includes("ci_key_revoke_failed")) && logs.every((line) => !line.includes(agent)), logs.join("\n"));
});

test("ogni rotta sotto src/app/api/oauth passa dall'ingresso OAuth; il segnaposto esporta ogni metodo", () => {
  const dir = join(root, "src/app/api/oauth");
  const routes: string[] = [];
  const walk = (path: string) => {
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name === "route.ts") routes.push(full);
    }
  };
  walk(dir);
  assert.ok(routes.length >= 1);
  for (const file of routes) {
    const text = readFileSync(file, "utf8");
    assert.match(text, /\b(?:oauthPlaceholderResponse|screenOauthRequest)\(request, /, relative(root, file));
  }
  const placeholder = readFileSync(join(dir, "[...path]/route.ts"), "utf8");
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) assert.match(placeholder, new RegExp(`export async function ${method}\\(request: Request\\)`), method);
});
