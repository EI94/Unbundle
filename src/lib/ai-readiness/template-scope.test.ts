import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { AI_READINESS_SYSTEM_TEMPLATE } from "./default-template.ts";
import {
  filterTemplateDefinition,
  filterTemplateForQuestionScope,
  includedPillarsFromScoringConfig,
  questionScopeFromUnknown,
} from "./template-scope.ts";
import { scoreResponse } from "./scoring.ts";
import type { AiReadinessAnswer } from "./types.ts";

test("includedPillarsFromScoringConfig: assente o vuoto = tutti i pilastri", () => {
  assert.equal(includedPillarsFromScoringConfig(null), null);
  assert.equal(includedPillarsFromScoringConfig({}), null);
  assert.equal(includedPillarsFromScoringConfig({ includedPillars: [] }), null);
  assert.equal(
    includedPillarsFromScoringConfig({ includedPillars: "technology" }),
    null
  );
  assert.deepEqual(
    includedPillarsFromScoringConfig({ includedPillars: ["adoption"] }),
    ["adoption"]
  );
});

test("filterTemplateDefinition restringe pilastri, sezioni e domande", () => {
  const filtered = filterTemplateDefinition(AI_READINESS_SYSTEM_TEMPLATE, [
    "adoption",
  ]);
  assert.deepEqual(
    filtered.pillars.map((pillar) => pillar.id),
    ["adoption"]
  );
  assert.ok(filtered.sections.length > 0);
  assert.ok(filtered.sections.every((section) => section.pillarId === "adoption"));
  assert.ok(filtered.questions.length > 0);
  assert.ok(filtered.questions.every((question) => question.pillarId === "adoption"));
});

test("selezione senza match reale ricade sul template completo", () => {
  const filtered = filterTemplateDefinition(AI_READINESS_SYSTEM_TEMPLATE, [
    "pilastro-inventato",
  ]);
  assert.equal(filtered.pillars.length, AI_READINESS_SYSTEM_TEMPLATE.pillars.length);
});

test("lo scoring su template filtrato usa solo i pilastri inclusi", () => {
  const filtered = filterTemplateDefinition(AI_READINESS_SYSTEM_TEMPLATE, [
    "technology",
  ]);
  const answers: AiReadinessAnswer[] = filtered.questions
    .filter((question) => question.answerType === "scale")
    .map((question) => ({
      questionId: question.id,
      value: 4,
      answerType: question.answerType,
      pillarId: question.pillarId,
      sectionId: question.sectionId,
      answeredAt: "2026-07-07T00:00:00.000Z",
    }));
  const scores = scoreResponse({ template: filtered, answers });
  assert.equal(typeof scores.pillarScores.technology, "number");
  assert.ok(!("adoption" in scores.pillarScores));
  assert.equal(scores.bottleneckPillar, "technology");
  assert.ok(scores.readinessIndex != null);
});

test("applyTemplateOverrides: rimuove, modifica e aggiunge domande", async () => {
  const { applyTemplateOverrides, templateOverridesFromScoringConfig } = await import("./template-scope.ts");
  const base = AI_READINESS_SYSTEM_TEMPLATE;
  const firstScale = base.questions.find((q) => q.answerType === "scale");
  assert.ok(firstScale);
  const overrides = templateOverridesFromScoringConfig({
    templateOverrides: {
      removed: ["tech-support"],
      edited: { [firstScale.id]: { label: "Testo personalizzato dal cliente", required: false } },
      added: [
        { id: "custom-abc12345", sectionId: "adoption-usage", label: "Domanda su misura del cliente?", answerType: "scale" },
        { id: "custom-orfano", sectionId: "sezione-che-non-esiste", label: "Ignorami", answerType: "scale" },
      ],
    },
  });
  const result = applyTemplateOverrides(base, overrides);
  assert.ok(base.questions.some((q) => q.id === "tech-support"));
  assert.ok(!result.questions.some((q) => q.id === "tech-support"));
  const editedQ = result.questions.find((q) => q.id === firstScale.id);
  assert.equal(editedQ?.label, "Testo personalizzato dal cliente");
  assert.equal(editedQ?.required, false);
  const custom = result.questions.find((q) => q.id === "custom-abc12345");
  assert.equal(custom?.pillarId, "adoption");
  assert.equal(custom?.answerType, "scale");
  assert.equal(custom?.max, 5);
  assert.ok(!result.questions.some((q) => q.id === "custom-orfano"));
});

