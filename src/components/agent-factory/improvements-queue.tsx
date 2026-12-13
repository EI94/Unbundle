/**
 * B5 «Proposte di miglioramento»: la parte della coda della fabbrica con le proposte e le ricette nuove, dentro il pannello
 * «Ricette» di B4 (il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B4, §B5). Stub di B1: non mostra niente
 * finché B5 non lo scrive; B4 lo può già mettere nel pannello, con la vista di `loadFactoryImprovements` (oggi null).
 *
 * Da scrivere (B5): le voci (`view.items`), il link a GitHub che si apre in una nuova scheda e lo dice, e la riga «Proposte
 * degli ultimi 90 giorni: 6, approvate 4.» (`view.last90`). Nessun pulsante: le proposte si approvano su GitHub.
 */
import type { FactoryImprovementsView } from "@/lib/use-cases/valore/contract";
import { stubbed } from "@/lib/use-cases/valore/stub";

export function ImprovementsQueue({ view }: { view: FactoryImprovementsView | null }) {
  stubbed(view);
  return null;
}
