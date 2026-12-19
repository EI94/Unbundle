"use server";

/**
 * Le azioni della scheda «Impostazione» del dossier (rilascio 8.0a, docs/rilascio-8/RILASCIO-8.0-PIANO.md §2).
 * Ognuna chiama per prima `requireWorkspaceAccess`, poi i ruoli, poi la sonda della 0030, poi il servizio
 * (`queries/use-case-factory.ts`), che rilegge permessi e stato. Restituiscono solo quello che serve all'interfaccia.
 *
 * - **Le 7 azioni di chi costruisce** (pacchetto, proposte di compito, apri, scelte, dettagli, «Manda in approvazione»,
 *   decisioni) passano da `onFactoryBuild` (8.0c): `openUcCase` senza elenco e in lettura, poi i ruoli della fabbrica
 *   (`loadFactoryAccess`: anche `builder_esterno`) e la loro sola lettura, con gli stessi codici di prima
 *   (`non_trovato`, `sola_lettura`, `configurazione_incompleta`).
 * - **Approvare, riaprire, l'ok dell'AI Board e la modifica** restano su `onFactory`, la porta del dossier di prima, con
 *   gli elenchi dei ruoli del caso: chi costruisce da fuori non c'è.
 *
 * «Approva il progetto» porta il caso da «pronto per lo sviluppo» a «in sviluppo» con `transitionCase`, solo se è
 * in quello stato: negli altri stati registra l'approvazione e lascia lo stato com'è (lo dice il messaggio).
 */
import type { Session } from "@/lib/auth";
import { requireWorkspaceAccess } from "@/lib/auth/require-workspace";
import { isCaseOnly } from "@/lib/auth/case-only";
import { getUseCaseDetail, viewerFromSession } from "@/lib/db/queries/use-case-hub";
import {
  addTeamDecision,
  approveProject,
  factoryStoreReady,
  packageSourceFor,
  recordAiBoardOk,
  reopenProject,
  requestProjectChange,
  saveProjectDetails,
  savePackageVersion,
  saveProjectTopic,
  startProject,
  submitProject,
  findUseCaseOfCase,
  type FactoryActor,
  type FactoryTarget,
  type PackageCard,
} from "@/lib/db/queries/use-case-factory";
import { actorRoles, loadCaseCore, transitionCase } from "@/lib/db/queries/uc-cases";
import { decideProposal } from "@/lib/db/queries/use-case-task-proposals";
import type { Result } from "@/lib/uc/types";
import type { CaseRole } from "@/lib/uc/vocab";
import { KIND_LABEL } from "@/lib/use-cases/labels";
import { abilitiesForUseCase } from "@/lib/use-cases/permissions";
import { loadFactoryAccess } from "@/lib/use-cases/factory/access";
import type { FactoryRole } from "@/lib/use-cases/factory/builders";
import { canWriteFactory } from "@/lib/use-cases/factory/permissions";
import { computedOutput } from "@/lib/use-cases/mcp/output";
import { quarterLabel } from "@/lib/use-cases/quarter";
import type { WorkspaceAccess } from "@/lib/workspace-access";
import { finishUcCommand, fromResult, openUcCase, ucFailure, type OpenedUcCase, type UcActionResult } from "./uc-action-context";

const NOT_READY = ucFailure("non_disponibile", "L'impostazione non è ancora disponibile: riprova tra qualche minuto.");

/**
 * (8.0d) Le 7 azioni di chi costruisce sono porte di «Solo questo use case» (`CASE_ONLY_SURFACES`): `onFactoryBuild` poi
 * vuole il predicato per il caso (`openUcCase` → `caseAccessPrecheck`), e un caso fuori risponde «non trovato».
 * Approvare, riaprire, l'ok dell'AI Board e la modifica restano chiuse: passano da `requireWorkspaceAccess` senza opzioni.
 */
const CASE_ONLY_BUILDER = { allowCaseOnly: true } as const;

/** (8.0d, D7) Con che occhi «Solo questo use case» legge la scheda del suo caso per il pacchetto: di chi la valuta. */
const CASE_ONLY_PACKAGE_READER = "analyst";

interface Opened {
  o: OpenedUcCase;
  actor: FactoryActor;
  target: FactoryTarget;
  session: Session;
  access: WorkspaceAccess;
}

/**
 * La porta del dossier, per approvare, riaprire, l'ok dell'AI Board e la modifica: i ruoli del caso in `allow`, mai in
 * sola lettura (`openUcCase`).
 */
