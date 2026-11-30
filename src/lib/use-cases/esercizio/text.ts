/**
 * I testi dell'esercizio (rilascio 8.3a, docs/rilascio-8/RILASCIO-8.3-SPEC.md §4.2 «Testi»): la sezione «Esercizio» del
 * progetto dell'agente, le finestre, l'Agent Factory, la CLI e i rifiuti. Nella dashboard «use case»; nelle e-mail «caso
 * d'uso» (quelle stanno in `src/lib/uc/notify/email-templates.ts`). Testi senza genere, calmi, senza nomi e senza testi
 * dell'agente.
 *
 * Modulo puro: import relativi `.ts`.
 */
import { stepNumber, type AlertKind, type Side, type Step } from "./vocab.ts";

/** «Una persona approva» in una frase: che cosa fa l'agente a ogni gradino (la riga dello stato, le finestre, le e-mail). */
export const STEP_TEXT: Readonly<Record<Step, { name: string; does: string; short: string }>> = Object.freeze({
  "0_ombra": { name: "In ombra", does: "lavora sul lavoro vero, ma nessuno vede le sue uscite: si confrontano con quello che fanno le persone", short: "in ombra" },
  "1_propone": { name: "Propone", does: "prepara una proposta; la persona decide e fa", short: "propone" },
  "2_approva_una_persona": { name: "Una persona approva", does: "prepara l'azione; parte solo con l'ok di una persona, in un tocco", short: "una persona approva" },
  "3_da_solo_con_soglia": { name: "Da solo, entro i limiti", does: "fa da solo il lavoro dentro i limiti del caso; il resto passa a una persona", short: "da solo, entro i limiti" },
  "4_da_solo": { name: "Da solo", does: "fa da solo tutto, tranne le regole «decide una persona»", short: "da solo" },
});

/** Il nome degli allarmi, come li dice la pagina («Errori in aumento»). */
export const ALERT_TEXT: Readonly<Record<AlertKind, string>> = Object.freeze({
  errori: "Errori in aumento",
  silenzio: "L'agente non dà segni",
  poco_lavoro: "Meno lavoro del solito",
  giudice_critico: "Un giudice critico boccia",
  dopo_rilascio: "Dopo il rilascio",
  accordo: "Accordo sotto la soglia",
  giudice: "Un giudice trova più errori",
  costo: "Costa più del previsto",
  lentezza: "Più lento del solito",
  riserva: "Usa spesso la riserva",
});

/** Da quale lato, nello storico e nella riga dello stato. */
export const SIDE_TEXT: Readonly<Record<Side, string>> = Object.freeze({ team: "dal team", cliente: "dal cliente", unbundle: "da Unbundle" });

const pct = (n: number) => `${new Intl.NumberFormat("it-IT", { maximumFractionDigits: n < 0.1 && n > 0 ? 1 : 0 }).format(n * 100)} %`;
const intIt = (n: number) => new Intl.NumberFormat("it-IT", { useGrouping: "always", maximumFractionDigits: 0 }).format(n);
const usd = (n: number) => `${new Intl.NumberFormat("it-IT", { maximumFractionDigits: n < 0.01 ? 4 : n < 1 ? 3 : 2, minimumFractionDigits: n < 1 ? 3 : 2 }).format(n)} USD`;

/** I formati dei numeri, per la pagina, la CLI e le prove. */
export const FORMAT = Object.freeze({ pct, int: intIt, usd });

