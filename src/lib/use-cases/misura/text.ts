/**
 * B2 «Misura del mese»: i testi, come nella specifica (RILASCIO-8.3-SPEC.md §4.3 «Testi»). Scritti da B1 perché sono il
 * contratto con il referente; B2 li usa così, e se ne cambia uno lo dice nel contratto. Fuori dalla dashboard (pagina del
 * referente, e-mail) si dice «caso d'uso»; dentro (pannello, «Da fare per te») «use case». Mai un nome di persona oltre al
 * saluto del referente, mai un testo dell'agente.
 *
 * I segnaposti tra graffe (`{mese}`, `{n}`…) li riempie {@link fillMeasureText}. I numeri arrivano già scritti all'italiana
 * (`3.100`, `1.860`), le date `GG/MM`, i mesi in minuscolo (`marzo`) o con la maiuscola a inizio riga (`Marzo`).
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
  }),
  /** L'e-mail `misura_del_mese` (il modello `richiesta` di oggi con il testo della misura), al referente. */
  email: Object.freeze({
    subject: "{azienda}: la misura di {mese} per il caso d'uso «{caso}»",
    body: "Ciao {nome}, a {mese} l'agente del caso d'uso «{caso}» ha lavorato {n} {unita}. Ti chiediamo di confermare quanto tempo ha fatto risparmiare: bastano due tocchi.",
    button: "Conferma la misura",
    link: "Il link vale 14 giorni.",
  }),
  /** «Esercizio» › «Misura del mese», nel progetto dell'agente. */
  panel: Object.freeze({
    title: "Misura del mese",
    confirmed: "{Mese}: {ore} ore in meno, confermate il {giorno}",
    waiting: "{Mese}: aspetta la risposta",
    again: "Chiedi di nuovo",
  }),
  /** «Da fare per te» (`valore_misura`, `valore_referente`): la frase dopo il codice del caso. */
  todo: Object.freeze({
    noAnswer: "La misura di {mese} non ha risposta da 2 mesi: chiedila di nuovo, o a un altro referente.",
    noReferent: "Nessun referente per la misura: indicalo dalla scheda.",
  }),
});

/** Riempie i segnaposti `{nome}` di un testo; un segnaposto senza valore resta com'è (lo vede la prova, mai il referente). */
export function fillMeasureText(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([A-Za-z_]+)\}/g, (whole, key: string) => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : whole));
}
