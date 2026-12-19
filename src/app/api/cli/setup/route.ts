import { SETUP_TOPICS, SETUP_TOPIC_LABELS, FACTORY_FRAMEWORKS } from "@/lib/db/use-case-hub-factory-ddl";
import { approveProject, familyChoices, namesToHide, readFactory, saveProjectDetails, saveProjectTopic, startProject, submitProject } from "@/lib/db/queries/use-case-factory";
import { loadCaseCore, transitionCase } from "@/lib/db/queries/uc-cases";
import { ucLsDomains } from "@/lib/db/queries/uc-access";
import type { Result } from "@/lib/uc/types";
import { givenNames, nameTokens, redact } from "@/lib/use-cases/factory/package";
import { SETUP_GUIDE } from "@/lib/use-cases/cli/brief";
import { caseOnlyContextOf, requireCliWrite, resolveCliCase, runCliWrite } from "@/lib/use-cases/cli/case";
import { canApproveProject, canWriteFactory } from "@/lib/use-cases/factory/permissions";
import { cliError, cliJson, openCli, readCliBody } from "@/lib/use-cases/cli/route-kit";
import { notBuilderMessage } from "@/lib/use-cases/cli/case-errors";

/**
 * `unbundle setup <ID>` (rilascio 8.0b, standard §3): l'impostazione guidata. La guida sta in Unbundle, la skill
 * «imposta» la conduce.
 *
 * - GET (chi costruisce il caso, anche da fuori Lateral Space): la guida dei 10 argomenti con le scelte di adesso, il catalogo dei
 *   framework, le scelte approvate degli altri casi della famiglia dove la persona è nel team (mai con il token di
 *   un caso solo; (8.0d) mai a «Solo questo use case», né a nessuno su un caso che costruisce qualcuno «Solo questo use
 *   case», `caseOnlyContextOf`: la CLI lavora nel repository del caso), la revisione del progetto aperto. Ogni testo
 *   passa dai nomi da nascondere.
 * - POST `azione`: `apri` (una versione nuova, con le scelte dell'ultima), `scelta` (un argomento: diventa anche
 *   una decisione), `dettagli` (framework, strumenti nuovi, stima; (8.3a) la ricetta con la copia dei passi, o null per
 *   «nessuna»), `invia` (in approvazione, con la revisione vista), `approva` (la revisione da approvare vista: solo il
 *   responsabile del caso, con il suo accesso personale, mai con il token di un caso; come «Approva il progetto», se il
 *   caso è «pronto per lo sviluppo» passa a «in sviluppo»). Le stesse regole della pagina «Progetto dell'agente».
 */
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const opened = await openCli(request, { method: "GET", write: false });
  if (!opened.ok) return opened.response;
  const resolved = await resolveCliCase(opened.value, new URL(request.url).searchParams.get("caso"));
  if (!resolved.ok) return resolved.response;
  const c = resolved.value;
  if (!canWriteFactory(c.factory.roles)) return cliError(403, "permesso_negato", notBuilderMessage(c.factory.blocked, "La guida dell'impostazione è per chi costruisce il caso."));
  const { executor, principal } = opened.value;
  const read = await readFactory(executor, c.target, c.actor);
  if (!read.ok) return cliError(404, "non_trovato", read.message);
  const withFamily = principal.caseUseCaseId === null && !(await caseOnlyContextOf(executor, c));
  const [family, names] = await Promise.all([withFamily ? familyChoices(executor, c.target, principal.userId) : Promise.resolve([]), namesToHide(executor, c.target)]);
  const tokens = nameTokens(names);
  const given = givenNames(names);
  const hide = (text: string) => redact(text, tokens, given);
  const project = read.value.open ?? read.value.approved;
  return cliJson({
    caso: c.useCase.code,
    progetto: project
      ? {
          versione: project.version,
          stato: project.status,
          revisione: project.revision,
          framework: project.framework,
          strumentiNuovi: project.newTools.map((t) => ({ nome: hide(t.nome), perche: t.perche ? hide(t.perche) : null })),
          ore: project.estimateHours,
          euroAlMese: project.monthlyCostEur,
          // (8.3a) La ricetta scelta, con la copia dei passi; null per «nessuna».
          ricetta: project.recipe ? { chiave: project.recipe.key, versione: project.recipe.version, nome: project.recipe.name, passi: project.recipe.steps } : null,
        }
      : null,
    argomenti: SETUP_TOPICS.map((t) => ({
      chiave: t,
      nome: SETUP_TOPIC_LABELS[t],
      guida: SETUP_GUIDE[t],
      scelta: project?.topics[t] ? { scelta: hide(project.topics[t]!.scelta), perche: project.topics[t]!.perche ? hide(project.topics[t]!.perche!) : null, alternativa: project.topics[t]!.alternativa ? hide(project.topics[t]!.alternativa!) : null } : null,
    })),
    framework: FACTORY_FRAMEWORKS,
    famiglia: family.map((f) => ({ caso: f.code, scelte: Object.fromEntries(SETUP_TOPICS.filter((t) => f.topics[t]).map((t) => [t, hide(f.topics[t]!.scelta)])) })),
    pacchetto: read.value.latestPackage ? { versione: read.value.latestPackage.version } : null,
  });
}

