/**
 * La sonda della 0046 («Esercizio», rilascio 8.3a) per i moduli dell'esercizio: la stessa di `ensureDbSchema` e del doctor.
 * Falsa (o un guasto della sonda): `/api/agente/*` e `/api/ci/impostazioni` rispondono 503, la sezione «Esercizio» dice «Non
 * ancora disponibile» e nessuna lettura chiede le tabelle nuove.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`): lo usano anche il cron e le prove.
 */
import type { UcExecutor } from "../uc-executor.ts";
import { ESERCIZIO_PROBE_SQL } from "../use-case-hub-esercizio-ddl.ts";
import { raw, toStatement, ucSql } from "../../uc/sql/statement.ts";

export async function esercizioStoreReady(executor: UcExecutor): Promise<boolean> {
  try {
    const [rows] = await executor.batch([toStatement(ucSql`SELECT ${raw(ESERCIZIO_PROBE_SQL)} AS ready`)]);
    return rows[0]?.ready === true;
  } catch {
    return false;
  }
}
