import { ciKeyRepositoryPin, findCiKeyCase } from "@/lib/db/queries/use-case-ci-keys";
import { esercizioStoreReady, saveAgentSettings } from "@/lib/db/queries/use-case-esercizio";
import { ciCaseFailureCode } from "@/lib/use-cases/ci/api";
import { ciError, ciMethodNotAllowed, openCi, runCiWrite } from "@/lib/use-cases/ci/route-kit";
import { cliError, readCliBody } from "@/lib/use-cases/cli/route-kit";
import { parseAgentSettings } from "@/lib/use-cases/esercizio/inputs";
import { fromMainStamp } from "@/lib/use-cases/ci/from-main";
import { OIDC_HEADER, OIDC_MAIN_REF, githubJwksSource, verifyGithubOidc } from "@/lib/use-cases/ci/oidc";
import { logSafeError } from "@/lib/log/safe-error";

/**
 * `POST /api/ci/impostazioni` (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §4.1): le impostazioni di
 * `agent.yaml` di main (ricetta, profilo, gradini, soglie, allarmi, giudici, benefici, tracce) che la CI manda a ogni unione
 * che tocca un caso, con la chiave della CI (`Authorization: Bearer ub_ci_…`) e `Idempotency-Key:
 * gh-<esecuzione>-<caso>-impostazioni`. Il caso: registrato sul repository della chiave e nel suo workspace, aperto. Le
 * difese e gli errori sono quelli di `/api/ci/evals`; senza la 0045, 503. L'ultimo invio vale.
 *
 * (Impostazioni solo dalla CI di main, decisione del titolare) La chiave della CI è un segreto del repository: un ramo
 * qualunque può leggerlo. Le impostazioni si scrivono solo con il token OIDC di GitHub Actions in `X-Unbundle-Oidc`
 * (`verifyGithubOidc`: un push su `refs/heads/main` del repository della chiave, sul `commit` del corpo), e si scrivono con
 * il segno «da main»; senza token, o con un token che non vale, 403 `solo_da_main` (il motivo solo nel log, mai il token);
 * con le chiavi di GitHub che non si leggono, 503 `oidc_non_disponibile`. La chiave si lega al `repository_id` del suo primo
 * token verificato (`ciKeyRepositoryPin`): un token di un altro repository con lo stesso nome, 403 `altro_repository`.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const opened = await openCi(request, { method: "POST", write: true });
  if (!opened.ok) return opened.response;
  const { principal, executor, area } = opened.value;
  const read = await readCliBody(request);
  if (!read.ok) return read.response;
  if (area !== "accesa") return ciError("non_trovato");
  const found = await findCiKeyCase(executor, principal, read.body.caso);
  if (!found.ok) return ciError(ciCaseFailureCode(found.code));
  if (!(await esercizioStoreReady(executor))) return ciError("non_disponibile", { "Retry-After": "60" });
  const parsed = parseAgentSettings(read.body);
  if (!parsed.ok) return cliError(400, "dati_non_validi", parsed.message);
  const token = request.headers.get(OIDC_HEADER);
  const pinned = token ? await ciKeyRepositoryPin(executor, principal, { withSettings: true }) : null;
  const oidc = await verifyGithubOidc(token, { repository: principal.repo, repositoryId: pinned, refs: [OIDC_MAIN_REF], sha: parsed.value.commit }, { jwks: githubJwksSource(), now: Date.now });
  if (!oidc.ok) {
    // Solo il motivo, come codice: mai il token.
    const error = { name: "OidcRefused", code: oidc.reason };
    logSafeError("ci", "impostazioni non da main", error);
    if (oidc.reason === "jwks_non_disponibile") return ciError("oidc_non_disponibile", { "Retry-After": "60" });
    return ciError(oidc.reason === "repository_id" ? "altro_repository" : "solo_da_main");
  }
  const stamp = fromMainStamp(oidc.claims, principal.keyId, new Date());
  const target = { workspaceId: principal.workspaceId, useCaseId: found.value.useCaseId };
  return runCiWrite(request, opened.value, "impostazioni", read.body, async () => {
    const r = await saveAgentSettings(executor, target, parsed.value, stamp);
    return r.ok ? { ok: true, value: { ricevute: true } } : r;
  });
}

/** Solo scrittura: 405, dopo le difese (una chiave nell'indirizzo si revoca anche qui). */
export async function GET(request: Request): Promise<Response> {
  return ciMethodNotAllowed(request, "POST");
}
