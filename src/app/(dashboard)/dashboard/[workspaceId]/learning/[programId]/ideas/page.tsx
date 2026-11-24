import { getMyLearningIdea } from "@/lib/learning/ideas";
import { requireLearningEnrollment } from "@/lib/learning/server";
import { IdeaForm } from "@/components/learning/idea-form";
import { LearningShell } from "@/components/learning/learning-shell";
import { LearningForbidden, isLearningForbidden } from "@/components/learning/learning-forbidden";
import { LEARNING_TEXT } from "@/lib/learning/text";

async function loadIdea(workspaceId: string, programId: string) {
  const { userId, program } = await requireLearningEnrollment(workspaceId, programId);
  return { userId, program, idea: await getMyLearningIdea(workspaceId, programId) };
}

/**
 * «Dal corso al tuo lavoro»: l'idea di chi segue il corso. (24/11) Un account che non lo segue (chi lo tiene, chi
 * amministra il workspace, un'iscrizione tolta, un corso sospeso) trova la spiegazione nella cornice della Formazione:
 * prima la lettura lanciava `forbidden` durante il render e la pagina cadeva su «Questa pagina non si è caricata» (in
 * produzione il 09/10 e il 23/11). Gli errori veri restano a `learning/error.tsx`.
 */
export default async function IdeasPage({ params }: { params: Promise<{ workspaceId: string; programId: string }> }) {
  const { workspaceId, programId } = await params;
  const title = LEARNING_TEXT.course.exercises.idea;
  let loaded: Awaited<ReturnType<typeof loadIdea>>;
  try {
    loaded = await loadIdea(workspaceId, programId);
  } catch (error) {
    if (isLearningForbidden(error)) return <LearningForbidden workspaceId={workspaceId} title={title} message={LEARNING_TEXT.forbidden.ideas} />;
    throw error;
  }
  const { userId, program, idea } = loaded;
  return <LearningShell workspaceId={workspaceId} title={title} back={{ href: `/dashboard/${workspaceId}/learning/${programId}`, label: LEARNING_TEXT.backToCourse }} size="narrow"><IdeaForm key={`${workspaceId}:${programId}:${userId}:${program.status}`} workspaceId={workspaceId} programId={programId} userId={userId} initial={idea} readOnly={program.status !== "published"} /></LearningShell>;
}
