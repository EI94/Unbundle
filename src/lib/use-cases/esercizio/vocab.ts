/**
 * Il vocabolario dell'esercizio (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §2, §4.2; il contratto in
 * docs/rilascio-8/RILASCIO-8.3a-CONTRATTO.md): i gradini del catalogo, gli esiti, i lati, gli eventi dello storico, gli
 * allarmi e le soglie predefinite. Una sola fonte: da qui i CHECK della 0045 (`use-case-hub-esercizio-ddl.ts`), i controlli
 * del server e i testi.
 *
 * - **Una scala sola (D3):** i cinque gradini del catalogo del modello (`catalogo/catalogo.yaml`), gli stessi in Unbundle,
 *   nel modello e nella guida dell'impostazione.
 * - **Si misura l'agente, mai le persone** (art. 15.4): nessun vocabolo qui nomina una persona.
 *
 * Modulo puro: nessun import.
 */

// ─── I gradini ───────────────────────────────────────────────────────

/** I cinque gradini del catalogo, dal più prudente. */
export const STEPS = ["0_ombra", "1_propone", "2_approva_una_persona", "3_da_solo_con_soglia", "4_da_solo"] as const;
export type Step = (typeof STEPS)[number];

/** Il numero di un gradino (0-4). */
export function stepNumber(step: Step): number {
  return STEPS.indexOf(step);
}

/** Il gradino di un numero, o null. */
export function stepOfNumber(n: number): Step | null {
  return Number.isInteger(n) && n >= 0 && n < STEPS.length ? STEPS[n] : null;
}

export function isStep(value: unknown): value is Step {
  return typeof value === "string" && (STEPS as readonly string[]).includes(value);
}

/** Il gradino più alto. */
export const TOP_STEP_NUMBER = STEPS.length - 1;

/** Il gradino di partenza di un caso senza stato: il più prudente. */
export const FIRST_STEP: Step = "0_ombra";

/** Dopo un allarme critico ai gradini 3-4, Unbundle riporta l'agente qui (D5). */
export const ALARM_FALLBACK_STEP: Step = "2_approva_una_persona";

/** Cowork lavora solo ai gradini 0-2: lo lancia sempre una persona (D13). */
export const COWORK_MAX_STEP: Step = "2_approva_una_persona";

/** I profili dell'Agent Factory (il catalogo del modello). */
export const PROFILES = ["codice", "langgraph", "agent_sdk", "cowork", "n8n"] as const;
export type Profile = (typeof PROFILES)[number];

// ─── Le esecuzioni ───────────────────────────────────────────────────

/** L'esito di un'esecuzione, come lo manda la telemetria del modello (contratto 5). */
export const RUN_OUTCOMES = ["fatto", "passato_a_una_persona", "fermo", "errore"] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/**
 * L'esito della persona su un'uscita: ai gradini 1-2 «accettata così», «corretta» o «rifiutata»; in ombra (gradino 0)
 * «uguale» o «diversa» da quello che ha fatto la persona. Mai chi l'ha dato.
 */
export const HUMAN_OUTCOMES = ["accettata", "corretta", "rifiutata", "uguale", "diversa"] as const;
export type HumanOutcome = (typeof HUMAN_OUTCOMES)[number];

/** «Senza correzioni»: gli esiti che dicono che l'uscita andava bene così. */
export const CLEAN_OUTCOMES: readonly HumanOutcome[] = Object.freeze(["accettata", "uguale"]);

/** I bracci della prova al 10 %. */
export const TRIAL_ARMS = ["base", "prova"] as const;
export type TrialArm = (typeof TRIAL_ARMS)[number];

// ─── Lo stato e lo storico ───────────────────────────────────────────

/** Da quale lato è arrivato un cambio: il team (Lateral Space e chi costruisce), il cliente, Unbundle da solo. */
export const SIDES = ["team", "cliente", "unbundle"] as const;
export type Side = (typeof SIDES)[number];

/**
 * Le righe dello storico (solo aggiunte): fermato, riacceso, gradino chiesto, approvato (l'ok e la salita insieme), modifica
 * chiesta, sceso (a mano), sceso da solo (Unbundle, per un allarme critico), allarme chiuso a mano, giudici accesi o spenti.
 */
