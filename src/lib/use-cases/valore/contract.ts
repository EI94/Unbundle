/**
 * Il contratto della 8.3b «Valore e ricette» tra i pacchetti B2-B5 (docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md; la
 * specifica: docs/rilascio-8/RILASCIO-8.3-SPEC.md §2.6, §2.7, §3, §4.3, §5.1). Qui stanno i tipi che passano da un
 * pacchetto all'altro e le forme delle API (richieste e risposte): chi li cambia lo dice nel contratto e avvisa gli altri.
 * I tipi interni di un pacchetto stanno nei suoi moduli.
 *
 * - **B2 «Misura del mese»** scrive `use_case_value_measures` ({@link ValueMeasureRow}); **B3** le legge per il valore
 *   misurato ({@link MeasuredValue}).
 * - **B2, B3, B5** producono le voci di «Da fare per te» della 8.3b ({@link ValueTodo}); **B4** le mette nell'Agent Factory.
 * - **B5** produce la coda delle proposte ({@link FactoryImprovementsView}); **B4** la mette nel pannello «Ricette», accanto
 *   alla sua coda «ricetta vecchia» ({@link FactoryRecipesView}).
 * - Le forme delle API nuove: `POST /api/rispondi/[token]/misura` e `GET /api/cli/misura` (B2), `GET
 *   /api/cli/esercizio?caso=&fallimenti=N` (B5), il webhook delle proposte (B5).
 *
 * Mai una persona: nessun tipo qui porta chi ha risposto, chi ha aperto o approvato una PR, chi ha corretto un'uscita.
 * Modulo puro: solo tipi e costanti, si importa anche dai componenti client.
 */
import type { IsoDate } from "../types.ts";
import type { MonthCode } from "../value-model.ts";
import type { Station } from "../factory/line.ts";
import type { AlertKind, AlertSeverity } from "../esercizio/vocab.ts";
import type { ImprovementKind, ImprovementScope, ImprovementState, MeasureKind, MeasureStatus } from "./vocab.ts";

export type { MonthCode } from "../value-model.ts";

// ─── B2 → B3: la misura del mese ─────────────────────────────────────

/**
 * Una riga di `use_case_value_measures` come la leggono B2 e B3 (`valueMeasureFromRow` di `rows.ts`, con
 * `VALUE_MEASURE_COLUMNS`): i numeric già in numero, le date in testo. La scrive solo B2.
 *
 * Il significato delle colonne (§2.6), per un beneficio «ore»:
 * - `workAlone`: il lavoro fatto da solo nel mese (le esecuzioni `fatto` senza l'esito di una persona, contate in unità di
 *   lavoro: `units`, o 1 se l'esecuzione non le dice); `workChecked`: il lavoro controllato (gli esiti `accettata` o
 *   `corretta`, in unità). Il lavoro rifiutato non conta.
 * - `minutesBefore`: i minuti per volta di prima, confermati dal referente nella 5.1 (`minutesBeforeOn`, il giorno della
 *   conferma) o, senza conferma, quelli della stima del team (`minutesBeforeOn` null);
 * - `minutesNow`: i minuti di adesso proposti (il tempo di controllo, dall'ultimo mese confermato); null la prima volta;
 * - `hourlyCostEur`: il costo orario del workspace quando la misura è nata (`ValueParams.hourlyCostEur`);
 * - `valueEur`: il valore del mese con i numeri di adesso (prima la proposta, poi quelli confermati o corretti);
 * - `answerWork`, `answerMinutesNow`: i numeri del referente («Quante richieste, più o meno?», «Quanti minuti per
 *   richiesta, adesso?»; i minuti di adesso anche la prima volta, con «Sì»).
 *
 * Per un beneficio «euro» lavoro e minuti sono null: `answerEur` è la cifra del referente («Quanto ha portato questo mese,
 * in euro?») e, confermata, anche `valueEur`.
 */
