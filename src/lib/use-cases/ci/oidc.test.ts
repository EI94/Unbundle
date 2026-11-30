import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import {
  GITHUB_OIDC_ISSUER,
  GITHUB_OIDC_JWKS_URL,
  JWKS_STALE_MAX_MS,
  OIDC_CLOCK_SKEW_SECONDS,
  OIDC_MAIN_REF,
  cachedJwks,
  parseJwks,
  verifyGithubOidc,
  type JwksSource,
  type OidcExpectation,
} from "./oidc.ts";

// Il token OIDC di GitHub Actions (impostazioni e prove G2 solo dalla CI di main): la firma con le chiavi di GitHub, ogni
// affermazione, le chiavi lette e tenute in memoria. Chiavi generate qui, nessuna rete.

const NOW = Date.UTC(2026, 10, 30, 10, 0, 0);
const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const REPO = "Voltaen/esempio-ci";
const EXPECT: OidcExpectation = { repository: REPO, refs: [OIDC_MAIN_REF], sha: SHA };

const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const good = pair();
const other = pair();
const KID = "github-prova-1";
const jwkOf = (publicKey: KeyObject, kid: string) => ({ ...publicKey.export({ format: "jwk" }), kid, use: "sig", alg: "RS256" });
const JWKS = { keys: [jwkOf(good.publicKey, KID)] };

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
function token(claims: Record<string, unknown> = {}, o: { kid?: string; alg?: string; key?: KeyObject; header?: Record<string, unknown> } = {}): string {
  const header = { alg: o.alg ?? "RS256", typ: "JWT", kid: o.kid ?? KID, ...o.header };
  const now = Math.floor(NOW / 1000);
  const body = {
    iss: GITHUB_OIDC_ISSUER,
    aud: "unbundle",
    iat: now - 30,
    nbf: now - 30,
    exp: now + 300,
    repository: REPO,
    repository_id: "123456789",
    repository_owner: "Voltaen",
    ref: OIDC_MAIN_REF,
    event_name: "push",
    sha: SHA,
    run_id: "987654321",
    run_attempt: "1",
    workflow_ref: `${REPO}/.github/workflows/unbundle.yml@refs/heads/main`,
    actor: "persona-che-unisce",
    ...claims,
  };
  const data = `${b64(header)}.${b64(body)}`;
  return `${data}.${sign("RSA-SHA256", Buffer.from(data), o.key ?? good.privateKey).toString("base64url")}`;
}
const local: JwksSource = { key: async (kid) => parseJwks(JWKS).get(kid) ?? null };
const verify = (t: string | null, expect: OidcExpectation = EXPECT, jwks: JwksSource = local, now = NOW) => verifyGithubOidc(t, expect, { jwks, now: () => now });
const reasonOf = async (t: string | null, expect?: OidcExpectation, jwks?: JwksSource, now?: number) => {
  const v = await verify(t, expect, jwks, now);
  return v.ok ? "ok" : v.reason;
};

test("un token buono: i fatti dell'esecuzione, mai la persona", async () => {
  const v = await verify(token());
  assert.ok(v.ok);
  assert.deepEqual(v.claims, {
    repository: REPO,
    repositoryId: "123456789",
    ref: OIDC_MAIN_REF,
    sha: SHA,
    runId: "987654321",
    runAttempt: "1",
    workflowRef: `${REPO}/.github/workflows/unbundle.yml@refs/heads/main`,
  });
  assert.ok(!JSON.stringify(v).includes("persona-che-unisce"));
  // Il repository senza badare alle maiuscole, l'audience anche in un elenco, il commit in maiuscolo, i numeri come numeri.
  assert.equal(await reasonOf(token({ repository: REPO.toUpperCase(), aud: ["altro", "unbundle"], sha: SHA.toUpperCase(), run_id: 42 })), "ok");
});

