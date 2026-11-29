/**
 * «Invita da fuori, per un solo use case» (rilascio 8.0d-2, docs/rilascio-8/RILASCIO-8.0d-ESTERNI-FASE-2.md §2.2, §2.4,
 * §2.8): gli inviti «Solo questo use case» (`esterno_caso`) che Lateral Space crea da «Chi costruisce».
 *
 * - **Chi invita** lo controlla chi chiama (il manager di Lateral Space del workspace, la guardia di «Chi costruisce»);
 *   qui si ricontrolla il resto, in ordine (§2.2 punto 4): la sonda della 0043 e della 0037; l'e-mail, che non è di
 *   Lateral Space, di un membro dell'organizzazione, di un collaboratore o di chi segue un corso nel workspace; chi
 *   invita è responsabile (`ls_lead` salvato) del dossier aperto dello use case; il repository suo (D4: nessun
 *   repository dello use case ha altri casi); la spunta del cliente (D5).
 * - **Poi una transazione sola**: l'invito (`workspace_invitations`: ruolo `esterno_caso`, e-mail obbligatoria, un uso,
 *   7 giorni) e il suo caso (`use_case_builder_invites`). Le condizioni si rileggono dentro l'istruzione che scrive: se
 *   nel frattempo è cambiato qualcosa, niente invito. Un altro invito ancora valido per la stessa e-mail e lo stesso
 *   caso si revoca nella stessa transazione: un link vivo per persona e caso.
 * - **Il token non si salva mai**: torna a chi chiama, in memoria, per l'e-mail `invito_caso` o per il link da copiare;
 *   nel database resta solo l'impronta (`hashInviteToken`), come gli inviti di oggi.
 * - **«Rimanda»** ne crea uno nuovo con gli stessi controlli e revoca il vecchio, nella stessa transazione; la spunta
 *   del cliente data per quella persona e quel caso resta. **«Annulla»** lo revoca. Dopo 7 giorni scade.
 * - **`invito_accettato`** (§2.8): dopo l'accettazione, un'e-mail interna a chi ha invitato, in coda (`uc_notifications`,
 *   senza caso): mai il token, solo gli id.
 *
 * La spunta del cliente non ha una colonna: un invito «Solo questo use case» nasce solo con la spunta, e chi e quando
 * stanno già nell'invito (`created_by_user_id`, `created_at`) e poi nella concessione (`added_by_user_id`, `created_at`).
 *
 * Le date di `workspace_invitations` sono `timestamp` senza fuso, in UTC come le scrive Drizzle: qui si scrivono e si
 * confrontano allo stesso modo (`now() AT TIME ZONE 'UTC'`).
 *
 * Modulo senza import dell'app (`@/…`, `server-only`), come `use-case-workspace-team.ts`: lo usano le azioni, la pagina
 * e le prove sul database.
 */
import { CASE_ONLY_ROLE, isCaseOnly } from "../../auth/case-only.ts";
import { isLearnerOnly } from "../../learning/learner-scope.ts";
import { emailDomain } from "../../uc/lateral-space.ts";
import { cast, raw, requireRows, toStatement, ucSql, type SqlFragment, type UcStatement } from "../../uc/sql/statement.ts";
import { fail, ok, type Result } from "../../uc/types.ts";
import { createInviteToken, hashInviteToken, normalizeInviteEmail, WORKSPACE_INVITE_EXPIRES_IN_DAYS } from "../../workspace-invite-token.ts";
import { EXTERNAL_BUILDERS_PROBE_SQL } from "../use-case-hub-builders-ddl.ts";
import { CASE_ONLY_PROBE_SQL } from "../use-case-hub-case-only-ddl.ts";
import { runUcBatch, type UcExecutor } from "../uc-executor.ts";

/** Quanti giorni vale un invito «Solo questo use case»: come gli inviti da Persone. */
export const CASE_ONLY_INVITE_DAYS = WORKSPACE_INVITE_EXPIRES_IN_DAYS;

/** Per quanti giorni dopo la scadenza un invito scaduto resta nella lista di «Chi costruisce», con «Rimanda». */
export const CASE_ONLY_EXPIRED_SHOWN_DAYS = 30;

