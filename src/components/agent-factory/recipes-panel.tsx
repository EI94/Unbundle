"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { FACTORY_TEXT } from "./factory-text";
import type { RecipesPanelModel, RecipeView } from "./factory-view";
import { ImprovementsQueue } from "./improvements-queue";

const T = FACTORY_TEXT.recipes;

const ROW_CLASS =
  "group flex min-h-11 w-full min-w-0 items-center gap-3 px-3 py-2.5 text-left text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50";

/**
 * Una ricetta: la riga «Rispondi alle richieste in arrivo · v2 · 4 use case ›» si apre sul posto, come i «Dettagli» di una
 * famiglia, con i passi («fisso: l'agente non lo salta»), gli use case con la stazione e la versione, le misure.
 */
function RecipeItem({ recipe, open, onToggle }: { recipe: RecipeView; open: boolean; onToggle: () => void }) {
  const details = `${recipe.anchor}-dettagli`;
  return (
    <li id={recipe.anchor} data-recipe={recipe.key} className="scroll-mt-4">
      <h3 className="text-sm font-medium">
        <button type="button" aria-expanded={open} aria-controls={details} onClick={onToggle} className={ROW_CLASS}>
          <span className="min-w-0 flex-1 break-words">{recipe.row}</span>
          <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")} />
        </button>
      </h3>
      <div id={details} hidden={!open} className="space-y-4 px-3 pt-1 pb-4 text-sm">
        <section className="space-y-1.5">
          <h4 className="font-medium">{T.steps}</h4>
          <ol className="list-decimal space-y-1 pl-5">
            {recipe.steps.map((s) => (
              <li key={s.n} className="break-words">
                {s.title}
                {s.fixed ? <span className="text-muted-foreground"> · {T.fixed}</span> : null}
              </li>
            ))}
          </ol>
        </section>
        <section className="space-y-1.5">
          <h4 className="font-medium">{T.useCases}</h4>
          <ul className="space-y-1">
            {recipe.useCases.map((u) => (
              <li key={u.key} className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
                <Link href={u.href} className="min-w-0 break-words underline-offset-4 hover:underline">
                  <span className="mr-1.5 text-muted-foreground tabular-nums">{u.code}</span>
                  {u.title}
                </Link>
                <span className="shrink-0 text-muted-foreground">{u.fact}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="space-y-1.5">
          <h4 className="font-medium">{T.measures}</h4>
          {recipe.measures.length ? (
            <ul className="space-y-1">
              {recipe.measures.map((line) => (
                <li key={line} className="break-words">
                  {line}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">{T.noMeasures}</p>
          )}
        </section>
      </div>
    </li>
  );
}

/**
 * Il pannello «Ricette» (8.3b, RILASCIO-8.3-SPEC.md §4.3): la descrizione, una riga per ricetta (una sola è già aperta), poi
 * «Da guardare»: prima la coda «ricetta vecchia», che apre la sua ricetta, poi la coda delle proposte di B5. Nessun
 * pulsante pieno: le ricette si cambiano con una pull request sul modello, le proposte si approvano su GitHub.
 */
export function RecipesPanelBody({ panel }: { panel: RecipesPanelModel }) {
  const [open, setOpen] = useState<string | null>(panel.recipes.length === 1 ? panel.recipes[0].key : null);
  const show = (key: string, anchor: string) => {
    setOpen(key);
    document.getElementById(anchor)?.scrollIntoView({ block: "nearest" });
  };
  return (
    <div className="space-y-4" data-slot="factory-recipes">
      <p className="text-sm text-muted-foreground">{T.lead}</p>
      {panel.recipes.length ? (
        <ul className="divide-y rounded-lg border">
          {panel.recipes.map((r) => (
            <RecipeItem key={r.key} recipe={r} open={open === r.key} onToggle={() => setOpen(open === r.key ? null : r.key)} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{T.empty}</p>
      )}
      {panel.hasQueue ? (
        <section aria-labelledby="ricette-da-guardare" className="space-y-2" data-slot="factory-recipes-queue">
          <h3 id="ricette-da-guardare" className="text-sm font-semibold">
            {T.queue}
          </h3>
          {panel.oldRecipes.length ? (
            <ul className="divide-y rounded-lg border">
              {panel.oldRecipes.map((q) => (
                <li key={q.key}>
                  <button type="button" aria-controls={`${q.anchor}-dettagli`} onClick={() => show(q.recipeKey, q.anchor)} className={ROW_CLASS}>
                    <span className="min-w-0 flex-1 break-words">{q.text}</span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <ImprovementsQueue view={panel.improvements} />
        </section>
      ) : null}
    </div>
  );
}
