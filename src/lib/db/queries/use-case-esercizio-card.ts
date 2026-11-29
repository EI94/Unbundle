import "server-only";
import { ensureDbSchema } from "@/lib/db/ensure-schema";
import { getAppUcExecutor } from "@/lib/db/uc-executor";
import { esercizioStoreReady } from "@/lib/db/queries/use-case-esercizio-ready";
import { logSafeError } from "@/lib/log/safe-error";
import { stoppedAgentsSql } from "@/lib/db/queries/use-case-esercizio";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * (Rilascio 8.3a, §4.2) Gli use case con l'agente fermo, fra quelli che chi guarda vede già (`useCaseIds`, la lista
 * della pagina): la card dice «Agente fermo», solo mentre è fermo. Il caso chiuso non conta (l'agente non torna); il caso
 * sospeso sì (Unbundle l'ha fermato). Nessun altro fatto esce: né il perché, né chi, né i numeri.
 *
 * Id in minuscolo; null senza la 0046 o con un guasto: la card resta com'era.
 */
export async function listStoppedAgents(workspaceId: string, useCaseIds: readonly string[]): Promise<string[] | null> {
  const ids = useCaseIds.filter((id) => UUID_RE.test(id));
  if (!UUID_RE.test(workspaceId) || ids.length === 0) return null;
  try {
    await ensureDbSchema();
    const executor = await getAppUcExecutor();
    if (!(await esercizioStoreReady(executor))) return null;
    const [rows] = await executor.batch([stoppedAgentsSql(workspaceId, ids)]);
    return rows.map((row) => String(row.use_case_id).toLowerCase());
  } catch (error) {
    logSafeError("use-case-hub", "stopped_agents_failed", error);
    return null;
  }
}
