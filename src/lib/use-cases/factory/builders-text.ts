/**
 * I testi di «Chi costruisce» (rilascio 8.0c, docs/rilascio-8/RILASCIO-8.0c-ESTERNI.md §11): i messaggi dopo «Aggiungi» e
 * «Togli», la riga di ogni persona e la conferma di «Togli». Nella dashboard «casi»; mai un nome nei messaggi, e niente
 * aggettivi o participi che dicono il genere della persona («esce da», non «è uscita da»).
 *
 * Modulo puro: import di soli tipi.
 */
import type { BuilderWhere } from "../../db/queries/use-case-builders.ts";

/** Il risultato di «Aggiungi» da fuori (`addExternalBuilder`), quello che serve ai testi. */
export interface ExternalAddedFacts {
  where: BuilderWhere;
  entered: readonly string[];
  already: readonly string[];
  left: readonly string[];
  skipped: readonly { code: string; reason: string }[];
  repos: readonly string[];
  released: number;
}

/** Il risultato di «Togli» da fuori (`removeExternalBuilder`). */
export interface ExternalRemovedFacts {
  left: readonly string[];
  skipped: readonly { code: string; reason: string }[];
  repos: readonly string[];
}

export const casesText = (n: number) => (n === 1 ? "1 caso" : `${n} casi`);

/**
 * (8.0d) L'Agent Factory di «Solo questo use case» prima della riga del dossier (RILASCIO-8.0d-ESTERNI-FASE-2.md §2.9):
 * la concessione c'è, la riga `osservatore` la aggiunge il responsabile del caso.
 */
export const CASE_ONLY_WAITING_TEXT = "Il tuo use case si apre appena il responsabile ti aggiunge al team.";

/** (8.0d) «Da fare per te», al manager di Lateral Space: l'accesso di «Solo questo use case» non cade da solo (D10). */
export function caseOnlyRemoveTodoText(name: string, code: string | null): string {
  const who = name.replace(/\s+/g, " ").trim() || "questa persona";
  return code ? `Togli ${who}: ${code} è chiuso.` : `Togli ${who}: il suo use case non c'è più.`;
}

/** (8.0d) «Da fare per te», al responsabile del caso: la riga `osservatore` che manca dopo l'invito. */
export function caseOnlyAddTodoText(name: string, code: string): string {
  const who = name.replace(/\s+/g, " ").trim() || "questa persona";
  return `Aggiungi ${who} al team di ${code}: lo costruisce da fuori.`;
}

/** Perché un caso si è saltato, a parole. */
export const SKIP_REASON: Readonly<Record<string, string>> = {
  attore_non_ammesso: "lì non sei responsabile",
  ultimo_ls_lead: "è l'unico responsabile",
  caso_chiuso: "il caso è chiuso",
  non_collaboratore: "non fa parte del workspace",
  conflitto_ruoli: "ha già un ruolo del cliente",
  ruolo_cliente: "lì firma o approva per il cliente",
  concessione_tolta: "non costruisce più",
};

/** I casi saltati, ognuno con il suo motivo (al massimo 5 per nome). */
export function skippedText(skipped: readonly { code: string; reason: string }[], tail = ""): string {
  if (!skipped.length) return "";
  const shown = skipped.slice(0, 5).map((s) => `${s.code} (${SKIP_REASON[s.reason] ?? "non riuscito"})`);
  const more = skipped.length > 5 ? ` e altri ${skipped.length - 5}` : "";
  return ` Saltati: ${shown.join(", ")}${more}.${tail}`;
}

/** I repository, per nome (al massimo 5). */
export function reposText(repos: readonly string[]): string {
  const shown = repos.slice(0, 5).join(", ");
  return repos.length > 5 ? `${shown} e altri ${repos.length - 5}` : shown;
}

/** Sotto «Ruolo», per chi viene da fuori: che cosa fa «Sviluppatore esterno» e che cosa no. */
export const EXTERNAL_ROLE_HINT =
  "Costruisce come il team di Lateral Space: imposta il progetto, prende i compiti, apre le pull request, manda evals e banco. Non approva il progetto, non firma per il cliente e nella realizzazione legge come il cliente.";

/** Il messaggio dopo «Aggiungi» di una persona di Lateral Space: il team del cliente, in tutti i casi aperti. */
export function lsAddedText(r: { done: readonly string[]; unchanged: readonly string[]; skipped: readonly { code: string; reason: string }[] }): string {
  const already = r.unchanged.length ? `, c'era già in ${casesText(r.unchanged.length)}` : "";
  return `Nel team del cliente: entrerà anche nei casi nuovi. Entra in ${casesText(r.done.length)}${already}.${skippedText(r.skipped, " Si cambia dal team della realizzazione.")}`;
}

