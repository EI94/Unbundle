/**
 * Il vocabolario della 8.3b «Valore e ricette» (docs/rilascio-8/RILASCIO-8.3-SPEC.md §2.6, §2.7, §3, §4.3; il contratto
 * dei pacchetti in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md): la misura del mese, le proposte di miglioramento, il cambio
 * da USD a euro. Una sola fonte: da qui i CHECK della 0046 (`src/lib/db/use-case-hub-valore-ddl.ts`), i controlli del server
 * e i testi dei pacchetti B2-B5.
 *
 * - **Si misura lo use case, mai le persone** (art. 15.4): nessun vocabolo qui nomina una persona; le misure sono per caso e
 *   per ricetta, mai per persona.
 * - Qui stanno solo i valori che il database controlla o che due pacchetti condividono. Le soglie che decide un pacchetto
 *   (per esempio quando suggerire `/agent-factory:migliora`) stanno nei suoi moduli.
 *
 * Modulo puro: nessun import.
 */

// ─── La misura del mese (B2 scrive, B3 legge) ────────────────────────

/** I benefici che si misurano: «ore» (dalle esecuzioni e dai minuti del referente) ed «euro» (la cifra la dice il referente). I qualitativi no. */
export const MEASURE_KINDS = ["ore", "euro"] as const;
export type MeasureKind = (typeof MEASURE_KINDS)[number];

/**
 * Lo stato della misura di un mese e di un beneficio:
 * - `proposta`: preparata dalle esecuzioni; aspetta il referente (con o senza richiesta: senza referente resta qui);
 * - `confermata`: il referente ha detto «Sì» (per un beneficio «euro»: ha scritto la cifra);
 * - `corretta`: «Di meno» o «Di più», con i numeri giusti;
 * - `non_so`: «Non so»;
 * - `senza_risposta`: la richiesta è scaduta o è stata revocata senza risposta. Il mese resta stimato.
 */
export const MEASURE_STATUSES = ["proposta", "confermata", "corretta", "non_so", "senza_risposta"] as const;
export type MeasureStatus = (typeof MEASURE_STATUSES)[number];

/** Gli stati con la risposta del referente (`answered_at` c'è solo con questi). */
export const ANSWERED_MEASURE_STATUSES: readonly MeasureStatus[] = Object.freeze(["confermata", "corretta", "non_so"]);

/** Gli stati che contano per il valore misurato (la media dei mesi confermati): «Sì», oppure i numeri corretti. */
export const CONFIRMED_MEASURE_STATUSES: readonly MeasureStatus[] = Object.freeze(["confermata", "corretta"]);

/** I quattro tocchi del referente su un beneficio «ore»: «Sì», «Di meno», «Di più», «Non so». */
export const MEASURE_ANSWERS = ["si", "meno", "piu", "non_so"] as const;
export type MeasureAnswer = (typeof MEASURE_ANSWERS)[number];

/** Il valore misurato all'anno è la media dei mesi confermati negli ultimi tanti mesi, per 12 (§2.6.6). */
export const MEASURED_MONTHS_WINDOW = 3;
/** Dopo tanti mesi senza una conferma, «Da fare per te» al responsabile del caso (§2.6.8). */
export const NO_ANSWER_TODO_MONTHS = 2;
/** «Il link vale 14 giorni.»: una richiesta che porta solo la misura scade dopo tanti giorni. */
export const MEASURE_LINK_DAYS = 14;

/** I limiti delle colonne della misura (li controlla anche l'app, prima di scrivere). */
export const MEASURE_LIMITS = Object.freeze({
  /** La chiave del beneficio: quella della voce di «Benefici e costi» (`VALUE_MODEL_LIMITS.key`). */
  benefitKey: 40,
  /** Il lavoro di un mese (esecuzioni o unità), da solo o controllato; anche la risposta «Quante richieste?». */
  workMax: 100_000_000,
  /** I minuti per volta, di prima e di adesso (`VALUE_MODEL_LIMITS.minutesPerUnitMax`). */
  minutesMax: 100_000,
  /** Il costo orario del workspace (`VALUE_PARAMS_LIMITS.hourlyCostEurMax`). */
  hourlyCostMax: 10_000,
  /** Il valore di un mese in euro, e la cifra «euro» del referente. */
  valueEurMax: 1_000_000_000,
});

/** Il mese di una misura, `AAAA-MM` (come `MonthCode` di `value-model.ts` e i periodi del «Programma»). */
export const MEASURE_MONTH_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
/** La chiave di un beneficio, come le chiavi delle voci di «Benefici e costi» (`KEY_PATTERN` di `value-model.ts`), al massimo 40. */
export const BENEFIT_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;

