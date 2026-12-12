/**
 * I testi della dashboard AI Readiness e della pagina «Domande» (rilascio 10, ondata 7b, docs/ui-10/PROPOSTA-10.md §3.9,
 * §4; audit «Fuori» §5.1-5.4, §7.5). Le parole della dashboard: «rilevazione» per chi la gestisce, «questionario» per
 * chi risponde, «use case» (mai «caso d'uso»), «AI Readiness» come nome della vista. Niente codici, chiavi o inglese a
 * schermo; genere neutro; la privacy si dice una volta, con calma, in «Impostazioni».
 *
 * Modulo puro, senza import: lo leggono i componenti del server e del client e i test (`node --test`).
 */

const NUMBER = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 0, useGrouping: "always" });
const SCORE = new Intl.NumberFormat("it-IT", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Un intero in italiano («1.200»). */
export function formatCount(n: number): string {
  return NUMBER.format(Math.max(0, Math.trunc(n)));
}

/** Un punteggio da 0 a 5 con una cifra decimale e la virgola («3,1»); null se manca. */
export function formatScore(score: number | null | undefined): string | null {
  return typeof score === "number" && Number.isFinite(score) ? SCORE.format(score) : null;
}

const answers = (n: number) => (n === 1 ? "1 risposta" : `${formatCount(n)} risposte`);
/** Nel PDF, un gruppo sotto la soglia (un team, una domanda a scelta): quante risposte su quante servono. */
const pdfBelow = (answers: number, threshold: number) => `dati insufficienti (${answers}/${threshold})`;

export const READINESS_TEXT = Object.freeze({
  pageTitle: "AI Readiness",
  /** Il menu sul titolo: le rilevazioni del workspace e «Nuova rilevazione». */
  switcher: Object.freeze({
    label: (name: string) => `Rilevazione «${name}»: cambia rilevazione`,
    newOne: "Nuova rilevazione",
  }),
  status: Object.freeze({
    draft: "Bozza",
    open: "Aperta",
    closed: "Chiusa",
    archived: "Archiviata",
  }),
  /** La riga sotto il titolo: «46 risposte su 120 attese · bastano 5 per i risultati». */
  summary: Object.freeze({
    none: "Ancora nessuna risposta",
    answers,
    ofExpected: (n: number, expected: number) => `${answers(n)} su ${formatCount(expected)} attese`,
    threshold: (t: number) => (t === 1 ? "basta 1 per i risultati" : `bastano ${formatCount(t)} per i risultati`),
    /** Con la raccolta aperta la pagina si aggiorna da sola ogni 30 secondi: l'ora dell'ultimo aggiornamento. */
    updated: (time: string) => `aggiornato alle ${time}`,
  }),
  deleted: "Rilevazione eliminata, con inviti, risposte e punteggi.",
  /** (0044) Il link di un'email per una rilevazione che non c'è (più), o non è di questo workspace: lo stesso per tutti. */
  gone: "Questa rilevazione non c'è più.",
  /** Il prossimo passo, stato per stato (§3.9): il verbo del pulsante e il perché nel «?». */
  step: Object.freeze({
    open: "Apri la raccolta",
    openWhy: "Finché la rilevazione è in bozza nessuno può rispondere.",
    createLink: "Crea il link per tutti",
    createLinkWhy: "Un link solo, da mandare in chat o nell'intranet: ognuno sceglie la sua area e risponde.",
    copyLink: "Copia il link per tutti",
    copyLinkWhy: "Più persone rispondono, più i risultati sono affidabili.",
    synthesis: "Genera la sintesi",
    synthesisWhy: "Le risposte bastano: la sintesi riassume punti forti, rischi e tappe. Ogni punto lo rivede una persona.",
    review: (n: number) => `Rivedi ${n === 1 ? "1 insight" : `${formatCount(n)} insight`}`,
    reviewWhy: "La sintesi nasce in bozza: approva o scarta ogni punto prima di condividerla.",
    report: "Scarica il report",
    reportWhy: "Il report in PDF, con i risultati e la sintesi.",
    /** Le parole dello stato quando il passo non tocca a chi guarda. */
    statusDraft: "Raccolta in bozza",
    statusOpen: "Raccolta aperta",
    statusSynthesis: "Sintesi da generare",
    statusReview: "Insight da rivedere",
    statusClosed: "Raccolta chiusa",
    turnManager: "Tocca a chi gestisce la rilevazione",
    turnReviewer: "Tocca a chi valuta gli use case",
    pending: "Un momento…",
    failed: "Non è andata: riprova.",
  }),
  /** Il «⋯» della testata. */
  menu: Object.freeze({
    label: "Altre azioni della rilevazione",
    questions: "Domande",
    report: "Scarica il report (PDF)",
    data: "Scarica i dati (Excel)",
    close: "Chiudi la raccolta",
    reopen: "Riapri la raccolta",
    recompute: "Ricalcola i punteggi",
    remove: "Elimina la rilevazione",
  }),
  /** Gli esiti delle azioni, in un avviso breve. */
  done: Object.freeze({
    recomputed: "Punteggi ricalcolati.",
    synthesis: (n: number) => (n === 1 ? "Sintesi pronta: 1 punto da rivedere." : `Sintesi pronta: ${formatCount(n)} punti da rivedere.`),
    copied: "Link copiato.",
  }),
  /** La finestra del link per tutti, dopo «Crea» o «Copia». */
  linkDialog: Object.freeze({
    title: "Il link per tutti",
    body: "Mandalo in chat, per email o nell'intranet: chi lo apre sceglie la sua area e risponde. Le risposte restano anonime se la rilevazione lo è.",
    field: "Link per tutti",
    copy: "Copia il link",
    copied: "Copiato",
    close: "Chiudi",
  }),
  tabs: Object.freeze({
    label: "Sezioni della rilevazione",
    risultati: "Risultati",
    raccolta: "Raccolta",
    insight: "Insight",
    impostazioni: "Impostazioni",
  }),
  results: Object.freeze({
    empty: "Ancora nessuna risposta: i risultati compaiono con la prima.",
    indexLabel: "Indice di prontezza",
    indexValue: (score: string) => `${score} su 5`,
    indexNote: (maturity: string | null, weakest: string | null) =>
      [maturity, weakest ? `più debole: ${weakest}` : null].filter(Boolean).join(" · "),
    radarLabel: "Punteggio per sezione, da 0 a 5",
    belowThreshold: (t: number) => `Il profilo usa le risposte arrivate finora: le aree e il confronto si vedono da ${formatCount(t)} risposte.`,
    strengths: "Punti di forza",
    attention: "Punti di attenzione",
    missingInternal: (areas: string) => `Mancano le schede dei referenti per ${areas}.`,
    missingInternalWhy: "Il questionario per tutti non chiede di sistemi, dati e processi interni: lo dice la scheda per i referenti.",
    inviteReferent: "Invita un referente",
    byArea: "Per sezione",
    byAreaSummary: (n: number) => (n === 1 ? "1 sezione" : `${formatCount(n)} sezioni`),
    byTeam: "Per area",
    byTeamSummary: (n: number) => (n === 1 ? "1 area" : `${formatCount(n)} aree`),
    /** (Aree predefinite) Le risposte fuori dalla lettura per area: solo i conteggi. */
    outsideAreas: (transversal: number, unmatched: number) =>
      `Fuori dalle aree: ${transversal === 1 ? "1 trasversale" : `${formatCount(transversal)} trasversali`}, ${formatCount(unmatched)} da abbinare. Restano nei risultati generali.`,
    teamAnswers: answers,
    teamBelow: (t: number) => `servono ${formatCount(t)} risposte`,
    /** (Aree predefinite, CA-13) Un'area sotto la soglia: nessun punteggio. */
    areaBelow: (t: number) => `sotto soglia: servono ${formatCount(t)} risposte`,
    teamWeakest: (area: string) => `più debole: ${area}`,
    /** (RB-1, P3) Le domande a scelta aggiunte: i conteggi per opzione solo dalla soglia, mai i testi di «Altro». */
    choices: "Domande a scelta",
    choicesSummary: (n: number) => (n === 1 ? "1 domanda" : `${formatCount(n)} domande`),
    choiceSingle: "Scelta singola",
    choiceMultiple: "Scelta multipla, più risposte per persona",
    choiceOther: "Altro",
    choiceCount: (count: number, percent: number) => `${formatCount(count)} · ${percent} %`,
    /** Sotto la soglia, dopo quante risposte ci sono: nessun conteggio per opzione. */
    choiceBelow: (t: number) => (t === 1 ? "sotto soglia: serve 1 risposta" : `sotto soglia: servono ${formatCount(t)} risposte`),
  }),
  collection: Object.freeze({
    linkTitle: "Link per tutti",
    linkActive: "Attivo",
    linkNone: "Non ancora creato",
    linkClosedNote: "Con la raccolta chiusa il link non accetta risposte.",
    linkDraftNote: "Il link funziona quando apri la raccolta.",
    linkScopeAll: "Domande: tutte le sezioni",
    linkScopeSome: (n: number, total: number) => `Domande: ${formatCount(n)} ${n === 1 ? "sezione" : "sezioni"} su ${formatCount(total)}`,
    copy: "Copia il link",
    create: "Crea il link per tutti",
    areasFold: "Domande da mostrare",
    areasHint: "Solo le sezioni del questionario per tutti. Chi ha già cominciato tiene le sue domande.",
    areasNone: "Scegli almeno una sezione.",
    selectAll: "Tutte",
    selectNone: "Nessuna",
    regenerate: "Crea un link nuovo",
    invite: "Invita una persona",
    people: (n: number) => `Persone (${formatCount(n)})`,
    proposals: (n: number) => `Use case proposti (${formatCount(n)})`,
    showAll: (n: number) => `Mostra tutti (${formatCount(n)})`,
    showLess: "Mostra meno",
    personFromLink: "Dal link per tutti",
    areaMissing: "area non indicata",
    /** (Aree predefinite, RF-5) Sempre, anche con le aree spente: l'area di un invito già creato si cambia dalla riga. */
    changeAreaTitle: (who: string) => `Cambia l'area di ${who}`,
    changeAreaHint: "Vale anche per le risposte già inviate: i risultati per area si aggiornano da soli.",
    changeAreaLabel: "Area o team",
    changeAreaSave: "Salva l'area",
    changeAreaSaving: "Salvo…",
    /** (Decisione del titolare) Un'area in cui spostare chi ha risposto renderebbe riconoscibile il suo punteggio. */
    changeAreaBlockedOption: (name: string) => `${name} (non ora)`,
    transversal: "Trasversale",
    unmatched: (label: string) => `da abbinare: ${label}`,
    priority: (value: string) => `priorità ${value.toLowerCase()}`,
    linked: "Tra gli use case",
    toReview: "Da valutare",
    promote: "Aggiungi agli use case",
    promoting: "Aggiungo…",
    openUseCase: "Apri lo use case",
  }),
  invite: Object.freeze({
    title: "Invita una persona",
    description: "Un link personale, da mandare a una persona sola. Nessuna email parte da qui: lo copi e lo mandi tu.",
    email: "Email",
    track: "Che cosa riceve",
    unit: "Area o team",
    unitPlaceholder: "Per esempio Amministrazione",
    /** (Aree predefinite, RF-5) Con le aree accese l'area si sceglie dall'elenco. */
    unitArea: "Area",
    unitChoose: "Scegli un'area",
    unitTransversal: "Trasversale (nessuna area)",
    details: "Altri dettagli",
    name: "Nome",
    surname: "Cognome",
    role: "Ruolo",
    seniority: "Anzianità",
    questions: "Domande da includere",
    questionsHint: "Solo quello che questa persona sa compilare bene.",
    submit: "Crea il link personale",
    pending: "Creo il link…",
    created: "Il link personale",
    createdHint: "Copialo adesso e mandalo solo a questa persona.",
    errors: Object.freeze({
      email: "Scrivi l'email della persona.",
      unit: "Scrivi l'area o il team.",
      unitChoose: "Scegli un'area dall'elenco.",
      scope: "Scegli almeno una sezione.",
    }),
  }),
  insights: Object.freeze({
    empty: "La sintesi non c'è ancora.",
    emptyBelow: (t: number) => `La sintesi si genera da ${formatCount(t)} risposte.`,
    generate: "Genera la sintesi",
    generating: "Genero la sintesi…",
    listLabel: "Insight della sintesi",
    toReview: (n: number) => (n === 1 ? "1 da rivedere" : `${formatCount(n)} da rivedere`),
    seen: "Segna come visto",
    approve: "Approva",
    discard: "Scarta",
    roadmap: "Tappe",
    roadmapSummary: (n: number) => (n === 1 ? "1 tappa" : `${formatCount(n)} tappe`),
    metric: (text: string) => `Come si misura: ${text}`,
    groups: "Gruppi di use case",
    groupsSummary: (n: number) => (n === 1 ? "1 gruppo" : `${formatCount(n)} gruppi`),
    groupCount: (n: number) => (n === 1 ? "1 use case" : `${formatCount(n)} use case`),
    comparison: "Confronto",
    comparisonValue: (delta: string) => `Rispetto al riferimento: ${delta}`,
  }),
  settings: Object.freeze({
    thresholdTitle: "Soglia e risposte attese",
    threshold: "Risposte per vedere i risultati",
    thresholdHint: (min: number) => `Da ${formatCount(min)} a 50: sotto la soglia le aree non si vedono.`,
    expected: "Risposte attese",
    expectedHint: "Facoltativo: serve per la riga sotto il titolo e per il report.",
    /** Un altro cambio di soglia è arrivato mentre si salvava (tre volte di fila): niente scritto. */
    thresholdChanged: "La soglia è cambiata nel frattempo: riprova.",
    save: "Salva",
    saving: "Salvo…",
    readThreshold: (t: number) => `Risultati da ${formatCount(t)} risposte`,
    readExpected: (n: number) => `${formatCount(n)} risposte attese`,
    privacyTitle: "Privacy",
    privacyBody: (t: number) =>
      `Le risposte si leggono solo insieme: le aree compaiono da ${formatCount(t)} risposte, mai la risposta di una persona. Chi risponde può scaricare i suoi dati, togliere il consenso al confronto e rendere anonime le sue risposte dal suo link.`,
    controller: (name: string) => `Titolare del trattamento: ${name}`,
    anonymous: "Chi risponde non scrive nome e cognome",
    named: "Chi risponde scrive nome e cognome",
    exportsTitle: "File scaricati",
    exportsSummary: (n: number) => (n === 1 ? "1 file" : `${formatCount(n)} file`),
    exportPdf: "Report in PDF",
    exportExcel: "Dati in Excel",
    exportOther: "File scaricato",
    exportPersonal: "con dati personali",
    exportAnonymous: "dati anonimi",
  }),
  /** (Aree predefinite, RF-1, RF-2, RF-3, RF-6, RF-7) Il blocco «Aree aziendali» in Impostazioni, a chi gestisce. */
  areas: Object.freeze({
    title: "Aree aziendali",
    lead: "Le aree fra cui sceglie chi apre il link per tutti: servono solo per leggere i risultati per area.",
    use: "Usa aree predefinite",
    useOff: "Spento: chi risponde sceglie fra le aree che la rilevazione conosce già, o la scrive.",
    allowOther: "Consenti «Un'altra area»",
    allowOtherHint: "Chi non trova la sua area la scrive: la risposta arriva da abbinare.",
    listLabel: "Le aree, nell'ordine del menu",
    counts: (responses: number, invites: number) => `${answers(responses)} · ${invites === 1 ? "1 invito" : `${formatCount(invites)} inviti`}`,
    addLabel: "Aggiungi aree",
    addHint: "Una per riga: puoi incollarne più di una. Al massimo 30 aree, ognuna al massimo 60 caratteri.",
    add: "Aggiungi",
    adding: "Aggiungo…",
    menu: (name: string) => `Azioni per «${name}»`,
    upItem: "Sposta su",
    downItem: "Sposta giù",
    rename: "Rinomina",
    renameTitle: (name: string) => `Rinomina «${name}»`,
    renameLabel: "Nuovo nome",
    renameHint: "Vale per tutte le risposte e gli inviti collegati.",
    renameSave: "Salva il nome",
    remove: "Elimina",
    removeTitle: (name: string) => `Eliminare «${name}»?`,
    removeEmpty: "L'area esce dal menu. Non ha risposte né inviti.",
    removeLinked: (people: number) =>
      `L'area esce dal menu. ${people === 1 ? "Una persona è collegata" : `${formatCount(people)} persone sono collegate`}: scegli prima dove spostarle. Nessuna risposta si cancella.`,
    destination: "Sposta in",
    destinationUnmatched: "Da abbinare",
    confirmRemove: "Elimina l'area",
    unmatchedTitle: (n: number) => `Da abbinare (${formatCount(n)})`,
    unmatchedHint: "Aree scritte a mano: finché non le abbini restano nei risultati generali, non nella lettura per area.",
    resolveLabel: (label: string) => `Che cosa fare con «${label}»`,
    resolveChoose: "Scegli",
    resolveNew: "Fanne una nuova area",
    resolveTransversal: "Trasversale (nessuna area)",
    resolveArea: (name: string) => `Abbina a ${name}`,
    resolve: "Applica",
    /** Abbinare un'area libera a un'area riscrive il nome che le persone hanno scritto: prima si chiede. */
    matchTitle: (label: string, area: string) => `Abbinare «${label}» a «${area}»?`,
    matchBody: (people: number, label: string, area: string) =>
      `${people === 1 ? "Una persona passa" : `${formatCount(people)} persone passano`} a «${area}»: il nome scritto a mano («${label}») non resta. Nessuna risposta si cancella.`,
    confirmMatch: "Abbina",
    transversalCount: (responses: number) => `${answers(responses)} senza area: restano nei risultati generali.`,
    copyTitle: "Copia da un'altra rilevazione",
    copyLabel: "Rilevazione da cui copiare",
    copyOption: (name: string, n: number) => `${name} (${n === 1 ? "1 area" : `${formatCount(n)} aree`})`,
    copy: "Copia le aree",
    copyHint: "Si aggiungono quelle che mancano, nello stesso ordine.",
    saved: "Aree salvate.",
    failed: "Non è stato possibile salvare. Riprova tra poco.",
  }),
  create: Object.freeze({
    title: "Nuova rilevazione",
    lead: "Un questionario sull'AI per le persone dell'azienda: si crea in bozza e si apre quando è pronto.",
    noManager: "Non c'è ancora una rilevazione: la crea chi gestisce il workspace.",
    name: "Nome della rilevazione",
    nameDefault: (workspace: string) => `AI Readiness ${workspace}`,
    areas: "Sezioni da misurare",
    /** (Aree predefinite, RF-8) Facoltativo: chi non lo compila crea la rilevazione con le aree spente. */
    companyAreasFold: "Aree aziendali (facoltative)",
    companyAreasUse: "Usa aree predefinite",
    companyAreasList: "Le aree, una per riga",
    companyAreasHint: "Chi apre il link per tutti sceglie fra queste. Al massimo 30, ognuna al massimo 60 caratteri.",
    companyAreasOther: "Consenti «Un'altra area»",
    mode: "Modalità",
    anonymous: "Anonima",
    anonymousHint: "Chi risponde non scrive il nome; i risultati si leggono solo insieme. Consigliata.",
    named: "Con nome e cognome",
    namedHint: "Chi risponde scrive nome e cognome, senza account.",
    privacyFold: "Privacy e soglie (già compilate)",
    displayName: "Nome mostrato a chi risponde",
    description: "Nota interna",
    intro: "Introduzione al questionario",
    controller: "Titolare del trattamento",
    processor: "Responsabile del trattamento",
    legalBasis: "Base giuridica",
    noticeUrl: "Indirizzo dell'informativa",
    supportEmail: "Email per le domande di chi risponde",
    supportEmailHint: "Chi risponde la vede nel questionario e nell'informativa: scrivi il contatto dell'azienda.",
    supportEmailMissing: "Scrivi l'email per le domande di chi risponde.",
    dpoEmail: "Email del responsabile della protezione dei dati",
    retention: "Conservazione dei dati, in giorni",
    threshold: "Risposte per vedere i risultati",
    submit: "Crea la rilevazione",
    pending: "Creo la rilevazione…",
    errorsKept: "I dati scritti restano: correggi solo i campi indicati.",
  }),
  /** La pagina «Domande» (§3.9; audit §5.3). */
  questions: Object.freeze({
    title: "Domande",
    back: "AI Readiness",
    audienceLabel: "Per chi sono le domande",
    everyone: (n: number) => `Per tutti (${formatCount(n)})`,
    internal: (n: number) => `Referenti (${formatCount(n)})`,
    download: "Scarica",
    downloads: Object.freeze({
      everyonePdf: "Questionario per tutti (PDF)",
      everyoneXlsx: "Questionario per tutti (Excel)",
      internalPdf: "Schede per i referenti (PDF)",
      internalXlsx: "Schede per i referenti (Excel)",
      useCasePdf: "Modulo degli use case (PDF)",
    }),
    /** (24/11) I nomi dei file scaricati, prima del nome della rilevazione: le voci di «Scarica», mai «survey» né «assessment». */
    fileNames: Object.freeze({
      everyone: "questionario-per-tutti",
      internal: "schede-referenti",
      useCase: "modulo-use-case",
    }),
    /** La voce della copertina dell'Excel con il nome della rilevazione. */
    coverName: "Rilevazione",
    hasAnswers: "Ci sono già risposte: una modifica ricalcola i punteggi sulle domande di adesso.",
    scale: "Scala da 1 a 5",
    choice: "Scelta singola",
    text: "Risposta libera",
    required: "obbligatoria",
    added: "aggiunta",
    edited: "modificata",
    unsure: "«Non so» è sempre tra le scelte.",
    edit: "Modifica",
    remove: "Rimuovi",
    label: "Testo della domanda",
    help: "Aiuto sotto la domanda (facoltativo)",
    levels: "Che cosa vuol dire ogni livello",
    levelsNew: "Che cosa vuol dire ogni livello (tutti e cinque, oppure nessuno)",
    level: (n: number) => `Livello ${n}`,
    requiredField: "Risposta obbligatoria",
    save: "Salva",
    cancel: "Annulla",
    add: "Aggiungi una domanda",
    addSubmit: "Aggiungi",
    type: "Tipo di risposta",
    typeScale: "Scala da 1 a 5 (entra nel punteggio)",
    typeText: "Risposta libera (non entra nel punteggio)",
    newPlaceholder: "Per esempio: quanto è chiaro chi approva un acquisto?",
    removed: (n: number) => `Domande rimosse (${formatCount(n)})`,
    restore: "Ripristina",
    /** (RB-1, RB-2) Le domande a scelta aggiunte (fuori dal punteggio) e le domande per alcune aree. */
    choices: Object.freeze({
      typeSingle: "Scelta singola (non entra nel punteggio)",
      typeMulti: "Scelta multipla (non entra nel punteggio)",
      single: "Scelta singola",
      multi: "Scelta multipla",
      options: "Le opzioni",
      optionsHint: "Da 2 a 20, ognuna al massimo 120 caratteri. Rinominare un'opzione tiene le sue risposte.",
      option: (n: number) => `Opzione ${n}`,
      addOption: "Aggiungi un'opzione",
      removeOption: (n: number) => `Togli l'opzione ${n}`,
      other: "Aggiungi «Altro (specificare)»",
      otherHint: "Chi lo sceglie scrive la sua risposta: quei testi si leggono come le risposte libere, mai nei risultati.",
      otherLabel: "Altro (specificare)",
      max: "Al massimo quante scelte (facoltativo)",
      maxHint: "Vuoto: nessun limite.",
      maxShort: (n: number) => `al massimo ${n} ${n === 1 ? "scelta" : "scelte"}`,
      unscored: "non entra nel punteggio",
      /** Nei file delle domande: «12 domande a punteggio + 2 a scelta + 3 aperte». */
      counted: "a scelta",
      /**
       * (Decisione del titolare, 12/12/2026: «più lasco») La nota di una domanda con risposte inviate: che cosa succede alle
       * risposte quando la si cambia. «Al massimo» solo per la multipla (`multiple`).
       */
      answered: (multiple: boolean) =>
        `Ci sono già risposte e restano salvate: la scelta di un'opzione tolta, o di «Altro» mentre è spento, smette di contare; chi l'ha fatta resta fra chi ha risposto. ${
          multiple ? "«Al massimo» vale per le risposte nuove; una scelta multipla non torna singola." : "Se diventa multipla, non torna singola."
        }`,
      errors: Object.freeze({
        tooFew: (n: number) => `Scrivi almeno ${n} opzioni.`,
        tooMany: (n: number) => `Al massimo ${n} opzioni.`,
        tooLong: (n: number) => `Al massimo ${n} caratteri per opzione.`,
        duplicate: (label: string) => `«${label}» c'è già (maiuscole e minuscole non contano).`,
        /** Un'opzione che c'era, svuotata: si scrive, o si toglie con «Togli». */
        empty: "Scrivi il testo dell'opzione, oppure toglila.",
        /** Con «Altro (specificare)» acceso, un'opzione «Altro» sarebbe un doppione. */
        otherClash: (label: string) => `«${label}» c'è già, come «Altro (specificare)»: dai un altro nome a questa opzione.`,
        /** Da multipla a singola solo senza risposte: una risposta con più scelte non entrerebbe in una scelta singola. */
        typeLocked: "La domanda ha già delle risposte: resta una scelta multipla. Per una scelta singola si può aggiungere una domanda nuova al posto di questa.",
        maxRange: (n: number) => `«Al massimo» va da 1 a ${n}.`,
      }),
      /** (RB-2, P5) Per alcune aree: solo con le aree predefinite; spente, il limite resta ma non vale. */
      areas: Object.freeze({
        legend: "Solo per alcune aree (facoltativo)",
        hint: "Senza spunte la vedono tutti. Con delle aree la vede solo chi sta in una di quelle aree quando comincia; chi è «Trasversale» o «Da abbinare» no.",
        off: (names: string | null) =>
          `Le aree predefinite sono spente: la vedono tutti. ${names ? `Il limite (${names}) resta salvato` : "Il limite resta salvato"} e torna a valere se le riaccendi.`,
        /** Tutte le aree salvate sono state eliminate dall'elenco: il limite resta finché non lo si toglie. */
        gone: "Le aree di questa domanda non sono più nell'elenco: per ora non la vede chi comincia adesso. Scegli delle aree, oppure togli il limite perché la vedano tutti.",
        /** Solo alcune. */
        partlyGone: "Alcune aree di questa domanda non sono più nell'elenco: restano salvate finché non togli il limite.",
        clear: "Togli il limite",
        cleared: "Senza limite: quando salvi, la vedono tutti.",
        /**
         * (Revisione della privacy, 12/12/2026) Una domanda a scelta con risposte: le aree si possono solo aggiungere (o
         * togliere il limite); restringerle e riallargarle farebbe capire la scelta di una persona.
         */
        widenOnly: "Ci sono già risposte: le aree si possono solo aggiungere.",
        everyoneStays: "Ci sono già risposte: la vedono tutti, e resta così.",
        narrowed: "La domanda ha già delle risposte: le sue aree si possono solo aggiungere. Per toglierne una si può aggiungere una domanda nuova al posto di questa.",
        only: (names: string) => `solo per ${names}`,
        nobody: "per nessuna area dell'elenco",
        /**
         * (P6) Cambiare le aree di una domanda, quando i suoi conteggi cambierebbero per poche persone: quante (decisione del
         * titolare, 12/12/2026: i messaggi spiegano).
         */
        reveals: (people: number) =>
          `Ora non si può: i conteggi di questa domanda cambierebbero solo per ${people === 1 ? "una persona" : `${formatCount(people)} persone`} e si capirebbe che cosa ${people === 1 ? "ha" : "hanno"} scelto. Le aree della domanda restano quelle di adesso.`,
        /** (Privacy) Le scale entrano nel punteggio dell'azienda: valgono per tutti. */
        notHere: "Solo le domande aggiunte a scelta o a risposta libera possono valere per alcune aree: le scale entrano nel punteggio e valgono per tutti.",
        changed: "Le risposte o le domande sono cambiate nel frattempo: riprova.",
      }),
    }),
    /** (Igiene dei dati) Le domande cambiate da un altro salvataggio, i limiti del testo e delle domande aggiunte. */
    changed: "Le domande sono cambiate nel frattempo: riprova.",
    labelTooLong: (n: number) => `Al massimo ${formatCount(n)} caratteri.`,
    helpTooLong: (n: number) => `L'aiuto può avere al massimo ${formatCount(n)} caratteri.`,
    tooManyAdded: (n: number) => `Al massimo ${formatCount(n)} domande aggiunte: per aggiungerne un'altra, togline una.`,
  }),
  /**
   * (24/11) I file di «Scarica il report (PDF)» e «Scarica i dati (Excel)» (`export.ts`): titoli, fogli, colonne ed
   * etichette con le parole della dashboard. I dati restano quelli salvati, come prima: punteggi, stati, identificativi
   * di aree, sezioni e domande, date ISO.
   */
  files: Object.freeze({
    yes: "sì",
    no: "no",
    /** Un punteggio che non c'è: meno risposte della soglia, o nessuna. */
    insufficient: "Dati insufficienti",
    /** Il report in PDF: una riga per voce, nell'ordine di prima. */
    pdf: Object.freeze({
      title: "AI Readiness · Report della rilevazione",
      assessment: (name: string) => `Rilevazione: ${name}`,
      generated: (when: string) => `Generato il ${when}`,
      answers: (answers: number, invited: number) => `Risposte su persone invitate: ${answers}/${invited}`,
      privacy: (threshold: number, personal: boolean) =>
        `Privacy: risultati aggregati, soglia ${threshold} risposte, dati personali ${personal ? "inclusi con permesso" : "esclusi"}.`,
      index: (score: string | number) => `Indice di prontezza: ${score}`,
      weakest: (area: string) => `Area più debole: ${area}`,
      none: "non disponibile",
      areas: "Punteggi per area:",
      teams: "Punteggi per team:",
      teamBelow: pdfBelow,
      useCases: "Use case proposti:",
      noUseCases: "Ancora nessuno use case proposto.",
      insights: "Insight della sintesi:",
      noInsights: "La sintesi non c'è ancora.",
      /** (Aree predefinite, RF-6) «Trasversale» e «Da abbinare»: solo quante risposte, mai un punteggio. */
      outside: (label: string, answers: number) => `${label}: ${answers === 1 ? "1 risposta" : `${answers} risposte`}, non è un'area`,
      /** (RB-1, P7) Le domande a scelta: i conteggi dalla soglia, come nei risultati. */
      choices: "Domande a scelta:",
      choiceHead: (label: string, answers: number, only: string | null) => `${label}${only ? ` (${only})` : ""}: ${answers === 1 ? "1 risposta" : `${answers} risposte`}`,
      choiceOption: (label: string, count: number, percent: number) => `- ${label}: ${count} (${percent} %)`,
      /** Sotto la soglia, come le righe dei team: quante risposte e la soglia, nessun conteggio per opzione. */
      choiceBelow: (label: string, answers: number, threshold: number, only: string | null) => `${label}${only ? ` (${only})` : ""}: ${pdfBelow(answers, threshold)}`,
    }),
    /** (RB-1, P7) «Altro» nei file: il conteggio, e nelle risposte singole il testo scritto. */
    other: "Altro",
    otherAnswer: (text: string) => `Altro: ${text}`,
    /** (Decisione del titolare, 12/12/2026) Nelle risposte singole, la scelta di un'opzione tolta dopo le risposte: mai il suo id. */
    removedOption: "Opzione tolta",
    /** (Aree predefinite, RF-6) Le righe a parte della lettura per area, nei file. */
    outside: Object.freeze({
      transversal: "Trasversale",
      unmatched: "Da abbinare",
      thresholdMet: "—",
      notAnArea: "Non è un'area",
    }),
    /** I dati in Excel: i fogli nell'ordine di prima (un nome ha al massimo 31 caratteri), le colonne e le voci. */
    excel: Object.freeze({
      sheets: Object.freeze({
        summary: "Riepilogo",
        areas: "Punteggi per area",
        sections: "Punteggi per sezione",
        teams: "Risposte per team",
        raw: "Risposte singole",
        useCases: "Use case",
        useCaseScoring: "Valutazione degli use case",
        insights: "Insight",
        roadmap: "Tappe",
        dashboard: "Dati della dashboard",
        dictionary: "Dizionario dei dati",
        privacy: "Privacy del file",
        /** (RB-1, P7) Solo quando la rilevazione ha domande a scelta aggiunte. */
        choices: "Domande a scelta",
      }),
      columns: Object.freeze({
        item: "Voce",
        value: "Valore",
        area: "Area",
        score: "Punteggio",
        weight: "Peso",
        description: "Descrizione",
        section: "Sezione",
        team: "Team",
        answers: "Risposte",
        thresholdMet: "Soglia raggiunta",
        weakest: "Area più debole",
        person: "Persona",
        role: "Ruolo",
        question: "Domanda",
        answer: "Risposta",
        submittedAt: "Inviata il",
        title: "Titolo",
        currentProcess: "Come si fa oggi",
        painPoint: "Problema",
        desiredOutcome: "Risultato desiderato",
        frequency: "Frequenza",
        beneficiaries: "Persone che ne beneficiano",
        dataNeeded: "Dati necessari",
        humanInLoop: "Controllo umano",
        priority: "Priorità",
        benefit: "Beneficio atteso",
        createdAt: "Creato il",
        type: "Tipo",
        body: "Testo",
        status: "Stato",
        humanValidated: "Rivisto da una persona",
        generatedAt: "Generato il",
        horizon: "Quando",
        focus: "Su cosa si concentra",
        metric: "Come si misura",
        questionId: "Identificativo",
        answerType: "Tipo di risposta",
        required: "Obbligatoria",
        label: "Testo della domanda",
        /** (RB-1, P7) Il foglio «Domande a scelta». */
        onlyFor: "Solo per le aree",
        questionAnswers: "Risposte alla domanda",
        option: "Opzione",
        count: "Conteggio",
        percent: "%",
      }),
      /** Le voci del riepilogo (anche in «Dati della dashboard»). */
      summary: Object.freeze({
        assessment: "Rilevazione",
        status: "Stato",
        invited: "Persone invitate",
        submitted: "Risposte inviate",
        threshold: "Risposte per vedere i risultati",
        index: "Indice di prontezza",
        weakest: "Area più debole",
        confidence: "Affidabilità",
        anonymous: "Rilevazione anonima",
        generatedAt: "Generato il",
        team: (name: string) => `Team ${name}`,
      }),
      /** Le voci di «Privacy del file». */
      privacy: Object.freeze({
        controller: "Titolare del trattamento",
        processor: "Responsabile del trattamento",
        legalBasis: "Base giuridica",
        retention: "Conservazione dei dati, in giorni",
        personal: "Dati personali inclusi",
        rawSheet: "Foglio delle risposte singole",
        rawIncluded: "incluso",
        rawPseudonymized: "solo dati pseudonimizzati",
      }),
    }),
  }),
});
