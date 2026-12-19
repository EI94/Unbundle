/**
 * La sonda della 0046 («Valore e ricette», rilascio 8.3b) per i moduli dei pacchetti B2-B5: la stessa di `ensureDbSchema` e
 * del doctor. Falsa (o un guasto della sonda): nessuna lettura chiede le tabelle o la colonna nuove; la misura del mese, il
 * valore misurato, il pannello «Ricette» e le proposte non ci sono e il resto va come prima. Chi legge anche le sintesi
 * delle esecuzioni (B2, B3, B4, B5) chiede in più `esercizioStoreReady` (la 0045).
 *
 * (B6b) Vera, si ricorda per l'esecutore che l'ha data (come `programStoreReady`): le tabelle non spariscono, e un ritorno
 * indietro rimette il codice di prima. L'app ha un esecutore solo (`getAppUcExecutor`), quindi una sonda per processo; un
 * esecutore nuovo (un altro database, una prova) si chiede di nuovo. Falsa o guasta non si ricorda: il self-heal può
 * arrivare al giro dopo.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`): lo usano anche il cron e le prove.
 */
import type { UcExecutor } from "../uc-executor.ts";
import { VALORE_PROBE_SQL } from "../use-case-hub-valore-ddl.ts";
import { raw, toStatement, ucSql } from "../../uc/sql/statement.ts";

/** Gli esecutori che hanno già risposto «vera». */
let ready = new WeakSet<UcExecutor>();

export async function valoreStoreReady(executor: UcExecutor): Promise<boolean> {
  if (ready.has(executor)) return true;
  try {
    const [rows] = await executor.batch([toStatement(ucSql`SELECT ${raw(VALORE_PROBE_SQL)} AS ready`)]);
    const ok = rows[0]?.ready === true;
    if (ok) ready.add(executor);
    return ok;
  } catch {
    return false;
  }
}

/** Solo per le prove: dimentica le sonde vere, come un processo nuovo prima del self-heal. */
export function forgetValoreStoreReadyForTests(): void {
  ready = new WeakSet<UcExecutor>();
}