/** Il modello dell'e-mail interna dopo l'accettazione (§2.8), in coda: solo a chi ha invitato, di Lateral Space. */
export const CASE_ONLY_ACCEPTED_TEMPLATE = "invito_accettato";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/** Ora, in UTC senza fuso: come Drizzle scrive le date di `workspace_invitations`. */
const NOW_UTC = raw("(now() AT TIME ZONE 'UTC')");

/**
 * I motivi per cui un invito «Solo questo use case» non si crea, con i codici delle azioni (§2.9 «Rifiuti»):
 * - `non_disponibile`: la 0043 o la 0037 non sono pronte (si chiude, non si apre: §4.2);
 * - `di_lateral_space`, `gia_nel_workspace`, `segue_un_corso`: l'e-mail;
 * - `caso_non_aperto`: lo use case non ha un dossier aperto (non si offre nemmeno);
 * - `non_responsabile`: chi invita non è responsabile del dossier;
 * - `repo_condiviso`: un repository dello use case ha anche altri casi (D4);
 * - `spunta_mancante`: manca l'ok del cliente (D5).
 */
export type CaseOnlyInviteRefusal =
  | "dati_non_validi"
  | "non_disponibile"
  | "di_lateral_space"
  | "gia_nel_workspace"
  | "segue_un_corso"
  | "caso_non_aperto"
  | "non_responsabile"
  | "repo_condiviso"
  | "spunta_mancante";

/** I fatti dei messaggi di rifiuto: il codice del caso e il repository condiviso. */
export interface CaseOnlyRefusalFacts {
  code?: string | null;
  repo?: string | null;
}

/** Un fallimento con i fatti per il messaggio (il messaggio lo scrive chi chiama, dai testi). */
export type CaseOnlyInviteFailure = {
  ok: false;
  /**
   * Oltre ai rifiuti: `non_trovato`, `gia_usato`, `annullato` («Rimanda» di un invito che non c'è, è già usato o
   * annullato), `invito_cambiato` (l'invito da rimandare è cambiato un attimo prima), `caso_assente` (lo use case non
   * c'è più), `condizioni_cambiate` (qualcosa è cambiato tra i controlli e la scrittura, e i controlli rifatti passano).
   */
  code: CaseOnlyInviteRefusal | "non_trovato" | "gia_usato" | "annullato" | "invito_cambiato" | "caso_assente" | "condizioni_cambiate";
  facts: CaseOnlyRefusalFacts;
};

// ─── Le sonde ────────────────────────────────────────────────────────

/**
 * Vero solo con la 0043 (il valore `esterno_caso`, la tabella degli inviti) e la 0037 (le concessioni): senza, nessun
 * invito «Solo questo use case» si crea né si mostra. Una sonda che non risponde vale «no».
 */
export async function caseOnlyInvitesReady(executor: UcExecutor): Promise<boolean> {
  try {
    const [rows] = await executor.batch([toStatement(ucSql`SELECT (${raw(CASE_ONLY_PROBE_SQL)} AND ${raw(EXTERNAL_BUILDERS_PROBE_SQL)}) AS ready`)]);
    return rows[0]?.ready === true;
  } catch {
    return false;
  }
}

// ─── Gli use case offerti ────────────────────────────────────────────

/** Perché uno use case si vede spento nel modulo (§2.9): chi invita non ne è responsabile, o il repository ha altri casi. */
export type CaseOnlyChoiceBlock = { reason: "non_responsabile" } | { reason: "repo_condiviso"; repo: string };

export interface CaseOnlyInviteChoice {
  useCaseId: string;
  code: string;
  title: string;
  /** Il dossier aperto dello use case. */
  caseId: string;
  /** null: si può invitare; altrimenti il perché. */
  blocked: CaseOnlyChoiceBlock | null;
}

/**
 * Gli use case con un dossier aperto (creato per intero, non chiuso), per codice, con il perché di quelli spenti: chi
 * invita non è responsabile (`ls_lead` salvato), oppure un repository dello use case ha anche altri casi (D4). Un caso
 * senza repository si offre: il repository suo lo crea Lateral Space dopo. `useCaseId`: solo quello.
 */
