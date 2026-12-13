import "server-only";
/**
 * «Proponi come compito» da Slack, sul database (rilascio 8.1b, docs/rilascio-8/RILASCIO-8.1-COSTRUZIONE.md §2, 8.1b
 * punto 2): chi può proporre, gli use case e i compiti per lo smistatore, la proposta.
 *
 * - **Chi propone** (`loadSlackProposer`): la persona di Unbundle con l'e-mail che Slack dà per chi usa l'azione, solo
 *   se l'e-mail è verificata, se è una collaboratrice del workspace dell'installazione (i cinque ruoli: mai chi segue solo
 *   un corso o «Solo questo use case») e se è nel team di almeno uno use case di quel workspace: un dossier aperto e
 *   creato del tutto, con un ruolo del team che vale adesso (di Lateral Space o del cliente, `caseRoleAllowedFor`). Gli use
 *   case che può scegliere sono solo questi. Mai un altro workspace.
 * - **Per lo smistatore** (`loadTriageCases`): i compiti di quegli use case, tranne gli annullati.
 * - **La proposta** (`recordSlackProposal`): la stessa riga e lo stesso avviso delle proposte da GitHub
 *   (`proposalStatements`): il titolo, il link al messaggio, l'area e il compito che c'è già se lo dice lo smistatore.
 *   Un messaggio si propone una volta sola in tutto il workspace (la chiave dell'origine, sotto un lock della chiave);
 *   al massimo `OPEN_PROPOSALS_MAX` proposte da decidere per use case. Chi propone non riceve l'avviso della sua proposta
 *   e non si salva mai: né la persona di Unbundle né quella di Slack (art. 15.4).
 *
 * Nessuna lettura qui raggruppa, conta o ordina per persona.
 */
import type { UcExecutor } from "@/lib/db/uc-executor";
import type { FactoryTarget } from "@/lib/db/queries/use-case-factory";
import { tasksLock } from "@/lib/db/queries/use-case-tasks";
import { OPEN_PROPOSALS_MAX, proposalStatements } from "@/lib/db/queries/use-case-task-proposals";
import { loadBuilderScope } from "@/lib/db/queries/use-case-builders";
import { PROPOSAL_LIMITS } from "@/lib/db/use-case-hub-proposals-ddl";
import { caseRoleAllowedFor, userContextFrom } from "@/lib/uc/lateral-space";
import { cast, toStatement, ucSql } from "@/lib/uc/sql/statement";
import { CASE_ROLES, isVocab } from "@/lib/uc/vocab";
import type { TriageCase, TriageTask } from "@/lib/use-cases/factory/slack-triage";
import { isCollaboratorRole } from "@/lib/workspace-permissions";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]{1,200}@[^\s@]{1,200}$/;

/** Uno use case dove la persona è nel team (un dossier aperto e creato del tutto). */
export interface SlackProposerCase {
  caseId: string;
  useCaseId: string;
  code: string;
  title: string;
}

/** Chi propone: la persona di Unbundle e gli use case dove è nel team, nel workspace dell'installazione. */
export interface SlackProposer {
  userId: string;
  cases: SlackProposerCase[];
}

/**
 * La persona che può proporre da Slack nel workspace, con i suoi use case; null altrimenti (nessun account con
 * quell'e-mail, più di uno, e-mail non verificata, nessun ruolo da collaboratore, nessun team di uno use case aperto).
 */
