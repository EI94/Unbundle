export type AiReadinessPillarId =
  | "technology"
  | "context"
  | "workflow"
  | "adoption"
  | "use_cases";

export type AiReadinessQuestionType =
  | "scale"
  | "single_choice"
  | "multi_choice"
  | "text";

export type AiReadinessQuestion = {
  id: string;
  pillarId: AiReadinessPillarId;
  sectionId: string;
  label: string;
  description?: string;
  answerType: AiReadinessQuestionType;
  required?: boolean;
  min?: number;
  max?: number;
  weight?: number;
  options?: Array<{ value: string; label: string; score?: number }>;
  /** Ancore della scala: cosa significa il voto minimo e cosa il massimo. */
  scaleAnchors?: { min: string; max: string };
  /** Descrizione di ogni livello della scala (1..5): l'utente sceglie sapendo
   *  esattamente cosa significa ciascun voto. */
  levels?: Array<{ value: number; label: string }>;
  /** Mostra l'opzione "Non so / non applicabile" (vale 0,5 nello score). */
  allowUnsure?: boolean;
  /**
   * (RB-1) Una domanda a scelta aggiunta da chi gestisce la rilevazione: fuori da ogni punteggio (pilastri, sezioni,
   * indice). Le opzioni hanno come valore il loro id fisso.
   */
  unscored?: boolean;
  /** (RB-1) «Altro (specificare)», con il suo campo. */
  allowOther?: boolean;
  /** (RB-1) Solo per la scelta multipla: al massimo N scelte. */
  maxChoices?: number;
  /** (RB-2) Le aree dell'elenco (id) che vedono una domanda aggiunta; assente: tutti. */
  areaIds?: string[];
};

export type AiReadinessSection = {
  id: string;
  pillarId: AiReadinessPillarId;
  title: string;
  description?: string;
  /** "everyone" = survey per tutta l'organizzazione (default);
   *  "internal" = scheda compilata dai referenti (IT, HR, business). */
  audience?: "everyone" | "internal";
};

export type AiReadinessPillar = {
  id: AiReadinessPillarId;
  title: string;
  description: string;
  weight: number;
};

export type AiReadinessScoringSchema = {
  version: string;
  scale: { min: number; max: number };
  readinessFormula: {
    weightedAverageWeight: number;
    weakestPillarWeight: number;
  };
};

export type AiReadinessTemplateDefinition = {
  pillars: AiReadinessPillar[];
  sections: AiReadinessSection[];
  questions: AiReadinessQuestion[];
  scoringSchema: AiReadinessScoringSchema;
};

export type AiReadinessAnswer = {
  questionId: string;
  value: string | number | string[] | null;
  answerType: AiReadinessQuestionType;
  sectionId: string;
  pillarId: AiReadinessPillarId;
  answeredAt: string;
  /** (RB-1) Il testo di «Altro (specificare)», solo quando «Altro» è scelto. */
  other?: string;
};

export type AiReadinessDerivedScores = {
  scoringVersion: string;
  pillarScores: Record<string, number | null>;
  sectionScores: Record<string, number | null>;
  weightedAverage: number | null;
  weakestPillarScore: number | null;
  readinessIndex: number | null;
  bottleneckPillar: string | null;
  confidence: number;
  answeredScoredQuestions: number;
  totalScoredQuestions: number;
};

export type AiReadinessMaturityLevel = {
  level: number;
  label: string;
  description: string;
};

export type AiReadinessDashboard = {
  responseCount: number;
  invitedCount: number;
  startedCount: number;
  completedCount: number;
  overallScore: number | null;
  bottleneckPillar: string | null;
  confidence: number;
  aggregationThresholdMet: boolean;
  pillarScores: Record<string, number | null>;
  sectionScores: Record<string, number | null>;
  units: Array<{
    unit: string;
    respondentCount: number;
    aggregationThresholdMet: boolean;
    overallScore: number | null;
    bottleneckPillar: string | null;
    pillarScores: Record<string, number | null>;
  }>;
  /**
   * (Aree predefinite) Con le aree accese, le risposte che restano fuori dalla lettura per area: «Trasversale» e «Da
   * abbinare». Solo conteggi. Assente o null con le aree spente.
   */
  areaSummary?: { transversal: number; unmatched: number } | null;
  /** (RB-1) Le domande a scelta aggiunte: i conteggi per opzione solo dalla soglia. Assente: nessuna. */
  choices?: AiReadinessChoiceResult[] | null;
};

/**
 * (RB-1, P3) I risultati di una domanda a scelta aggiunta. Sotto la soglia solo quante persone hanno risposto: mai i
 * conteggi per opzione (`options` e `other` null). I testi di «Altro» non ci sono mai: seguono la regola delle risposte
 * libere (solo nel foglio delle risposte singole, quando la privacy lo permette).
 */
export type AiReadinessChoiceResult = {
  id: string;
  label: string;
  multiple: boolean;
  /** (RB-2) Limitata ad alcune aree, con le aree accese (anche se nessuna di quelle aree è più nell'elenco). */
  limited: boolean;
  /** (RB-2) I nomi delle aree dell'elenco che la vedono; vuoto e non limitata: tutti. */
  areas: string[];
  /**
   * Le persone che hanno risposto alla domanda (questionari inviati, nelle sue aree), anche sotto la soglia (decisione del
   * titolare, 12/12/2026): i conteggi per opzione no.
   */
  answered: number;
  /** La soglia raggiunta: i conteggi si vedono. */
  visible: boolean;
  options: Array<{ id: string; label: string; count: number; percent: number }> | null;
  other: { count: number; percent: number } | null;
};

export type AiReadinessInsightType =
  | "executive_summary"
  | "bottleneck"
  | "risk"
  | "opportunity"
  | "roadmap"
  | "adoption"
  | "use_case"
  | "benchmark";

export type AiReadinessInsightValidationStatus =
  | "draft"
  | "reviewed"
  | "approved"
  | "rejected";

export type AiReadinessUseCaseCluster = {
  id: string;
  label: string;
  description: string;
  count: number;
  titles: string[];
  averageFeasibility: number | null;
  averageStrategicValue: number | null;
  recommendedPath: "quick_win" | "capability_builder" | "strategic_bet";
};

export type AiReadinessRoadmapWave = {
  id: string;
  title: string;
  horizon: string;
  focus: string;
  actions: string[];
  successMetric: string;
  linkedClusterIds: string[];
};

export type AiReadinessBenchmarkComparison = {
  enabled: boolean;
  reason?: string;
  referenceName: string;
  overallDelta: number | null;
  pillarDeltas: Record<string, number | null>;
};
