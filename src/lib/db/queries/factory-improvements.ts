/**
 * B5 «Proposte di miglioramento»: `factory_improvements` dal webhook di GitHub, la coda della fabbrica, gli avvisi e la voce
 * `valore_migliora` (RILASCIO-8.3-SPEC.md §2.7, §4.3; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B5).
 *
 * - **Solo B5 scrive `factory_improvements`**, dal webhook ({@link applyImprovementEvent}): una riga per PR, per workspace
 *   per i repository dei clienti (in ogni workspace dove il repository è registrato, `use_case_repos` o
 *   `use_case_factory_repos`), senza workspace per il repository modello. Le regole dei rami e delle etichette stanno in
 *   `miglioramenti.ts`. Mai chi ha aperto o approvato la PR, mai il titolo o il corpo.
 *   - **Idempotente:** un lock per PR, poi `ON CONFLICT` sugli indici unici parziali. Un evento più vecchio di quello già
 *     scritto (`gh_updated_at`) non cambia niente; uno ripetuto riscrive gli stessi valori; «unita» resta unita. (B6b) Si
 *     scrivono stato e date dell'evento o, se GitHub li ha cambiati dopo, quelli della PR della 8.1b: una consegna vecchia
 *     che arriva tardi non fa «aperta» una PR chiusa, nemmeno in una riga nuova.
 *   - Una PR diventata proposta resta proposta: un evento dopo senza l'etichetta ne aggiorna stato e date (anche dove il
 *     repository non è più registrato), mai il resto.
 * - **La campanella `miglioramento`** (una riga per persona e use case in `use_case_notifications`, una al giorno): nella
 *   stessa istruzione della riga, quando una proposta di un caso o di una famiglia diventa aperta e non in bozza (aperta,
 *   pronta da una bozza, riaperta), a chi costruisce i casi toccati adesso (il caso; per una famiglia i casi registrati sul
 *   repository in quel workspace), anche da fuori Lateral Space (il predicato di `use-case-builders.ts`), mai a «Solo questo
 *   use case». Una riga per persona: sul primo dei suoi casi toccati, per codice. Solo i casi impostati e non chiusi, come la
 *   pagina. Mai al modello: le sue proposte stanno solo nella coda, e GitHub chiede la revisione da sé. Nessuna e-mail: la
 *   specifica non ne chiede.
 * - **L'avviso dei 5 giorni lavorativi** ({@link runImprovementReminders}, dal cron di ogni giorno dell'esercizio): la stessa
 *   campanella, una volta per proposta (`reminded_at`, preso con un UPDATE che vale una volta sola anche con due giri insieme).
 * - **La coda** ({@link loadFactoryImprovements}) e **la voce di «Da fare per te»** ({@link improvementTodos}): le cuciture
 *   con B4, solo sui casi che la pagina mostra a chi guarda.
 *
 * Nessuna lettura qui raggruppa, conta o ordina per persona (art. 15.4).
 * Modulo senza import dell'app (`@/…`, `server-only`).
 */
import type { UcExecutor } from "../uc-executor.ts";
import type { FactoryImprovementsView, ImprovementClassification, ImprovementPullRequest, ValueTodo, ValueTodoInput } from "../../use-cases/valore/contract.ts";
import { IMPROVEMENT_WINDOW_DAYS, IMPROVEMENT_STALE_WORKING_DAYS } from "../../use-cases/valore/vocab.ts";
import { improvementColumns, improvementFromRow, type FactoryImprovementRow } from "../../use-cases/valore/rows.ts";
import {
  classifyImprovement,
  dueForReminder,
  improvementPullRequestOf,
  improvementQueueItems,
  looksLikeImprovement,
  type ImprovementViewer,
} from "../../use-cases/factory/miglioramenti.ts";
import { MIGLIORA_TODO_BUTTON, miglioraSuggestion } from "../../use-cases/factory/fallimenti.ts";
import { isTemplateRepo } from "../../use-cases/factory/line.ts";
import { romeToday } from "../../use-cases/quarter.ts";
import { cast, raw, ref, toStatement, ucSql, type SqlFragment, type UcStatement } from "../../uc/sql/statement.ts";
import { builderMembersSql, buildsCaseSql, caseOnlyMemberSql, loadBuilderScope, NO_EXTERNAL_BUILDERS, type BuilderScope } from "./use-case-builders.ts";
import { esercizioStoreReady } from "./use-case-esercizio-ready.ts";
import { valoreStoreReady } from "./use-case-valore-ready.ts";
import { recentJudgeFailuresSql } from "./use-case-failures.ts";

