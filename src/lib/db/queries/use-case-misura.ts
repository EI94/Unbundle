/**
 * B2 «Misura del mese»: le letture e le scritture di `use_case_value_measures` (RILASCIO-8.3-SPEC.md §2.6, §4.3; il contratto
 * in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B2). Stub di B1: B2 scrive i corpi e le prove sul database
 * (`use-case-misura.integration.test.ts`).
 *
 * - Solo B2 scrive `use_case_value_measures` (B3 la legge con `valueMeasureColumns` di `valore/rows.ts`). Una riga per use
 *   case, mese e beneficio (`ON CONFLICT (use_case_id, month, benefit_key) DO NOTHING`).
 * - La misura sta accanto alla richiesta al referente, come la conferma della 5.1: se allo stesso referente c'è già una
 *   richiesta viva su quello use case, la misura entra lì (un link solo); se no nasce una richiesta che porta solo la misura,
 *   con il link di 14 giorni (`MEASURE_LINK_DAYS`) e l'e-mail del modello `richiesta` con il testo della misura
 *   (`misura_del_mese`). Le tabelle del referente non cambiano: nessun modello nuovo nella coda delle e-mail.
 * - Una richiesta scaduta o revocata lascia le sue misure ancora `proposta` come `senza_risposta`. I promemoria di oggi
 *   (`promemoria_1`, `promemoria_2`) contano la misura come una domanda.
 * - **La regola del ritorno indietro** (`VALORE_ROLLBACK_REVOKE_SQL`, RUNBOOK §10.31): una richiesta «con la sola misura» è
 *   una richiesta con righe qui e senza domande né conferma della 5.1. Se B2 aggiunge altro a queste richieste, aggiorna
 *   quella SQL e la sua prova.
 * - Le notifiche: `misura` in campanella quando arriva una risposta (al responsabile del caso e a chi rivede il portafoglio:
 *   chi può usare «Chiedi al referente»), mai a chi ha risposto. Nessuna e-mail al team.
 * - Le tabelle del referente che questo modulo tocca (B2 lo aggiunge all'elenco `TABLE_FILES` di
 *   `referent.source.test.ts`, subito dopo `use-case-referent-dispatch.ts`, quando le nomina nel codice):
 *   `use_case_referent_requests` (la richiesta, nuova o già viva), `use_case_referent_tokens` (il link),
 *   `use_case_referent_emails` e `use_case_referent_email_items` (l'e-mail e i promemoria), `use_case_referent_checks` (i
 *   minuti di prima, dalla 5.1), `use_case_notifications` (la campanella `misura`).
 *
 * Modulo senza import dell'app (`@/…`, `server-only`): lo usano il cron, le rotte e le prove.
 */
import type { UcExecutor } from "../uc-executor.ts";
import type { Result } from "../../uc/types.ts";
import type { MeasurePanelView } from "../../use-cases/misura/view.ts";
import type { CliMisuraResponse, MonthCode, RispondiMisuraBody, RispondiMisuraValue, ValueMeasureRow, ValueTodo, ValueTodoInput } from "../../use-cases/valore/contract.ts";
import { notYet, stubbed } from "../../use-cases/valore/stub.ts";

/** Uno use case nel suo workspace (come `ExerciseTarget`). */
export interface MeasureTarget {
  workspaceId: string;
  useCaseId: string;
}

/** I conteggi del passo del cron dei giorni feriali (`runReferentCron`): solo numeri. */
export interface MeasureCronCounts {
  /** Le righe nuove (use case × beneficio) del mese preparato. */
  prepared: number;
  /** Le richieste nuove con la sola misura. */
  requests: number;
  /** Le misure entrate in una richiesta già viva dello stesso referente. */
  joined: number;
  /** Gli use case senza referente: la misura resta `proposta`, senza richiesta («Da fare per te»). */
  noReferent: number;
  /** Le misure passate a `senza_risposta` (richiesta scaduta o revocata). */
  unanswered: number;
}

/**
 * Il passo nuovo del cron dei giorni feriali (§4.3 «API e lavori»): dal primo giorno lavorativo del mese, nella finestra
 * d'invio di Roma, prepara le misure del mese prima per ogni use case con l'agente al lavoro (dossier da «In rodaggio» in
 * poi, e almeno un'esecuzione nel mese) e le richieste; segna `senza_risposta` le misure delle richieste chiuse senza risposta.
 */
export async function runMeasureCron(executor: UcExecutor, o: { now: Date; env: Readonly<Record<string, string | undefined>>; lsDomains: readonly string[] }): Promise<MeasureCronCounts> {
  return notYet("B2", "runMeasureCron", executor, o);
}

/** Le misure di una richiesta, per la pagina del referente (nell'ordine dei benefici dello use case). */
export async function readMeasuresForRequest(executor: UcExecutor, workspaceId: string, requestId: string): Promise<ValueMeasureRow[]> {
  return notYet("B2", "readMeasuresForRequest", executor, workspaceId, requestId);
}

/** La risposta del referente dal link (`POST /api/rispondi/[token]/misura`): scrive la riga e la campanella `misura`. */
export async function saveMeasureAnswer(executor: UcExecutor, link: { workspaceId: string; useCaseId: string; requestId: string }, body: RispondiMisuraBody, now: Date): Promise<Result<RispondiMisuraValue>> {
  return notYet("B2", "saveMeasureAnswer", executor, link, body, now);
}

/** «Esercizio» › «Misura del mese»; null con la 0046 non pronta. */
export async function loadMeasurePanel(executor: UcExecutor, target: MeasureTarget, viewer: { userId: string; seesEuros: boolean; canAsk: boolean }, now: Date): Promise<MeasurePanelView | null> {
  return notYet("B2", "loadMeasurePanel", executor, target, viewer, now);
}

/**
 * «Chiedi di nuovo»: una richiesta nuova per un mese senza risposta (o «Non so»), allo stesso referente o a un altro
 * (`contactId`). Lo può fare chi può già usare «Chiedi al referente» su quello use case.
 */
export async function askMeasureAgain(executor: UcExecutor, target: MeasureTarget, actor: { userId: string; requesterName: string | null }, input: { month: MonthCode; contactId: string | null }, now: Date): Promise<Result<{ requestId: string }>> {
  return notYet("B2", "askMeasureAgain", executor, target, actor, input, now);
}

/** `GET /api/cli/misura?caso=&mese=`; null con la 0046 non pronta. */
export async function readCliMeasure(executor: UcExecutor, target: MeasureTarget & { code: string }, month: MonthCode | null): Promise<CliMisuraResponse | null> {
  return notYet("B2", "readCliMeasure", executor, target, month);
}

/**
 * Cucitura con B4: le voci `valore_misura` e `valore_referente` di «Da fare per te», al responsabile del caso (`ls_lead`).
 * Risponde `[]` con la 0046 non pronta. Stub neutro finché B2 non la scrive.
 */
export async function measureTodos(executor: UcExecutor, input: ValueTodoInput): Promise<ValueTodo[]> {
  stubbed(executor, input);
  return [];
}