export const EXERCISE_TEXT = Object.freeze({
  id: "esercizio",
  title: "Esercizio",
  description: "Come lavora l'agente sul lavoro vero. Si aggiorna da solo.",
  empty: "Ancora nessuna esecuzione: l'agente le manda da solo quando lavora, con la chiave del caso.",
  unavailable: "Non ancora disponibile: riprova tra qualche minuto.",
  // La riga dello stato.
  on: (step: Step, alerts: number) =>
    `Acceso · gradino ${stepNumber(step)} di 4: ${STEP_TEXT[step].short} · ${alerts === 0 ? "nessun allarme" : alerts === 1 ? "1 allarme" : `${alerts} allarmi`}`,
  stopped: (when: string, side: Side, note: string | null) => `Fermo dal ${when}, fermato ${SIDE_TEXT[side]}${note ? `: «${note}»` : ""}`,
  stoppedSuspended: (when: string) => `Fermo dal ${when}, da Unbundle: lo use case è sospeso`,
  stoppedClosed: "Fermo: lo use case è chiuso",
  requested: (step: Step, on: string) => `Il gradino ${stepNumber(step)} aspetta l'ok dell'AI Board, chiesto il ${on}.`,
  notReading: (minutes: number, fallback: Step | null) =>
    `L'agente non legge lo stato da ${minutes} minuti${fallback ? `: lavora al gradino di riserva (${stepNumber(fallback)}).` : "."}`,
  // (Revisione) L'agente non ha mai letto lo stato (il modello 1.6.0 non lo legge): quello che si decide qui resta registrato,
  // ma l'agente non lo vede. Nessuna promessa di tempi finché non c'è una lettura.
  notReadYet: "L'agente non legge ancora lo stato: «Ferma» e i gradini restano registrati qui, ma l'agente non li vede.",
  stopToday:
    "Per fermarlo adesso: l'interruttore dell'agente (l'indirizzo di AGENT_FACTORY_INTERRUTTORE_URL risponde {\"acceso\": false}: vale in 30 secondi), oppure AGENT_FACTORY_SPENTO=1 nelle variabili del progetto Vercel dell'agente, con un deploy nuovo.",
  stopTodayClient: "Per fermarlo adesso, chiedi al team del caso: lo spegne con l'interruttore dell'agente.",
  historyUnread: "registrato; l'agente non lo legge ancora",
  // (Revisione del modello 1.9.0) Le sintesi senza `gradino` di un agente che lo dovrebbe mandare: non si leggono come «in ombra».
  stepMissing: (n: number) =>
    `${n === 1 ? "Una sintesi degli ultimi 7 giorni non dice" : `${intIt(n)} sintesi degli ultimi 7 giorni non dicono`} il gradino: con il modello 1.9 ogni sintesi lo manda. Finché manca, Unbundle non sa a che gradino ha lavorato l'agente: controlla la telemetria dell'agente.`,
  // (Revisione) All'AI Board le misure fotografate alla richiesta, quelle che l'agente aveva mandato.
  requestMeasures: (on: string, kind: "ombra" | "senza_correzioni" | "giudici", now: number | null, ratio: number | null, weeks: number | null, total: number | null) => {
    const measure = kind === "ombra" ? "uguale alle persone" : kind === "giudici" ? "giudici sul lavoro fatto da solo" : "senza correzioni";
    const value = now === null ? "ancora pochi esiti per dirlo" : pct(now);
    const threshold = ratio === null ? "" : ` (soglia ${pct(ratio)}${weeks && weeks > 0 ? ` per ${weeks} ${weeks === 1 ? "settimana" : "settimane"}` : ""})`;
    const base = total === null ? "" : `, ${intIt(total)} esiti nel periodo`;
    return `Misure alla richiesta del ${on}, mandate dall'agente: ${measure} ${value}${threshold}${base}.`;
  },
  // (Revisione) L'allarme «Dopo il rilascio», a chi costruisce: come si torna al rilascio di prima.
  releaseBack: "Per tornare al rilascio di prima: «Promote» del deploy di prima nel progetto Vercel dell'agente, un passo; poi la correzione con una PR.",
  // Il ritorno da solo al gradino 2 per un allarme critico che il controllo non ha letto lui (arrivato insieme).
  fallbackNote: "Un allarme critico aperto.",
  // La nota dello storico quando Unbundle ferma l'agente (la dashboard: «use case»; l'e-mail ha il suo testo).
  suspendedNote: "Lo use case è sospeso.",
  closedNote: "Lo use case è chiuso.",
  // I quattro numeri.
  numbers: { runs: "Esecuzioni", clean: "Senza correzioni", solo: "Fatte da solo", toPerson: "A una persona", cost: "Costo per esecuzione", window: "Ultimi 7 giorni.", none: "—" },
  fewOutcomes: "Senza correzioni si dice da 20 esiti in su: misura l'agente, non chi lo usa.",
  // Gli allarmi.
  alertLine: (name: string, value: string, since: string) => `${name} · ${value} · da ${since}`,
  alertClose: "Chiudi",
  alertsHeading: "Allarmi",
  critical: "critico",
  toWatch: "da guardare",
  // I gradini.
  stepsTitle: "Gradini di autonomia",
  stepsNow: (step: Step) => `Adesso: gradino ${stepNumber(step)}, «${STEP_TEXT[step].name}».`,
  stepsNext: (to: Step, kind: "ombra" | "senza_correzioni" | "giudici", ratio: number, weeks: number, now: number | null, weeksAbove: number) => {
    const measure = kind === "ombra" ? "uguale alle persone" : kind === "giudici" ? "giudici sul lavoro fatto da solo" : "senza correzioni";
    const span = weeks > 0 ? ` per ${weeks} ${weeks === 1 ? "settimana" : "settimane"}` : "";
    const current = now === null ? "" : ` (adesso ${pct(now)}${weeks > 0 && weeksAbove > 0 ? `, da ${weeksAbove} ${weeksAbove === 1 ? "settimana" : "settimane"}` : ""})`;
    return `Per il gradino ${stepNumber(to)}: ${measure} almeno ${pct(ratio)}${span}${current}.`;
  },
  stepsTop: "È al gradino più alto.",
  stepsAlways: "Sempre: le regole «decide una persona» passano a una persona, a ogni gradino.",
  stepsMissingCalm: "Prima, nessun allarme critico per qualche settimana.",
  stepsMissingJudges: "Prima, i giudici del caso tarati.",
  stepsMinimum: (n: number) => `Servono almeno ${intIt(n)} esiti nel periodo.`,
  // I giudici.
  judgesTitle: "Giudici",
  judgeLine: (question: string, rate: number | null, judged: number, state: string) =>
    `${question} · ${rate === null ? "nessun giudizio" : `${pct(rate)} su ${intIt(judged)}`} · ${state}`,
  judgeState: { nuovo: "nuovo", tarato: "tarato", da_tarare: "da tarare" } as const,
  judgesSpend: (spent: number, cap: number | null) => (cap === null ? `Giudici questo mese: ${usd(spent)}.` : `Giudici questo mese: ${usd(spent)} su un tetto di ${usd(cap)}.`),
  judgesOff: "I giudici sono spenti: si accendono con l'ok del titolare al tetto del caso.",
  judgesCapped: "Il tetto del mese è raggiunto: i giudici sono spenti fino al mese prossimo.",
  judgesNone: "Nessun giudice nelle impostazioni del caso.",
  // La prova al 10 %.
  trialLine: (role: string, model: string, runs: number, kind: "senza_correzioni" | "da_solo", trialQ: number | null, baseQ: number | null, cost: number | null) =>
    `Prova al 10 % per «${role}»: ${model} · ${intIt(runs)} esecuzioni · ${kind === "da_solo" ? "fatte da solo" : "senza correzioni"} ${trialQ === null ? "—" : pct(trialQ)}${baseQ === null ? "" : ` (oggi ${pct(baseQ)})`}${cost === null ? "" : ` · costo ${cost < 0 ? "−" : "+"}${pct(Math.abs(cost))}`}`,
  trialRunning: (left: number) => `Servono ancora ${intIt(left)} esecuzioni per braccio per dirlo.`,
  trialGood: "Conviene: porta il 100 % con la PR di una riga",
  trialBad: "Non conviene: togli la prova",
  trialLineCode: (role: string, model: string) => `modelli.${role}.modello: ${model}`,
  // Lo storico.
  historyTitle: "Storico",
  historyNone: "Ancora niente.",
  history: {
    fermato: "Fermato",
    riacceso: "Riacceso",
    chiesto: "Gradino chiesto",
    approvato: "Gradino approvato",
    modifica: "Modifica chiesta",
    sceso: "Sceso di gradino",
    sceso_da_solo: "Riportato al gradino 2",
    allarme_chiuso: "Allarme chiuso a mano",
    giudici: "Giudici",
  } as const,
  // Le azioni.
  restart: "Riaccendi l'agente",
  approve: (step: Step) => `Approva il gradino ${stepNumber(step)}`,
  recordOk: "Registra l'ok dell'AI Board",
  ask: (step: Step) => `Chiedi il gradino ${stepNumber(step)}`,
  review: (n: number) => (n === 1 ? "Rivedi 1 giudizio" : `Rivedi ${n} giudizi`),
  stop: "Ferma l'agente",
  stepDown: "Torna a un gradino più basso",
  askChange: "Chiedi una modifica",
  judgesOn: "Accendi i giudici",
  judgesOffAction: "Spegni i giudici",
  moreActions: "Altre azioni sull'agente",
  failed: "Non è stato possibile: riprova tra poco.",
  trialTitle: "Prova al 10 %",
  // Le finestre di conferma.
  dialogs: {
    stopTitle: "Fermare l'agente?",
    stopBody: "Smette di agire entro un minuto. Quello che arriva passa a una persona finché non si riaccende. Lo sanno il team e l'AI Board.",
    stopBodyUnread: "Il fermo resta registrato e lo sanno il team e l'AI Board, ma l'agente non legge ancora lo stato: da qui non si ferma.",
    why: "Perché",
    whyOneLine: "Perché, in una riga",
    stopButton: "Ferma l'agente",
    restartTitle: "Riaccendere l'agente?",
    restartBody: (step: Step) => `Riparte dal gradino ${stepNumber(step)}. Lo sanno il team e l'AI Board.`,
    restartBodyUnread: "La riaccensione resta registrata e lo sanno il team e l'AI Board, ma l'agente non legge ancora lo stato: per lui non cambia niente.",
    restartClient: "L'ha fermato il cliente: serve l'ok dell'AI Board. Scrivi chi l'ha dato e quando.",
    restartOkLabel: "L'ok dell'AI Board: chi e quando",
    restartButton: "Riaccendi",
    askTitle: (step: Step) => `Chiedere il gradino ${stepNumber(step)}?`,
    askBody: (current: Step) => `L'AI Board vede le misure e decide. Fino all'ok l'agente resta al gradino ${stepNumber(current)}.`,
    askButton: "Chiedi all'AI Board",
    approveTitle: (step: Step) => `Approvare il gradino ${stepNumber(step)}?`,
    approveBody: (step: Step, limits: string | null) =>
      `Da quando approvi, l'agente ${step === "3_da_solo_con_soglia" && limits ? `fa da solo ${limits}; il resto passa a una persona` : STEP_TEXT[step].does}. Si torna indietro in un tocco. Le misure le manda l'agente stesso, dalle sue esecuzioni.`,
    approveUnread: "Il gradino resta registrato, ma l'agente non legge ancora lo stato: lavora come prima.",
    approveNoteLabel: "L'ok dell'AI Board: chi e quando",
    changeTitle: (step: Step) => `Che cosa serve prima del gradino ${stepNumber(step)}?`,
    changeButton: "Manda",
    downTitle: (step: Step) => `Tornare al gradino ${stepNumber(step)}?`,
    downBody: "Vale subito. Lo sanno il team e l'AI Board.",
    downBodyUnread: "Resta registrato e lo sanno il team e l'AI Board, ma l'agente non legge ancora lo stato: lavora come prima.",
    downButton: (step: Step) => `Torna al gradino ${stepNumber(step)}`,
    downPick: "Il gradino",
    closeTitle: "Chiudere l'allarme?",
    closeBody: "Scrivi perché: resta nello storico.",
    closeButton: "Chiudi l'allarme",
    reviewTitle: "Il giudice ha ragione?",
    reviewLine: (run: string, passed: boolean, criterion: string | null) => `Esecuzione ${run.slice(0, 4)} · il giudice dice: ${passed ? "passa" : "non passa"}${criterion ? ` (${criterion.replace(/_/g, " ")})` : ""}`,
    reviewTrace: "Apri la traccia ↗",
    reviewTraceHost: (host: string) => `(${host})`,
    reviewRight: "Ha ragione",
    reviewWrong: "Ha torto",
    reviewDone: "Fatto: grazie.",
    judgesTitle: "Accendere i giudici?",
    judgesBody: "Le chiamate dei giudici sono vere e costano: partono solo con l'ok del titolare al tetto del mese del caso.",
    judgesCap: "Il tetto del mese, in USD",
    judgesSample: "La parte delle esecuzioni da giudicare (per esempio 0,05)",
    judgesNote: "L'ok del titolare al tetto: chi e quando",
    judgesButton: "Accendi i giudici",
    judgesOffTitle: "Spegnere i giudici?",
    judgesOffBody: "L'agente smette di chiamarli entro 30 secondi.",
    judgesOffBodyUnread: "Resta registrato: l'agente non legge ancora lo stato.",
    judgesOffButton: "Spegni i giudici",
    cancel: "Annulla",
    done: "Fatto.",
  },
  criticalOpen: "C'è un allarme critico aperto: prima si chiude, poi si sale.",
  // La sezione dei gradini aperta: i cinque gradini con i loro nomi.
  stepRow: (step: Step) => `${stepNumber(step)} · ${STEP_TEXT[step].name}: ${STEP_TEXT[step].does}.`,
  stepCurrent: "adesso",
  // Il G2 (WP0): dalla «Qualità» del progetto, al responsabile.
  g2: {
    label: "Porta in «Prova sul passato»",
    title: "Portare il caso in «Prova sul passato»?",
    body: "Le evals di main al livello completo, dalla CI verificata da main e con i modelli veri, rispettano le soglie: il G2 si approva e il caso passa alla prova sui dati veri.",
  },
  historyLine: (what: string, side: string, note: string | null) => `${what} ${side}${note ? `: «${note}»` : ""}`,
  historyStep: (from: Step | null, to: Step | null) => (from && to ? ` (da ${stepNumber(from)} a ${stepNumber(to)})` : to ? ` (gradino ${stepNumber(to)})` : ""),
  stepsSummary: (step: Step) => `gradino ${stepNumber(step)}, «${STEP_TEXT[step].name}»`,
  // La ricetta nel progetto (§3.2): chiave, versione, nome e la copia dei passi.
  recipeTitle: "Ricetta",
  recipeLine: (name: string, version: number) => `${name} · v${version}`,
  recipeFixed: "fisso: l'agente non lo salta",
});