export interface ValueMeasureRow {
  id: string;
  workspaceId: string;
  useCaseId: string;
  month: MonthCode;
  benefitKey: string;
  kind: MeasureKind;
  status: MeasureStatus;
  workAlone: number | null;
  workChecked: number | null;
  minutesBefore: number | null;
  minutesBeforeOn: IsoDate | null;
  minutesNow: number | null;
  hourlyCostEur: number | null;
  valueEur: number | null;
  answerWork: number | null;
  answerMinutesNow: number | null;
  answerEur: number | null;
  requestId: string | null;
  /** ISO: quando la misura è entrata in una richiesta (è partito il link). */
  askedAt: string | null;
  /** ISO: quando il referente ha risposto (solo con `confermata`, `corretta`, `non_so`). */
  answeredAt: string | null;
}

/**
 * Il valore misurato di uno use case (B3, `measuredYear` di `misurato.ts`), dai mesi confermati di B2 (§2.6.6):
 * - un mese conta se almeno un suo beneficio è `confermata` o `corretta`; il suo valore è la somma dei `valueEur` dei suoi
 *   benefici confermati o corretti (un beneficio «Non so» o senza risposta non aggiunge niente);
 * - si guardano i 3 mesi prima del mese di oggi (a Roma): la media dei mesi confermati fra quelli, per 12;
 * - nessun mese confermato fra quelli: nessun valore misurato, la card torna alla stima.
 */
export interface MeasuredValue {
  useCaseId: string;
  /** Euro all'anno: la media dei mesi confermati, per 12. */
  eurYear: number;
  /** I mesi confermati usati, dal più vecchio: «media di gennaio–marzo × 12». */
  months: MonthCode[];
  /** L'ultima risposta che conta (AAAA-MM-GG a Roma): «confermato il 03/04». */
  confirmedOn: IsoDate;
}

// ─── B2, B3, B5 → B4: «Da fare per te» della 8.3b ────────────────────

/**
 * Le voci di «Da fare per te» della 8.3b, con chi le produce:
 * - `valore_misura` (B2, al responsabile del caso): «XX-0049 · La misura di marzo non ha risposta da 2 mesi: chiedila di
 *   nuovo, o cambia referente.»;
 * - `valore_referente` (B2, al responsabile): «XX-0049 · Nessun referente per la misura: indicalo in «Misura del mese».» (B6b:
 *   dopo la realizzazione la scheda non sceglie più il referente; la voce porta a «Misura del mese»);
 * - `valore_costo` (B3, al responsabile): «XX-0049 · Il costo vero è il 40 % sopra la stima da 2 mesi: rivedi il costo al
 *   mese nel progetto.» (B6b: la stima è il «Costo al mese» del progetto approvato; la voce porta al progetto, in
 *   «Costruzione»);
 * - `valore_migliora` (B5, a chi costruisce il caso): «XX-0049 · 37 fallimenti dello stesso giudice in 2 settimane: lancia
 *   /agent-factory:migliora.».
 */
export const VALUE_TODO_KINDS = ["valore_misura", "valore_referente", "valore_costo", "valore_migliora"] as const;
export type ValueTodoKind = (typeof VALUE_TODO_KINDS)[number];

/** Che cosa riceve un produttore di voci: i casi che la pagina dell'Agent Factory mostra a chi guarda. */
export interface ValueTodoInput {
  workspaceId: string;
  /** Chi guarda: le voci sono solo le sue. */
  userId: string;
  /** I casi della linea che vede chi guarda (`FactoryOverview.cases`): mai un caso fuori da qui. */
  cases: ReadonlyArray<{ useCaseId: string; caseId: string; code: string }>;
  /** Gli use case che chi guarda costruisce (anche da fuori, 8.0c): `builderOf` di `loadFactoryOverview`. */
  builderOf: ReadonlySet<string>;
  /** I domini di Lateral Space (`ucLsDomains()`), per dire chi costruisce da fuori. */
  lsDomains: readonly string[];
  now: Date;
}