const DAY_MS = 86_400_000;
const NONE = toStatement(ucSql`SELECT NULL::text AS x WHERE false`);

type ApplyResult = { esito: "applicato" | "ignorato" | "non_disponibile"; useCaseIds: string[] };
const ignored = (): ApplyResult => ({ esito: "ignorato", useCaseIds: [] });

// ─── Lo stato della riga dopo un evento ──────────────────────────────

/** L'evento come frammenti SQL: i valori della PR (parametri) o, nell'upsert, quelli di `EXCLUDED`. */
interface Incoming {
  state: SqlFragment;
  draft: SqlFragment;
  openedAt: SqlFragment;
  mergedAt: SqlFragment;
  closedAt: SqlFragment;
  updatedAt: SqlFragment;
}

/** I valori di una PR, come li scrive un INSERT: unita con la data dell'unione, chiusa con quella della chiusura. */
function incomingOf(pr: ImprovementPullRequest): Incoming {
  const merged = cast(pr.mergedAt, "timestamptz");
  return {
    state: cast(pr.state, "text"),
    draft: cast(pr.draft, "boolean"),
    openedAt: ucSql`coalesce(${cast(pr.openedAt, "timestamptz")}, now())`,
    mergedAt: pr.state === "unita" ? ucSql`coalesce(${merged}, now())` : raw("NULL::timestamptz"),
    closedAt: pr.state === "aperta" ? raw("NULL::timestamptz") : ucSql`coalesce(${cast(pr.closedAt, "timestamptz")}, ${merged}, now())`,
    updatedAt: cast(pr.updatedAt, "timestamptz"),
  };
}

const EXCLUDED: Incoming = {
  state: raw("EXCLUDED.state"),
  draft: raw("EXCLUDED.draft"),
  openedAt: raw("EXCLUDED.opened_at"),
  mergedAt: raw("EXCLUDED.merged_at"),
  closedAt: raw("EXCLUDED.closed_at"),
  updatedAt: raw("EXCLUDED.gh_updated_at"),
};

/** Le colonne della riga `s` di {@link newestSql}. */
const NEWEST: Incoming = {
  state: raw("s.state"),
  draft: raw("s.draft"),
  openedAt: raw("s.opened_at"),
  mergedAt: raw("s.merged_at"),
  closedAt: raw("s.closed_at"),
  updatedAt: raw("s.gh_updated_at"),
};

/**
 * (B6b) I valori da scrivere, una riga `s`: quelli dell'evento, oppure quelli della PR della 8.1b (`use_case_pull_requests`
 * dello stesso workspace, che la stessa consegna ha già scritto) se GitHub li ha cambiati dopo l'evento. Così una consegna
 * vecchia che arriva tardi, o che si rimanda da GitHub, non scrive «aperta» per una PR già chiusa o unita, nemmeno in una
 * riga nuova. La riga della 8.1b c'è solo per le PR dei compiti (`<codice>/…`); il modello non ne ha.
 */
function newestSql(workspaceId: string | null, pr: ImprovementPullRequest): SqlFragment {
  const inc = incomingOf(pr);
  const event = ucSql`SELECT ${inc.state} AS state, ${inc.draft} AS draft, ${inc.openedAt} AS opened_at, ${inc.mergedAt} AS merged_at, ${inc.closedAt} AS closed_at, ${inc.updatedAt} AS gh_updated_at`;
  if (workspaceId === null) return ucSql`(${event}) s`;
  return ucSql`(SELECT x.* FROM (${event}
  UNION ALL
  SELECT p.state, p.draft, p.opened_at, p.merged_at, CASE WHEN p.state = 'aperta' THEN NULL ELSE coalesce(p.closed_at, p.merged_at, now()) END, p.gh_updated_at
  FROM use_case_pull_requests p
  WHERE p.workspace_id = ${cast(workspaceId, "uuid")} AND lower(p.repo) = lower(${cast(pr.repo, "text")}) AND p.number = ${cast(pr.number, "int")}
    AND p.gh_updated_at IS NOT NULL AND (${inc.updatedAt} IS NULL OR p.gh_updated_at > ${inc.updatedAt})) x
  ORDER BY x.gh_updated_at DESC NULLS LAST LIMIT 1) s`;
}

