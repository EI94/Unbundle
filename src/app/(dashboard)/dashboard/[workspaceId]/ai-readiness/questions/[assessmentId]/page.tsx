import { requireWorkspacePage } from "@/lib/auth/require-workspace";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { canManageWorkspaceSettings } from "@/lib/workspace-permissions";
import {
  getAssessmentBundleById,
  listResponsesByAssessment,
  templateDefinitionFromRow,
} from "@/lib/db/queries/ai-readiness";
import {
  filterTemplateDefinition,
  includedPillarsFromScoringConfig,
  templateOverridesFromScoringConfig,
} from "@/lib/ai-readiness/template-scope";
import { READINESS_TEXT } from "@/lib/ai-readiness/dashboard-text";
import { areasActive, areasConfigOf } from "@/lib/ai-readiness/areas";
import { choiceAnswerCounts, choiceLocks, isAddedChoice } from "@/lib/ai-readiness/choice";
import { questionAudienceOf, questionsHref, readinessHref } from "@/lib/ai-readiness/dashboard-view";
import { readinessPillarText } from "@/lib/programma/text";
import { QuestionDownloads, QuestionEditor } from "@/components/ai-readiness/question-editor";
import { PAGE_TITLE_CLASS, PageContainer } from "@/components/dashboard/page-container";
import { SegmentedNav } from "@/components/dashboard/segmented-nav";

const Q = READINESS_TEXT.questions;

/**
 * «Domande» di una rilevazione (rilascio 10, ondata 7b, §3.9; audit «Fuori» §5.3, AD-13, AD-14): le domande in righe
 * chiuse, divise in «Per tutti (N)» e «Referenti (N)» (`?per=referenti`), e «Scarica ▾» con i cinque file di oggi.
 * Partendo dalla base, ogni rilevazione toglie, modifica o aggiunge domande. Solo per chi gestisce il workspace, come
 * oggi; `/preview/<id>` porta qui.
 */
export default async function AiReadinessQuestionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; assessmentId: string }>;
  searchParams: Promise<{ per?: string }>;
}) {
  const { workspaceId, assessmentId } = await params;
  const { access } = await requireWorkspacePage(workspaceId);
  if (!canManageWorkspaceSettings(access.role)) notFound();

  const bundle = await getAssessmentBundleById(assessmentId);
  if (!bundle || bundle.assessment.workspaceId !== workspaceId) notFound();
  const asked = questionAudienceOf((await searchParams).per);

  const responses = await listResponsesByAssessment(assessmentId);
  const submitted = responses.filter((r) => r.status === "submitted");
  const hasResponses = submitted.length > 0;
  // (RB-1, P1) Le domande a scelta aggiunte con risposte: il tipo resta e le scelte già fatte restano; sotto la soglia
  // tutte, perché un rifiuto solo per alcune direbbe quali sono state scelte. Solo questo, mai i conteggi.
  const threshold = bundle.assessment.aggregationThreshold;
  const locks = Object.fromEntries(
    bundle.templateDefinition.questions.filter(isAddedChoice).flatMap((question) => {
      const counts = choiceAnswerCounts(question, submitted);
      if (!counts.total) return [];
      return [[question.id, { ...choiceLocks(counts, threshold, question.options ?? [], question.allowOther === true), below: counts.total < Math.max(1, threshold) }]];
    }),
  );
  // (RB-2) Le aree della rilevazione, per «Solo per alcune aree»: accese si scelgono, spente il limite resta e lo si dice.
  const areasConfig = areasConfigOf(bundle.assessment.scoringConfig);
  const areas = areasConfig.list.length ? { active: areasActive(areasConfig), list: areasConfig.list } : null;

  // Base (senza override) per calcolare le domande rimosse ripristinabili.
  const baseDefinition = filterTemplateDefinition(
    templateDefinitionFromRow(bundle.template),
    includedPillarsFromScoringConfig(bundle.assessment.scoringConfig)
  );
  const overrides = templateOverridesFromScoringConfig(bundle.assessment.scoringConfig);
  const removedIds = new Set(overrides.removed ?? []);

  const sectionAudience = new Map([...baseDefinition.sections, ...bundle.templateDefinition.sections].map((s) => [s.id, s.audience]));
  const allSections = bundle.templateDefinition.sections.map((section) => ({
    id: section.id,
    title: section.title,
    description: section.description,
    area: readinessPillarText(section.pillarId),
    audience: section.audience,
  }));
  const count = (wanted: "tutti" | "referenti") =>
    bundle.templateDefinition.questions.filter((q) => {
      const a = sectionAudience.get(q.sectionId);
      return wanted === "referenti" ? a === "internal" : a !== "internal";
    }).length;
  // Lo zero non si vede: una parte senza domande non ha la sua scheda, e chi la chiede vede l'altra.
  const counts = { tutti: count("tutti"), referenti: count("referenti") };
  const audience = counts[asked] > 0 || counts[asked === "tutti" ? "referenti" : "tutti"] === 0 ? asked : asked === "tutti" ? "referenti" : "tutti";
  const inAudience = (sectionAudienceOf: string | undefined) => (audience === "referenti" ? sectionAudienceOf === "internal" : sectionAudienceOf !== "internal");
  const tabs = [
    { key: "tutti", label: Q.everyone(counts.tutti), href: questionsHref(workspaceId, assessmentId, "tutti"), count: counts.tutti },
    { key: "referenti", label: Q.internal(counts.referenti), href: questionsHref(workspaceId, assessmentId, "referenti"), count: counts.referenti },
  ].filter((tab) => tab.count > 0);
  const sections = allSections.filter((s) => inAudience(s.audience));
  const questions = bundle.templateDefinition.questions.filter((q) => inAudience(sectionAudience.get(q.sectionId)));
  const removedQuestions = baseDefinition.questions.filter((q) => removedIds.has(q.id) && inAudience(sectionAudience.get(q.sectionId)));

  return (
    <PageContainer className="space-y-6">
      <header className="space-y-3">
        <Link
          href={readinessHref(workspaceId, { assessmentId })}
          className="-ml-1 inline-flex min-h-11 items-center gap-1 rounded-md px-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 sm:min-h-8"
        >
          <ChevronLeft aria-hidden className="size-4" />
          {Q.back}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h1 className={PAGE_TITLE_CLASS}>{Q.title}</h1>
            <p className="text-sm text-muted-foreground break-words">{bundle.assessment.name}</p>
          </div>
          <QuestionDownloads assessmentId={assessmentId} />
        </div>
      </header>
      {tabs.length > 1 ? <SegmentedNav ariaLabel={Q.audienceLabel} active={audience} items={tabs.map(({ key, label, href }) => ({ key, label, href }))} /> : null}
      <QuestionEditor
        workspaceId={workspaceId}
        assessmentId={assessmentId}
        sections={sections}
        questions={questions}
        removedQuestions={removedQuestions}
        editedIds={Object.keys(overrides.edited ?? {})}
        hasResponses={hasResponses}
        areas={areas}
        locks={locks}
      />
    </PageContainer>
  );
}
