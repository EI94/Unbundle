/**
 * B5 «Proposte di miglioramento»: la parte della coda con le proposte e le ricette nuove, dentro il pannello «Ricette» di B4
 * (RILASCIO-8.3-SPEC.md §4.3 «Agent Factory › «Ricette»»; il contratto in docs/rilascio-8/RILASCIO-8.3b-CONTRATTO.md §B4,
 * §B5). B4 la mette sotto il suo titolo «Da guardare», dopo la sua coda «ricetta vecchia», con la vista di
 * `loadFactoryImprovements`.
 *
 * - Solo l'elenco e la riga dei 90 giorni: il titolo è di B4, e nessun pulsante (le proposte si approvano su GitHub, da
 *   un'altra persona di Lateral Space).
 * - Le voci (`view.items`): il link alla PR su GitHub, che si apre in una nuova scheda e lo dice ai lettori di schermo. Solo
 *   un indirizzo di una PR su GitHub diventa un link (la vista lo fa da repository e numero); altrimenti il solo testo.
 * - Sotto le voci la riga «Proposte degli ultimi 90 giorni: 6, approvate 4.» (`view.last90`), quando c'è.
 *
 * Senza vista, o senza voci, non c'è niente (nemmeno la riga dei 90 giorni: sotto «Da guardare» starebbe da sola). Senza
 * hook: va bene in una pagina e in un componente client.
 */
import type { FactoryImprovementsView } from "@/lib/use-cases/valore/contract";
import { GITHUB_PULL_URL_RE, IMPROVEMENT_TEXT } from "@/lib/use-cases/factory/miglioramenti-text";

const LINK_CLASS =
  "inline-flex min-h-11 min-w-0 items-center break-words underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:min-h-8";

export function ImprovementsQueue({ view }: { view: FactoryImprovementsView | null }) {
  if (!view || view.items.length === 0) return null;
  return (
    <div data-slot="proposte" className="space-y-2 text-sm">
      <ul className="space-y-1">
        {view.items.map((item) => (
          <li key={item.key} data-proposta={item.key} className="min-w-0">
            {item.href && GITHUB_PULL_URL_RE.test(item.href) ? (
              <a href={item.href} target="_blank" rel="noreferrer noopener" className={LINK_CLASS}>
                {item.text}
                <span className="sr-only"> ({IMPROVEMENT_TEXT.external})</span>
              </a>
            ) : (
              <span className="break-words">{item.text}</span>
            )}
          </li>
        ))}
      </ul>
      {view.last90 ? <p className="text-muted-foreground">{IMPROVEMENT_TEXT.last90(view.last90.proposed, view.last90.merged)}</p> : null}
    </div>
  );
}
