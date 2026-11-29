import { after, NextResponse, type NextRequest } from "next/server";
import {
  SLACK_WORKSPACE_CONTEXT_COOKIE,
  SLACK_WORKSPACE_CONTEXT_MAX_AGE,
} from "@/lib/slack/workspace-context-cookie";
import { safeInternalCallbackUrl } from "@/lib/navigation/safe-callback-url";
import {
  isSessionCookieExpired,
  SESSION_COOKIE_NAME,
  STALE_SESSION_PARAM,
  STALE_SESSION_VALUE,
} from "@/lib/auth/session-signal";
import { notesViewAlias } from "@/lib/context/view-alias";
import { legacyRouteRedirect, stubLogEntry } from "@/lib/use-cases/legacy-routes";
import { isUseCaseHubWorkspace } from "@/lib/use-cases/rollout";
import { leakedKeysInUrl, URL_KEY_REFUSAL } from "@/lib/connector/url-key-guard";
import { logSafeError } from "@/lib/log/safe-error";

const SESSION_COOKIE = SESSION_COOKIE_NAME;

function nextWithPath(req: NextRequest) {
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-unbundle-pathname", req.nextUrl.pathname);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

/**
 * (8.3a, revisione di sicurezza) Ogni indirizzo di `/api/*`: una chiave dell'agente o della CI dentro l'indirizzo si revoca
 * subito e la richiesta si rifiuta (400), in ogni rotta, anche in quelle che non la usano. Gli altri indirizzi passano
 * senza niente: il controllo è una stringa, la revoca solo quando serve. Fuori dal proxy restano i percorsi OAuth della fase 2
 * del connettore (`/api/oauth/*`, `/api/mcp/connettore/*`, docs/connettore/OAUTH-FASE2.md §17): lì le chiavi le cerca e le
 * revoca il loro ingresso (`gateConnectorRequest`, `src/lib/connector/oauth/gate.ts`).
 */
function apiUrlGuard(req: NextRequest): NextResponse {
  const leaked = leakedKeysInUrl(req.url);
  if (leaked.length === 0) return NextResponse.next();
  // La revoca subito dopo la risposta (`after` vale anche nel proxy): la richiesta intanto si rifiuta.
  after(async () => {
    try {
      const { revokeCiKeysInUrl } = await import("@/lib/use-cases/cli/route-kit");
      await revokeCiKeysInUrl(leaked);
    } catch (error) {
      // La revoca fa del suo meglio: nel log una riga con un codice, mai la chiave né l'indirizzo.
      logSafeError("proxy", "url_key_revoke_failed", error);
    }
  });
  return NextResponse.json({ errore: { codice: "chiave_nell_indirizzo", messaggio: URL_KEY_REFUSAL } }, { status: 400, headers: { "cache-control": "no-store" } });
}

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.startsWith("/api/")) return apiUrlGuard(req);
  const sessionCookie = req.cookies.get(SESSION_COOKIE)?.value;
  // Un cookie scaduto/malformato è riconoscibile senza roundtrip (claim exp,
  // non è una verifica di firma: serve solo a cancellarlo, mai a dare accesso)
  // e va trattato come assenza di sessione, altrimenti /login ↔ /dashboard
  // rimbalzano all'infinito.
  const cookieExpired =
    sessionCookie != null && isSessionCookieExpired(sessionCookie);
  const hasSession = sessionCookie != null && !cookieExpired;
  const cleanup = (res: NextResponse) => {
    if (cookieExpired) res.cookies.delete(SESSION_COOKIE);
    return res;
  };

  const isAuthPage = pathname === "/login" || pathname === "/register";
  const isProtected = pathname.startsWith("/dashboard");
  const isInstallSlack =
    pathname === "/install/slack" || pathname === "/install/slack/";

  if ((isProtected || isInstallSlack) && !hasSession) {
    // Anche i vecchi link di revisione arrivati su Slack passano dal login:
    // generare qui un link pubblico lo darebbe a chiunque conosca due ID.
    const loginUrl = new URL("/login", req.url);
    loginUrl.searchParams.set("callbackUrl", pathname.replace(/\/$/, "") || "/");
    if (cookieExpired) {
      loginUrl.searchParams.set(STALE_SESSION_PARAM, STALE_SESSION_VALUE);
    }
    return cleanup(NextResponse.redirect(loginUrl));
  }

  if (isAuthPage && hasSession) {
    // Cookie presente ma sessione rifiutata lato server (revocata o utente
    // eliminato): mostra il login e cancella il cookie, altrimenti il
    // rimbalzo /login → /dashboard → /login diventa un loop infinito.
    if (
      req.nextUrl.searchParams.get(STALE_SESSION_PARAM) === STALE_SESSION_VALUE
    ) {
      const res = nextWithPath(req);
      res.cookies.delete(SESSION_COOKIE);
      return res;
    }
    const raw = req.nextUrl.searchParams.get("callbackUrl");
    const safe = safeInternalCallbackUrl(raw);
    if (safe) {
      return NextResponse.redirect(new URL(safe, req.url));
    }
    return NextResponse.redirect(new URL("/dashboard", req.url));
  }

  const dashWs = pathname.match(/^\/dashboard\/([0-9a-f-]{36})/i);
  // «Avvia la realizzazione» senza uno use case (docs/use-case/DESIGN.md §2.3, §2.4; PIANO-LAVORI
  // H6a): con l'area «Use case» accesa si sceglie lo use case nella Panoramica. (Rilascio 10, D9 (a))
  // Con l'area accesa anche la lista `/casi-duso` è in ritiro: le realizzazioni stanno nella
  // Panoramica, «In realizzazione». Qui e non in pagina, che sta sotto `casi-duso/loading.tsx` (un
  // 307 lì sarebbe un 200 con una meta refresh); 307 e non 308, come i moduli in ritiro: l'area si
  // può spegnere, e allora la lista torna. Solo l'interruttore del workspace, senza database; la
  // pagina d'arrivo ricontrolla chi guarda.
  if (dashWs?.[1] && hasSession && /^\/dashboard\/[^/]+\/casi-duso(?:\/nuovo)?\/?$/.test(pathname) && isUseCaseHubWorkspace(dashWs[1])) {
    const legacy = legacyRouteRedirect(pathname.replace(/\/$/, ""), req.nextUrl.searchParams);
    if (legacy) {
      console.info(JSON.stringify(stubLogEntry(legacy.from)));
      return NextResponse.redirect(new URL(legacy.to, req.url), 307);
    }
  }
  // (Rilascio 10, ondata 6a) Le «Fonti» di «Contesto» si chiamavano «Appunti»: `?vista=appunti` porta a `?vista=fonti`
  // con gli altri parametri (il `?fonte=` dei link della CLI). Qui e non in pagina, che sta sotto `contesto/loading.tsx`:
  // lì il 308 sarebbe un 200 con una meta refresh.
  const notesAlias = dashWs?.[1] && hasSession ? notesViewAlias(pathname, req.nextUrl.searchParams) : null;
  if (notesAlias) return NextResponse.redirect(new URL(notesAlias, req.url), 308);
  if (dashWs?.[1] && hasSession) {
    const res = nextWithPath(req);
    res.cookies.set(SLACK_WORKSPACE_CONTEXT_COOKIE, dashWs[1], {
      path: "/",
      maxAge: SLACK_WORKSPACE_CONTEXT_MAX_AGE,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
    });
    return res;
  }

  return cleanup(nextWithPath(req));
}

export const config = {
  matcher: ["/dashboard/:path*", "/login", "/register", "/install/slack", "/api/((?!oauth/|mcp/connettore/).*)"],
};