export async function loadSlackProposer(
  executor: UcExecutor,
  i: { workspaceId: string; email: string; lsDomains: readonly string[] },
): Promise<SlackProposer | null> {
  const email = i.email.trim().toLowerCase();
  if (!UUID_RE.test(i.workspaceId) || !EMAIL_RE.test(email) || email.length > 255) return null;
  const ws = cast(i.workspaceId, "uuid");
  // Il ruolo nel workspace come `getWorkspaceAccessForUser`: prima l'organizzazione, poi il workspace (come testo).
  const [people] = await executor.batch([
    toStatement(ucSql`SELECT u.id, u.email, u.email_verified,
  coalesce(
    (SELECT om.role::text FROM memberships om JOIN workspaces ow ON ow.organization_id = om.organization_id WHERE ow.id = ${ws} AND om.user_id = u.id LIMIT 1),
    (SELECT wm.role::text FROM workspace_memberships wm WHERE wm.workspace_id = ${ws} AND wm.user_id = u.id LIMIT 1)) AS workspace_role
FROM users u WHERE lower(btrim(u.email)) = ${cast(email, "text")}
LIMIT 2`),
  ]);
  // Due account con la stessa e-mail (a parte maiuscole e spazi): non si sceglie.
  if (people.length !== 1) return null;
  const person = people[0];
  const user = userContextFrom({ id: String(person.id), email: person.email ? String(person.email) : null, emailVerified: (person.email_verified as Date | string | null) ?? null }, i.lsDomains);
  if (!user.emailVerified) return null;
  if (!isCollaboratorRole(typeof person.workspace_role === "string" ? person.workspace_role : null)) return null;
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT c.id AS case_id, c.portfolio_use_case_id AS use_case_id, coalesce(uc.code, c.code) AS code, uc.title, m.role
FROM uc_case_members m
JOIN uc_cases c ON c.id = m.case_id
JOIN use_cases uc ON uc.id = c.portfolio_use_case_id AND uc.workspace_id = c.workspace_id
WHERE m.user_id = ${cast(user.userId, "uuid")} AND c.workspace_id = ${ws} AND c.status <> 'chiuso' AND c.setup_completed_at IS NOT NULL
ORDER BY coalesce(uc.code, c.code), c.id
LIMIT 500`),
  ]);
  const cases = new Map<string, SlackProposerCase>();
  for (const r of rows) {
    const caseRole = String(r.role);
    if (!isVocab(CASE_ROLES, caseRole) || !caseRoleAllowedFor(user, caseRole, i.lsDomains)) continue;
    const caseId = String(r.case_id);
    if (!cases.has(caseId) && r.use_case_id && r.code) {
      cases.set(caseId, { caseId, useCaseId: String(r.use_case_id), code: String(r.code), title: String(r.title ?? "") });
    }
  }
  if (cases.size === 0) return null;
  return { userId: user.userId, cases: [...cases.values()] };
}

/** Gli use case per lo smistatore: ognuno con i suoi compiti (tranne gli annullati), in ordine di riferimento. */
export async function loadTriageCases(executor: UcExecutor, workspaceId: string, cases: readonly SlackProposerCase[]): Promise<TriageCase[]> {
  if (cases.length === 0) return [];
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT t.id, t.use_case_id, t.ref, t.title, t.areas, t.status
FROM use_case_tasks t
WHERE t.workspace_id = ${cast(workspaceId, "uuid")} AND t.use_case_id = ANY (${cast(cases.map((c) => c.useCaseId), "uuid[]")}) AND t.status <> 'annullato'
ORDER BY t.use_case_id, substring(t.ref from 3)::int
LIMIT 5000`),
  ]);
  const tasks = new Map<string, TriageTask[]>();
  for (const r of rows) {
    const list = tasks.get(String(r.use_case_id)) ?? [];
    list.push({ id: String(r.id), ref: String(r.ref), title: String(r.title), areas: Array.isArray(r.areas) ? r.areas.map(String) : [], status: String(r.status) });
    tasks.set(String(r.use_case_id), list);
  }
  return cases.map((c) => ({ useCaseId: c.useCaseId, code: c.code, title: c.title, tasks: tasks.get(c.useCaseId) ?? [] }));
}

export type SlackProposalResult =
  | { esito: "creata"; proposalId: string }
  /** Il messaggio è già una proposta in questo workspace (anche di un altro use case). */
  | { esito: "gia_proposta"; useCaseId: string }
  /** Lo use case ha già `max` (`OPEN_PROPOSALS_MAX`) proposte da decidere. */
  | { esito: "troppe"; max: number };

/**
 * La proposta da un messaggio di Slack, in una transazione: il lock della chiave (due clic insieme non fanno due
 * proposte), il lock dei compiti dello use case, la riga e l'avviso a chi costruisce (tranne chi propone), poi dove sta
 * la proposta di quel messaggio. Chi chiama ha già controllato la persona, lo use case e il testo.
 */
export async function recordSlackProposal(
  executor: UcExecutor,
  i: { target: FactoryTarget; externalKey: string; title: string; area: string | null; link: string | null; existingTaskId: string | null; actorUserId: string; lsDomains: readonly string[] },
): Promise<SlackProposalResult> {
  const key = i.externalKey.slice(0, PROPOSAL_LIMITS.externalKey);
  const ws = cast(i.target.workspaceId, "uuid");
  const builders = await loadBuilderScope(executor, i.lsDomains);
  // Il messaggio non è già tra le proposte del workspace: dopo il lock della chiave, la lettura vede quella appena scritta.
  // La chiave non ha il workspace Slack: lo stesso messaggio da due workspace Slack collegati a questo è una proposta sola.
  const fresh = ucSql`NOT EXISTS (SELECT 1 FROM use_case_task_proposals d WHERE d.workspace_id = ${ws} AND d.external_key = ${cast(key, "text")})`;
  const statements = [
    toStatement(ucSql`SELECT pg_advisory_xact_lock(hashtext('unbundle:slack-proposal:' || ${cast(key, "text")}))`),
    tasksLock(i.target),
    ...proposalStatements(
      i.target,
      { source: "slack", externalKey: key, title: i.title, area: i.area, link: i.link, existingTaskId: i.existingTaskId },
      fresh,
      builders,
      i.actorUserId,
    ),
    toStatement(ucSql`SELECT use_case_id FROM use_case_task_proposals WHERE workspace_id = ${ws} AND external_key = ${cast(key, "text")} ORDER BY created_at, id LIMIT 1`),
  ];
  const results = await executor.batch(statements);
  const inserted = results[2][0];
  if (inserted?.id) return { esito: "creata", proposalId: String(inserted.id) };
  const already = results[results.length - 1][0];
  if (already?.use_case_id) return { esito: "gia_proposta", useCaseId: String(already.use_case_id) };
  return { esito: "troppe", max: OPEN_PROPOSALS_MAX };
}
