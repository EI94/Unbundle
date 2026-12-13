/**
 * L'esito di «Proponi come compito» e il messaggio effimero che lo dice a chi ha usato l'azione (rilascio 8.1b).
 *
 * Testi in italiano, con le parole della dashboard («use case»), neutri per genere. Non dicono mai se un'e-mail ha un
 * account in Unbundle o in quali use case sta qualcun altro: chi non può proporre riceve sempre la stessa spiegazione.
 * I testi che vengono dal database (codici, titoli, aree) passano da `slackEscape`: il markup di Slack non si apre.
 *
 * Modulo puro.
 */
import { cutText } from "../use-cases/factory/github.ts";

/** Senza il modello, perché: spento o non permesso nel workspace (`spenta`), o senza risposta (`non_riuscita`). */
export type TriageAi = "usata" | "spenta" | "non_riuscita";

export type ProposeOutcome =
  | {
      kind: "creata";
      code: string;
      caseTitle: string;
      area: string | null;
      existing: { ref: string; title: string } | null;
      ai: TriageAi;
      link: string | null;
    }
  /** Lo stesso messaggio è già una proposta (anche di un altro use case). */
  | { kind: "gia_proposta"; code: string | null; link: string | null }
  /** Lo use case ha già il massimo di proposte da decidere. */
  | { kind: "troppe"; code: string; max: number }
  /** Il workspace Slack non è collegato a Unbundle. */
  | { kind: "non_collegato" }
  /** Chi usa l'azione è di un altro workspace Slack (un canale condiviso con un'altra azienda). */
  | { kind: "esterno" }
  /** Nessuna persona del team di uno use case aperto con quell'e-mail (o l'e-mail non si legge). */
  | { kind: "non_nel_team" }
  | { kind: "testo_vuoto" }
  /** Il testo non passa il controllo delle proposte (nomi, contatti, @, dati personali o sanitari). */
  | { kind: "testo_non_ammesso" }
  /** Più use case e nessuna regola (o il modello) dice quale: con un esempio di codice di uno dei suoi. */
  | { kind: "non_chiaro"; example: string | null }
  /** I dossier (e quindi le proposte) non sono accesi per il workspace. */
  | { kind: "non_attive" }
  /** Le tabelle non sono pronte, o qualcosa non ha risposto: niente scritto. */
  | { kind: "non_disponibile" };

/** Il markup di Slack non si apre: `&`, `<` e `>` come entità. */
export function slackEscape(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Un link di Slack (`<url|testo>`), solo per un indirizzo https senza spazi né caratteri del markup. */
function slackLink(url: string, label: string): string | null {
  return /^https:\/\/[^\s<>|]+$/.test(url) ? `<${url}|${label}>` : null;
}

/** Su una riga, al massimo `max` caratteri (non unità UTF-16: un'emoji al taglio resta intera), con «…» se è più lungo. */
const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return Array.from(flat).length > max ? `${cutText(flat, max - 1)}…` : flat;
};

/** Il messaggio effimero dell'esito (mrkdwn di Slack). */
export function proposeReplyText(o: ProposeOutcome): string {
  const lines: string[] = [];
  switch (o.kind) {
    case "creata": {
      lines.push(`Proposta di compito registrata in *${slackEscape(o.code)}* · ${slackEscape(oneLine(o.caseTitle, 120))}.`);
      lines.push("La accetta o la scarta in Unbundle chi costruisce lo use case: da sola non diventa un compito.");
      if (o.area) lines.push(`Area proposta: ${slackEscape(oneLine(o.area, 160))}`);
      if (o.existing) lines.push(`Forse c'è già: *${slackEscape(o.existing.ref)}* · ${slackEscape(oneLine(o.existing.title, 120))}`);
      if (o.ai === "spenta") lines.push("Area e compiti simili non suggeriti: in questo workspace l'aiuto dell'AI non è attivo.");
      if (o.ai === "non_riuscita") lines.push("Area e compiti simili non suggeriti, questa volta.");
      const link = o.link ? slackLink(o.link, "Apri i compiti in Unbundle") : null;
      if (link) lines.push(link);
      break;
    }
    case "gia_proposta": {
      lines.push(`Questo messaggio è già tra le proposte di compito${o.code ? ` di *${slackEscape(o.code)}*` : ""}.`);
      const link = o.link ? slackLink(o.link, "Apri i compiti in Unbundle") : null;
      if (link) lines.push(link);
      break;
    }
    case "troppe":
      lines.push(`In *${slackEscape(o.code)}* ci sono già ${o.max} proposte di compito da decidere: riprova quando il team ne avrà decise alcune.`);
      break;
    case "non_collegato":
      lines.push("Questo workspace Slack non è collegato a Unbundle: chiedi a chi gestisce Unbundle di collegarlo dalle Impostazioni.");
      break;
    case "esterno":
      lines.push("Questo canale è condiviso con un'altra azienda: le proposte di compito partono solo dalle persone del workspace Slack collegato a Unbundle.");
      break;
    case "non_nel_team":
      lines.push("Puoi proporre un compito se fai parte del team di uno use case aperto in Unbundle, con la stessa e-mail che usi su Slack. Se ne fai parte, chiedi a chi guida lo use case di controllare il team.");
      break;
    case "testo_vuoto":
      lines.push("Questo messaggio non ha testo da proporre come compito.");
      break;
    case "testo_non_ammesso":
      lines.push(
        "Il messaggio contiene dati che le proposte di compito non tengono: nomi di persone, contatti, menzioni con @, codici fiscali, date di nascita o dati sanitari. Scrivi il compito senza questi dati in un messaggio tuo e proponi quello.",
      );
      break;
    case "non_chiaro":
      lines.push(
        `Non è chiaro di quale use case sia questo compito. Scrivi il compito in un messaggio tuo con il codice dello use case${o.example ? ` (per esempio ${slackEscape(o.example)})` : ""} e proponi quello.`,
      );
      break;
    case "non_attive":
      lines.push("In questo workspace di Unbundle le proposte di compito non sono attive.");
      break;
    case "non_disponibile":
      lines.push("La proposta non è stata registrata: riprova tra qualche minuto.");
      break;
  }
  return lines.join("\n");
}