export async function caseOnlyInviteChoices(executor: UcExecutor, i: { workspaceId: string; actorUserId: string; useCaseId?: string }): Promise<CaseOnlyInviteChoice[]> {
  if (!UUID_RE.test(i.workspaceId) || !UUID_RE.test(i.actorUserId)) return [];
  if (i.useCaseId !== undefined && !UUID_RE.test(i.useCaseId)) return [];
  const ws = cast(i.workspaceId, "uuid");
  const only = i.useCaseId === undefined ? raw("true") : ucSql`u.id = ${cast(i.useCaseId, "uuid")}`;
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT DISTINCT ON (u.id) u.id AS use_case_id, coalesce(u.code, c.code) AS code, u.title, c.id AS case_id,
  EXISTS (SELECT 1 FROM uc_case_members l WHERE l.case_id = c.id AND l.user_id = ${cast(i.actorUserId, "uuid")} AND l.role = 'ls_lead') AS lead,
  ${sharedRepoSql(raw("u.id"))} AS shared_repo
FROM uc_cases c JOIN use_cases u ON u.id = c.portfolio_use_case_id AND u.workspace_id = c.workspace_id
WHERE c.workspace_id = ${ws} AND c.setup_completed_at IS NOT NULL AND c.status <> 'chiuso' AND ${only}
ORDER BY u.id, c.created_at`),
  ]);
  return rows
    .map((r): CaseOnlyInviteChoice => {
      const repo = r.shared_repo ? String(r.shared_repo) : null;
      return {
        useCaseId: String(r.use_case_id),
        code: String(r.code ?? ""),
        title: String(r.title ?? ""),
        caseId: String(r.case_id),
        blocked: r.lead !== true ? { reason: "non_responsabile" } : repo ? { reason: "repo_condiviso", repo } : null,
      };
    })
    .sort((a, b) => a.code.localeCompare(b.code, "it") || a.title.localeCompare(b.title, "it"));
}

/**
 * Il primo repository dello use case `useCase` che ha anche un altro caso (D4), o NULL. Su GitHub le cartelle non si
 * chiudono: chi costruisce «Solo questo use case» vedrebbe gli altri casi.
 */
function sharedRepoSql(useCase: SqlFragment): SqlFragment {
  return ucSql`(SELECT r.repo FROM use_case_repos r WHERE r.use_case_id = ${useCase}
    AND EXISTS (SELECT 1 FROM use_case_repos o WHERE lower(o.repo) = lower(r.repo) AND o.use_case_id <> ${useCase})
    ORDER BY r.repo LIMIT 1)`;
}

// ─── L'e-mail ────────────────────────────────────────────────────────

/**
 * Perché l'e-mail non si può invitare «Solo questo use case», nell'ordine della specifica; null se si può. Per elenco:
 * un membro dell'organizzazione, un collaboratore o un ruolo che il codice non conosce sono già nel workspace; chi segue
 * un corso vuole un invito da collaboratore. Chi è già «Solo questo use case» nel workspace si può invitare a un altro
 * caso: l'accettazione gli dà anche quello (la membership resta com'è).
 */
export async function caseOnlyEmailRefusal(
  executor: UcExecutor,
  i: { workspaceId: string; email: string; lsDomains: readonly string[] },
): Promise<"di_lateral_space" | "gia_nel_workspace" | "segue_un_corso" | null> {
  const email = normalizeInviteEmail(i.email) ?? "";
  const domain = emailDomain(email);
  if (domain && i.lsDomains.includes(domain)) return "di_lateral_space";
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT
  EXISTS (SELECT 1 FROM memberships m JOIN workspaces w ON w.organization_id = m.organization_id JOIN users p ON p.id = m.user_id
    WHERE w.id = ${cast(i.workspaceId, "uuid")} AND lower(btrim(p.email)) = ${cast(email, "text")}) AS org,
  coalesce((SELECT array_agg(DISTINCT wm.role::text) FROM workspace_memberships wm JOIN users p ON p.id = wm.user_id
    WHERE wm.workspace_id = ${cast(i.workspaceId, "uuid")} AND lower(btrim(p.email)) = ${cast(email, "text")}), ARRAY[]::text[]) AS roles`),
  ]);
  if (rows[0]?.org === true) return "gia_nel_workspace";
  const roles = Array.isArray(rows[0]?.roles) ? (rows[0].roles as unknown[]).map(String) : [];
  if (roles.some((role) => !isCaseOnly(role) && !isLearnerOnly(role))) return "gia_nel_workspace";
  if (roles.some((role) => isLearnerOnly(role))) return "segue_un_corso";
  return null;
}