/**
 * Le colonne che un evento cambia su una riga che c'è già (`f`): un evento senza ora, o più vecchio di quello già scritto,
 * non cambia stato né bozza; «unita» resta unita e un'unione vale anche se arriva tardi (GitHub non disfa un'unione).
 */
function stateSet(inc: Incoming): { stale: SqlFragment; set: SqlFragment } {
  const stale = ucSql`(${inc.updatedAt} IS NULL OR (f.gh_updated_at IS NOT NULL AND ${inc.updatedAt} < f.gh_updated_at))`;
  const next = ucSql`(CASE WHEN f.state = 'unita' OR ${inc.state} = 'unita' THEN 'unita' WHEN ${stale} THEN f.state ELSE ${inc.state} END)`;
  const set = ucSql`state = ${next},
  draft = CASE WHEN ${stale} THEN f.draft ELSE ${inc.draft} END,
  merged_at = CASE WHEN ${next} = 'unita' THEN coalesce(f.merged_at, ${inc.mergedAt}, now()) END,
  closed_at = CASE WHEN ${next} = 'aperta' THEN NULL WHEN ${stale} THEN coalesce(f.closed_at, ${inc.closedAt}, now()) ELSE coalesce(${inc.closedAt}, f.closed_at, now()) END,
  opened_at = least(f.opened_at, ${inc.openedAt}),
  gh_updated_at = greatest(f.gh_updated_at, ${inc.updatedAt}),
  updated_at = now()`;
  return { stale, set };
}

/** La riga di una PR in un workspace (`ws` null: il modello), con l'alias dato. */
function rowMatch(alias: string, workspaceId: string | null, pr: ImprovementPullRequest): SqlFragment {
  const a = ref(alias);
  const where = workspaceId === null ? ucSql`${a}.workspace_id IS NULL` : ucSql`${a}.workspace_id = ${cast(workspaceId, "uuid")}`;
  return ucSql`${where} AND lower(${a}.repo) = lower(${cast(pr.repo, "text")}) AND ${a}.number = ${cast(pr.number, "int")}`;
}

/**
 * L'INSERT della proposta, o l'aggiornamento della riga che c'è già (stesso workspace, repository e numero). Il repository in
 * minuscolo, come {@link rowMatch} e gli indici unici della 0046 (`factory_improvements_*_pr_unique`).
 */
function upsertSql(workspaceId: string | null, cls: ImprovementClassification, useCaseId: string | null, pr: ImprovementPullRequest): SqlFragment {
  const { stale, set } = stateSet(EXCLUDED);
  const target = workspaceId === null ? raw("(lower(repo), number) WHERE workspace_id IS NULL") : raw("(workspace_id, lower(repo), number) WHERE workspace_id IS NOT NULL");
  return ucSql`INSERT INTO factory_improvements AS f (kind, scope, workspace_id, use_case_id, repo, number, recipe_key, state, draft, opened_at, merged_at, closed_at, gh_updated_at)
SELECT ${cast(cls.kind, "text")}, ${cast(cls.scope, "text")}, ${cast(workspaceId, "uuid")}, ${cast(useCaseId, "uuid")}, ${cast(pr.repo, "text")}, ${cast(pr.number, "int")},
  ${cast(cls.recipeKey, "text")}, s.state, s.draft, s.opened_at, s.merged_at, s.closed_at, s.gh_updated_at
FROM ${newestSql(workspaceId, pr)}
ON CONFLICT ${target} DO UPDATE SET
  kind = CASE WHEN ${stale} THEN f.kind ELSE EXCLUDED.kind END,
  scope = CASE WHEN ${stale} THEN f.scope ELSE EXCLUDED.scope END,
  use_case_id = CASE WHEN ${stale} THEN f.use_case_id ELSE EXCLUDED.use_case_id END,
  recipe_key = CASE WHEN ${stale} THEN f.recipe_key ELSE EXCLUDED.recipe_key END,
  ${set}
RETURNING f.id, f.workspace_id, f.scope, f.use_case_id, f.repo, f.state, f.draft`;
}

