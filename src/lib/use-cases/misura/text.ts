/**
 * B2 «Misura del mese»: i testi, come nella specifica (RILASCIO-8.3-SPEC.md §4.3 «Testi»). Scritti da B1 perché sono il
 * contratto con il referente; B2 li usa così, e se ne cambia uno lo dice nel contratto. Fuori dalla dashboard (pagina del
 * referente, e-mail) si dice «caso d'uso»; dentro (pannello, «Da fare per te») «use case». Mai un nome di persona oltre al
 * saluto del referente, mai un testo dell'agente.
 *
 * I segnaposti tra graffe (`{mese}`, `{n}`…) li riempie {@link fillMeasureText}. I numeri arrivano già scritti all'italiana
 * (`3.100`, `1.860`), le date `GG/MM`, i mesi in minuscolo (`marzo`) o con la maiuscola a inizio riga (`Marzo`).
 *
 * (B2) I testi segnati «B2» non sono nella specifica: le risposte già date, la misura chiusa, i mesi senza risposta o con
 * «Non so», la misura senza ore (un beneficio in euro), l'e-mail con il saluto della casa (rilascio 10, D6: «Buongiorno,», mai
 * il nome; la frase della specifica, `email.body`, resta qui come riferimento), la novità quando la misura entra in una
 * richiesta già aperta, la CLI («caso») e i rifiuti di «Chiedi di nuovo». (B6b) Il selettore del referente della misura
 * (`picker`), la riga e il pulsante del pannello senza referente, la voce `valore_referente` che porta a «Misura del mese».
 *
 * Modulo puro: nessun import.
 */