/** Gli avvisi brevi a cose fatte delle azioni della pagina. Con l'agente che non legge ancora lo stato: «registrato». */
export const EXERCISE_DONE_TEXT = Object.freeze({
  stopped: "Agente fermo: smette di agire entro un minuto.",
  stoppedUnread: "Fermo registrato: l'agente non legge ancora lo stato.",
  restarted: "Agente riacceso.",
  restartedUnread: "Riaccensione registrata: l'agente non legge ancora lo stato.",
  stepChanged: "Gradino cambiato: vale subito.",
  stepChangedUnread: "Gradino registrato: l'agente non legge ancora lo stato.",
  requested: "Gradino chiesto all'AI Board.",
  approved: "Gradino approvato.",
  approvedRodaggio: "Gradino approvato: il caso passa «In rodaggio».",
  approvedRodaggioUnread: "Gradino approvato e registrato: il caso passa «In rodaggio»; l'agente non legge ancora lo stato.",
  approvedUnread: "Gradino approvato e registrato: l'agente non legge ancora lo stato.",
  changeSent: "Richiesta mandata al responsabile.",
  alertClosed: "Allarme chiuso.",
  judgesOn: "Giudici accesi.",
  judgesOff: "Giudici spenti.",
  g2: "G2 approvato: il caso passa «Prova sul passato».",
  unavailable: "Non ancora disponibile: riprova tra qualche minuto.",
  noUseCase: "La realizzazione non è collegata a uno use case.",
});

