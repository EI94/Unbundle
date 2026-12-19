/**
 * Il controllo dei testi delle proposte di compito (rilascio 8.1b, docs/rilascio-8/RILASCIO-8.1-COSTRUZIONE.md §2, 8.1b):
 * uno solo per tutte le origini, il titolo di un'issue o di un `/compito` di GitHub e il testo di un messaggio di Slack.
 *
 * Il testo arriva da fuori, scritto da chiunque abbia accesso al repository o al canale, e nessuno lo rilegge prima di
 * salvarlo: oltre al controllo dei testi del team (`checkLsText`: niente nomi di persone, dati sanitari, codici fiscali,
 * date di nascita), niente contatti (e-mail, telefono) e niente `@persona`.
 *
 * Modulo puro: import relativi `.ts`.
 */
import { checkLsText } from "../../db/queries/uc-cases.ts";
import { scanPayload } from "../../uc/text/scan.ts";

/** Vero se il testo può diventare il titolo di una proposta di compito. */
export function proposalTitleAllowed(title: string): boolean {
  if (!checkLsText({ titolo: title }).ok) return false;
  const scan = scanPayload({ titolo: title }, { context: "testo_ls" });
  if (scan.truncated || scan.warnings.some((w) => w.category === "contatto")) return false;
  return !/(^|[\s(\[])@[A-Za-z0-9][A-Za-z0-9-]{0,38}\b/.test(title);
}