/** Solo una riga che c'è già: lo stato e le date (anche qui le più nuove fra l'evento e la 8.1b), mai che cosa è la proposta. */
function updateSql(workspaceId: string | null, pr: ImprovementPullRequest): SqlFragment {
  const { set } = stateSet(NEWEST);
  return ucSql`UPDATE factory_improvements f SET ${set}
FROM ${newestSql(workspaceId, pr)}
WHERE ${rowMatch("f", workspaceId, pr)}
RETURNING f.id, f.workspace_id, f.scope, f.use_case_id, f.repo, f.state, f.draft`;
}

// ─── La campanella ───────────────────────────────────────────────────

/**
 * I casi toccati dalle proposte di `source` (colonne `workspace_id`, `scope`, `use_case_id`, `repo`): il caso, o per una
 * famiglia i casi registrati sul repository nel workspace. Solo i casi impostati e non chiusi.
 */
function touchedSql(source: string): SqlFragment {
  const s = ref(source);
  return ucSql`touched AS (
  SELECT DISTINCT c.id AS case_id, c.workspace_id, c.portfolio_use_case_id AS use_case_id, coalesce(u.code, c.code) AS code
  FROM ${s} JOIN uc_cases c ON c.workspace_id = ${s}.workspace_id AND c.portfolio_use_case_id IS NOT NULL AND c.setup_completed_at IS NOT NULL AND c.status <> 'chiuso'
  JOIN use_cases u ON u.id = c.portfolio_use_case_id AND u.workspace_id = c.workspace_id
  WHERE (${s}.scope = 'caso' AND c.portfolio_use_case_id = ${s}.use_case_id)
     OR (${s}.scope = 'famiglia' AND EXISTS (SELECT 1 FROM use_case_repos rr WHERE rr.workspace_id = c.workspace_id AND rr.use_case_id = c.portfolio_use_case_id
       AND lower(rr.repo) = lower(${s}.repo)))
)`;
}

/**
 * Le righe `miglioramento` per chi costruisce i casi toccati (`touched`), una per persona: sul primo dei suoi casi toccati,
 * per codice. Una al giorno per persona, use case e tipo: se c'è già torna da leggere. (B6b) Mai a «Solo questo use case»:
 * la sua campanella non mostra questo tipo (la revisione la dà solo Lateral Space).
 */
function bellSql(scope: BuilderScope, now: Date): SqlFragment {
  return ucSql`bell AS (
  INSERT INTO use_case_notifications (workspace_id, use_case_id, recipient_user_id, kind, rome_day)
  SELECT who.workspace_id, pick.use_case_id, who.user_id, 'miglioramento', ${cast(romeToday(now), "date")}
  FROM (SELECT DISTINCT t.workspace_id, r.user_id FROM touched t JOIN uc_cases c ON c.id = t.case_id CROSS JOIN LATERAL ${builderMembersSql(scope, "c")} r) who
  CROSS JOIN LATERAL (
    SELECT t.use_case_id FROM touched t JOIN uc_cases c ON c.id = t.case_id
    WHERE t.workspace_id = who.workspace_id AND ${buildsCaseSql(scope, ref("who.user_id"), "c")}
    ORDER BY t.code, t.use_case_id LIMIT 1
  ) pick
  WHERE NOT ${caseOnlyMemberSql(ref("who.workspace_id"), ref("who.user_id"))}
  ON CONFLICT (recipient_user_id, use_case_id, kind, rome_day) DO UPDATE SET last_event_at = now(), read_at = NULL
  RETURNING use_case_id
)`;
}

/**
 * Una proposta dopo l'evento (`up`), con la campanella se l'evento l'ha resa aperta e non in bozza (prima non lo era: nuova,
 * pronta da una bozza, riaperta). `prev` e `up` leggono la stessa fotografia: `prev` è la riga di prima.
 */
function eventStatement(workspaceId: string | null, write: SqlFragment, pr: ImprovementPullRequest, scope: BuilderScope, now: Date): UcStatement {
  const prev = ucSql`prev AS (SELECT p.state, p.draft FROM factory_improvements p WHERE ${rowMatch("p", workspaceId, pr)})`;
  if (workspaceId === null) {
    return toStatement(ucSql`WITH ${prev}, up AS (${write})
SELECT (SELECT count(*)::int FROM up) AS written, '{}'::text[] AS bells`);
  }
  const ready = ucSql`ready AS (
  SELECT up.workspace_id, up.scope, up.use_case_id, up.repo FROM up
  WHERE up.state = 'aperta' AND NOT up.draft AND up.scope <> 'modello'
    AND NOT EXISTS (SELECT 1 FROM prev WHERE prev.state = 'aperta' AND NOT prev.draft)
)`;
  return toStatement(ucSql`WITH ${prev}, up AS (${write}), ${ready}, ${touchedSql("ready")}, ${bellSql(scope, now)}
SELECT (SELECT count(*)::int FROM up) AS written, coalesce((SELECT array_agg(DISTINCT b.use_case_id::text) FROM bell b), '{}'::text[]) AS bells`);
}