/** Una voce di «Da fare per te» della 8.3b, già scritta. B4 la mette in `FactoryTodo` e in `factoryTodoView`. */
export interface ValueTodo {
  kind: ValueTodoKind;
  useCaseId: string;
  /** La frase della specifica senza il codice del caso (la pagina lo scrive in grigio): va nel «?». */
  text: string;
  /** Il verbo breve della riga e del pulsante («Chiedi di nuovo la misura»). */
  button: string;
  /** Dove si agisce: un percorso di Unbundle (`/dashboard/…`), mai un indirizzo fuori. */
  href: string;
  /** Quante cose chiede la voce, se più di una (per il verbo breve). */
  count?: number;
}

// ─── B4 e B5: il pannello «Ricette» e la coda della fabbrica ─────────

/** Una voce della coda della fabbrica della 8.3b, già scritta (B4 per «ricetta vecchia», B5 per le proposte). */
export interface FactoryQueueItem {
  /** Unica nella pagina: `ricetta:<chiave>`, `proposta:<repo>#<numero>`. */
  key: string;
  /** La riga, come nella specifica. */
  text: string;
  /** Il link: la PR su GitHub (fatta da repository e numero, mai presa dal corpo di GitHub) o una pagina di Unbundle. */
  href: string | null;
  /** Vero per un link fuori da Unbundle (GitHub): si apre in una nuova scheda, e lo si dice. */
  external: boolean;
}

/** Le misure di una ricetta, solo dentro il workspace e sui casi che chi guarda vede (§3.4.6). Mai per persona. */
export interface RecipeMeasures {
  /** «Dall'approvazione del progetto all'esercizio: di solito 34 giorni» (la mediana; null senza un caso arrivato). */
  daysToExercise: number | null;
  /** «Costo per PR unita: in media 4,20 USD» (dalle sessioni dei coding agent, come la 8.1b). */
  costPerMergedPrUsd: number | null;
  /** «In esercizio: senza correzioni 94 %», da 0 a 1 (solo da `AGREEMENT_MIN_OUTCOMES` esiti in su). */
  cleanRatio: number | null;
  /** Il costo medio di un'esecuzione, in USD. */
  costPerRunUsd: number | null;
}

/** Una ricetta nel pannello «Ricette»: «Rispondi alle richieste in arrivo · v2 · 4 use case ›». */
export interface FactoryRecipeRow {
  key: string;
  /** Il nome della versione più nuova usata nel workspace. */
  name: string;
  /** La versione più nuova usata nel workspace: «c'è la v2» si dice rispetto a questa (D12: la libreria non si copia). */
  latestVersion: number;
  /** I passi della versione più nuova, con «fisso: l'agente non lo salta». */
  steps: ReadonlyArray<{ titolo: string; fisso: boolean }>;
  useCases: ReadonlyArray<{ useCaseId: string; caseId: string; code: string; title: string; station: Station; version: number }>;
  measures: RecipeMeasures;
}

/** Il pannello «Ricette» (B4, `loadFactoryRecipes`). */
export interface FactoryRecipesView {
  recipes: FactoryRecipeRow[];
  /** «2 use case hanno «Rispondi alle richieste in arrivo» v1, c'è la v2: guarda che cosa cambia e decidi nel caso.» */
  oldRecipeQueue: FactoryQueueItem[];
}

/** La coda delle proposte (B5, `loadFactoryImprovements`), che B4 mette nel pannello «Ricette». */
export interface FactoryImprovementsView {
  /**
   * «Ricetta nuova da approvare: «cerca-e-scrivi» (#43).» · «Una proposta di miglioramento da rivedere:
   * Voltaen/agent-factory-modello #41.»: solo le PR aperte e non in bozza che chi guarda può vedere (le proposte al modello
   * solo a Lateral Space, quelle di un caso a chi lo costruisce, quelle di una famiglia a chi costruisce un suo caso).
   */
  items: FactoryQueueItem[];
  /** «Proposte degli ultimi 90 giorni: 6, approvate 4.»: sulle stesse proposte; null senza nessuna. */
  last90: { proposed: number; merged: number } | null;
}

