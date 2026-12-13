"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { notifyDone } from "@/components/ui-10/toast";
import { askMeasureAgainAction } from "@/lib/actions/use-case-misura";
import type { MeasurePanelView } from "@/lib/use-cases/misura/view";
import { MEASURE_TEXT, fillMeasureText } from "@/lib/use-cases/misura/text";

/**
 * «Esercizio» › «Misura del mese» (rilascio 8.3b, B2; RILASCIO-8.3-SPEC.md §4.3 «Testi»): un mese per riga, dal più recente,
 * «Marzo: 1.860 ore in meno, confermate il 03/04 · Febbraio: aspetta la risposta». Gli euro del mese solo a chi vede già gli
 * euro dello use case (la vista li porta già tolti). «Chiedi di nuovo» su un mese senza risposta (o «Non so»), a chi può usare
 * «Chiedi al referente»; senza referente, la riga che lo dice. Mai una persona: chi ha risposto non c'è.
 */

const P = MEASURE_TEXT.panel;
const euro = (n: number) => fillMeasureText(P.value, { euro: new Intl.NumberFormat("it-IT", { useGrouping: "always", maximumFractionDigits: 0 }).format(n) });

function AskAgainButton({ workspaceId, caseId, month, onError }: { workspaceId: string; caseId: string; month: string; onError: (message: string | null) => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      className="min-h-11 shrink-0 sm:min-h-8"
      disabled={pending}
      onClick={() => {
        onError(null);
        start(async () => {
          try {
            const result = await askMeasureAgainAction(workspaceId, caseId, month);
            if (!result.ok) onError(result.message);
            else if (result.message) notifyDone(result.message);
          } catch {
            onError(MEASURE_TEXT.refusals.non_disponibile);
          }
          router.refresh();
        });
      }}
    >
      {P.again}
    </Button>
  );
}

export function MeasureSection({ workspaceId, caseId, view }: { workspaceId: string; caseId: string; view: MeasurePanelView }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2" data-slot="misura-del-mese">
      <p className="text-sm text-muted-foreground">{P.description}</p>
      <ul className="divide-y text-sm">
        {view.months.map((m) => (
          <li key={m.month} className="flex min-h-11 flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 break-words">
              {m.text}
              {m.valueEur !== null ? <span className="text-muted-foreground"> · {euro(m.valueEur)}</span> : null}
            </span>
            {m.canAskAgain ? <AskAgainButton workspaceId={workspaceId} caseId={caseId} month={m.month} onError={setError} /> : null}
          </li>
        ))}
      </ul>
      {view.noReferent ? <p className="text-sm text-muted-foreground">{view.noReferent}</p> : null}
      {error ? (
        <p role="alert" className="rounded-md border border-uc-rosso bg-uc-rosso-bg px-3 py-2 text-sm break-words">
          {error}
        </p>
      ) : null}
    </div>
  );
}