async function onFactory<T>(
  guard: { session: Session; access: WorkspaceAccess },
  workspaceId: string,
  caseId: string,
  allow: readonly CaseRole[],
  run: (opened: Opened) => Promise<Result<T>>,
  message?: (value: T) => string | undefined,
): Promise<UcActionResult<T>> {
  const { session, access } = guard;
  const opened = await openUcCase({ session, access, workspaceId, caseId, allow, write: true });
  if (!opened.ok) return opened.result;
  return runOnCase(guard, workspaceId, opened.value, actorRoles(opened.value.ctx), run, message);
}

/**
 * (8.0c) La porta di chi costruisce: l'accesso al caso senza elenco e in lettura, poi i ruoli della fabbrica (anche chi
 * costruisce da fuori, `builder_esterno`) e la loro sola lettura. Gli stessi codici della porta del dossier: chi non
 * costruisce riceve «non trovato», come prima con l'elenco dei ruoli di Lateral Space.
 */
async function onFactoryBuild<T>(
  guard: { session: Session; access: WorkspaceAccess },
  workspaceId: string,
  caseId: string,
  run: (opened: Opened) => Promise<Result<T>>,
  message?: (value: T) => string | undefined,
): Promise<UcActionResult<T>> {
  const { session, access } = guard;
  const opened = await openUcCase({ session, access, workspaceId, caseId, write: false });
  if (!opened.ok) return opened.result;
  const o = opened.value;
  const factory = await loadFactoryAccess(o.executor, o.caseAccess);
  // La 0037 non è pronta e la persona costruisce il caso da fuori (o non si sa): «riprova», non «non trovato».
  if (factory.blocked === "non_disponibile") return NOT_READY;
  if (!canWriteFactory(factory.roles)) return ucFailure("non_trovato", "Caso non trovato o non accessibile.");
  if (factory.readOnly) {
    return o.caseAccess.lsConfigured
      ? ucFailure("sola_lettura", "Hai accesso al caso in sola lettura.")
      : ucFailure("configurazione_incompleta", "Configurazione incompleta: manca l'elenco dei domini di Lateral Space.");
  }
  return runOnCase(guard, workspaceId, o, factory.roles, run, message);
}

async function runOnCase<T>(
  guard: { session: Session; access: WorkspaceAccess },
  workspaceId: string,
  o: OpenedUcCase,
  roles: readonly FactoryRole[],
  run: (opened: Opened) => Promise<Result<T>>,
  message?: (value: T) => string | undefined,
): Promise<UcActionResult<T>> {
  const { session, access } = guard;
  // Come le altre scritture dei dossier: a caso chiuso niente, in pausa niente (si riprende da Impostazioni).
  if (o.caseAccess.status === "chiuso") return ucFailure("caso_chiuso", "Il caso è chiuso: il progetto si legge soltanto.");
  if (o.caseAccess.status === "sospeso") return ucFailure("caso_sospeso", "Il caso è in pausa: riprendilo da Impostazioni del caso per cambiare il progetto.");
  if (!(await factoryStoreReady(o.executor))) return NOT_READY;
  const useCase = await findUseCaseOfCase(o.executor, workspaceId, o.ctx.caseId);
  if (!useCase) return ucFailure("non_trovato", "La realizzazione non è collegata a uno use case.");
  const actor: FactoryActor = { kind: "persona", userId: session.user.id, roles };
  const result = await run({ o, actor, target: { workspaceId, useCaseId: useCase.useCaseId }, session, access });
  if (result.ok) finishUcCommand({ workspaceId, caseId: o.ctx.caseId });
  return fromResult(result, undefined, result.ok ? message?.(result.value) : undefined);
}

/**
 * Quello che il pacchetto prende dalla scheda, letto con i permessi di chi lo genera. (8.0d, D7) «Solo questo use case»
 * non apre la scheda del portafoglio, ma il pacchetto del suo caso porta tutto quello che riguarda il caso, cifre in euro
 * e «Cosa serve» compresi: la scheda di questo use case (e solo questa: il predicato l'ha già controllato
 * `onFactoryBuild`) si legge come la legge chi la valuta, e finisce solo nel pacchetto.
 */