test("(RB-3) «obbligatoria» on an added free-text question sticks, as for scales; added free text starts optional", async () => {
  const { applyTemplateOverrides, templateOverridesFromScoringConfig } = await import("./template-scope.ts");
  const { validateSurveyPayload } = await import("./form-validation.ts");
  const overrides = templateOverridesFromScoringConfig({
    templateOverrides: {
      removed: [],
      edited: {},
      added: [
        { id: "custom-testo001", sectionId: "adoption-usage", label: "Che cosa ti servirebbe per usare di più l'AI?", answerType: "text", required: true },
        { id: "custom-testo002", sectionId: "adoption-usage", label: "Un esempio dal tuo lavoro?", answerType: "text", required: false },
        { id: "custom-testo003", sectionId: "adoption-usage", label: "Un altro esempio dal tuo lavoro?", answerType: "text" },
        { id: "custom-scala001", sectionId: "adoption-usage", label: "Quanto usi l'AI ogni settimana?", answerType: "scale" },
      ],
    },
  });
  const result = applyTemplateOverrides(AI_READINESS_SYSTEM_TEMPLATE, overrides);
  const required = (id: string) => result.questions.find((q) => q.id === id)?.required;
  assert.deepEqual(["custom-testo001", "custom-testo002", "custom-testo003", "custom-scala001"].map(required), [true, false, false, true]);
  // Chi risponde: una domanda libera obbligatoria vuota si scrive, non si seleziona.
  const only = { ...result, questions: result.questions.filter((q) => q.id === "custom-testo001") };
  const errors = validateSurveyPayload({ template: only, payload: { answers: {}, consents: { privacyAccepted: true } } as never, anonymousMode: true });
  assert.deepEqual(errors, { "question__custom-testo001": "Scrivi una risposta." });
  // E il modulo della domanda: aggiunta, nasce facoltativa se libera; modificata, salva il segno com'è.
  const action = readFileSync(new URL("../actions/ai-readiness.ts", import.meta.url), "utf8");
  assert.match(action, /required: answerType === "scale",/);
  assert.match(action, /custom\.required = required;/);
});

test("overrides malformati non rompono il template", async () => {
  const { applyTemplateOverrides, templateOverridesFromScoringConfig } = await import("./template-scope.ts");
  const overrides = templateOverridesFromScoringConfig({ templateOverrides: "garbage" });
  const result = applyTemplateOverrides(AI_READINESS_SYSTEM_TEMPLATE, overrides);
  assert.equal(result.questions.length, AI_READINESS_SYSTEM_TEMPLATE.questions.length);
});

test("v4: ogni domanda scala ha i 5 livelli spiegati e l'opzione Non so", () => {
  const scaleQuestions = AI_READINESS_SYSTEM_TEMPLATE.questions.filter(
    (q) => q.answerType === "scale"
  );
  assert.ok(scaleQuestions.length >= 20);
  for (const q of scaleQuestions) {
    assert.equal(q.levels?.length, 5, `livelli mancanti su ${q.id}`);
    assert.ok(q.levels!.every((l, i) => l.value === i + 1 && l.label.length > 3));
    assert.equal(q.allowUnsure, true, `manca Non so su ${q.id}`);
  }
});

test("v4: binari — la survey organizzazione e la scheda referenti sono separate", async () => {
  const { filterTemplateForTrack } = await import("./template-scope.ts");
  const everyone = filterTemplateForTrack(AI_READINESS_SYSTEM_TEMPLATE, "everyone");
  const internal = filterTemplateForTrack(AI_READINESS_SYSTEM_TEMPLATE, "internal");
  assert.ok(everyone.sections.every((s) => s.audience !== "internal"));
  assert.ok(internal.sections.every((s) => s.audience === "internal"));
  const everyoneIds = new Set(everyone.questions.map((q) => q.id));
  assert.ok(internal.questions.every((q) => !everyoneIds.has(q.id)));
  // survey org: strumenti, adoption e use case; scheda referenti: infra, dati, persone
  assert.ok(everyone.questions.some((q) => q.id === "tech-approved-tools"));
  assert.ok(everyone.questions.some((q) => q.id === "ad-current-usecase"));
  assert.ok(internal.questions.some((q) => q.id === "infra-cloud"));
  assert.ok(internal.questions.some((q) => q.id === "ctx-knowledge-system"));
  assert.ok(internal.questions.some((q) => q.id === "wf-roles-clarity"));
  assert.deepEqual(
    internal.pillars.map((pillar) => pillar.id),
    ["technology", "context", "workflow"]
  );
  assert.deepEqual(
    everyone.pillars.map((pillar) => pillar.id),
    ["technology", "adoption", "use_cases"]
  );
});