/** In fila per PR: due consegne della stessa PR insieme non leggono la stessa riga di prima. */
function prLockSql(pr: ImprovementPullRequest): UcStatement {
  return toStatement(ucSql`SELECT pg_advisory_xact_lock(hashtext('unbundle:factory-improvement:' || lower(${cast(pr.repo, "text")}) || '#' || ${cast(String(pr.number), "text")}))`);
}

// ─── Il webhook ──────────────────────────────────────────────────────

/** I workspace dove il repository è registrato, con i suoi casi, e quelli dove la PR ha già una riga. */
async function placesOf(executor: UcExecutor, pr: ImprovementPullRequest): Promise<Array<{ workspaceId: string; registered: boolean; cases: Array<{ useCaseId: string; code: string }> }>> {
  const repo = cast(pr.repo, "text");
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT w.workspace_id, w.registered, r.use_case_id, coalesce(u.code, (SELECT c.code FROM uc_cases c WHERE c.portfolio_use_case_id = u.id AND c.workspace_id = u.workspace_id LIMIT 1)) AS code
FROM (
  SELECT x.workspace_id, bool_or(x.registered) AS registered FROM (
    SELECT rr.workspace_id, true AS registered FROM use_case_repos rr WHERE lower(rr.repo) = lower(${repo})
    UNION ALL SELECT fr.workspace_id, true FROM use_case_factory_repos fr WHERE lower(fr.repo) = lower(${repo})
    UNION ALL SELECT fi.workspace_id, false FROM factory_improvements fi WHERE fi.workspace_id IS NOT NULL AND lower(fi.repo) = lower(${repo}) AND fi.number = ${cast(pr.number, "int")}
  ) x GROUP BY x.workspace_id
) w
LEFT JOIN use_case_repos r ON r.workspace_id = w.workspace_id AND lower(r.repo) = lower(${repo})
LEFT JOIN use_cases u ON u.id = r.use_case_id AND u.workspace_id = r.workspace_id
ORDER BY w.workspace_id, r.use_case_id`),
  ]);
  const out = new Map<string, { workspaceId: string; registered: boolean; cases: Array<{ useCaseId: string; code: string }> }>();
  for (const row of rows) {
    const workspaceId = String(row.workspace_id).toLowerCase();
    const place = out.get(workspaceId) ?? { workspaceId, registered: row.registered === true, cases: [] };
    out.set(workspaceId, place);
    if (row.use_case_id && row.code && !place.cases.some((c) => c.useCaseId === String(row.use_case_id).toLowerCase())) {
      place.cases.push({ useCaseId: String(row.use_case_id).toLowerCase(), code: String(row.code) });
    }
  }
  return [...out.values()];
}

/** I workspace delle righe che la PR ha già (null: il modello). */
async function existingOf(executor: UcExecutor, pr: ImprovementPullRequest): Promise<Array<string | null>> {
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT f.workspace_id FROM factory_improvements f WHERE lower(f.repo) = lower(${cast(pr.repo, "text")}) AND f.number = ${cast(pr.number, "int")}
ORDER BY f.workspace_id NULLS FIRST`),
  ]);
  return rows.map((r) => (r.workspace_id ? String(r.workspace_id).toLowerCase() : null));
}

/**
 * Dal webhook (`src/app/api/github/webhook/route.ts`, dopo `applyGithubEvent`, per ogni `pull_request` firmato): una PR di una
 * proposta o di una ricetta nuova, scritta o aggiornata, con la campanella. `useCaseIds`: gli use case con una campanella
 * nuova o tornata da leggere. «non_disponibile» solo per una PR che sembra una proposta con la 0046 non pronta (la consegna
 * si può rimandare da GitHub); le altre passano come «ignorato». `lsDomains`: per dire chi costruisce da fuori (senza,
 * nessuno).
 */