// ─── B2: le API della misura ─────────────────────────────────────────

/**
 * `POST /api/rispondi/[token]/misura`: la risposta del referente su un beneficio di un mese, dal link e senza entrare (le
 * difese di `handleReferentPublic`: funzione accesa, `Origin`, JSON, limiti per IP e per link, link valido e non scaduto).
 * Una risposta per beneficio; si può cambiare finché la richiesta è aperta (l'ultima vale, `answered_at` si aggiorna).
 */
export type RispondiMisuraBody =
  /** «Sì». La prima volta (`minutes_now` vuoto) porta anche i minuti di adesso. */
  | { mese: MonthCode; beneficio: string; risposta: "si"; minutiAdesso?: number }
  /** «Di meno» o «Di più», con almeno uno dei due numeri giusti. */
  | { mese: MonthCode; beneficio: string; risposta: "meno" | "piu"; lavoro?: number; minutiAdesso?: number }
  /** «Non so». */
  | { mese: MonthCode; beneficio: string; risposta: "non_so" }
  /** Un beneficio «euro»: la cifra del mese. */
  | { mese: MonthCode; beneficio: string; risposta: "euro"; euro: number };

/** La risposta di `POST /api/rispondi/[token]/misura` (l'esito comune `{ ok, value }` di `/api/rispondi`). */
export interface RispondiMisuraValue {
  stato: MeasureStatus;
  /** Le ore in meno nel mese con i numeri di adesso (beneficio «ore»), arrotondate; null con «Non so» o senza minuti. */
  ore: number | null;
}

/** Il blocco della misura nella pagina del referente: uno per beneficio, per mese. Mai euro del team, mai nomi. */
export interface MeasureBlockView {
  month: MonthCode;
  /** «marzo». */
  monthLabel: string;
  benefitKey: string;
  kind: MeasureKind;
  /** «richieste»: l'unità della voce di «Benefici e costi», o «volte». */
  unit: string;
  /** Il lavoro del mese (fatto da solo più controllato), per «A marzo l'agente ha lavorato 3.100 richieste.» */
  work: number | null;
  minutesBefore: number | null;
  /** «lo avevi confermato il 12/01»; null: i minuti vengono dalla stima del team. */
  minutesBeforeOn: IsoDate | null;
  /** null la prima volta: la pagina chiede i minuti di adesso, con «Non so». */
  minutesNow: number | null;
  /** «Vuol dire circa 1.860 ore in meno nel mese.»; null finché mancano i minuti di adesso. */
  hours: number | null;
  status: MeasureStatus;
}

/** `GET /api/cli/misura?caso=XX-0049[&mese=AAAA-MM]` (`unbundle misura [<ID>] [--mese 2027-03]`): la misura proposta e il suo stato. */
export interface CliMisuraResponse {
  caso: string;
  /** Il mese chiesto, o l'ultimo con una misura. */
  mese: MonthCode | null;
  misure: Array<{
    beneficio: string;
    tipo: MeasureKind;
    stato: MeasureStatus;
    /** Beneficio «ore»: il lavoro e i minuti; null per «euro». */
    lavoro: { daSolo: number; controllato: number } | null;
    minuti: { prima: number | null; adesso: number | null } | null;
    ore: number | null;
    /** AAAA-MM-GG a Roma. */
    chiesta: IsoDate | null;
    risposta: IsoDate | null;
  }>;
  /** Il blocco da stampare: «XX-0049 · marzo 2027: 1.860 ore in meno, confermate il 03/04». */
  testo: string;
}

// ─── B5: i fallimenti per la skill «migliora» ────────────────────────