/** Il messaggio dopo «Togli» di una persona di Lateral Space. */
export function lsRemovedText(r: { done: readonly string[]; skipped: readonly { code: string; reason: string }[]; released: number }): string {
  const tasks = r.released ? ` I compiti che aveva lì tornano da prendere (${r.released}).` : "";
  return `Fuori dal team del cliente: esce da ${casesText(r.done.length)} e non entra nei casi nuovi.${tasks}${skippedText(r.skipped, " Si cambia dal team della realizzazione.")}`;
}

/**
 * Il messaggio dopo «Aggiungi» di chi costruisce da fuori. «Nessun caso aperto ancora» solo quando non ci sono casi
 * aperti da prendere: se ci sono e sono stati tutti saltati, lo dice e dice perché.
 */
export function externalAddedText(r: ExternalAddedFacts): string {
  const building = r.entered.length + r.already.length;
  const where =
    building > 0
      ? `Costruisce in ${casesText(building)}${r.where.all ? " ed entrerà in quelli nuovi" : ""}.`
      : r.skipped.length > 0
        ? r.where.all
          ? "Per ora non costruisce in nessun caso aperto: entrerà in quelli nuovi."
          : "Per ora non costruisce in nessuno dei casi scelti."
        : r.where.all
          ? "Nessun caso aperto ancora: entrerà in ognuno appena lo avvii."
          : "Nessuno dei casi scelti è aperto ancora: entrerà in ognuno appena lo avvii.";
  const left = r.left.length ? ` Esce da ${casesText(r.left.length)}${r.released ? ": i compiti che aveva lì tornano da prendere" : ""}.` : "";
  const github = r.repos.length ? ` Su GitHub dagli la scrittura su ${reposText(r.repos)}.` : " I repository dei casi non ci sono ancora: quando li crei, dagli la scrittura.";
  return `${where}${left}${github}${skippedText(r.skipped)}`;
}

/** Il messaggio dopo «Togli» di chi costruisce da fuori. I casi da cui esce solo se ce ne sono. */
export function externalRemovedText(r: ExternalRemovedFacts): string {
  const github = r.repos.length ? `GitHub (${reposText(r.repos)}) e la sua chiave dell'AI Gateway` : "la sua chiave dell'AI Gateway";
  const stays = r.skipped.length ? ` In ${r.skipped.slice(0, 5).map((s) => s.code).join(", ")} resta nella realizzazione da osservatore, senza poteri: lì non sei responsabile.` : "";
  const left = r.left.length ? `: esce da ${casesText(r.left.length)}` : "";
  return `Non costruisce più${left}. Ricorda ${github}.${stays}`;
}

/**
 * (8.2b) In fondo alla conferma di «Togli», quando un repository dei suoi casi ha una chiave della CI viva: su GitHub
 * Free i workflow dei rami leggono i segreti del repository, e una chiave copiata vale finché nessuno la ruota.
 */
export function ciRotateAfterRemoveText(repos: readonly string[]): string {
  if (!repos.length) return "";
  return repos.length === 1 ? ` Ruota anche la chiave della CI di ${repos[0]}.` : ` Ruota anche le chiavi della CI di ${reposText(repos)}.`;
}

/**
 * La conferma di «Togli» per chi costruisce da fuori: titolo e testo. `openCases`: i dossier aperti dove ha davvero la
 * riga `osservatore` (quelli da cui esce), non quelli che la concessione copre. (8.2b) `ciRepos`: i suoi repository con
 * una chiave della CI viva, da ruotare.
 */
export function externalRemoveConfirm(i: { name: string; openCases: number; repos: readonly string[]; ciRepos?: readonly string[] }): { title: string; text: string } {
  const github = i.repos.length ? ` Su GitHub togli anche il suo accesso a ${reposText(i.repos)}.` : "";
  const cases = i.openCases > 0 ? ` Esce da ${casesText(i.openCases)} e i compiti che ha in corso tornano da prendere.` : "";
  return {
    title: `Togliere ${i.name} da chi costruisce?`,
    text: `Da subito non scrive più nei casi del cliente e non entra in quelli nuovi.${cases}${github}${ciRotateAfterRemoveText(i.ciRepos ?? [])}`,
  };
}