// ─── Creare, rimandare, annullare ────────────────────────────────────

/** Un invito creato: il token solo in memoria, per l'e-mail o per il link da copiare. */
export interface CaseOnlyInviteCreated {
  invitationId: string;
  /** Il token in chiaro: mai nel database, mai nei log. */
  token: string;
  email: string;
  expiresAt: Date;
  useCaseId: string;
  code: string;
  title: string;
  caseId: string;
  /** Il nome del cliente (il workspace), per l'e-mail. */
  clientName: string;
  /** L'invito che questo sostituisce («Rimanda»), o null. */
  replacedId: string | null;
}

/**
 * I controlli dell'invito, in ordine (§2.2 punto 4), dopo la validazione: la sonda, l'e-mail, il caso (aperto, chi invita
 * ne è responsabile, il repository suo), la spunta. Restituisce la scelta dello use case, o il rifiuto con i fatti.
 */
async function inviteChecks(
  executor: UcExecutor,
  i: { workspaceId: string; actorUserId: string; email: string; useCaseId: string; consent: boolean; lsDomains: readonly string[] },
): Promise<{ ok: true; choice: CaseOnlyInviteChoice } | CaseOnlyInviteFailure> {
  if (!(await caseOnlyInvitesReady(executor))) return { ok: false, code: "non_disponibile", facts: {} };
  const emailRefusal = await caseOnlyEmailRefusal(executor, i);
  if (emailRefusal) return { ok: false, code: emailRefusal, facts: {} };
  const [choice] = await caseOnlyInviteChoices(executor, { workspaceId: i.workspaceId, actorUserId: i.actorUserId, useCaseId: i.useCaseId });
  if (!choice) {
    const [row] = (await executor.batch([toStatement(ucSql`SELECT code FROM use_cases WHERE id = ${cast(i.useCaseId, "uuid")} AND workspace_id = ${cast(i.workspaceId, "uuid")}`)]))[0];
    return row ? { ok: false, code: "caso_non_aperto", facts: { code: row.code ? String(row.code) : null } } : { ok: false, code: "caso_assente", facts: {} };
  }
  if (choice.blocked?.reason === "non_responsabile") return { ok: false, code: "non_responsabile", facts: { code: choice.code } };
  if (choice.blocked?.reason === "repo_condiviso") return { ok: false, code: "repo_condiviso", facts: { code: choice.code, repo: choice.blocked.repo } };
  if (!i.consent) return { ok: false, code: "spunta_mancante", facts: { code: choice.code } };
  return { ok: true, choice };
}

/**
 * Le stesse condizioni dei controlli, rilette dentro l'istruzione che scrive (`ok` è vuota se una è cambiata): il dossier
 * aperto dello use case con chi invita responsabile, nessun repository condiviso, l'e-mail di nessuno dentro il workspace
 * (organizzazione, collaboratori, corsi, ruoli che il codice non conosce: tutto tranne «Solo questo use case»).
 */
function stillValidSql(i: { workspaceId: string; actorUserId: string; email: string; useCaseId: string }): SqlFragment {
  const ws = cast(i.workspaceId, "uuid");
  const uc = cast(i.useCaseId, "uuid");
  const email = cast(i.email, "text");
  return ucSql`SELECT w.id, w.organization_id FROM workspaces w
WHERE w.id = ${ws}
  AND EXISTS (SELECT 1 FROM uc_cases c JOIN use_cases u ON u.id = c.portfolio_use_case_id AND u.workspace_id = c.workspace_id
    WHERE u.id = ${uc} AND c.workspace_id = ${ws} AND c.setup_completed_at IS NOT NULL AND c.status <> 'chiuso'
      AND EXISTS (SELECT 1 FROM uc_case_members l WHERE l.case_id = c.id AND l.user_id = ${cast(i.actorUserId, "uuid")} AND l.role = 'ls_lead'))
  AND ${sharedRepoSql(uc)} IS NULL
  AND NOT EXISTS (SELECT 1 FROM memberships m JOIN users p ON p.id = m.user_id WHERE m.organization_id = w.organization_id AND lower(btrim(p.email)) = ${email})
  AND NOT EXISTS (SELECT 1 FROM workspace_memberships wm JOIN users p ON p.id = wm.user_id
    WHERE wm.workspace_id = w.id AND lower(btrim(p.email)) = ${email} AND wm.role::text <> ${cast(CASE_ONLY_ROLE, "text")})`;
}