export async function applyImprovementEvent(
  executor: UcExecutor,
  input: { event: string; payload: unknown; lsDomains?: readonly string[] },
): Promise<ApplyResult> {
  const pr = improvementPullRequestOf(input.event, input.payload);
  if (!pr) return ignored();
  const template = isTemplateRepo(pr.repo);
  const shaped = looksLikeImprovement(pr, template);
  if (!(await valoreStoreReady(executor))) return shaped ? { esito: "non_disponibile", useCaseIds: [] } : ignored();
  // Dove scrivere: per ogni workspace (null: il modello) l'upsert della proposta, o solo l'aggiornamento della riga che c'è.
  const plan: Array<{ workspaceId: string | null; write: (pr: ImprovementPullRequest) => SqlFragment }> = [];
  if (!shaped) {
    // Una PR che non sembra una proposta: solo le righe che ha già (un'etichetta tolta), nello stato e nelle date.
    for (const workspaceId of await existingOf(executor, pr)) plan.push({ workspaceId, write: (p) => updateSql(workspaceId, p) });
  } else if (template) {
    const cls = classifyImprovement(pr, { template: true, caseCodes: [] });
    plan.push({ workspaceId: null, write: (p) => (cls ? upsertSql(null, cls, null, p) : updateSql(null, p)) });
  } else {
    for (const place of await placesOf(executor, pr)) {
      const cls = place.registered ? classifyImprovement(pr, { template: false, caseCodes: place.cases.map((c) => c.code) }) : null;
      const useCaseId = cls?.caseCode ? (place.cases.find((c) => c.code === cls.caseCode)?.useCaseId ?? null) : null;
      const upsert = cls !== null && (cls.scope !== "caso" || useCaseId !== null);
      plan.push({ workspaceId: place.workspaceId, write: (p) => (upsert && cls ? upsertSql(place.workspaceId, cls, useCaseId, p) : updateSql(place.workspaceId, p)) });
    }
  }
  if (plan.length === 0) return ignored();
  const scope = plan.every((p) => p.workspaceId === null) ? NO_EXTERNAL_BUILDERS : await loadBuilderScope(executor, input.lsDomains ?? []);
  const now = new Date();
  const results = await executor.batch([prLockSql(pr), ...plan.map((p) => eventStatement(p.workspaceId, p.write(pr), pr, scope, now))]);
  const written = results.slice(1).reduce((n, rows) => n + Number(rows[0]?.written ?? 0), 0);
  const useCaseIds = [...new Set(results.slice(1).flatMap((rows) => (Array.isArray(rows[0]?.bells) ? (rows[0].bells as unknown[]).map((id) => String(id).toLowerCase()) : [])))];
  return written > 0 ? { esito: "applicato", useCaseIds } : ignored();
}

// ─── La coda ─────────────────────────────────────────────────────────

/** Le voci della coda lette al massimo: prima le ricette nuove, poi chi aspetta da più tempo. */
const QUEUE_MAX = 500;

