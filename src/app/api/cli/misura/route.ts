import { readCliMeasure } from "@/lib/db/queries/use-case-misura";
import { resolveCliCase } from "@/lib/use-cases/cli/case";
import { cliError, cliJson, openCli } from "@/lib/use-cases/cli/route-kit";
import { parseMeasureMonth } from "@/lib/use-cases/misura/inputs";
import { MEASURE_TEXT } from "@/lib/use-cases/misura/text";

/**
 * `unbundle misura [<ID>] [--mese 2027-03]` (rilascio 8.3b, B2; RILASCIO-8.3-SPEC.md §4.3 «Modello e plugin»): la misura
 * del mese proposta e il suo stato, con le difese di `/api/cli/*` e il caso con il predicato (`resolveCliCase`, che vuole chi
 * legge il progetto: `canReadFactory`, anche «Solo questo use case» che lo costruisce).
 *
 * - GET `?caso=&mese=`: il mese chiesto (passato, `AAAA-MM`) o l'ultimo con una misura; ore e stati, il blocco da stampare.
 *   Mai euro (nemmeno a chi li vede nella pagina: la CLI non li porta), mai chi ha risposto.
 * - Senza la 0046: 503 «non ancora disponibile». La CLI di prima (senza `unbundle misura`) non chiama questa rotta; una CLI
 *   nuova con un Unbundle di prima riceve 404 e dice che la funzione non c'è ancora.
 */
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const opened = await openCli(request, { method: "GET", write: false });
  if (!opened.ok) return opened.response;
  const params = new URL(request.url).searchParams;
  const resolved = await resolveCliCase(opened.value, params.get("caso"));
  if (!resolved.ok) return resolved.response;
  const c = resolved.value;
  const month = parseMeasureMonth(params.get("mese"), new Date());
  if (!month.ok) return cliError(400, "mese", month.message);
  const payload = await readCliMeasure(opened.value.executor, { ...c.target, code: c.useCase.code }, month.value);
  if (!payload) return cliError(503, "non_disponibile", MEASURE_TEXT.refusals.non_disponibile, { "Retry-After": "60" });
  return cliJson(payload);
}
