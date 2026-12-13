import { saveReferentMeasure } from "@/lib/db/queries/use-case-referent-public";
import { handleReferentPublic, outcomeResponse } from "../handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * (Rilascio 8.3b) `POST /api/rispondi/[token]/misura` `RispondiMisuraBody`: la risposta del referente sulla misura del mese di
 * un beneficio («Sì», «Di meno», «Di più» con i numeri, «Non so», la cifra in euro), con le difese di sempre (scrittura,
 * limiti per IP e per link come una bozza: ogni tocco si salva). Risponde `{ ok: true, data: RispondiMisuraValue }`, oppure
 * `dati_non_validi` (400, con il campo), `misura_chiusa` (409), `link_non_valido` (404). Nessuna e-mail: la campanella del
 * team è nella stessa transazione.
 */
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return handleReferentPublic(request, token, { write: true, rate: "bozza" }, async ({ link, body, now }) => outcomeResponse(await saveReferentMeasure(link, body, now)));
}