/**
 * Cucitura con B4: la coda delle proposte per il pannello «Ricette», per chi guarda. Null con la 0046 non pronta o senza
 * niente da rivedere (senza voci la riga dei 90 giorni da sola non si mostra). Solo le righe del workspace (e quelle del
 * modello, a Lateral Space); di un caso solo se chi guarda lo costruisce e la pagina lo mostra; di una famiglia se costruisce
 * un caso della pagina registrato su quel repository.
 *
 * (B6b) Chi vede che cosa sta anche in SQL (la regola di `improvementVisibleTo`): la coda legge solo le proposte aperte che
 * chi guarda vede, dalla più vecchia, e «Proposte degli ultimi 90 giorni» è un `count()`, così nessuna si perde oltre le righe
 * di una lettura.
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
  if (!(await valoreStoreReady(executor))) return null;
  const shown = new Map(input.cases.map((c) => [c.useCaseId.toLowerCase(), c]));
  const builds = [...new Set([...input.builderOf].map((id) => id.toLowerCase()))].filter((id) => shown.has(id));
  if (!input.isLateralSpace && builds.length === 0) return null;
  const ws = cast(input.workspaceId, "uuid");
  const ls = cast(input.isLateralSpace, "boolean");
  const built = cast(builds, "uuid[]");
  // I repository dei casi che chi guarda costruisce: quelli registrati (letti qui sotto) e quello che dice la pagina.
  const pageRepos = [...new Set(builds.map((id) => shown.get(id)?.repo?.toLowerCase()).filter((repo): repo is string => Boolean(repo)))];
  const visible = ucSql`(f.workspace_id = ${ws} OR (f.workspace_id IS NULL AND ${ls})) AND CASE f.scope
    WHEN 'modello' THEN ${ls}
    WHEN 'caso' THEN coalesce(f.use_case_id = ANY (${built}), false)
    ELSE lower(f.repo) = ANY (${cast(pageRepos, "text[]")})
      OR EXISTS (SELECT 1 FROM use_case_repos r WHERE r.workspace_id = ${ws} AND r.use_case_id = ANY (${built}) AND lower(r.repo) = lower(f.repo)) END`;
  const since = cast(new Date(input.now.getTime() - IMPROVEMENT_WINDOW_DAYS * DAY_MS).toISOString(), "timestamptz");
  const [open, counted, repos] = await executor.batch([
    toStatement(ucSql`SELECT ${raw(improvementColumns("f"))} FROM factory_improvements f
WHERE f.state = 'aperta' AND NOT f.draft AND ${visible}
ORDER BY (f.kind = 'ricetta') DESC, f.opened_at, lower(f.repo), f.number LIMIT ${cast(QUEUE_MAX, "int")}`),
    // «Proposte degli ultimi 90 giorni»: le proposte di miglioramento (non le ricette, le bozze sì), approvate = unite.
    toStatement(ucSql`SELECT count(*)::int AS proposed, count(*) FILTER (WHERE f.state = 'unita')::int AS merged FROM factory_improvements f
WHERE f.kind = 'miglioramento' AND f.opened_at >= ${since} AND f.opened_at <= ${cast(input.now.toISOString(), "timestamptz")} AND ${visible}`),
    builds.length ? toStatement(ucSql`SELECT DISTINCT lower(r.repo) AS repo FROM use_case_repos r WHERE r.workspace_id = ${ws} AND r.use_case_id = ANY (${built})`) : NONE,
  ]);
  const builderRepos = new Set<string>([...repos.map((r) => String(r.repo)), ...pageRepos]);
  const viewer: ImprovementViewer = { isLateralSpace: input.isLateralSpace, builderOf: new Set(builds), builderRepos };
  const items = improvementQueueItems(
    open.map(improvementFromRow).filter((r): r is FactoryImprovementRow => r !== null),
    viewer,
  );
  const proposed = Number(counted[0]?.proposed ?? 0);
  // Niente da rivedere, niente da mostrare: la riga dei 90 giorni da sola non sta sotto «Da guardare» (B4).
  return items.length > 0 ? { items, last90: proposed > 0 ? { proposed, merged: Number(counted[0]?.merged ?? 0) } : null } : null;
}

// ─── L'avviso dei 5 giorni lavorativi ────────────────────────────────

/** Le proposte guardate da un giro del cron (le più vecchie prima). */
const REMINDER_BATCH = 200;

/**
 * La campanella dell'avviso, una volta: prende la proposta (`reminded_at`) solo se è ancora aperta, non in bozza, mai avvisata
 * e senza cambi da GitHub dopo la lettura; poi le righe a chi costruisce i casi toccati.
 */
function reminderStatement(row: FactoryImprovementRow, scope: BuilderScope, now: Date): UcStatement {
  const unchanged = row.ghUpdatedAt === null ? raw("f.gh_updated_at IS NULL") : ucSql`f.gh_updated_at < ${cast(new Date(Date.parse(row.ghUpdatedAt) + 1).toISOString(), "timestamptz")}`;
  return toStatement(ucSql`WITH claimed AS (
  UPDATE factory_improvements f SET reminded_at = ${cast(now.toISOString(), "timestamptz")}, updated_at = now()
  WHERE f.id = ${cast(row.id, "uuid")} AND f.reminded_at IS NULL AND f.state = 'aperta' AND NOT f.draft AND f.scope <> 'modello' AND ${unchanged}
  RETURNING f.workspace_id, f.scope, f.use_case_id, f.repo
), ${touchedSql("claimed")}, ${bellSql(scope, now)}
SELECT (SELECT count(*)::int FROM claimed) AS claimed, coalesce((SELECT array_agg(DISTINCT b.use_case_id::text) FROM bell b), '{}'::text[]) AS bells`);
}

/**
 * L'avviso di una proposta letta da un giro del cron, nella sua transazione: 1 se è partito, 0 se un altro giro l'ha già
 * presa, o se nel frattempo è cambiata (chiusa, in bozza, un evento nuovo da GitHub).
 */