/** Lo stato della riga: la CLI, oppure perché da fuori oggi non costruisce. */
export function builderStateText(i: { cli: boolean; blocked: string | null }): string {
  if (i.blocked === "ruolo_workspace") return "non costruisce: serve il ruolo di Analista";
  if (i.blocked === "email_non_verificata") return "non costruisce: serve l'e-mail verificata";
  if (i.blocked) return "non costruisce";
  return i.cli ? "CLI collegata" : "CLI da collegare";
}

/** Accanto al nome nell'elenco di «Persona»: perché da fuori oggi non può costruire (non si sceglie). */
export const BLOCKED_CANDIDATE_NOTE: Readonly<Record<string, string>> = {
  ruolo_workspace: "serve il ruolo di Analista",
  email_non_verificata: "serve l'e-mail verificata",
  di_lateral_space: "è di Lateral Space",
  non_collaboratore: "non fa parte del workspace",
};

/** Una persona dell'elenco di «Persona», con il perché da fuori oggi non può costruire (null se può, o se è di Lateral Space). */
export interface BuilderCandidateView {
  userId: string;
  name: string;
  isLateralSpace: boolean;
  blocked: string | null;
}

/**
 * I gruppi di «Persona» in «Chi costruisce»: «Lateral Space» ed «Esterni», per nome. Chi da fuori oggi non può costruire
 * (Contributore, e-mail da verificare) c'è, ma non si sceglie, con il perché: «Aggiungi» lo rifiuterebbe.
 */
export function builderCandidateGroups(candidates: readonly BuilderCandidateView[]): { label: string; options: { value: string; label: string; disabled?: boolean; note?: string }[] }[] {
  const sorted = [...candidates].sort((a, b) => a.name.localeCompare(b.name, "it"));
  const option = (c: BuilderCandidateView) =>
    c.blocked ? { value: c.userId, label: c.name, disabled: true, note: BLOCKED_CANDIDATE_NOTE[c.blocked] ?? "non può costruire" } : { value: c.userId, label: c.name };
  return [
    { label: "Lateral Space", options: sorted.filter((c) => c.isLateralSpace).map(option) },
    { label: "Esterni", options: sorted.filter((c) => !c.isLateralSpace).map(option) },
  ].filter((g) => g.options.length > 0);
}

/** «tutti i casi», oppure i codici dei casi scelti (al massimo 3, poi quanti altri). */
export function builderWhereText(where: BuilderWhere, codes: readonly string[]): string {
  if (where.all) return "tutti i casi";
  const shown = codes.slice(0, 3).join(", ");
  return codes.length > 3 ? `${shown} e altri ${codes.length - 3}` : shown || "nessun caso";
}

// ─── (8.0d-2) «Solo questo use case»: l'invito, le righe, «Togli» ────
// RILASCIO-8.0d-ESTERNI-FASE-2.md §2.9. Nella dashboard «use case»; i nomi solo nelle righe e nelle conferme, mai nei
// messaggi dopo un'azione; testi senza genere («esce», «lavorava», «ha accettato»).

/** I codici dei rifiuti dell'invito e di «Rimanda» (`CaseOnlyInviteFailure`, use-case-builder-invites.ts). */
export type CaseOnlyInviteCode =
  | "dati_non_validi"
  | "non_disponibile"
  | "di_lateral_space"
  | "gia_nel_workspace"
  | "segue_un_corso"
  | "caso_non_aperto"
  | "non_responsabile"
  | "repo_condiviso"
  | "spunta_mancante"
  | "non_trovato"
  | "gia_usato"
  | "annullato"
  | "invito_cambiato"
  | "caso_assente"
  | "condizioni_cambiate";

