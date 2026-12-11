import { auth } from "@/lib/auth";
import { getCollaboratorAccess } from "@/lib/workspace-access";
import { canReviewWorkspacePortfolio } from "@/lib/workspace-permissions";
import { getAssessmentBundleById } from "@/lib/db/queries/ai-readiness";
import { filterTemplateForTrack } from "@/lib/ai-readiness/template-scope";
import { areasConfigOf } from "@/lib/ai-readiness/areas";
import { USE_CASE_FORM_BLOCKS } from "@/lib/ai-readiness/use-case-form";
import { READINESS_TEXT } from "@/lib/ai-readiness/dashboard-text";
import {
  buildQuestionDocPdf,
  buildQuestionDocXlsx,
  buildUseCaseFormPdf,
} from "@/lib/ai-readiness/question-doc";

function isPrefetchRequest(req: Request) {
  const h = req.headers;
  return (
    h.get("next-router-prefetch") === "1" ||
    h.get("sec-purpose")?.includes("prefetch") === true ||
    h.get("purpose") === "prefetch" ||
    h.get("x-purpose") === "prefetch"
  );
}

/** (24/11) I nomi dei file come le voci di «Scarica»: «questionario-per-tutti-…», «schede-referenti-…». */
const FILE_NAMES = READINESS_TEXT.questions.fileNames;

function safeFilename(input: string) {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "ai-readiness"
  );
}

/**
 * Download separati delle domande, sempre dal template effettivo (quindi
 * aggiornati live alle ultime modifiche dell'editor):
 *   ?track=everyone|internal & format=pdf|xlsx
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ assessmentId: string }> }
) {
  if (isPrefetchRequest(req)) return new Response(null, { status: 204 });

  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { assessmentId } = await params;
  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle) return Response.json({ error: "Not found" }, { status: 404 });
  const access = await getCollaboratorAccess(
    session.user.id,
    bundle.assessment.workspaceId
  );
  if (!access || !canReviewWorkspacePortfolio(access.role)) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(req.url);
  const trackParam = url.searchParams.get("track");
  const format = url.searchParams.get("format") === "xlsx" ? "xlsx" : "pdf";
  const brandName0 = bundle.assessment.brandConfig as Record<string, unknown> | null;
  const displayName0 =
    typeof brandName0?.displayName === "string" ? brandName0.displayName : "Unbundle";

  // Modulo raccolta use case (form OPIT), sempre PDF.
  if (trackParam === "use_case") {
    const buffer = buildUseCaseFormPdf({
      assessmentName: bundle.assessment.name,
      displayName: displayName0,
      generatedAt: new Date(),
      blocks: USE_CASE_FORM_BLOCKS,
    });
    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${FILE_NAMES.useCase}-${safeFilename(bundle.assessment.name)}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const track = trackParam === "internal" ? "internal" : "everyone";

  const definition = filterTemplateForTrack(bundle.templateDefinition, track);
  const brand = bundle.assessment.brandConfig as Record<string, unknown> | null;
  const displayName =
    typeof brand?.displayName === "string" ? brand.displayName : "Unbundle";

  const payload = {
    assessmentName: bundle.assessment.name,
    displayName,
    anonymous: bundle.assessment.anonymousMode !== false,
    trackTitle:
      track === "internal" ? "Schede per i referenti" : "Questionario per l'organizzazione",
    trackSubtitle:
      track === "internal"
        ? "Le schede compilate dai referenti interni: infrastruttura e sistemi, dati e conoscenza, persone e processi."
        : "Il questionario condiviso con tutte le persone: strumenti e regole d'uso, adozione dell'AI, idee e casi concreti.",
    generatedAt: new Date(),
    definition,
    // (RB-2) Con le aree accese, le domande per alcune aree lo dicono.
    areas: areasConfigOf(bundle.assessment.scoringConfig),
  };

  const buffer =
    format === "xlsx" ? buildQuestionDocXlsx(payload) : buildQuestionDocPdf(payload);
  const base = `${track === "internal" ? FILE_NAMES.internal : FILE_NAMES.everyone}-${safeFilename(bundle.assessment.name)}`;

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type":
        format === "xlsx"
          ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          : "application/pdf",
      "Content-Disposition": `attachment; filename="${base}.${format}"`,
      "Cache-Control": "no-store",
    },
  });
}
