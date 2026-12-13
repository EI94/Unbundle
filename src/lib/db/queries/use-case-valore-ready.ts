/**
 * La sonda della 0046 («Valore e ricette», rilascio 8.3b) per i moduli dei pacchetti B2-B5: la stessa di `ensureDbSchema` e
 * del doctor. Falsa (o un guasto della sonda): nessuna lettura chiede le tabelle o la colonna nuove; la misura del mese, il
 * valore misurato, il pannello «Ricette» e le proposte non ci sono e il resto va come prima. Chi legge anche le sintesi
 * delle esecuzioni (B2, B3, B4, B5) chiede in più `esercizioStoreReady` (la 0045).
 *
 * Modulo senza import dell'app (`@/…`, `server-only`): lo usano anche il cron e le prove.
 */
import type { UcExecutor } from "../uc-executor.ts";
import { VALORE_PROBE_SQL } from "../use-case-hub-valore-ddl.ts";
import { raw, toStatement, ucSql } from "../../uc/sql/statement.ts";

export async function valoreStoreReady(executor: UcExecutor): Promise<boolean> {
  try {
    const [rows] = await executor.batch([toStatement(ucSql`SELECT ${raw(VALORE_PROBE_SQL)} AS ready`)]);
    return rows[0]?.ready === true;
  } catch {
    return false;
  }
}