export const CASE_ONLY_TEXT = Object.freeze({
  /** Il collegamento sotto «Aggiungi», in «Chi costruisce». */
  inviteLink: "Invita da fuori, per un solo use case",
  /** Sopra il modulo dell'invito. */
  inviteLead:
    "Per chi lavora con noi da un'altra azienda o dall'IT del cliente. Vede solo questo use case: il progetto, i compiti e il pacchetto. Non vede il resto del workspace e non approva niente.",
  email: "E-mail",
  useCase: "Use case",
  choose: "Scegli",
  consent: "Il cliente è d'accordo che questa persona lavori a questo use case",
  invite: "Invita",
  noChoices: "Nessuno use case con la realizzazione aperta: l'invito si fa da un caso avviato.",
  /** Dopo l'invito, con l'e-mail partita. */
  sent: (email: string) => `Invito inviato a ${email}: vale 7 giorni.`,
  /**
   * Senza l'ok del cliente ai sub-responsabili l'e-mail non parte: il link si manda a mano. (Rilascio 10, §4.2) Nella
   * dashboard i sub-responsabili sono «i fornitori», come in «Autorizza i fornitori».
   */
  notSentNoOk: "Il cliente non ha ancora dato l'ok sui fornitori: l'e-mail non parte. Manda tu questo link, vale 7 giorni.",
  /** Senza la configurazione delle e-mail, o con un invio non riuscito: lo stesso, il link a mano. */
  notSentOther: "L'e-mail non è partita: manda tu questo link, vale 7 giorni.",
  copy: "Copia",
  copied: "Copiato",
  copyFailed: "Non riesco a copiare: seleziona il link e copialo a mano.",
  linkLabel: "Il link dell'invito",
  resend: "Rimanda",
  cancel: "Annulla",
  cancelled: "Invito annullato: il link non vale più.",
  cancelledAlready: "L'invito era già annullato.",
  /** Nell'elenco di «Persona» di «Aggiungi»: chi lavora già solo a qualche use case. */
  candidatesGroup: "Solo questo use case",
  /** Sotto «Persona», scelta una persona «Solo questo use case»: un caso in più, mai «tutti». */
  addHint: "Lavora solo agli use case scelti: aggiungi un caso in più. Gli altri non li vede.",
  addCases: "Gli use case in più",
  alreadyHas: "ci lavora già",
});

/** Perché uno use case è spento nel modulo dell'invito (§2.9). */
export function caseOnlyChoiceNote(block: { reason: "non_responsabile" } | { reason: "repo_condiviso"; repo: string }, code: string): string {
  const which = code || "questo use case";
  return block.reason === "non_responsabile" ? `di ${which} non sei responsabile` : `${which} sta in un repository con altri casi`;
}

/** Il messaggio di un rifiuto dell'invito, di «Rimanda» o di «Aggiungi» per «Solo questo use case» (§2.9 «Rifiuti»). */
export function caseOnlyRefusalText(code: string, facts: { code?: string | null; repo?: string | null } = {}): string {
  const which = facts.code || "questo use case";
  switch (code) {
    case "gia_nel_workspace":
      return "È già nel workspace: si aggiunge da «Persona», come Sviluppatore esterno.";
    case "di_lateral_space":
      return "È un indirizzo di Lateral Space: si aggiunge al team di Lateral Space.";
    case "segue_un_corso":
      return "Questa persona segue un corso nel workspace: perché costruisca, serve un invito da collaboratore.";
    case "non_responsabile":
      return `Di ${which} non sei responsabile: lo invita chi ne è responsabile.`;
    case "repo_condiviso":
      return `${facts.repo || "Il repository"} ha anche altri casi: su GitHub li vedrebbe. Dai a ${which} un repository suo, poi invita.`;
    case "non_disponibile":
      return "Unbundle si sta aggiornando: riprova tra qualche minuto.";
    case "spunta_mancante":
      return `Serve l'ok del cliente: spunta «${CASE_ONLY_TEXT.consent}».`;
    case "caso_non_aperto":
      return `${which} non ha una realizzazione aperta: si invita da un caso avviato.`;
    case "caso_assente":
      return "Questo use case non c'è più: ricarica la pagina.";
    case "gia_usato":
      return "Questo invito è già stato usato: la persona è entrata.";
    case "annullato":
      return `Questo invito è stato annullato: creane uno nuovo con «${CASE_ONLY_TEXT.inviteLink}».`;
    case "non_trovato":
      return "Invito non trovato: ricarica la pagina.";
    case "invito_cambiato":
    case "condizioni_cambiate":
      return "Qualcosa è appena cambiato: ricarica la pagina e riprova.";
    default:
      return "Scrivi l'e-mail, scegli lo use case e spunta l'ok del cliente.";
  }
}

const SHORT_DAY_IT = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", day: "numeric", month: "short" });

/** «il 3 dic», ma «l'1 dic», «l'8 dic», «l'11 dic». */
function onShortDay(d: Date): string {
  const day = SHORT_DAY_IT.format(d);
  return /^(?:1|8|11)(?!\d)/.test(day) ? `l'${day}` : `il ${day}`;
}

/**
 * La riga di un invito in «Chi costruisce» (§2.9): «{e-mail} · da fuori · solo {codice} · invito inviato, scade il …»,
 * oppure «… · invito scaduto».
 */
export function caseOnlyInviteFacts(row: { code: string; expiresAt: Date; expired: boolean }): string[] {
  return ["da fuori", `solo ${row.code || "uno use case"}`, row.expired ? "invito scaduto" : `invito inviato, scade ${onShortDay(row.expiresAt)}`];
}