// ─── Le proposte di miglioramento (B5 scrive, B4 le mostra nel pannello «Ricette») ───

/** Che cosa propone una PR: un miglioramento (`migliora/…`, etichetta «miglioramento»), o una ricetta nuova (`ricetta/<chiave>`). */
export const IMPROVEMENT_KINDS = ["miglioramento", "ricetta"] as const;
export type ImprovementKind = (typeof IMPROVEMENT_KINDS)[number];

/** Dove tocca: un caso, una famiglia (il repository del cliente), il modello (`Voltaen/agent-factory-modello`). */
export const IMPROVEMENT_SCOPES = ["caso", "famiglia", "modello"] as const;
export type ImprovementScope = (typeof IMPROVEMENT_SCOPES)[number];

/** Lo stato della PR, come `use_case_pull_requests.state` (0033). */
export const IMPROVEMENT_STATES = ["aperta", "unita", "chiusa"] as const;
export type ImprovementState = (typeof IMPROVEMENT_STATES)[number];

/** Il ramo di una proposta di miglioramento (`migliora/<caso>/<breve>`, `migliora/famiglia/<breve>`, `migliora/modello/<breve>`). */
export const IMPROVEMENT_BRANCH_PREFIX = "migliora/";
/** Il ramo di una ricetta nuova sul modello: `ricetta/<chiave>`. */
export const RECIPE_BRANCH_PREFIX = "ricetta/";
/** L'etichetta di GitHub di una proposta di miglioramento (anche senza il ramo `migliora/`). */
export const IMPROVEMENT_LABEL = "miglioramento";
/** L'etichetta di GitHub di una ricetta nuova (anche senza il ramo `ricetta/`). */
export const RECIPE_LABEL = "ricetta";
/** «Proposte degli ultimi 90 giorni: 6, approvate 4.» */
export const IMPROVEMENT_WINDOW_DAYS = 90;
/** Una proposta ferma da tanti giorni lavorativi avvisa chi lavora sui casi toccati, una volta (§2.7). */
export const IMPROVEMENT_STALE_WORKING_DAYS = 5;

/** I limiti delle colonne delle proposte. */
export const IMPROVEMENT_LIMITS = Object.freeze({
  repo: 140,
  numberMax: 999_999_999,
  recipeKey: 40,
});

/** Il repository di GitHub (`owner/nome`), come in `use_case_pull_requests` e `use_case_factory_repos`. */
export const IMPROVEMENT_REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

// ─── I fallimenti per la skill «migliora» (B5) ───────────────────────

/**
 * `GET /api/cli/esercizio?caso=&fallimenti=N`: i giorni guardati, se non si dice altro, e (B6b) le sole finestre ammesse,
 * quelle del «Periodo» della dashboard.
 */
export const FAILURES_DEFAULT_DAYS = 30;
export const FAILURES_WINDOWS = [7, 30, 90] as const;

// ─── Gli indirizzi condivisi ─────────────────────────────────────────

/**
 * Il pannello «Ricette» dell'Agent Factory (`?apri=ricette`): lo apre B4 (`FACTORY_PANELS`), ci porta la campanella
 * `miglioramento` (B5, `noticeHref` di `bell.ts`). Con la coda della fabbrica della 8.3b dentro.
 */
export const RECIPES_PANEL = "ricette";
/** L'ancora di «Misura del mese» dentro «Esercizio», nel progetto dell'agente (`…/costruzione#misura`): la mette B2. */
export const MEASURE_ANCHOR = "misura";
/**
 * (B6b) L'ancora del progetto nella pagina «Costruzione» del dossier (`…/costruzione#progetto-titolo`): lo stesso id di
 * `CONSTRUCTION_TEXT.projectHeadingId`. Ci porta la voce `valore_costo`: la stima al mese sta nel progetto approvato.
 */
export const PROJECT_ANCHOR = "progetto-titolo";

// ─── Il cambio da USD a euro (B3) ────────────────────────────────────

/**
 * Il cambio da USD a euro che Lateral Space scrive nelle impostazioni del «Programma» (`program_settings.usd_eur_rate`):
 * euro per un dollaro. Senza, vale `DEFAULT_USD_TO_EUR` della 8.3a (`esercizio/vocab.ts`).
 */
export const USD_EUR_RATE_LIMITS = Object.freeze({ min: 0.000001, max: 10, scale: 6 });