export async function remindImprovement(executor: UcExecutor, row: FactoryImprovementRow, scope: BuilderScope, now: Date): Promise<number> {
  const [result] = await executor.batch([reminderStatement(row, scope, now)]);
  return Number(result[0]?.claimed ?? 0);
}

/**
 * Il passo nuovo del cron di ogni giorno dell'esercizio (`/api/cron/esercizio`): gli avvisi dopo 5 giorni lavorativi. Ogni
 * proposta nella sua transazione: un errore non ferma le altre. `lsDomains`: per dire chi costruisce da fuori.
 */
export async function runImprovementReminders(executor: UcExecutor, now: Date, o: { lsDomains?: readonly string[] } = {}): Promise<{ reminded: number; errors: number }> {
  if (!(await valoreStoreReady(executor))) return { reminded: 0, errors: 0 };
  // Prima del calendario di Roma, un filtro largo: 5 giorni lavorativi sono almeno 5 giorni.
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT ${raw(improvementColumns("f"))} FROM factory_improvements f
WHERE f.state = 'aperta' AND NOT f.draft AND f.reminded_at IS NULL AND f.kind = 'miglioramento' AND f.scope <> 'modello' AND f.workspace_id IS NOT NULL
  AND greatest(f.opened_at, coalesce(f.gh_updated_at, f.opened_at)) <= ${cast(new Date(now.getTime() - IMPROVEMENT_STALE_WORKING_DAYS * DAY_MS).toISOString(), "timestamptz")}
ORDER BY f.opened_at, f.id LIMIT ${cast(REMINDER_BATCH, "int")}`),
  ]);
  const due = dueForReminder(
    rows.map(improvementFromRow).filter((r): r is FactoryImprovementRow => r !== null),
    now,
  );
  if (due.length === 0) return { reminded: 0, errors: 0 };
  const scope = await loadBuilderScope(executor, o.lsDomains ?? []);
  let reminded = 0;
  let errors = 0;
  for (const row of due) {
    try {
      reminded += await remindImprovement(executor, row, scope, now);
    } catch {
      errors++;
    }
  }
  return { reminded, errors };
}

// ─── «Da fare per te» ────────────────────────────────────────────────

/**
 * Cucitura con B4: la voce `valore_migliora` di «Da fare per te», a chi costruisce il caso, sui casi della pagina: «37
 * fallimenti dello stesso giudice in 2 settimane: lancia /agent-factory:migliora.», una per caso (il giudice con più
 * bocciati, almeno 20 negli ultimi 14 giorni; niente con una proposta del caso aperta, e dopo una proposta chiusa o unita
 * contano solo i giudizi di dopo). Risponde `[]` con la 0046 o la 0045 non pronte.
 */
export async function improvementTodos(executor: UcExecutor, input: ValueTodoInput): Promise<ValueTodo[]> {
  if (!(await valoreStoreReady(executor)) || !(await esercizioStoreReady(executor))) return [];
  const builds = new Set([...input.builderOf].map((id) => id.toLowerCase()));
  const cases = input.cases.filter((c) => builds.has(c.useCaseId.toLowerCase()));
  if (cases.length === 0) return [];
  const [rows] = await executor.batch([recentJudgeFailuresSql(input.workspaceId, cases.map((c) => c.useCaseId), input.now, true)]);
  const byCase = new Map<string, Array<{ judge: string; failed: number }>>();
  for (const r of rows) {
    const id = String(r.use_case_id).toLowerCase();
    byCase.set(id, [...(byCase.get(id) ?? []), { judge: String(r.judge), failed: Number(r.failed ?? 0) }]);
  }
  const out: ValueTodo[] = [];
  for (const c of cases) {
    const suggestion = miglioraSuggestion({ recentJudgeFailures: byCase.get(c.useCaseId.toLowerCase()) ?? [] });
    if (!suggestion) continue;
    out.push({
      kind: "valore_migliora",
      useCaseId: c.useCaseId,
      text: suggestion.text,
      button: MIGLIORA_TODO_BUTTON,
      href: `/dashboard/${encodeURIComponent(input.workspaceId)}/casi-duso/${encodeURIComponent(c.caseId)}/costruzione#esercizio`,
      count: suggestion.failures,
    });
  }
  return out;
}