/**
 * Crea l'invito «Solo questo use case» (§2.2), oppure lo rimanda (`replaceInvitationId`: quello vecchio si revoca nella
 * stessa transazione). L'e-mail la manda chi chiama, con il token restituito qui (mai salvato).
 */
export async function createCaseOnlyInvite(
  executor: UcExecutor,
  i: {
    workspaceId: string;
    actorUserId: string;
    email: unknown;
    useCaseId: unknown;
    consent: unknown;
    lsDomains: readonly string[];
    replaceInvitationId?: string | null;
    now?: Date;
  },
): Promise<{ ok: true; value: CaseOnlyInviteCreated } | CaseOnlyInviteFailure> {
  const email = typeof i.email === "string" ? (normalizeInviteEmail(i.email) ?? "") : "";
  if (!EMAIL_RE.test(email) || email.length > 255) return { ok: false, code: "dati_non_validi", facts: {} };
  if (typeof i.useCaseId !== "string" || !UUID_RE.test(i.useCaseId)) return { ok: false, code: "dati_non_validi", facts: {} };
  if (!UUID_RE.test(i.workspaceId) || !UUID_RE.test(i.actorUserId)) return { ok: false, code: "dati_non_validi", facts: {} };
  const useCaseId = i.useCaseId.toLowerCase();
  const input = { workspaceId: i.workspaceId, actorUserId: i.actorUserId, email, useCaseId, consent: i.consent === true, lsDomains: i.lsDomains };
  const checked = await inviteChecks(executor, input);
  if (!checked.ok) return checked;

  const token = createInviteToken();
  const now = i.now ?? new Date();
  const expiresAt = new Date(now.getTime() + CASE_ONLY_INVITE_DAYS * 24 * 60 * 60 * 1000);
  const ws = cast(i.workspaceId, "uuid");
  const uc = cast(useCaseId, "uuid");
  const replaced = i.replaceInvitationId && UUID_RE.test(i.replaceInvitationId) ? i.replaceInvitationId : null;
  const statements: UcStatement[] = [
    // In fila per workspace ed e-mail: due «Invita» insieme non lasciano due link vivi.
    toStatement(ucSql`SELECT pg_advisory_xact_lock(hashtext('unbundle:case-only-invite:' || ${cast(i.workspaceId.toLowerCase(), "text")} || ':' || ${cast(email, "text")}))`),
    ...(replaced
      ? [
          toStatement(
            requireRows(
              ucSql`UPDATE workspace_invitations SET revoked_at = ${NOW_UTC}, updated_at = ${NOW_UTC}
WHERE id = ${cast(replaced, "uuid")} AND workspace_id = ${ws} AND role::text = ${cast(CASE_ONLY_ROLE, "text")} AND revoked_at IS NULL AND used_count < max_uses
RETURNING id`,
              1,
              "invito_cambiato",
            ),
          ),
        ]
      : []),
    // Un altro invito ancora valido per la stessa persona e lo stesso caso: un link vivo solo.
    toStatement(ucSql`UPDATE workspace_invitations i SET revoked_at = ${NOW_UTC}, updated_at = ${NOW_UTC}
WHERE i.workspace_id = ${ws} AND i.role::text = ${cast(CASE_ONLY_ROLE, "text")} AND lower(btrim(i.email)) = ${cast(email, "text")}
  AND i.revoked_at IS NULL AND i.used_count < i.max_uses
  AND EXISTS (SELECT 1 FROM use_case_builder_invites bi WHERE bi.invitation_id = i.id AND bi.use_case_id = ${uc})
RETURNING i.id`),
    // L'invito e il suo caso insieme, solo se le condizioni valgono ancora (`ok`): o tutti e due, o niente.
    toStatement(ucSql`WITH ok AS (${stillValidSql(input)}), inv AS (
  INSERT INTO workspace_invitations (workspace_id, organization_id, email, role, token_hash, max_uses, used_count, expires_at, created_by_user_id)
  SELECT ok.id, ok.organization_id, ${cast(email, "text")}, ${cast(CASE_ONLY_ROLE, "text")}::member_role, ${cast(hashInviteToken(token), "text")}, 1, 0,
    ${cast(expiresAt.toISOString(), "text")}::timestamp, ${cast(i.actorUserId, "uuid")}
  FROM ok
  RETURNING id
), bi AS (
  INSERT INTO use_case_builder_invites (invitation_id, workspace_id, use_case_id)
  SELECT inv.id, ${ws}, ${uc} FROM inv
  RETURNING invitation_id
)
SELECT uc_require(count(*) = 1, 'condizioni_cambiate') AS ok, min(bi.invitation_id::text) AS invitation_id,
  (SELECT w.name FROM workspaces w WHERE w.id = ${ws}) AS client_name
FROM bi`),
  ];
  const run = await runUcBatch(executor, statements);
  if (!run.ok) {
    if (run.code === "invito_cambiato") return { ok: false, code: "invito_cambiato", facts: {} };
    // Qualcosa è cambiato tra i controlli e la scrittura: si rifanno i controlli, per dire il motivo vero.
    const again = await inviteChecks(executor, input);
    return again.ok ? { ok: false, code: "condizioni_cambiate", facts: { code: checked.choice.code } } : again;
  }
  const created = run.rows[run.rows.length - 1]?.[0];
  if (!created?.invitation_id) return { ok: false, code: "condizioni_cambiate", facts: { code: checked.choice.code } };
  return {
    ok: true,
    value: {
      invitationId: String(created.invitation_id),
      token,
      email,
      expiresAt,
      useCaseId,
      code: checked.choice.code,
      title: checked.choice.title,
      caseId: checked.choice.caseId,
      clientName: String(created.client_name ?? ""),
      replacedId: replaced,
    },
  };
}

