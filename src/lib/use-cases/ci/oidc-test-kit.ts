/**
 * Solo per i test con Node: nessun file dell'app lo importa. Un GitHub finto per il token OIDC della CI (impostazioni e
 * prove G2 solo dalla CI di main), senza rete:
 * - una coppia di chiavi RSA generata qui: l'insieme pubblico risponde all'indirizzo di GitHub con una `fetch` finta messa
 *   al posto di quella globale (le richieste al database di prova passano ancora dal trasporto locale, che avvolge ogni
 *   `fetch`; gli altri indirizzi vanno alla `fetch` di prima, come senza il finto);
 * - `token()`: il token di un push su main, firmato con la chiave di GitHub finta (o con un'altra, per le prove della firma);
 * - `down()`: GitHub non risponde; `later()`: `Date.now` va avanti (l'insieme si rilegge al più una volta al minuto).
 * `restore()` rimette la `fetch` e l'orologio di prima.
 */
import { generateKeyPairSync, sign } from "node:crypto";
import { GITHUB_OIDC_ISSUER, GITHUB_OIDC_JWKS_URL, OIDC_MAIN_REF, UNBUNDLE_OIDC_AUDIENCE } from "./oidc.ts";

/** Il `kid` della chiave di GitHub finta. */
export const FAKE_GITHUB_KID = "github-finto-1";

export interface FakeGithubOidc {
  /**
   * Il token di un push su main di `repository`, sul commit `sha`. `claims` cambia le affermazioni (undefined le toglie);
   * `signer: "altra"` firma con una chiave che GitHub non ha; `kid` ne mette un altro nell'intestazione.
   */
  token(o: { repository: string; sha: string; claims?: Record<string, unknown>; signer?: "github" | "altra"; kid?: string }): string;
  /** L'intestazione con il token, per una richiesta. */
  header(o: Parameters<FakeGithubOidc["token"]>[0]): Record<string, string>;
  /** GitHub non risponde (true) o risponde di nuovo (false). */
  down(on: boolean): void;
  /** L'orologio di `Date.now` va avanti di `ms`. */
  later(ms: number): void;
  /** Quante volte l'app ha letto l'insieme delle chiavi. */
  reads(): number;
  restore(): void;
}

export function installFakeGithubOidc(): FakeGithubOidc {
  const github = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwks = { keys: [{ ...github.publicKey.export({ format: "jwk" }), kid: FAKE_GITHUB_KID, use: "sig", alg: "RS256" }] };
  let isDown = false;
  let reads = 0;
  let offset = 0;
  const realNow = Date.now;
  Date.now = () => realNow() + offset;
  const previous = globalThis.fetch;
  const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== GITHUB_OIDC_JWKS_URL) return previous(input, init);
    reads += 1;
    if (isDown) throw new Error("GitHub finto: non risponde");
    return new Response(JSON.stringify(jwks), { status: 200, headers: { "content-type": "application/json" } });
  };
  globalThis.fetch = fake as typeof fetch;

  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const token: FakeGithubOidc["token"] = (o) => {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: "RS256", typ: "JWT", kid: o.kid ?? FAKE_GITHUB_KID };
    const claims = {
      iss: GITHUB_OIDC_ISSUER,
      aud: UNBUNDLE_OIDC_AUDIENCE,
      iat: now - 5,
      nbf: now - 5,
      exp: now + 300,
      repository: o.repository,
      repository_id: "123456789",
      repository_owner: o.repository.split("/")[0],
      ref: OIDC_MAIN_REF,
      event_name: "push",
      sha: o.sha,
      run_id: "71234567890",
      run_attempt: "1",
      workflow_ref: `${o.repository}/.github/workflows/unbundle.yml@${OIDC_MAIN_REF}`,
      actor: "persona-della-ci",
      ...o.claims,
    };
    const data = `${b64(header)}.${b64(claims)}`;
    return `${data}.${sign("RSA-SHA256", Buffer.from(data), o.signer === "altra" ? other.privateKey : github.privateKey).toString("base64url")}`;
  };
  return {
    token,
    header: (o) => ({ "x-unbundle-oidc": token(o) }),
    down: (on) => {
      isDown = on;
    },
    later: (ms) => {
      offset += ms;
    },
    reads: () => reads,
    restore: () => {
      Date.now = realNow;
      globalThis.fetch = previous;
    },
  };
}