export const EVENT_KINDS = ["fermato", "riacceso", "chiesto", "approvato", "modifica", "sceso", "sceso_da_solo", "allarme_chiuso", "giudici"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** Perché lo stato dice «fermo» all'agente. */
export const STOP_REASONS = ["fermato", "caso_sospeso", "caso_chiuso"] as const;
export type StopReason = (typeof STOP_REASONS)[number];

// ─── Gli allarmi ─────────────────────────────────────────────────────

/** I tipi di allarme (§2.3), al massimo 16 caratteri. */
export const ALERT_KINDS = ["errori", "silenzio", "poco_lavoro", "giudice_critico", "dopo_rilascio", "accordo", "giudice", "costo", "lentezza", "riserva"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export const ALERT_SEVERITIES = ["critico", "da_guardare"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export const ALERT_STATUSES = ["aperto", "chiuso"] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

/** Come si è chiuso un allarme: rientrato da solo, o a mano con una nota. */
export const ALERT_CLOSINGS = ["rientrato", "a_mano"] as const;
export type AlertClosing = (typeof ALERT_CLOSINGS)[number];

/** Gli allarmi che si chiudono solo a mano. */
export const MANUAL_ALERTS: readonly AlertKind[] = Object.freeze(["giudice_critico"]);

/** Gli allarmi che sono di un giudice (uno aperto per giudice). */
export const JUDGE_ALERTS: readonly AlertKind[] = Object.freeze(["giudice_critico", "giudice"]);

// ─── I giudici ───────────────────────────────────────────────────────

/** Da dove arriva il confronto tra un giudice e le persone: l'esito della persona, o la revisione nella coda. */
export const AGREEMENT_SOURCES = ["esito", "revisione"] as const;
export type AgreementSource = (typeof AGREEMENT_SOURCES)[number];

/** Lo stato di un giudice: «nuovo» sotto i 20 confronti, «tarato» almeno il 90 % d'accordo sugli ultimi 20, «da tarare». */
export const JUDGE_STATES = ["nuovo", "tarato", "da_tarare"] as const;
export type JudgeState = (typeof JUDGE_STATES)[number];

// ─── Le chiavi dell'agente ───────────────────────────────────────────

/** Perché una chiave dell'agente è stata revocata (al massimo 12 caratteri). */
export const AGENT_KEY_REVOKED_REASONS = ["a_mano", "ruotata", "esposta"] as const;
export type AgentKeyRevokedReason = (typeof AGENT_KEY_REVOKED_REASONS)[number];

// ─── Le fonti delle impostazioni ─────────────────────────────────────

/** Chi ha mandato le impostazioni di `agent.yaml`: la CI di main o una persona dalla CLI. */
export const SETTINGS_SOURCES = ["ci", "cli"] as const;
export type SettingsSource = (typeof SETTINGS_SOURCES)[number];

// ─── I limiti ────────────────────────────────────────────────────────

/** I limiti delle colonne nuove (li controlla anche l'app, prima di scrivere). */
export const EXERCISE_LIMITS = Object.freeze({
  step: 24,
  note: 500,
  stopNote: 300,
  runId: 64,
  release: 40,
  caseVersion: 20,
  trace: 64,
  traceBase: 200,
  role: 40,
  model: 80,
  judge: 40,
  criterion: 60,
  judgeQuestion: 200,
  judgesMax: 20,
  judgmentsPerCall: 10,
  modelsMax: 20,
  benefitsMax: 20,
  benefit: 60,
  limits: 300,
  recipe: 80,
  recipeName: 120,
  recipeStepTitle: 120,
  recipeStepsMax: 20,
  durationMsMax: 86_400_000,
  tokensMax: 100_000_000,
  costUsdMax: 10_000,
  rulesMax: 100,
  unitsMax: 1_000_000,
  sideLength: 8,
  eventKind: 16,
  alertKind: 16,
  severity: 12,
  closing: 10,
  reason: 12,
  outcome: 24,
  humanOutcome: 10,
  source: 10,
});

// ─── Le soglie predefinite (il catalogo) ─────────────────────────────

/** La soglia per salire a un gradino: la misura, per quante settimane, su quante esecuzioni (esiti) almeno. */
export interface StepThreshold {
  /** Senza correzioni (in ombra: uguale alle persone), o i giudici per il gradino 4. */
  ratio: number;
  /** Ognuna delle ultime N settimane sopra la soglia; 0: una volta sola, sul totale. */
  weeks: number;
  /** Almeno tanti esiti (o esecuzioni, per il gradino 4) nel periodo. */
  minimum: number;
  /** Nessun allarme critico da tante settimane. */
  calmWeeks: number;
  /** I giudici del caso devono essere tarati. */
  judgesCalibrated: boolean;
}

/** Le soglie del catalogo (§2.2), per il gradino a cui si sale. */
export const CATALOGUE_STEP_THRESHOLDS: Readonly<Record<Exclude<Step, "0_ombra">, StepThreshold>> = Object.freeze({
  "1_propone": { ratio: 0.85, weeks: 0, minimum: 100, calmWeeks: 0, judgesCalibrated: false },
  "2_approva_una_persona": { ratio: 0.9, weeks: 2, minimum: 100, calmWeeks: 0, judgesCalibrated: false },
  "3_da_solo_con_soglia": { ratio: 0.95, weeks: 4, minimum: 200, calmWeeks: 2, judgesCalibrated: true },
  "4_da_solo": { ratio: 0.97, weeks: 4, minimum: 1, calmWeeks: 4, judgesCalibrated: true },
});

/** Le soglie degli allarmi (§2.3), quelle del catalogo; `agent.yaml` (`allarmi:`) le cambia con una PR. */
export interface AlertThresholds {
  /** Errori in aumento: la parte delle ultime 50 esecuzioni in errore… */
  errori: number;
  /** …con almeno tanti errori. */
  erroriMinimo: number;
  /** Si chiude sotto questa parte. */
  erroriRientro: number;
  /** Le esecuzioni guardate. */
  erroriFinestra: number;
  /** L'agente non dà segni: minuti senza battito. */
  silenzioMinuti: number;
  /** Meno lavoro del solito: mai meno di tante ore… */
  pocoLavoroOre: number;
  /** …e tante volte l'intervallo solito. */
  pocoLavoroVolte: number;
  /** Costa più del previsto: il mese oltre questa parte della stima. */
  costoStima: number;
  /** …o il costo per esecuzione oltre tante volte la media di 4 settimane. */
  costoMedia: number;
  /** Più lento del solito: il p95 del giorno oltre tante volte la media di 4 settimane. */
  lentezza: number;
  /** Usa spesso la riserva: oltre questa parte del giorno… */
  riserva: number;
  /** …si chiude sotto questa. */
  riservaRientro: number;
  /** Un giudice trova più errori: giù di tanti punti (0..1) sulla media di 4 settimane. */
  giudiceCalo: number;
  /** Dopo il rilascio: le prime N esecuzioni, o i primi giorni, del rilascio nuovo. */
  rilascioEsecuzioni: number;
  rilascioGiorni: number;
}

export const CATALOGUE_ALERT_THRESHOLDS: Readonly<AlertThresholds> = Object.freeze({
  errori: 0.05,
  erroriMinimo: 3,
  erroriRientro: 0.02,
  erroriFinestra: 50,
  silenzioMinuti: 45,
  pocoLavoroOre: 6,
  pocoLavoroVolte: 3,
  costoStima: 1.2,
  costoMedia: 2,
  lentezza: 2,
  riserva: 0.1,
  riservaRientro: 0.05,
  giudiceCalo: 0.05,
  rilascioEsecuzioni: 200,
  rilascioGiorni: 3,
});

/** Le chiavi di `allarmi:` che `agent.yaml` può cambiare (le altre restano del catalogo). */
export const SETTABLE_ALERT_THRESHOLDS = ["errori", "erroriRientro", "silenzioMinuti", "pocoLavoroOre", "costoStima", "costoMedia", "lentezza", "riserva", "riservaRientro", "giudiceCalo"] as const;
export type SettableAlertThreshold = (typeof SETTABLE_ALERT_THRESHOLDS)[number];

// ─── Le altre costanti ───────────────────────────────────────────────

/** I casi con l'agente al lavoro letti per intero nella pagina dell'Agent Factory, i più urgenti; gli altri si contano. */
export const EXERCISE_LINE_MAX = 30;
/** Le settimane di misure che si leggono per salire di gradino: anche il massimo di `settimane` in `agent.yaml`. */
export const WEEKS_LOOKED = 8;
/** Il campione dei giudici, se non si dice altro (D8). */
export const DEFAULT_JUDGE_SAMPLE = 0.05;
/** I confronti con le persone che fanno lo stato di un giudice. */
export const JUDGE_CALIBRATION_WINDOW = 20;
/** «Tarato» da questa parte d'accordo in su. */
export const JUDGE_CALIBRATED_RATIO = 0.9;
/** I giudizi da rivedere per giudice, ogni settimana. */
export const JUDGE_REVIEWS_PER_WEEK = 5;
/** L'accordo con le persone si mostra solo da tanti esiti in su (art. 15.4: misura l'agente, non chi lo usa). */
export const AGREEMENT_MIN_OUTCOMES = 20;
/** La prova al 10 %: le esecuzioni per braccio prima di dire «conviene» o no. */
export const TRIAL_MIN_RUNS = 200;
/** Il gradino obiettivo da tanti giorni: «Da fare per te», portarlo «In uso». */
export const TARGET_STEP_DAYS = 14;
/** L'ok dell'AI Board che aspetta da tanti giorni lavorativi: «Da fare per te» al responsabile. */
export const REQUEST_WAIT_WORKING_DAYS = 3;
/** L'agente fermo da tanti giorni: «Da fare per te». */
export const STOPPED_TODO_DAYS = 2;
/** Il controllo degli allarmi a ogni sintesi, battito e lettura: al massimo una volta ogni tanti secondi per caso. */
export const CHECK_THROTTLE_SECONDS = 60;
/** La lettura dello stato si segna al massimo una volta ogni tanti secondi. */
export const READ_MARK_SECONDS = 60;
/** L'agente non legge lo stato da tanti minuti: lavora al gradino di riserva (la pagina lo dice). */
export const FALLBACK_AFTER_MINUTES = 10;
/** Quanto si tengono le esecuzioni e i giudizi. */
export const RUNS_RETENTION_MONTHS = 12;
/** Quanto si tengono gli allarmi. */
export const ALERTS_RETENTION_MONTHS = 24;
/**
 * Il cambio da USD a euro della 8.3a: un valore predefinito nel codice (§2.3). Dalla 8.3b lo scrive Lateral Space nelle
 * impostazioni del «Programma».
 */
export const DEFAULT_USD_TO_EUR = 0.92;
