import { findCiKeyCase } from "@/lib/db/queries/use-case-ci-keys";
import { esercizioStoreReady, saveAgentSettings } from "@/lib/db/queries/use-case-esercizio";
import { ciCaseFailureCode } from "@/lib/use-cases/ci/api";
import { ciError, ciMethodNotAllowed, openCi, runCiWrite } from "@/lib/use-cases/ci/route-kit";
import { cliError, readCliBody } from "@/lib/use-cases/cli/route-kit";
import { parseAgentSettings } from "@/lib/use-cases/esercizio/inputs";

/**
 * `POST /api/ci/impostazioni` (rilascio 8.3a; docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md §4.1): le impostazioni di
 * `agent.yaml` di main (ricetta, profilo, gradini, soglie, allarmi, giudici, benefici, tracce) che la CI manda a ogni unione
 * che tocca un caso, con la chiave della CI (`Authorization: Bearer ub_ci_…`) e `Idempotency-Key:
 * gh-<esecuzione>-<caso>-impostazioni`. Il caso: registrato sul repository della chiave e nel suo workspace, aperto. Le
 * difese e gli errori sono quelli di `/api/ci/evals`; senza la 0046, 503. L'ultimo invio vale.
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
  const target = { workspaceId: principal.workspaceId, useCaseId: found.value.useCaseId };
  return runCiWrite(request, opened.value, "impostazioni", read.body, async () => {
    const r = await saveAgentSettings(executor, target, parsed.value, "ci");
    return r.ok ? { ok: true, value: { ricevute: true } } : r;
  });
}

/** Solo scrittura: 405, dopo le difese (una chiave nell'indirizzo si revoca anche qui). */
export async function GET(request: Request): Promise<Response> {
  return ciMethodNotAllowed(request, "POST");
}
