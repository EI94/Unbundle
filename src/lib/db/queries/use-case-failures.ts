/**
 * B5 «Proposte di miglioramento»: i fallimenti di un caso per `GET /api/cli/esercizio?caso=&fallimenti=N` (il contratto in
 * docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5). Stub di B1: B5 scrive il corpo e la prova sul database.
 *
 * Solo conteggi per caso, dalle tabelle della 0045 (sintesi, esiti, giudizi, allarmi), dalle impostazioni di main (quali
 * giudici sono critici) e dalle evals di main (0036): mai un testo, mai una persona. Con la 0045 non pronta: null.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import type { UcExecutor } from "../uc-executor.ts";
import type { CaseFailureFacts } from "../../use-cases/factory/fallimenti.ts";
import { notYet } from "../../use-cases/valore/stub.ts";

export async function loadCaseFailures(executor: UcExecutor, target: { workspaceId: string; useCaseId: string }, days: number, now: Date): Promise<CaseFailureFacts | null> {
  return notYet("B5", "loadCaseFailures", executor, target, days, now);
}