/** Lo stato della riga di una persona «Solo questo use case» (`listBuilders`). */
export type CaseOnlyRowState =
  | { kind: "cli"; connected: boolean }
  | { kind: "da_aggiungere"; code: string }
  | { kind: "chiuso"; code: string }
  | { kind: "senza_caso" };

/**
 * I fatti della riga di una persona «Solo questo use case» (§2.9): «da fuori · solo {codice} · CLI collegata», oppure
 * «CLI da collegare», «da aggiungere al team di {codice}», «{codice} è chiuso»; senza use case (cancellato) «il suo use
 * case non c'è più».
 */
export function caseOnlyBuilderFacts(i: { codes: readonly string[]; state: CaseOnlyRowState }): string[] {
  const state =
    i.state.kind === "cli"
      ? i.state.connected
        ? "CLI collegata"
        : "CLI da collegare"
      : i.state.kind === "da_aggiungere"
        ? `da aggiungere al team di ${i.state.code}`
        : i.state.kind === "chiuso"
          ? `${i.state.code} è chiuso`
          : "il suo use case non c'è più";
  return ["da fuori", ...(i.codes.length ? [`solo ${joinCodes(i.codes)}`] : []), state];
}

/** «XX-0012», «XX-0012 e XX-0015», «XX-0012, XX-0015 e XX-0016». */
function joinCodes(codes: readonly string[]): string {
  if (codes.length <= 1) return codes[0] ?? "";
  return `${codes.slice(0, -1).join(", ")} e ${codes[codes.length - 1]}`;
}

/**
 * La conferma di «Togli» per una persona «Solo questo use case» (§2.9): esce anche dal workspace. Senza repository la
 * frase di GitHub non c'è; con una chiave della CI viva sui suoi repository, la richiesta di ruotarla (8.2b).
 */
export function caseOnlyRemoveConfirm(i: { name: string; codes: readonly string[]; repos: readonly string[]; ciRepos?: readonly string[] }): { title: string; text: string } {
  const where = i.codes.length ? `Esce dal workspace: lavorava solo a ${joinCodes(i.codes)}.` : "Esce dal workspace.";
  const github = i.repos.length ? ` Su GitHub togli anche il suo accesso a ${reposText(i.repos)}.` : "";
  return {
    title: `Togliere ${i.name}?`,
    text: `${where} I compiti che ha in corso tornano da prendere.${github}${ciRotateAfterRemoveText(i.ciRepos ?? [])}`,
  };
}

/** Il messaggio dopo «Togli» di una persona «Solo questo use case»: fuori dal workspace, e GitHub a mano. */
export function caseOnlyRemovedText(r: { repos: readonly string[]; skipped: readonly { code: string; reason: string }[] }): string {
  const github = r.repos.length ? `GitHub (${reposText(r.repos)}) e la sua chiave dell'AI Gateway` : "la sua chiave dell'AI Gateway";
  const stays = r.skipped.length ? ` In ${r.skipped.slice(0, 5).map((s) => s.code).join(", ")} la sua riga resta nella realizzazione, senza accesso: lì non sei responsabile.` : "";
  return `Fuori dal workspace: non costruisce più. Ricorda ${github}.${stays}`;
}

/** Il messaggio dopo «Aggiungi» di un caso in più a una persona «Solo questo use case». */
export function caseOnlyAddedText(r: { entered: readonly string[]; already: readonly string[]; skipped: readonly { code: string; reason: string }[]; repos: readonly string[] }): string {
  const building = r.entered.length + r.already.length;
  const where = building > 0 ? `Lavora a ${casesText(building)}.` : "Per ora non entra in nessuno dei casi scelti.";
  const github = r.repos.length ? ` Su GitHub dagli la scrittura su ${reposText(r.repos)}.` : " I repository dei casi non ci sono ancora: quando li crei, dagli la scrittura.";
  return `${where}${github}${skippedText(r.skipped)}`;
}

/**
 * (8.0d-2, §2.9 «La persona») Nell'Agent Factory, appena accettato l'invito: «Fatto. Per cominciare collega Claude Code:
 * nel terminale «unbundle login», poi scegli {cliente}.»
 */
export function caseOnlyWelcomeText(clientName: string): string {
  return `Fatto. Per cominciare collega Claude Code: nel terminale «unbundle login», poi scegli ${clientName.replace(/\s+/g, " ").trim() || "questo workspace"}.`;
}
