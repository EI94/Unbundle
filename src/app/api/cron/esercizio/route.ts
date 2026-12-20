import { ucLsDomains } from "@/lib/db/queries/uc-access";
import { dispatchDue } from "@/lib/db/queries/uc-notifications-dispatch";
import { runImprovementReminders } from "@/lib/db/queries/factory-improvements";
import { runExerciseCron } from "@/lib/db/queries/use-case-esercizio-check";
import { getAppUcExecutor } from "@/lib/db/uc-executor";
import { logSafeError } from "@/lib/log/safe-error";
import { checkCronAuthorization } from "@/lib/uc/notify/cron-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const NO_STORE = { "Cache-Control": "no-store" } as const;
const LOG_SCOPE = "esercizio/cron";
/** Il giro dei casi e poi le e-mail: insieme stanno sotto i 120 secondi della funzione. */
const CHECK_BUDGET_MS = 80_000;

function plain(status: number, body: string): Response {
  return new Response(body, { status, headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" } });
}

/**
 * Il giro di ogni giorno dell'esercizio (rilascio 8.3a, §4.2 «Cron», D6): il controllo di ogni caso con l'agente (il
 * silenzio, l'accordo della settimana, i gradini pronti, la prova finita, un caso sospeso o chiuso), poi la conservazione
 * (esecuzioni e giudizi 12 mesi, allarmi 24, chiavi finite 12). Il controllo vero è a ogni sintesi e a ogni battito: questo
 * giro prende quello che lì non si vede, come un agente che tace. In quest'ordine: anteprima di Vercel → 404 (le anteprime
 * usano il database di produzione); `CRON_SECRET` mancante o diverso → 401; poi il giro. Le e-mail d'allarme partono subito
 * dopo, senza aspettare la finestra 9-18. Risponde e scrive nei log solo conteggi.
 *
 * (8.3b, B5) Per ultimo l'avviso delle proposte di miglioramento ferme da 5 giorni lavorativi (`runImprovementReminders`): la
 * campanella `miglioramento`, una volta per proposta, a chi costruisce i casi toccati. Un errore lì non ferma il giro. (B6b)
 * Dopo le e-mail d'allarme, che hanno fretta: un giro lungo di avvisi non le lascia fuori dai 120 secondi, e un avviso che
 * non parte oggi parte domani.
 */
export async function GET(request: Request): Promise<Response> {
  if (process.env.VERCEL_ENV === "preview") return plain(404, "Not found");
  const auth = checkCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET);
  if (auth !== "ok") {
    if (auth === "segreto_mancante") console.error(`[${LOG_SCOPE}] cron_secret_mancante`);
    return plain(401, "Unauthorized");
  }
  const started = Date.now();
  try {
    const executor = await getAppUcExecutor();
    const s = await runExerciseCron(executor, { lsDomains: ucLsDomains(), budgetMs: CHECK_BUDGET_MS });
    if (!s.ready) return plain(503, "Unavailable");
    let sent = 0;
    for (const caseId of s.dossiersWithEmails) {
      try {
        await dispatchDue({ caseId });
        sent++;
      } catch (error) {
        logSafeError(LOG_SCOPE, "email", error);
      }
    }
    const reminders = await runImprovementReminders(executor, new Date(), { lsDomains: ucLsDomains() }).catch((error: unknown) => {
      logSafeError(LOG_SCOPE, "avvisi_proposte", error);
      return { reminded: 0, errors: 1 };
    });
    const body = {
      checked: s.checked,
      opened: s.opened,
      closed: s.closed,
      fellBack: s.fellBack,
      stopped: s.stopped,
      errors: s.errors,
      runsDeleted: s.runsDeleted,
      judgmentsDeleted: s.judgmentsDeleted,
      alertsDeleted: s.alertsDeleted,
      keysDeleted: s.keysDeleted,
      dossiersWithEmails: sent,
      improvementsReminded: reminders.reminded,
      improvementErrors: reminders.errors,
    };
    console.info(`[${LOG_SCOPE}] giro`, JSON.stringify({ ...body, durationMs: Date.now() - started }));
    return Response.json({ job: "esercizio", ...body }, { headers: NO_STORE });
  } catch (error) {
    logSafeError(LOG_SCOPE, "giro_non_riuscito", error, { durationMs: Date.now() - started });
    return plain(503, "Unavailable");
  }
}