test("question scope: restringe un link alle sole sezioni selezionate", async () => {
  const { filterTemplateForTrack } = await import("./template-scope.ts");
  const internal = filterTemplateForTrack(AI_READINESS_SYSTEM_TEMPLATE, "internal");
  const scoped = filterTemplateForQuestionScope(internal, {
    sectionIds: ["workflow-people"],
  });
  assert.deepEqual(
    scoped.sections.map((section) => section.id),
    ["workflow-people"]
  );
  assert.ok(scoped.questions.length > 0);
  assert.ok(
    scoped.questions.every((question) => question.sectionId === "workflow-people")
  );
  assert.ok(!scoped.questions.some((question) => question.id === "infra-cloud"));
});

test("question scope: scope assente o corrotto mantiene il binario completo", async () => {
  const { filterTemplateForTrack } = await import("./template-scope.ts");
  const everyone = filterTemplateForTrack(AI_READINESS_SYSTEM_TEMPLATE, "everyone");
  assert.equal(
    filterTemplateForQuestionScope(everyone, null).questions.length,
    everyone.questions.length
  );
  assert.equal(
    filterTemplateForQuestionScope(everyone, { sectionIds: ["non-esiste"] })
      .questions.length,
    everyone.questions.length
  );
  assert.deepEqual(questionScopeFromUnknown({ sectionIds: ["a", "a", "" ] }), {
    sectionIds: ["a"],
  });
});

test("v4: 'Non so' (0,5) entra nello score senza essere clampato", () => {
  const question = AI_READINESS_SYSTEM_TEMPLATE.questions.find(
    (q) => q.answerType === "scale"
  )!;
  const scores = scoreResponse({
    template: AI_READINESS_SYSTEM_TEMPLATE,
    answers: [
      {
        questionId: question.id,
        value: 0.5,
        answerType: "scale",
        pillarId: question.pillarId,
        sectionId: question.sectionId,
        answeredAt: "2026-07-08T00:00:00.000Z",
      },
    ],
  });
  assert.equal(scores.pillarScores[question.pillarId], 0.5);
});

test("v4: livelli sovrascrivibili per assessment e custom con livelli generici", async () => {
  const { applyTemplateOverrides, templateOverridesFromScoringConfig } = await import("./template-scope.ts");
  const target = AI_READINESS_SYSTEM_TEMPLATE.questions.find((q) => q.answerType === "scale")!;
  const overrides = templateOverridesFromScoringConfig({
    templateOverrides: {
      edited: {
        [target.id]: {
          label: "Domanda riscritta dal cliente per il suo contesto",
          levels: [1, 2, 3, 4, 5].map((v) => ({ value: v, label: `Livello cliente ${v}` })),
        },
      },
      added: [
        { id: "custom-lv", sectionId: "adoption-usage", label: "Domanda custom senza livelli?", answerType: "scale" },
      ],
    },
  });
  const result = applyTemplateOverrides(AI_READINESS_SYSTEM_TEMPLATE, overrides);
  const edited = result.questions.find((q) => q.id === target.id);
  assert.equal(edited?.levels?.[2]?.label, "Livello cliente 3");
  const custom = result.questions.find((q) => q.id === "custom-lv");
  assert.equal(custom?.levels?.length, 5);
  assert.equal(custom?.allowUnsure, true);
});

test("v4: adoption resta la sezione piu ricca con use case attuali e desiderati, zero gergo", () => {
  const adoption = AI_READINESS_SYSTEM_TEMPLATE.questions.filter(
    (q) => q.pillarId === "adoption"
  );
  assert.ok(adoption.length >= 14, `adoption ha solo ${adoption.length} domande`);
  assert.ok(adoption.some((q) => q.id === "ad-current-usecase"));
  assert.ok(adoption.some((q) => q.id === "ad-future-usecase"));
  const all = AI_READINESS_SYSTEM_TEMPLATE.questions
    .map((q) => `${q.label} ${q.description ?? ""} ${(q.levels ?? []).map((l) => l.label).join(" ")}`)
    .join(" ");
  for (const jargon of ["SSO", "MFA", "LLM", "ROI", "baseline", "stack", "legacy"]) {
    assert.ok(!all.includes(jargon), `trovato gergo: ${jargon}`);
  }
});