export async function POST(request: Request): Promise<Response> {
  const opened = await openCli(request, { method: "POST", write: true });
  if (!opened.ok) return opened.response;
  const body = await readCliBody(request);
  if (!body.ok) return body.response;
  const resolved = await resolveCliCase(opened.value, body.body.caso);
  if (!resolved.ok) return resolved.response;
  const c = resolved.value;
  const denied = requireCliWrite(c);
  if (denied) return denied;
  const { executor } = opened.value;
  const b = body.body;
  const action = b.azione;
  if (action === "apri") {
    return runCliWrite(request, opened.value, "setup.apri", b, async () => {
      const r = await startProject(executor, c.actor, c.target);
      return r.ok ? { ok: true, value: { versione: r.value.version, creata: r.value.created } } : r;
    });
  }
  if (action === "scelta") {
    return runCliWrite(request, opened.value, "setup.scelta", b, async () => {
      const r = await saveProjectTopic(executor, c.actor, c.target, { topic: b.argomento, scelta: b.scelta, perche: b.perche, alternativa: b.alternativa });
      return r.ok ? { ok: true, value: { versione: r.value.version } } : r;
    });
  }
  if (action === "dettagli") {
    return runCliWrite(request, opened.value, "setup.dettagli", b, async () => {
      const r = await saveProjectDetails(executor, c.actor, c.target, { framework: b.framework, newTools: b.strumentiNuovi, estimateHours: b.ore, monthlyCostEur: b.euroAlMese, recipe: b.ricetta });
      return r.ok ? { ok: true, value: { versione: r.value.version } } : r;
    });
  }
  if (action === "invia") {
    return runCliWrite(request, opened.value, "setup.invia", b, async () => {
      const r = await submitProject(executor, c.actor, c.target, { revision: b.revisione });
      return r.ok ? { ok: true, value: { versione: r.value.version, strumentiNuovi: r.value.newTools } } : r;
    });
  }
  if (action === "approva") {
    // Come «Approva il progetto» della pagina: il responsabile del caso, e solo con il suo accesso personale. Il token
    // di un caso (l'MCP del caso, un agente che costruisce) non approva mai.
    if (opened.value.principal.caseUseCaseId !== null) return cliError(403, "permesso_negato", "Il progetto si approva con il tuo accesso personale, non con il token di un caso.");
    if (!canApproveProject(c.factory.roles)) return cliError(403, "permesso_negato", "Il progetto lo approva il responsabile del caso.");
    return runCliWrite(request, opened.value, "setup.approva", b, async (): Promise<Result<{ versione: number; spostato: boolean | null }>> => {
      const approved = await approveProject(executor, c.actor, c.target, { revision: b.revisione });
      if (!approved.ok) return approved;
      const core = await loadCaseCore(executor, c.target.workspaceId, c.dossierId);
      // spostato: null = lo stato non doveva cambiare; false = doveva, ma il passaggio non è riuscito (si cambia dalla pagina).
      if (core?.status !== "pronto_sviluppo") return { ok: true, value: { versione: approved.value.version, spostato: null } };
      const moved = await transitionCase(
        executor,
        {
          workspaceId: c.target.workspaceId,
          caseId: c.dossierId,
          actor: { type: "utente", userId: c.access.user.userId, roles: c.access.roles },
          user: c.access.user,
          lsDomains: ucLsDomains(),
        },
        { to: "in_sviluppo" },
      );
      return { ok: true, value: { versione: approved.value.version, spostato: moved.ok } };
    });
  }
  return cliError(400, "azione", "azione: una tra apri, scelta, dettagli, invia, approva.");
}
