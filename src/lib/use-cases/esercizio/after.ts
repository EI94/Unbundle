import "server-only";
/**
 * Il controllo dell'esercizio dopo la risposta (rilascio 8.3a, §2.3 e D6): a ogni sintesi, battito e lettura dello stato
 * Unbundle controlla gli allarmi del caso, al massimo una volta al minuto (`runExerciseCheck` lo misura sul database). Gira
 * dopo la risposta (`after()`), così l'agente non aspetta; le e-mail d'allarme partono subito dopo, senza aspettare la
 * finestra 9-18 (se non partono, le riprende il cron). Nei log solo codici, nell'area `agente`.
 */
import { after } from "next/server";
import { ucLsDomains } from "@/lib/db/queries/uc-access";
import { dispatchDue } from "@/lib/db/queries/uc-notifications-dispatch";
import { runExerciseCheck } from "@/lib/db/queries/use-case-esercizio-check";
import { getAppUcExecutor } from "@/lib/db/uc-executor";
import { logSafeError } from "@/lib/log/safe-error";

/** Il controllo del caso dopo la risposta, e le e-mail che ha messo in coda. */
export function checkAfterResponse(target: { workspaceId: string; useCaseId: string }): void {
  after(async () => {
    try {
      const executor = await getAppUcExecutor();
      const r = await runExerciseCheck(executor, target, { lsDomains: ucLsDomains() });
      if (r.dossierId && r.emails > 0) await dispatchDue({ caseId: r.dossierId });
    } catch (error) {
      logSafeError("agente", "controllo", error);
    }
  });
}

/** Le e-mail messe in coda da un'azione delle persone (fermo, riacceso, gradini): partono subito dopo la risposta. */
export function dispatchAfterResponse(dossierId: string | null): void {
  if (!dossierId) return;
  after(async () => {
    try {
      await dispatchDue({ caseId: dossierId });
    } catch (error) {
      logSafeError("esercizio", "email", error);
    }
  });
}
