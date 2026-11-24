import { LearningError } from "@/lib/learning/server";
import { LEARNING_TEXT } from "@/lib/learning/text";
import { LearningShell, LearningUnavailable } from "./learning-shell";

/**
 * (Rilascio 10, ondata 7a) Una pagina della Formazione che questo account non può aprire: chi amministra il workspace
 * (exec_sponsor) ma non ha un permesso del corso, chi ha un permesso diverso da quello che la pagina chiede. Le letture
 * del server lanciano `forbidden` (getLearningResults, getLearningAdminDetail, getLearningReviewAttempt; dal 24/11 anche
 * le letture di chi segue il corso: requireLearningEnrollment, getLearningActivity, getLearningAttempt): prima la
 * pagina cadeva su «Questa pagina non si è caricata» con «Riprova» (in produzione l'errore 441 di React nella console), che non può
 * aiutare. Ora la spiegazione, nella cornice della Formazione, con il ritorno. I permessi non cambiano: chi non li ha
 * non vede niente del corso. Gli errori veri restano a `learning/error.tsx`.
 */
export function isLearningForbidden(error: unknown): boolean {
  return error instanceof LearningError && error.code === "forbidden";
}

/**
 * (24/11) Le pagine di chi segue il corso, l'esercizio e la prova: oltre a `forbidden` (nessuna iscrizione, la prova di
 * un'altra persona, un recupero non avviato dal suo riscontro) anche `closed`, che nelle loro letture viene solo da
 * `ensureM1`, cioè da un esercizio che il corso non ha (o non ha più): un indirizzo che non porta a niente, non un errore
 * da riprovare. «Questa pagina non si è caricata» resta per gli errori veri.
 */
export function isLearnerPageUnavailable(error: unknown): boolean {
  return error instanceof LearningError && (error.code === "forbidden" || error.code === "closed");
}

export function LearningForbidden({ workspaceId, title, message }: { workspaceId: string; title: string; message: string }) {
  return <LearningShell workspaceId={workspaceId} title={title} back={{ href: `/dashboard/${workspaceId}/learning`, label: LEARNING_TEXT.backToLearning }}>
    <LearningUnavailable message={message} />
  </LearningShell>;
}