test("ogni affermazione sbagliata ferma il token, con il suo motivo", async () => {
  const now = Math.floor(NOW / 1000);
  const cases: [Record<string, unknown>, string][] = [
    [{ iss: "https://token.actions.githubusercontent.com.esempio.test" }, "emittente"],
    [{ iss: undefined }, "emittente"],
    [{ aud: "altra" }, "destinatario"],
    [{ aud: ["altra", "ancora"] }, "destinatario"],
    [{ aud: undefined }, "destinatario"],
    [{ exp: now - OIDC_CLOCK_SKEW_SECONDS - 1 }, "scaduto"],
    [{ exp: undefined }, "scaduto"],
    [{ nbf: now + OIDC_CLOCK_SKEW_SECONDS + 60 }, "non_ancora_valido"],
    [{ iat: now + OIDC_CLOCK_SKEW_SECONDS + 60 }, "non_ancora_valido"],
    [{ repository: "Voltaen/altro-repository" }, "repository"],
    [{ repository: "Altro/esempio-ci" }, "repository"],
    [{ repository: undefined }, "repository"],
    [{ ref: "refs/heads/feat/prova" }, "ramo"],
    [{ ref: "refs/tags/v1.9.0" }, "ramo"],
    [{ ref: "refs/pull/7/merge" }, "ramo"],
    [{ event_name: "pull_request" }, "evento"],
    [{ event_name: "workflow_dispatch" }, "evento"],
    [{ event_name: "pull_request_target" }, "evento"],
    [{ sha: "b".repeat(40) }, "commit"],
    [{ sha: undefined }, "commit"],
  ];
  for (const [claims, reason] of cases) assert.equal(await reasonOf(token(claims)), reason, JSON.stringify(claims));
  // Dentro il margine dell'orologio vale ancora.
  assert.equal(await reasonOf(token({ exp: now - OIDC_CLOCK_SKEW_SECONDS + 5 })), "ok");
  // Un altro ramo vale solo se chi chiama lo ammette (il ramo predefinito, se Unbundle lo conoscesse).
  assert.equal(await reasonOf(token({ ref: "refs/heads/master" }), { ...EXPECT, refs: [OIDC_MAIN_REF, "refs/heads/master"] }), "ok");
});

test("il repository_id: sempre nel token; con la chiave già legata a un repository, lo stesso (un repository ricreato da altri con lo stesso nome no)", async () => {
  // Senza `repository_id`, o non di cifre: non è un token di GitHub.
  for (const id of [undefined, "", "abc", "12a", -1, 1.5]) assert.equal(await reasonOf(token({ repository_id: id })), "malformato", String(id));
  // Una chiave nuova (nessun id legato): ogni id passa, e il risultato lo dice per legarla.
  const free = await verify(token({ repository_id: "555" }), { ...EXPECT, repositoryId: null });
  assert.ok(free.ok && free.claims.repositoryId === "555");
  // Legata: lo stesso id passa (anche come numero), un altro no, con il suo motivo.
  assert.equal(await reasonOf(token(), { ...EXPECT, repositoryId: "123456789" }), "ok");
  assert.equal(await reasonOf(token({ repository_id: 123456789 }), { ...EXPECT, repositoryId: "123456789" }), "ok");
  assert.equal(await reasonOf(token({ repository_id: "987654321" }), { ...EXPECT, repositoryId: "123456789" }), "repository_id");
  // Il nome prima dell'id: un altro nome resta «repository».
  assert.equal(await reasonOf(token({ repository: "Voltaen/altro", repository_id: "987654321" }), { ...EXPECT, repositoryId: "123456789" }), "repository");
});

test("la firma: un'altra chiave, un kid sconosciuto, un algoritmo diverso, un token rotto", async () => {
  assert.equal(await reasonOf(token({}, { key: other.privateKey })), "firma", "firmato con un'altra chiave, con il kid di GitHub");
  assert.equal(await reasonOf(token({}, { kid: "kid-che-non-esiste" })), "chiave_sconosciuta");
  assert.equal(await reasonOf(token({}, { alg: "HS256" })), "algoritmo");
  assert.equal(await reasonOf(token({}, { alg: "none" })), "algoritmo");
  const t = token();
  const [h, p] = t.split(".");
  // Le affermazioni cambiate dopo la firma: la firma non torna.
  const forged = `${h}.${b64({ ...JSON.parse(Buffer.from(p, "base64url").toString()), sha: "c".repeat(40) })}.${t.split(".")[2]}`;
  assert.equal(await reasonOf(forged, { ...EXPECT, sha: "c".repeat(40) }), "firma");
  for (const broken of ["", "   ", "abc", `${h}.${p}`, `${h}.${p}.***`, `${h}.%%%.${t.split(".")[2]}`, `${b64("testo")}.${p}.${t.split(".")[2]}`, "x".repeat(9000)]) {
    assert.equal(await reasonOf(broken), broken.trim() === "" ? "assente" : "malformato", broken.slice(0, 30));
  }
  assert.equal(await reasonOf(null), "assente");
  assert.equal(await reasonOf(token({}, { header: { kid: "con spazi e /" } })), "malformato");
});

