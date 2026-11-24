import { getLearningAttempt } from "@/lib/learning/server";
import { ActivityPlayer } from "@/components/learning/activity-player";
import { LearningShell } from "@/components/learning/learning-shell";
import { LEARNING_TEXT } from "@/lib/learning/text";
import { LearningForbidden, isLearnerPageUnavailable } from "@/components/learning/learning-forbidden";

/**
 * Una prova di chi segue il corso. (24/11) La prova di un'altra persona, un account che non segue il corso o una prova
 * di un esercizio che il corso non ha più: la spiegazione nella cornice della Formazione, non «Questa pagina non si è
 * caricata». Gli errori veri restano a `learning/error.tsx`.
 */
export default async function AttemptPage({ params }: { params: Promise<{ workspaceId: string; programId: string; attemptId: string }> }) {
  const { workspaceId, programId, attemptId } = await params;
  let attempt: Awaited<ReturnType<typeof getLearningAttempt>>;
  try {
    attempt = await getLearningAttempt(workspaceId, programId, attemptId);
  } catch (error) {
    if (isLearnerPageUnavailable(error)) return <LearningForbidden workspaceId={workspaceId} title={LEARNING_TEXT.exercise.attemptTitle} message={LEARNING_TEXT.forbidden.attempt} />;
    throw error;
  }
  return <LearningShell workspaceId={workspaceId} title={attempt.activity.title} back={{ href: `/dashboard/${workspaceId}/learning/${programId}`, label: LEARNING_TEXT.backToCourse }} size="narrow"><ActivityPlayer key={attempt.id} userId={attempt.userId} workspaceId={workspaceId} programId={programId} version={attempt.version} activity={attempt.activity} initialAttempt={attempt} /></LearningShell>;
}
