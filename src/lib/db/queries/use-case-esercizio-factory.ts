/**
 * L'esercizio nella pagina «Agent Factory» (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2 «Testi: Agent
 * Factory»): per ogni caso con l'agente al lavoro la riga («gradino 2 · senza correzioni 93 % · 1 allarme», oppure
 * «fermo»), il prossimo passo, «Da fare per te» di chi guarda e la coda della fabbrica (i giudici da tarare).
 *
 * - Prima una lettura leggera: quali casi hanno uno stato dell'agente. Poi, solo per quelli (al massimo
 *   {@link EXERCISE_LINE_MAX}), i fatti interi, in parallelo, con le stesse regole della sezione «Esercizio».
 * - «Da fare per te» è di chi guarda: gli allarmi critici e i giudizi da rivedere a chi costruisce il caso; il gradino pronto,
 *   l'ok che aspetta, l'agente fermo da giorni e «In uso» al responsabile; la prova finita a chi costruisce; la chiave
 *   dell'agente a chi la gestisce. Mai una classifica, mai una persona.
 *
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import type { UcExecutor } from "../uc-executor.ts";
import { cast, toStatement, ucSql } from "../../uc/sql/statement.ts";
import { workingDaysBetween } from "../../use-cases/esercizio/calendar.ts";
import { agentKeyState, agentKeyTodo, type AgentKeyTodoKind } from "../../use-cases/esercizio/keys.ts";
import { judgeViews, exerciseView, alertTodoText, type ExerciseView } from "../../use-cases/esercizio/view.ts";
import { EXERCISE_FACTORY_TEXT } from "../../use-cases/esercizio/text.ts";
import { EXERCISE_LINE_MAX, REQUEST_WAIT_WORKING_DAYS, STOPPED_TODO_DAYS, type Step } from "../../use-cases/esercizio/vocab.ts";
import type { LineExercise } from "../../use-cases/factory/line.ts";
import { agentKeyTodos } from "./use-case-agent-keys.ts";
import { EXERCISE_FORMAT, loadExerciseFacts } from "./use-case-esercizio.ts";
import { esercizioStoreReady } from "./use-case-esercizio-ready.ts";

/** I casi con l'agente al lavoro letti per intero in una pagina, al massimo (i più urgenti; gli altri si contano). */
export { EXERCISE_LINE_MAX };

/** Una voce di «Da fare per te» dell'esercizio. */
export interface ExerciseTodo {
  kind: "allarme" | "pronto" | "aspetta" | "giudizi" | "prova" | "fermo" | "in_uso" | "chiave";
  useCaseId: string;
  text: string;
  /** Quante cose (i giudizi da rivedere). */
  count?: number;
  /** La chiave: che cosa fare. */
  key?: AgentKeyTodoKind;
}

export interface ExerciseLine {
  line: LineExercise;
  /** Il dossier «In rodaggio»: la riga lo dice. */
  rodaggio: boolean;
}

export interface ExerciseLineFacts {
  byCase: Map<string, ExerciseLine>;
  todos: ExerciseTodo[];
  /** La coda della fabbrica: i giudici da tarare, uno per giudice (la chiave è unica: caso e giudice). */
  queue: { key: string; code: string; useCaseId: string; text: string }[];
  /** I casi con l'agente al lavoro oltre i {@link EXERCISE_LINE_MAX} letti: la pagina dice «e altri N». */
  more: number;
}

const EMPTY: ExerciseLineFacts = { byCase: new Map(), todos: [], queue: [], more: 0 };

/**
 * L'esercizio dei casi della pagina. `cases`: id e codice; `viewer`: chi guarda, i casi dove costruisce (`builderOf`) e i
 * domini di Lateral Space (per la chiave dell'agente). Senza la 0045, niente.
 */
