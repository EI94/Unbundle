/**
 * L'ingresso dei percorsi OAuth della fase 2 del connettore (`/api/oauth/*`, docs/connettore/OAUTH-FASE2.md §3). Restano fuori
 * dal proxy (§17), quindi i token dentro l'indirizzo li cercano loro, con lo stesso controllo del connettore
 * (`screenTokensInUrl`): i token dell'organizzazione si segnano «esposti», le chiavi della CI e dell'agente si revocano.
 *
 * - Oggi le rotte non ci sono: la rotta segnaposto `src/app/api/oauth/[...path]/route.ts` fa il controllo e risponde 404,
 *   come prima (`oauthPlaceholderResponse`).
 * - Le rotte vere della fase 2 chiamano per prima `screenOauthRequest` (una prova lo tiene fermo per ogni `route.ts` sotto
 *   `src/app/api/oauth/`).
 *
 * Modulo puro: le dipendenze arrivano da fuori (nell'app `appConnectorGateDeps`); gira con `node --test`.
 */
import { screenTokensInUrl, type TokenScreenDeps } from "../gate.ts";
import { hygieneError } from "../http-hygiene.ts";

/** Il primo passo di ogni rotta OAuth: con un token nell'indirizzo 400 `token_in_url` (dopo averlo segnato o revocato), se no null. */
export async function screenOauthRequest(request: Request, deps: TokenScreenDeps): Promise<Response | null> {
  return (await screenTokensInUrl(request.url, deps)) ? hygieneError("token_in_url") : null;
}

/** La rotta segnaposto di `/api/oauth/*`, finché la fase 2 non c'è: il controllo dei token, poi 404 come prima, per ogni metodo. */
export async function oauthPlaceholderResponse(request: Request, deps: TokenScreenDeps): Promise<Response> {
  await screenTokensInUrl(request.url, deps);
  return hygieneError("not_found");
}