/** I rifiuti delle azioni dell'esercizio: il codice per la CLI e le prove, il messaggio da mostrare. */
export const EXERCISE_REFUSALS = Object.freeze({
  permesso_negato: "Non hai i permessi per questa azione sull'esercizio del caso.",
  esterno: "Chiedere, approvare e riaccendere restano di Lateral Space e del cliente.",
  nota_obbligatoria: "Scrivi perché: resta nello storico.",
  ok_obbligatorio: "Scrivi chi ha dato l'ok dell'AI Board e quando (almeno 10 caratteri).",
  gia_fermo: "L'agente è già fermo.",
  gia_acceso: "L'agente è già acceso.",
  fermo: "L'agente è fermo: prima si riaccende.",
  un_gradino_alla_volta: "Si sale di un gradino alla volta, e un gradino chiesto alla volta.",
  gradino_non_valido: "Questo gradino non c'è, o non è quello giusto adesso.",
  nessuna_richiesta: "Non c'è un gradino chiesto: ricarica la pagina.",
  allarme_critico: "C'è un allarme critico aperto: prima si chiude, poi si sale.",
  prima_il_collaudo: "Si sale oltre il gradino 0 dal collaudo in poi: prima la prova sul passato e il collaudo.",
  cowork: "Con Claude Cowork l'agente lavora solo fino al gradino 2: lo lancia sempre una persona.",
  caso_chiuso: "Lo use case è chiuso: l'esercizio si legge soltanto.",
  caso_sospeso: "Lo use case è sospeso: prima si riprende.",
  conflitto: "Lo stato è appena cambiato: ricarica la pagina e riprova.",
  non_trovato: "Non trovato: ricarica la pagina.",
  gia_rivisto: "Questo giudizio è già stato rivisto.",
  tetto_non_valido: "Il tetto è un numero da 1 a 10.000 USD.",
  campione_non_valido: "La parte delle esecuzioni è un numero da 0,01 a 1.",
  non_disponibile: "Non ancora disponibile: riprova tra qualche minuto.",
  dati_non_validi: "Dati non validi.",
  solo_ci: "Le impostazioni dell'agente arrivano solo dalla CI di main, con la chiave della CI: unisci la modifica di agent.yaml su main.",
  nota_con_link: "Niente indirizzi web né e-mail nella nota: resta nello storico e va nelle e-mail.",
});
export type ExerciseRefusal = keyof typeof EXERCISE_REFUSALS;