/** Un invito «Solo questo use case» del workspace, com'è adesso. */
interface StoredInvite {
  id: string;
  email: string | null;
  revoked: boolean;
  used: boolean;
  useCaseId: string | null;
}

async function readInvite(executor: UcExecutor, workspaceId: string, invitationId: string): Promise<StoredInvite | null> {
  if (!UUID_RE.test(workspaceId) || !UUID_RE.test(invitationId)) return null;
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT i.id, i.email, i.revoked_at IS NOT NULL AS revoked, i.used_count >= i.max_uses AS used,
  (SELECT bi.use_case_id FROM use_case_builder_invites bi JOIN use_cases u ON u.id = bi.use_case_id AND u.workspace_id = i.workspace_id WHERE bi.invitation_id = i.id) AS use_case_id
FROM workspace_invitations i
WHERE i.id = ${cast(invitationId, "uuid")} AND i.workspace_id = ${cast(workspaceId, "uuid")} AND i.role::text = ${cast(CASE_ONLY_ROLE, "text")}`),
  ]);
  const r = rows[0];
  if (!r) return null;
  return { id: String(r.id), email: r.email ? String(r.email) : null, revoked: r.revoked === true, used: r.used === true, useCaseId: r.use_case_id ? String(r.use_case_id) : null };
}

/**
 * «Rimanda» (§2.4): un invito nuovo per la stessa e-mail e lo stesso caso, con gli stessi controlli, e il vecchio
 * revocato nella stessa transazione, come «Crea un altro link» di Persone. Vale anche per un invito scaduto. La spunta
 * del cliente, data per quella persona e quel caso, resta. Un invito già usato o annullato non si rimanda.
 */
export async function resendCaseOnlyInvite(
  executor: UcExecutor,
  i: { workspaceId: string; actorUserId: string; invitationId: unknown; lsDomains: readonly string[]; now?: Date },
): Promise<{ ok: true; value: CaseOnlyInviteCreated } | CaseOnlyInviteFailure> {
  if (typeof i.invitationId !== "string" || !UUID_RE.test(i.invitationId)) return { ok: false, code: "dati_non_validi", facts: {} };
  if (!(await caseOnlyInvitesReady(executor))) return { ok: false, code: "non_disponibile", facts: {} };
  const old = await readInvite(executor, i.workspaceId, i.invitationId);
  if (!old || !old.email) return { ok: false, code: "non_trovato", facts: {} };
  if (old.used) return { ok: false, code: "gia_usato", facts: {} };
  if (old.revoked) return { ok: false, code: "annullato", facts: {} };
  if (!old.useCaseId) return { ok: false, code: "caso_assente", facts: {} };
  return createCaseOnlyInvite(executor, {
    workspaceId: i.workspaceId,
    actorUserId: i.actorUserId,
    email: old.email,
    useCaseId: old.useCaseId,
    consent: true,
    lsDomains: i.lsDomains,
    replaceInvitationId: old.id,
    now: i.now,
  });
}

/**
 * «Annulla» (§2.4): l'invito non vale più. Un invito già annullato resta com'è (va bene lo stesso); uno già usato non si
 * annulla: la persona è entrata, e si toglie con «Togli».
 */
export async function revokeCaseOnlyInvite(executor: UcExecutor, i: { workspaceId: string; invitationId: unknown }): Promise<Result<{ revoked: boolean }>> {
  if (typeof i.invitationId !== "string" || !UUID_RE.test(i.invitationId)) return fail("dati_non_validi", "Invito non valido.");
  if (!(await caseOnlyInvitesReady(executor))) return fail("non_disponibile", "Non ancora disponibile: riprova tra qualche minuto.");
  const [rows] = await executor.batch([
    toStatement(ucSql`UPDATE workspace_invitations SET revoked_at = ${NOW_UTC}, updated_at = ${NOW_UTC}
WHERE id = ${cast(i.invitationId, "uuid")} AND workspace_id = ${cast(i.workspaceId, "uuid")} AND role::text = ${cast(CASE_ONLY_ROLE, "text")}
  AND revoked_at IS NULL AND used_count < max_uses
RETURNING id`),
  ]);
  if (rows[0]) return ok({ revoked: true });
  const old = await readInvite(executor, i.workspaceId, i.invitationId);
  if (!old) return fail("non_trovato", "Invito non trovato.");
  if (old.used) return fail("gia_usato", "Questo invito è già stato usato: la persona è entrata. Per toglierla usa «Togli».");
  return ok({ revoked: false });
}

// ─── La lista di «Chi costruisce» ────────────────────────────────────

/** Un invito «Solo questo use case» in attesa (o scaduto da poco), per «Chi costruisce». Mai il token. */
export interface CaseOnlyInviteRow {
  invitationId: string;
  email: string;
  useCaseId: string;
  code: string;
  expiresAt: Date;
  expired: boolean;
}

/**
 * Gli inviti «Solo questo use case» del workspace non usati e non annullati: quelli in attesa e quelli scaduti negli
 * ultimi {@link CASE_ONLY_EXPIRED_SHOWN_DAYS} giorni (con «Rimanda»). Lo use case cancellato porta via la riga. Vuoto
 * senza la 0043.
 */
export async function listCaseOnlyInvites(executor: UcExecutor, workspaceId: string): Promise<CaseOnlyInviteRow[]> {
  if (!UUID_RE.test(workspaceId) || !(await caseOnlyInvitesReady(executor))) return [];
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT i.id, i.email, i.expires_at AT TIME ZONE 'UTC' AS expires_at, i.expires_at <= ${NOW_UTC} AS expired, u.id AS use_case_id, u.code
FROM workspace_invitations i
JOIN use_case_builder_invites bi ON bi.invitation_id = i.id
JOIN use_cases u ON u.id = bi.use_case_id AND u.workspace_id = i.workspace_id
WHERE i.workspace_id = ${cast(workspaceId, "uuid")} AND i.role::text = ${cast(CASE_ONLY_ROLE, "text")}
  AND i.revoked_at IS NULL AND i.used_count < i.max_uses AND i.email IS NOT NULL
  AND i.expires_at > ${NOW_UTC} - make_interval(days => ${cast(CASE_ONLY_EXPIRED_SHOWN_DAYS, "int")})
ORDER BY i.created_at DESC`),
  ]);
  return rows.map((r) => ({
    invitationId: String(r.id),
    email: String(r.email),
    useCaseId: String(r.use_case_id),
    code: String(r.code ?? ""),
    expiresAt: new Date(String(r.expires_at)),
    expired: r.expired === true,
  }));
}

