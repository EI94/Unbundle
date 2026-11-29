import { appConnectorGateDeps } from "@/lib/connector/app-deps";
import { oauthPlaceholderResponse } from "@/lib/connector/oauth/gate";

/**
 * Segnaposto dei percorsi OAuth della fase 2 del connettore (`/api/oauth/*`, docs/connettore/OAUTH-FASE2.md §3), che restano
 * fuori dal proxy (§17): una chiave dell'agente o della CI dentro l'indirizzo si revoca, un token dell'organizzazione si
 * segna «esposto»; poi 404, come prima, per ogni metodo (un metodo non esportato lo gestirebbe Next da solo). Le rotte vere
 * della fase 2 (`authorize`, `token`, `register`) avranno la loro cartella e vinceranno su questa; chiamano per prima
 * `screenOauthRequest`.
 */
export const runtime = "nodejs";

async function handle(request: Request): Promise<Response> {
  return oauthPlaceholderResponse(request, appConnectorGateDeps());
}

export async function GET(request: Request) {
  return handle(request);
}

export async function HEAD(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}

export async function PUT(request: Request) {
  return handle(request);
}

export async function PATCH(request: Request) {
  return handle(request);
}

export async function DELETE(request: Request) {
  return handle(request);
}

export async function OPTIONS(request: Request) {
  return handle(request);
}