/** I testi della chiave dell'agente, nella sezione «Esercizio» (a chi la gestisce i pulsanti, agli altri lo stato). */
export const AGENT_KEY_TEXT = Object.freeze({
  title: "Chiave dell'agente",
  notConnected: "Chiave dell'agente non collegata: le esecuzioni restano nelle tracce del caso.",
  neverUsed: (on: string) => `Chiave dell'agente creata il ${on}: le esecuzioni arrivano alla prima sintesi.`,
  used: (last: string, until: string) => `Chiave dell'agente · ultimo invio ${last} · scade il ${until}`,
  expiring: (on: string) => `La chiave dell'agente scade il ${on}.`,
  rotation: (until: string) => `Chiave nuova da mettere nel progetto dell'agente. La vecchia vale fino al primo invio con la nuova, al massimo fino al ${until}.`,
  expired: (on: string) => `La chiave dell'agente è scaduta il ${on}: le esecuzioni non arrivano più.`,
  blocked: (on: string) => `La chiave dell'agente è stata bloccata il ${on}: era dentro un indirizzo web.`,
  connect: "Collega l'agente",
  rotate: "Ruota la chiave",
  revoke: "Revoca la chiave",
  renew: "Crea una chiave nuova",
  connectTitle: (code: string) => `Collega l'agente di ${code}`,
  connectBody: "L'agente manderà qui le sintesi delle esecuzioni e leggerà il suo stato. Serve una chiave, da mettere nelle variabili del suo progetto Vercel.",
  create: "Crea la chiave",
  shownTitle: (code: string, rotated: boolean) => (rotated ? `La chiave nuova dell'agente di ${code}` : `La chiave dell'agente di ${code}`),
  shownOnce: "Copiala adesso: dopo non si vede più.",
  copy: "Copia",
  copied: "Copiata.",
  where: (url: string) => `Nel progetto Vercel dell'agente: Settings › Environment Variables, UNBUNDLE_RUNS_KEY con la chiave e UNBUNDLE_RUNS_URL con ${url}. Poi un deploy nuovo.`,
  whereRotated: "Mettila al posto della vecchia, con lo stesso nome, poi un deploy nuovo.",
  validity: (until: string) => `Vale fino al ${until}, solo per questo caso.`,
  done: "Fatto",
  rotateTitle: (code: string) => `Ruotare la chiave dell'agente di ${code}?`,
  rotateBody:
    "Nasce una chiave nuova, da mettere nel progetto dell'agente al posto della vecchia. La vecchia vale fino al primo invio con la nuova, al massimo 7 giorni: poi, senza la nuova, l'agente del modello 1.9 si ferma e uno di prima non manda più le esecuzioni.",
  rotateButton: "Ruota",
  revokeTitle: (code: string) => `Revocare la chiave dell'agente di ${code}?`,
  revokeBody: "La chiave smette di valere subito: l'agente del modello 1.9 si ferma finché non ne ha una nuova; uno di prima continua a lavorare, ma le esecuzioni non arrivano più qui.",
  revokeButton: "Revoca",
  moreActions: "Chiave dell'agente: altre azioni",
  failed: "Non è stato possibile: riprova tra poco.",
});