// ─── Dopo l'accettazione ─────────────────────────────────────────────

/**
 * (§2.8) `invito_accettato` in coda, a chi ha invitato (Lateral Space lo ricontrolla l'invio): una per invito
 * (`invito_accettato:<invito>`), solo se l'invito è stato accettato da questa persona e la sua concessione per il caso
 * dell'invito c'è. Solo id nel payload: mai il token, mai un nome. null se non c'è niente da mandare.
 */
export async function queueCaseOnlyAccepted(executor: UcExecutor, i: { workspaceId: string; invitationId: string; userId: string; now?: Date }): Promise<string | null> {
  if (!UUID_RE.test(i.workspaceId) || !UUID_RE.test(i.invitationId) || !UUID_RE.test(i.userId)) return null;
  const now = i.now ?? new Date();
  const [rows] = await executor.batch([
    toStatement(ucSql`INSERT INTO uc_notifications (workspace_id, recipient_user_id, channel, template_key, payload, status, dedupe_key, scheduled_at)
SELECT i.workspace_id, i.created_by_user_id, 'email', ${cast(CASE_ONLY_ACCEPTED_TEMPLATE, "text")},
  jsonb_build_object('useCase', bi.use_case_id::text, 'builder', ${cast(i.userId.toLowerCase(), "text")}, 'queuedAt', ${cast(now.toISOString(), "text")}),
  'in_coda', ${cast(`${CASE_ONLY_ACCEPTED_TEMPLATE}:${i.invitationId.toLowerCase()}`, "text")}, now()
FROM workspace_invitations i
JOIN use_case_builder_invites bi ON bi.invitation_id = i.id
WHERE i.id = ${cast(i.invitationId, "uuid")} AND i.workspace_id = ${cast(i.workspaceId, "uuid")} AND i.role::text = ${cast(CASE_ONLY_ROLE, "text")}
  AND i.created_by_user_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM workspace_invitation_acceptances a WHERE a.invitation_id = i.id AND a.user_id = ${cast(i.userId, "uuid")})
  AND EXISTS (SELECT 1 FROM use_case_external_builders g WHERE g.workspace_id = i.workspace_id AND g.user_id = ${cast(i.userId, "uuid")} AND g.use_case_id = bi.use_case_id)
ON CONFLICT (dedupe_key) DO NOTHING
RETURNING id`),
  ]);
  return rows[0]?.id ? String(rows[0].id) : null;
}