test("l'insieme delle chiavi di GitHub: letto con il suo indirizzo, tenuto un'ora, riletto per un kid nuovo al più una volta al minuto", async () => {
  let clock = NOW;
  const calls: string[] = [];
  let body: unknown = JWKS;
  let down = false;
  const fetchStub = (async (url: string | URL | Request) => {
    calls.push(String(url));
    if (down) throw new Error("rete giù");
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const jwks = cachedJwks({ fetch: fetchStub, now: () => clock });
  assert.equal(await reasonOf(token(), EXPECT, jwks), "ok");
  assert.deepEqual(calls, [GITHUB_OIDC_JWKS_URL]);
  assert.equal(await reasonOf(token(), EXPECT, jwks), "ok");
  assert.equal(calls.length, 1, "in memoria");
  // Un kid nuovo: si rilegge (una volta), poi non prima di un minuto.
  assert.equal(await reasonOf(token({}, { kid: "nuovo" }), EXPECT, jwks), "chiave_sconosciuta");
  assert.equal(calls.length, 1, "letto da meno di un minuto: niente rilettura");
  clock += 61_000;
  body = { keys: [...JWKS.keys, jwkOf(other.publicKey, "nuovo")] };
  assert.equal(await reasonOf(token({}, { kid: "nuovo", key: other.privateKey }), EXPECT, jwks), "ok", "GitHub ha ruotato le chiavi");
  assert.equal(calls.length, 2);
  // GitHub non risponde: le chiavi già lette valgono anche vecchie; un kid mai visto non si può dire.
  clock += 2 * 3_600_000;
  down = true;
  assert.equal(await reasonOf(token(), EXPECT, jwks), "ok", "la chiave di prima");
  clock += 61_000;
  assert.equal(await reasonOf(token({}, { kid: "mai-visto" }), EXPECT, jwks), "jwks_non_disponibile");
  // Ma al più un giorno dall'ultima lettura riuscita (la rotazione, sopra): poi nemmeno la chiave di prima.
  const lastRead = NOW + 61_000;
  clock = lastRead + JWKS_STALE_MAX_MS - 1_000;
  assert.equal(await reasonOf(token(), EXPECT, jwks), "ok", "ancora dentro il giorno");
  clock = lastRead + JWKS_STALE_MAX_MS + 1_000;
  assert.equal(await reasonOf(token(), EXPECT, jwks), "jwks_non_disponibile", "più di un giorno: 503 come senza chiavi");
  // GitHub torna: si rilegge (passato il minuto) e vale di nuovo.
  down = false;
  clock += 61_000;
  assert.equal(await reasonOf(token(), EXPECT, jwks), "ok");
  // Mai lette e GitHub giù (o una risposta che non è un insieme di chiavi): non disponibile.
  const never = cachedJwks({ fetch: (async () => { throw new Error("rete giù"); }) as typeof fetch, now: () => NOW });
  assert.equal(await reasonOf(token(), EXPECT, never), "jwks_non_disponibile");
  const failing = cachedJwks({ fetch: (async () => new Response("errore", { status: 503 })) as typeof fetch, now: () => NOW });
  assert.equal(await reasonOf(token(), EXPECT, failing), "jwks_non_disponibile");
  const empty = cachedJwks({ fetch: (async () => new Response(JSON.stringify({ keys: [] }))) as typeof fetch, now: () => NOW });
  assert.equal(await reasonOf(token(), EXPECT, empty), "jwks_non_disponibile");
});

test("parseJwks: solo le chiavi RSA di firma, RS256 o senza alg, con un kid", () => {
  const base = jwkOf(good.publicKey, "a");
  const keys = parseJwks({
    keys: [
      base,
      { ...jwkOf(good.publicKey, "b"), use: "enc" },
      { ...jwkOf(good.publicKey, "c"), alg: "RS512" },
      { kty: "EC", kid: "d", crv: "P-256", x: "x", y: "y" },
      { ...jwkOf(good.publicKey, "e"), alg: undefined, use: undefined },
      { ...base, kid: undefined },
      { ...base, kid: "f", n: "non-valido" },
      "non un oggetto",
    ],
  });
  assert.deepEqual([...keys.keys()].sort(), ["a", "e"]);
  assert.equal(parseJwks(null).size, 0);
  assert.equal(parseJwks({ keys: "no" }).size, 0);
});