/** I testi dell'Agent Factory: la riga del caso, il prossimo passo, «Da fare per te», la coda. */
export const EXERCISE_FACTORY_TEXT = Object.freeze({
  rowStopped: "fermo",
  rowFact: (step: Step, clean: number | null, alerts: number, kind: "senza_correzioni" | "da_solo") =>
    [`gradino ${stepNumber(step)}`, clean === null ? null : `${kind === "da_solo" ? "fatte da solo" : "senza correzioni"} ${pct(clean)}`, alerts === 0 ? null : alerts === 1 ? "1 allarme" : `${alerts} allarmi`]
      .filter(Boolean)
      .join(" · "),
  rodaggio: "in rodaggio",
  nextAtWork: (step: Step) => `Al lavoro, gradino ${stepNumber(step)}`,
  nextStopped: (note: string | null) => (note ? `Fermo: «${note}»` : "Fermo"),
  nextCritical: "Un allarme critico: guardalo",
  nextReady: (step: Step) => `Pronto per il gradino ${stepNumber(step)}`,
  nextInUse: "Al gradino obiettivo da 14 giorni: si può portare «In uso»",
  todo: {
    allarme: (name: string, value: string) => `${name}: ${value}.`,
    pronto: (step: Step) => `Pronto per il gradino ${stepNumber(step)}: chiedilo all'AI Board.`,
    aspetta: (step: Step, days: number) =>
      `Il gradino ${stepNumber(step)} aspetta l'ok dell'AI Board da ${days} ${days === 1 ? "giorno" : "giorni"}: senti chi lo dà, o registra il suo ok con la nota.`,
    approva: (step: Step) => `Il gradino ${stepNumber(step)} aspetta il tuo ok.`,
    giudizi: (n: number) => `${n === 1 ? "1 giudizio" : `${n} giudizi`} da rivedere: bastano pochi minuti.`,
    prova: (model: string, good: boolean, cost: number | null) =>
      good
        ? `La prova al 10 % è finita: ${model} conviene${cost !== null && cost < 0 ? ` e costa il ${pct(Math.abs(cost))} in meno` : ""}: porta il 100 % con la PR di una riga.`
        : `La prova al 10 % è finita: ${model} non conviene: togli la prova.`,
    fermo: (days: number) => `L'agente è fermo da ${days} ${days === 1 ? "giorno" : "giorni"}: riaccendilo o lascia una nota.`,
    inUso: "Al gradino obiettivo da 14 giorni: si può portare «In uso».",
    chiave: {
      collega: "Collega l'agente: crea la sua chiave e mettila nel progetto Vercel dell'agente.",
      ruota: (on: string) => `Ruota la chiave dell'agente: scade il ${on}.`,
      rinnova: "La chiave dell'agente non vale più: creane una nuova e mettila nel progetto dell'agente.",
    },
  },
  todoButton: {
    allarme: "Guarda l'allarme",
    pronto: "Chiedi il gradino",
    aspetta: "Senti l'AI Board",
    approva: "Decidi il gradino",
    giudizi: "Rivedi i giudizi",
    prova: "Guarda la prova",
    fermo: "Riaccendi o lascia una nota",
    inUso: "Porta «In uso»",
    chiave: "Collega l'agente",
  },
  queueJudge: (code: string, question: string, agree: number, total: number) =>
    `${code} · Il giudice «${question}» è d'accordo con le persone ${agree} volte su ${total}: rivedi la rubrica.`,
});

/**
 * La card dello use case (§4.2 «Chi vede che cosa»): a chi vede lo use case nel workspace solo «Agente fermo», mentre è
 * fermo. Nient'altro: né il perché, né chi l'ha fermato, né i numeri.
 */
export const EXERCISE_CARD_TEXT = Object.freeze({
  stopped: "Agente fermo",
});

/** La riga del brief di `unbundle context` per un caso con l'agente al lavoro (§4.2 «Modello 1.N e CLI»). */
export function exerciseBriefLine(i: { active: boolean; step: Step; openAlerts: readonly AlertKind[] }): string {
  if (!i.active) return "In esercizio: fermo.";
  const n = i.openAlerts.length;
  const alerts = n === 0 ? "nessun allarme" : `${n === 1 ? "1 allarme aperto" : `${n} allarmi aperti`} (${[...new Set(i.openAlerts)].map((k) => k.replace(/_/g, " ")).join(", ")})`;
  return `In esercizio: gradino ${stepNumber(i.step)} · ${alerts}.`;
}