/** I fatti dell'e-mail `invito_accettato`, letti all'invio (mai dalla coda): chi costruisce, il caso, i repository. */
export interface CaseOnlyAcceptedFacts {
  /** Il nome di chi ha accettato (o la parte prima della chiocciola). */
  name: string;
  code: string;
  title: string;
  repos: string[];
  /** La concessione per il caso c'è ancora: se no, l'e-mail non parte. */
  granted: boolean;
}

/** I fatti di `invito_accettato` (`payload.useCase`, `payload.builder`), nel workspace della riga; null se non si leggono. */
export async function caseOnlyAcceptedFacts(executor: UcExecutor, i: { workspaceId: string; useCaseId: unknown; builderUserId: unknown }): Promise<CaseOnlyAcceptedFacts | null> {
  if (typeof i.useCaseId !== "string" || typeof i.builderUserId !== "string" || !UUID_RE.test(i.useCaseId) || !UUID_RE.test(i.builderUserId) || !UUID_RE.test(i.workspaceId)) return null;
  const ws = cast(i.workspaceId, "uuid");
  const uc = cast(i.useCaseId, "uuid");
  const user = cast(i.builderUserId, "uuid");
  const [rows] = await executor.batch([
    toStatement(ucSql`SELECT u.code, u.title, coalesce(nullif(btrim(p.name), ''), split_part(p.email, '@', 1)) AS name,
  coalesce((SELECT array_agg(DISTINCT r.repo ORDER BY r.repo) FROM use_case_repos r WHERE r.use_case_id = u.id AND r.workspace_id = u.workspace_id), ARRAY[]::text[]) AS repos,
  EXISTS (SELECT 1 FROM use_case_external_builders g WHERE g.workspace_id = u.workspace_id AND g.user_id = p.id AND g.use_case_id = u.id) AS granted
FROM use_cases u JOIN users p ON p.id = ${user}
WHERE u.id = ${uc} AND u.workspace_id = ${ws}`),
  ]);
  const r = rows[0];
  if (!r) return null;
  return {
    name: String(r.name ?? ""),
    code: String(r.code ?? ""),
    title: String(r.title ?? ""),
    repos: Array.isArray(r.repos) ? (r.repos as unknown[]).map(String) : [],
    granted: r.granted === true,
  };
}