async function packageCard(session: Session, access: WorkspaceAccess, target: FactoryTarget): Promise<{ card: PackageCard; canSeeNeeds: boolean } | null> {
  const readerRole = isCaseOnly(access.role) ? CASE_ONLY_PACKAGE_READER : access.role;
  const viewer = viewerFromSession({ id: session.user.id, email: session.user.email ?? null, emailVerified: session.user.emailVerified === true }, readerRole);
  const canSeeNeeds = abilitiesForUseCase(viewer).canSeeNeeds;
  // Il pacchetto prende testi e voci di «Benefici e costi», mai il valore misurato (B6b): la scheda senza la sua lettura.
  const detail = await getUseCaseDetail(target.workspaceId, target.useCaseId, viewer, { measured: false });
  if (!detail || detail.projection === "contributore") return null;
  const u = detail.useCase;
  const computed = u.valueModel ? computedOutput(u.valueModel, { params: detail.valueParams, value: u.value, cost: u.cost, costBands: detail.costBands }) : null;
  const card: PackageCard = {
    code: u.code ?? "SENZA-CODICE",
    title: u.title,
    kindLabel: KIND_LABEL[u.kind].label.toLowerCase(),
    origin: u.origin,
    targetQuarter: u.targetQuarter ? quarterLabel(u.targetQuarter) : null,
    texts: { oggi: u.description, comeCambia: u.flowDescription, persone: u.humanInTheLoop, limiti: u.guardrails, dati: u.dataRequirements },
    benefits: computed
      ? computed.components.map((c) => ({ label: c.label, lever: c.leverLabel.toLowerCase(), eurYear: c.counted ? c.eurYear : null, confidence: c.confidenceLabel }))
      : [],
    costText: computed?.costText ?? null,
  };
  return { card, canSeeNeeds };
}

/** «Aggiorna il pacchetto»: una versione nuova solo se la scheda è cambiata. */
export async function generatePackageAction(workspaceId: string, caseId: string): Promise<UcActionResult<{ version: number; created: boolean }>> {
  return onFactoryBuild(
    await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER),
    workspaceId,
    caseId,
    async ({ o, actor, target, session, access }) => {
      const read = await packageCard(session, access, target);
      if (!read) return { ok: false, code: "permesso_negato", message: "Per generare il pacchetto serve poter leggere la scheda dello use case." };
      return savePackageVersion(o.executor, actor, target, { generated: await packageSourceFor(o.executor, target, read.card, { canSeeNeeds: read.canSeeNeeds }) });
    },
    (v) => (v.created ? `Pacchetto pronto: versione ${v.version}.` : `Il pacchetto non è cambiato: resta la versione ${v.version}.`),
  );
}

/** (8.1b) Una proposta di compito: «Accetta come compito» (nasce T-n, da prendere) o «Scarta». Solo chi costruisce il caso. */
export async function decideTaskProposalAction(workspaceId: string, caseId: string, proposalId: string, decision: "accetta" | "scarta"): Promise<UcActionResult<{ ref: string | null }>> {
  return onFactoryBuild(
    await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER),
    workspaceId,
    caseId,
    ({ o, session, target }) => decideProposal(o.executor, target, { id: proposalId, decision, actorId: session.user.id }),
    (v) => (v.ref ? `È nato il compito ${v.ref}: da prendere.` : "Proposta scartata."),
  );
}

/** «Imposta il caso» o «Rivedi il progetto»: una versione nuova, con le scelte dell'ultima. */
export async function startProjectAction(workspaceId: string, caseId: string): Promise<UcActionResult<{ version: number; created: boolean }>> {
  return onFactoryBuild(await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER), workspaceId, caseId, ({ o, actor, target }) => startProject(o.executor, actor, target), (v) =>
    v.created ? (v.version === 1 ? "Versione 1 aperta: scegli i 10 argomenti." : `Versione ${v.version} aperta: le scelte partono da quelle di prima.`) : `La versione ${v.version} è già aperta.`,
  );
}

/** La scelta di un argomento (scelta, perché, alternativa scartata). */
export async function saveProjectTopicAction(workspaceId: string, caseId: string, input: unknown): Promise<UcActionResult<{ version: number }>> {
  const i = (input ?? {}) as Record<string, unknown>;
  return onFactoryBuild(await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER), workspaceId, caseId, ({ o, actor, target }) =>
    saveProjectTopic(o.executor, actor, target, { topic: i.topic, scelta: i.scelta, perche: i.perche, alternativa: i.alternativa }),
  () => "Scelta salvata.");
}

/** Framework, strumenti nuovi, stima. */
export async function saveProjectDetailsAction(workspaceId: string, caseId: string, input: unknown): Promise<UcActionResult<{ version: number }>> {
  const i = (input ?? {}) as Record<string, unknown>;
  return onFactoryBuild(await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER), workspaceId, caseId, ({ o, actor, target }) =>
    saveProjectDetails(o.executor, actor, target, { framework: i.framework, newTools: i.newTools, estimateHours: i.estimateHours, monthlyCostEur: i.monthlyCostEur }),
  () => "Salvato.");
}