/**
 * `GET /api/cli/esercizio?caso=XX-0049&fallimenti=30` (`unbundle context <ID> --fallimenti`): i conteggi degli ultimi N giorni
 * (7, 30 o 90; 30 se non si dice) per la skill `/agent-factory:migliora`. Solo conteggi e codici, mai testi (nemmeno la domanda
 * di un giudice), mai una persona. Solo a chi costruisce il caso (`canWriteFactory`). Senza `fallimenti` la rotta risponde
 * come nella 8.3a.
 */
export interface CliFallimentiResponse {
  caso: string;
  giorni: number;
  dal: IsoDate;
  al: IsoDate;
  esecuzioni: { totale: number; errori: number; aUnaPersona: number };
  /**
   * Gli esiti delle persone: `corrette`, `rifiutate` e (in ombra) `diverse` sono i fallimenti. (B6b) Null sotto
   * `AGREEMENT_MIN_OUTCOMES` (20) esiti, come «Senza correzioni» della 8.3a: il testo dice perché.
   */
  esiti: { totale: number; corrette: number; rifiutate: number; diverse: number } | null;
  giudici: Array<{ giudice: string; giudizi: number; bocciati: number; critico: boolean; criteri: Array<{ criterio: string; bocciati: number }> }>;
  /** Le regole «decide una persona» scattate (la somma di `rules_fired`) e su quante esecuzioni. */
  regole: { esecuzioni: number; scattate: number };
  allarmi: Array<{ tipo: AlertKind; gravita: AlertSeverity; giudice: string | null; aperto: boolean; volte: number }>;
  /** Le evals di main sotto soglia (8.2a), per gruppo; null senza evals. */
  evals: { commit: string | null; gruppi: Array<{ gruppo: string; qualita: number; soglia: number | null; sotto: boolean }> } | null;
  /** «37 fallimenti dello stesso giudice in 2 settimane»: lo stesso testo della voce `valore_migliora`, o null. */
  suggerimento: { giudice: string; bocciati: number; giorni: number; testo: string } | null;
  /** Il blocco da stampare. */
  testo: string;
}

// ─── B5: le PR delle proposte (il webhook di GitHub) ─────────────────

/**
 * Una PR letta dal corpo di `pull_request` di GitHub, solo quello che serve alle proposte (B5,
 * `improvementPullRequestOf`): mai il titolo, il corpo, l'autore o chi l'ha approvata. Le PR da un fork non contano.
 */
export interface ImprovementPullRequest {
  repo: string;
  number: number;
  branch: string;
  /** I nomi delle etichette, in minuscolo. */
  labels: string[];
  state: ImprovementState;
  draft: boolean;
  openedAt: string | null;
  mergedAt: string | null;
  closedAt: string | null;
  /** L'ora di GitHub di questo stato: un evento più vecchio di quello già scritto non cambia niente. */
  updatedAt: string | null;
}

/**
 * Che cosa è una PR per la fabbrica (B5, `classifyImprovement`), o null se non è una proposta:
 * - una proposta di miglioramento: il ramo comincia con `migliora/`, oppure ha l'etichetta «miglioramento»;
 * - una ricetta nuova: solo sul repository modello, il ramo `ricetta/<chiave>` oppure l'etichetta «ricetta» (la chiave dal
 *   ramo; senza una chiave valida non è una ricetta);
 * - l'ambito: `modello` sul repository modello (`isTemplateRepo`); altrimenti il repository deve essere di una famiglia di un
 *   workspace: `caso` se il ramo nomina un caso registrato su quel repository (`migliora/<codice>/…`), se no `famiglia`.
 */
export interface ImprovementClassification {
  kind: ImprovementKind;
  scope: ImprovementScope;
  /** Il codice del caso dal ramo (`XX-0049`), solo per l'ambito `caso`. */
  caseCode: string | null;
  /** La chiave della ricetta, solo per `ricetta`. */
  recipeKey: string | null;
}