export async function loadExerciseLine(
  executor: UcExecutor,
  input: { workspaceId: string; cases: readonly { useCaseId: string; code: string }[]; userId: string; builderOf: ReadonlySet<string>; lsDomains: readonly string[]; now?: Date },
): Promise<ExerciseLineFacts> {
  if (input.cases.length === 0 || !(await esercizioStoreReady(executor))) return EMPTY;
  const now = input.now ?? new Date();
  const ids = input.cases.map((c) => c.useCaseId);
  const ws = cast(input.workspaceId, "uuid");
  // I più urgenti prima, sempre nello stesso ordine: un allarme critico aperto, l'agente fermo, un gradino chiesto, poi
  // l'ultimo cambio. Oltre il massimo nessun taglio muto: il conteggio va alla pagina.
  const [stateRows, leadRows] = await executor.batch([
    toStatement(ucSql`SELECT s.use_case_id, count(*) OVER () AS total FROM use_case_agent_state s
WHERE s.workspace_id = ${ws} AND s.use_case_id = ANY(${cast(ids, "uuid[]")})
ORDER BY EXISTS (SELECT 1 FROM use_case_alerts a WHERE a.workspace_id = s.workspace_id AND a.use_case_id = s.use_case_id AND a.status = 'aperto' AND a.severity = 'critico') DESC,
  s.active ASC, (s.requested_step IS NOT NULL) DESC, s.updated_at DESC, s.use_case_id
LIMIT ${cast(EXERCISE_LINE_MAX, "int")}`),
    toStatement(ucSql`SELECT c.portfolio_use_case_id AS use_case_id FROM uc_case_members m JOIN uc_cases c ON c.id = m.case_id
WHERE c.workspace_id = ${ws} AND c.portfolio_use_case_id = ANY(${cast(ids, "uuid[]")}) AND m.user_id = ${cast(input.userId, "uuid")} AND m.role = 'ls_lead'`),
  ]);
  const leadOf = new Set(leadRows.map((r) => String(r.use_case_id)));
  const codeOf = new Map(input.cases.map((c) => [c.useCaseId, c.code]));
  const withState = stateRows.map((r) => String(r.use_case_id));
  const read = await Promise.all(
    withState.map(async (useCaseId) => {
      const facts = await loadExerciseFacts(executor, { workspaceId: input.workspaceId, useCaseId }, now);
      return { useCaseId, facts, view: exerciseView(facts, EXERCISE_FORMAT) };
    }),
  );
  const total = Number(stateRows[0]?.total ?? 0);
  const out: ExerciseLineFacts = { byCase: new Map(), todos: [], queue: [], more: Math.max(0, total - stateRows.length) };
  for (const { useCaseId, facts, view } of read) {
    const code = codeOf.get(useCaseId) ?? "";
    const builder = input.builderOf.has(useCaseId);
    const lead = leadOf.has(useCaseId);
    const critical = view.alerts.filter((a) => a.severity === "critico");
    out.byCase.set(useCaseId, {
      line: lineOf(view, facts.stoppedNote),
      rodaggio: facts.dossierStatus === "stabilizzazione",
    });
    if (builder) for (const a of critical) out.todos.push({ kind: "allarme", useCaseId, text: alertTodoText(a) });
    if (lead && view.readyToAsk && view.readiness.to) out.todos.push({ kind: "pronto", useCaseId, text: EXERCISE_FACTORY_TEXT.todo.pronto(view.readiness.to) });
    if (lead && facts.requestedStep && facts.requestedAt) {
      const days = workingDaysBetween(facts.requestedAt, now);
      if (days >= REQUEST_WAIT_WORKING_DAYS) out.todos.push({ kind: "aspetta", useCaseId, text: EXERCISE_FACTORY_TEXT.todo.aspetta(facts.requestedStep, days) });
    }
    if (builder && view.review.length > 0) out.todos.push({ kind: "giudizi", useCaseId, count: view.review.length, text: EXERCISE_FACTORY_TEXT.todo.giudizi(view.review.length) });
    // La prova finita, finché le esecuzioni hanno ancora la prova (la PR che la toglie, o che porta il 100 %, chiude la voce).
    if (builder && view.trial && view.trial.verdict.kind !== "in_corso" && facts.trial?.running) {
      out.todos.push({ kind: "prova", useCaseId, text: EXERCISE_FACTORY_TEXT.todo.prova(view.trial.model, view.trial.verdict.kind === "conviene", view.trial.verdict.costChange) });
    }
    if (lead && !facts.active && facts.stoppedAt && view.closedOrSuspended === null) {
      const days = Math.floor((now.getTime() - facts.stoppedAt.getTime()) / 86_400_000);
      if (days >= STOPPED_TODO_DAYS) out.todos.push({ kind: "fermo", useCaseId, text: EXERCISE_FACTORY_TEXT.todo.fermo(days) });
    }
    if (lead && view.atTargetSince && facts.dossierStatus === "stabilizzazione") out.todos.push({ kind: "in_uso", useCaseId, text: EXERCISE_FACTORY_TEXT.todo.inUso });
    for (const j of judgeViews(facts)) {
      if (j.state !== "da_tarare" || j.agreement === null) continue;
      const agree = Math.round(j.agreement * 10);
      out.queue.push({ key: `giudice:${useCaseId}:${j.key}`, code, useCaseId, text: EXERCISE_FACTORY_TEXT.queueJudge(code, j.question, agree, 10).replace(`${code} · `, "") });
    }
  }
  // La chiave dell'agente: a chi la gestisce, per i casi dal collaudo in poi.
  const keys = await agentKeyTodos(executor, { workspaceId: input.workspaceId, userId: input.userId, lsDomains: input.lsDomains, useCaseIds: ids });
  for (const [useCaseId, k] of keys) {
    const todo = agentKeyTodo(agentKeyState(k.keys, now), { inTrial: k.inTrial });
    if (!todo) continue;
    const state = agentKeyState(k.keys, now);
    const text =
      todo === "collega"
        ? EXERCISE_FACTORY_TEXT.todo.chiave.collega
        : todo === "ruota" && "key" in state
          ? EXERCISE_FACTORY_TEXT.todo.chiave.ruota(EXERCISE_FORMAT.day(state.key.expiresAt))
          : EXERCISE_FACTORY_TEXT.todo.chiave.rinnova;
    out.todos.push({ kind: "chiave", useCaseId, key: todo, text });
  }
  return out;
}

/** La riga di un caso, dalla vista dell'esercizio. */
function lineOf(view: ExerciseView, stoppedNote: string | null): LineExercise {
  return {
    active: view.active,
    step: view.step as Step,
    stoppedNote: view.closedOrSuspended ? null : stoppedNote,
    quality: view.quality,
    qualityKind: view.numbers.qualityKind,
    alerts: view.alerts.length,
    critical: view.alerts.some((a) => a.severity === "critico"),
    readyStep: view.readyToAsk ? view.readiness.to : null,
    atTarget: view.atTargetSince !== null,
  };
}
