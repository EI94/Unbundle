/**
 * B5 «Proposte di miglioramento»: `factory_improvements` dal webhook di GitHub, la coda della fabbrica, gli avvisi e la voce
 * `valore_migliora` (RILASCIO-8.3-SPEC.md §2.7, §4.3; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5).
 * Stub di B1: B5 scrive i corpi e le prove sul database.
 *
 * - **Solo B5 scrive `factory_improvements`**: una riga per PR (per workspace; per il repository modello senza workspace),
 *   con `ON CONFLICT` sugli indici unici parziali e il confronto di `gh_updated_at` (un evento più vecchio non cambia
 *   niente; un evento ripetuto non cambia niente). Mai chi ha aperto o approvato la PR, mai il titolo o il corpo.
 * - Il repository modello non è di nessun workspace: le sue PR (ambito `modello`) le vede solo Lateral Space, in ogni
 *   workspace. Un repository di famiglia è quello di `use_case_factory_repos` (o di `use_case_repos`) di un workspace.
 * - La campanella `miglioramento` (una riga per use case in `use_case_notifications`; B5 aggiunge il modulo all'elenco
 *   `TABLE_FILES` di `referent.source.test.ts`, subito dopo `use-case-tasks-notices.ts`): quando una proposta di un caso o di
 *   una famiglia si apre (non in bozza) e, una volta, dopo 5 giorni lavorativi ferma (`reminded_at`), a chi costruisce i casi
 *   toccati. Mai al modello.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import type { UcExecutor } from "../uc-executor.ts";
import type { FactoryImprovementsView, ValueTodo, ValueTodoInput } from "../../use-cases/valore/contract.ts";
import { notYet, stubbed } from "../../use-cases/valore/stub.ts";

/**
 * Dal webhook (`src/app/api/github/webhook/route.ts`, dopo `applyGithubEvent`): una PR di una proposta o di una ricetta
 * nuova, scritta o aggiornata. `useCaseIds`: gli use case con una campanella nuova (per le e-mail dopo la risposta, se B5 ne
 * manda; la specifica non ne chiede).
 */
export async function applyImprovementEvent(executor: UcExecutor, input: { event: string; payload: unknown }): Promise<{ esito: "applicato" | "ignorato" | "non_disponibile"; useCaseIds: string[] }> {
  return notYet("B5", "applyImprovementEvent", executor, input);
}

/**
 * Cucitura con B4: la coda delle proposte per il pannello «Ricette», per chi guarda. Null con la 0046 non pronta o senza
 * niente da mostrare. Stub neutro (null) finché B5 non la scrive.
 */
export async function loadFactoryImprovements(
  executor: UcExecutor,
  input: {
    workspaceId: string;
    userId: string;
    isLateralSpace: boolean;
    /** I casi che la pagina mostra a chi guarda, con il loro repository. */
    cases: ReadonlyArray<{ useCaseId: string; caseId: string; code: string; repo: string | null }>;
    builderOf: ReadonlySet<string>;
    now: Date;
  },
): Promise<FactoryImprovementsView | null> {
  stubbed(executor, input);
  return null;
}

/** Il passo nuovo del cron di ogni giorno dell'esercizio (`/api/cron/esercizio`): gli avvisi dopo 5 giorni lavorativi. */
export async function runImprovementReminders(executor: UcExecutor, now: Date): Promise<{ reminded: number }> {
  return notYet("B5", "runImprovementReminders", executor, now);
}

/**
 * Cucitura con B4: la voce `valore_migliora` di «Da fare per te», a chi costruisce il caso. Risponde `[]` con la 0046 o la
 * 0045 non pronte. Stub neutro finché B5 non la scrive.
 */
export async function improvementTodos(executor: UcExecutor, input: ValueTodoInput): Promise<ValueTodo[]> {
  stubbed(executor, input);
  return [];
}