export const MEASURE_TEXT = Object.freeze({
  /** La pagina del referente (`/rispondi/`): il blocco della misura, uno per beneficio. */
  page: Object.freeze({
    title: "La misura di {mese}",
    worked: "A {mese} l'agente ha lavorato {n} {unita}.",
    before: "Prima ci volevano {minuti} minuti per {unita_una}: lo avevi confermato il {giorno}.",
    /** (B2) Senza la conferma della 5.1 i minuti di prima sono quelli della stima del team: la frase non dice «lo avevi confermato». */
    beforeTeam: "Prima ci volevano {minuti} minuti per {unita_una}.",
    now: "Adesso, per controllare quello che prepara l'agente, ce ne vogliono {minuti}.",
    nowAsk: "Adesso, quanti minuti servono per controllare quello che prepara l'agente?",
    hours: "Vuol dire circa {ore} ore in meno nel mese.",
    question: "Ti torna?",
    yes: "Sì",
    less: "Di meno",
    more: "Di più",
    dontKnow: "Non so",
    howMany: "Quante {unita}, più o meno?",
    minutesNow: "Quanti minuti per {unita_una}, adesso?",
    euro: "Quanto ha portato questo mese, in euro?",
    footer: "Le tue risposte servono solo a misurare questo caso d'uso.",
    /** (B2) L'unità quando la voce non la dice (o non si può mostrare): «A marzo l'agente ha lavorato 120 volte.». */
    unitFallback: "volte",
    unitOneFallback: "volta",
    /** (B2) Il pulsante dei numeri di «Di meno» o «Di più» e della cifra in euro. */
    send: "Invia",
    /** (B2) Le risposte già date: si possono cambiare finché il link vale. */
    answeredYes: "Hai risposto «Sì». Grazie!",
    answeredFix: "Hai corretto i numeri: {numeri}. Grazie!",
    answeredDontKnow: "Hai risposto «Non so». Grazie!",
    answeredEuro: "Hai risposto {euro} €. Grazie!",
    change: "Cambia la risposta",
    /** (B2) I numeri corretti, nella riga della risposta: «2.800 richieste» · «4 minuti per richiesta». */
    fixWork: "{n} {unita}",
    fixMinutes: "{minuti} minuti per {unita_una}",
    /** (B2) La misura non si può più cambiare (la richiesta è chiusa). */
    closed: "Questa misura è chiusa: non serve altro.",
    /** (B2) Un numero che la pagina non riesce a leggere. */
    number: "Scrivi un numero, per esempio 12 o 12,5.",
    /** (B2) Il grazie in testa alla pagina di una richiesta con la sola misura, a risposte date (al posto di «tutte le domande»). */
    done: "Hai risposto sulla misura del mese. Grazie!",
  }),
  /** L'e-mail `misura_del_mese` (il modello `richiesta` di oggi con il testo della misura), al referente. */
  email: Object.freeze({
    subject: "{azienda}: la misura di {mese} per il caso d'uso «{caso}»",
    body: "Ciao {nome}, a {mese} l'agente del caso d'uso «{caso}» ha lavorato {n} {unita}. Ti chiediamo di confermare quanto tempo ha fatto risparmiare: bastano due tocchi.",
    button: "Conferma la misura",
    /** La specifica. (B2) L'e-mail usa la riga della casa con il giorno vero (`linkLine`: «Il link è solo tuo e vale fino al …»). */
    link: "Il link vale 14 giorni.",
    /** (B2) Il modello della casa (rilascio 10, D6): «{Azienda}: la misura di marzo per «{Titolo}»», al massimo 55 caratteri. */
    subjectWhat: "la misura di {mese} per",
    greeting: "Buongiorno,",
    /**
     * (B2) Il corpo dopo il saluto: la frase della specifica senza il nome. Senza la definizione di caso d'uso delle altre
     * e-mail: il referente conosce già il caso (ne ha confermato l'impatto), e con le righe per chi ha già accesso a Unbundle
     * l'e-mail supererebbe le 60 parole del modello della casa.
     */
    lead: "A {mese} l'agente del caso d'uso «{caso}» ha lavorato {n} {unita}. Ti chiediamo di confermare quanto tempo ha fatto risparmiare: bastano due tocchi.",
    /** (B2) Per un beneficio in euro (nessun lavoro da dire). */
    leadEuro: "Ti chiediamo quanto ha portato a {mese} l'agente del caso d'uso «{caso}»: bastano due tocchi.",
    /** (B2) La misura entra in una richiesta già aperta: l'e-mail della novità, con lo stesso link. */
    news: "C'è la misura di {mese} da confermare per il caso d'uso «{caso}»: la trovi con lo stesso link.",
    /** (B6b) La misura entrata in una richiesta di domande prima della sua prima e-mail: la riga dopo le domande. */
    also: "C'è anche la misura di {mese} da confermare.",
  }),
  /** «Esercizio» › «Misura del mese», nel progetto dell'agente. */
  panel: Object.freeze({
    title: "Misura del mese",
    confirmed: "{Mese}: {ore} ore in meno, confermate il {giorno}",
    waiting: "{Mese}: aspetta la risposta",
    /** (B6) Un mese preparato e mai chiesto: nessun referente, o il giro del cron non l'ha ancora chiesto. Non «aspetta la risposta». */
    notAsked: "{Mese}: da chiedere",
    again: "Chiedi di nuovo",
    /** (B2) Un mese che conta senza ore (benefici in euro): gli euro solo a chi li vede, a parte. */
    confirmedNoHours: "{Mese}: misura confermata il {giorno}",
    /** (B2) La richiesta è scaduta o è stata revocata senza risposta, o il mese è passato senza un referente a cui chiederla. */
    unanswered: "{Mese}: senza risposta",
    /** (B2) Il referente ha risposto «Non so». */
    dontKnow: "{Mese}: il referente ha risposto «Non so»",
    /** (B2) Gli euro del mese, a chi vede gli euro dello use case. */
    value: "{euro} €",
    /** (B2) La descrizione della piega. */
    description: "Ogni mese il referente conferma il tempo risparmiato dall'agente: il valore misurato va nella scheda e nel «Programma».",
    /** (B2) Dopo «Chiedi di nuovo». */
    asked: "Chiesta di nuovo: il referente riceve il link.",
    /** (B6b) Lo use case non ha un referente della misura (dopo la realizzazione la scheda non lo sceglie più). */
    noReferent: "Nessun referente per la misura.",
    /** (B6b) Il pulsante bordato accanto: apre il selettore, la prima volta. */
    choose: "Indica il referente",
    /** (B6b) Dopo la prima richiesta o «Chiedi di nuovo» dal selettore. */
    askedTo: "Chiesta a {Nome}: riceve il link.",
  }),
  /**
   * (B6b) Il selettore di «Misura del mese»: lo stesso elenco di «Chiedi al referente» della scheda (i referenti, le persone
   * del workspace, anche chi segue solo un corso, «Una persona nuova»), con i suoi testi; qui solo quello che cambia.
   */
  picker: Object.freeze({
    titleFirst: "Indica il referente",
    titleAgain: "Chiedi di nuovo",
    heading: "Chi conferma la misura?",
    lead: "Riceve il link per confermare la misura di {mese}. Anche i mesi dopo vanno a questa persona.",
    send: "Chiedi a {Nome}",
    sendNobody: "Chiedi la misura",
    whoMissing: "Scegli chi conferma la misura.",
    loading: "Carico le persone…",
    failed: "Adesso non riesco a mostrare le persone: riprova tra poco.",
    cancel: "Annulla",
    close: "Chiudi",
  }),
  /** «Da fare per te» (`valore_misura`, `valore_referente`): la frase dopo il codice del caso. */
  todo: Object.freeze({
    noAnswer: "La misura di {mese} non ha risposta da 2 mesi: chiedila di nuovo, o cambia referente.",
    /** (B6b) Il referente della misura si sceglie in «Misura del mese» (la voce porta lì). */
    noReferent: "Nessun referente per la misura: indicalo in «Misura del mese».",
    /** (B2) I verbi brevi delle due voci (come i dati finti della 8.3b). */
    noAnswerButton: "Chiedi di nuovo la misura",
    noReferentButton: "Indica il referente",
  }),
  /** (B2) `unbundle misura` (`GET /api/cli/misura`): «caso», mai «caso d'uso» né «use case». */
  cli: Object.freeze({
    none: "{codice}: ancora nessuna misura del mese.",
    head: "{codice} · {mese}: {stato}",
    confirmed: "{ore} ore in meno, confermate il {giorno}",
    confirmedNoHours: "misura confermata il {giorno}",
    waiting: "aspetta la risposta",
    /** (B6) Un mese preparato e mai chiesto. */
    notAsked: "da chiedere",
    unanswered: "senza risposta",
    dontKnow: "il referente ha risposto «Non so»",
    benefit: "  {beneficio} · {stato}{dettaglio}",
    status: Object.freeze({ proposta: "proposta", confermata: "confermata", corretta: "corretta", non_so: "«Non so»", senza_risposta: "senza risposta" }),
  }),
  /** (B2) I rifiuti di «Chiedi di nuovo» (nella dashboard: «use case»). */
  refusals: Object.freeze({
    non_disponibile: "Non ancora disponibile: riprova tra qualche minuto.",
    permesso_mancante: "Solo chi può chiedere al referente su questo use case può chiedere la misura.",
    niente_da_chiedere: "Questo mese non ha una misura da chiedere di nuovo.",
    nessun_referente: "Nessun referente per la misura: scegline uno.",
    referente_non_valido: "Questo referente non si può scegliere: scegline un altro.",
    /** (B6b) La misura si conferma solo dal link dell'e-mail, che va al referente: mai a chi la chiede. */
    referente_sei_tu: "Non puoi chiedere la misura a te: il referente la conferma dal link dell'e-mail. Scegli un'altra persona.",
    funzione_spenta: "«Chiedi al referente» non è attivo per questo workspace.",
    /** (B6b) Nel frattempo è nata un'altra richiesta per la stessa persona su questo use case (una corsa). */
    richiesta_aperta: "Nel frattempo è partita un'altra richiesta per questa persona: riprova.",
  }),
});

/** Riempie i segnaposti `{nome}` di un testo; un segnaposto senza valore resta com'è (lo vede la prova, mai il referente). */
export function fillMeasureText(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([A-Za-z_]+)\}/g, (whole, key: string) => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : whole));
}