/** «Manda in approvazione». */
export async function submitProjectAction(workspaceId: string, caseId: string, input: unknown): Promise<UcActionResult<{ version: number; newTools: number }>> {
  const i = (input ?? {}) as Record<string, unknown>;
  return onFactoryBuild(await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER), workspaceId, caseId, ({ o, actor, target }) => submitProject(o.executor, actor, target, { revision: i.revision }), (v) =>
    v.newTools > 0 ? "Progetto da approvare. Serve anche l'ok dell'AI Board agli strumenti nuovi." : "Progetto da approvare.",
  );
}

/** «Riapri per cambiarlo» (da approvare → in corso): solo il responsabile; l'ok dell'AI Board decade. */
export async function reopenProjectAction(workspaceId: string, caseId: string, input: unknown): Promise<UcActionResult<{ version: number; boardOkDropped: boolean }>> {
  const i = (input ?? {}) as Record<string, unknown>;
  return onFactory(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, ["ls_lead"], ({ o, actor, target }) => reopenProject(o.executor, actor, target, { revision: i.revision }), (v) =>
    v.boardOkDropped ? "Il progetto è di nuovo in corso. L'AI Board sa che il suo ok va dato di nuovo." : "Il progetto è di nuovo in corso.",
  );
}

/** «Chiedi una modifica»: l'AI Board, invece dell'ok agli strumenti nuovi, con una nota. */
export async function requestProjectChangeAction(workspaceId: string, caseId: string, input: unknown): Promise<UcActionResult<{ version: number }>> {
  const i = (input ?? {}) as Record<string, unknown>;
  return onFactory(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, ["ai_board"], ({ o, actor, target }) => requestProjectChange(o.executor, actor, target, { note: i.note, revision: i.revision }), () =>
    "Richiesta inviata a chi costruisce il caso.",
  );
}

/** L'ok dell'AI Board agli strumenti nuovi: da `ai_board`, o dal responsabile con la nota. */
export async function recordAiBoardOkAction(workspaceId: string, caseId: string, input: unknown): Promise<UcActionResult<{ version: number }>> {
  const i = (input ?? {}) as Record<string, unknown>;
  return onFactory(await requireWorkspaceAccess(workspaceId), workspaceId, caseId, ["ai_board", "ls_lead"], ({ o, actor, target }) => recordAiBoardOk(o.executor, actor, target, { note: i.note, revision: i.revision }), () => "Ok dell'AI Board registrato.");
}

/** «Approva il progetto»; se il caso è «pronto per lo sviluppo» passa a «in sviluppo». */
export async function approveProjectAction(workspaceId: string, caseId: string, input: unknown): Promise<UcActionResult<{ version: number; moved: boolean | null }>> {
  const i = (input ?? {}) as Record<string, unknown>;
  return onFactory(
    await requireWorkspaceAccess(workspaceId),
    workspaceId,
    caseId,
    ["ls_lead"],
    async ({ o, actor, target }): Promise<Result<{ version: number; moved: boolean | null }>> => {
      const approved = await approveProject(o.executor, actor, target, { revision: i.revision });
      if (!approved.ok) return approved;
      const core = await loadCaseCore(o.executor, workspaceId, o.ctx.caseId);
      // moved: null = lo stato non doveva cambiare; false = doveva, ma il passaggio non è riuscito.
      if (core?.status !== "pronto_sviluppo") return { ok: true, value: { version: approved.value.version, moved: null } };
      const moved = await transitionCase(o.executor, o.ctx, { to: "in_sviluppo" });
      return { ok: true, value: { version: approved.value.version, moved: moved.ok } };
    },
    (v) =>
      v.moved === true
        ? `Versione ${v.version} approvata: il caso passa a «In sviluppo».`
        : v.moved === false
          ? `Versione ${v.version} approvata, ma il caso non è passato a «In sviluppo»: cambialo da Impostazioni del caso.`
          : `Versione ${v.version} approvata.`,
  );
}

/** Una decisione del team. */
export async function addDecisionAction(workspaceId: string, caseId: string, input: unknown): Promise<UcActionResult<{ id: string }>> {
  const i = (input ?? {}) as Record<string, unknown>;
  return onFactoryBuild(await requireWorkspaceAccess(workspaceId, CASE_ONLY_BUILDER), workspaceId, caseId, ({ o, actor, target }) =>
    addTeamDecision(o.executor, actor, target, { topic: i.topic, choice: i.choice, reason: i.reason, rejected: i.rejected, topicKey: i.topicKey }),
  () => "Decisione registrata.");
}
